import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { badRequest, conflict, httpError } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { Permission, assertCan, can } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { getCredentialCrypto } from "../ai/credentials.js";
import { parseMasterKey } from "../ai/credentialCrypto.js";
import { GitHubError, blobSha, createGithubApi, createGithubOAuth } from "./githubClient.js";
import { asHttpError, isSyncedPath, pullFromGithub, pushToGithub, readCode, readRemote, syncState } from "./gitSync.js";
import { ImportProblem, assembleImport, detectProjectKind } from "./gitImport.js";
import { safeReturnPath, signState, verifyState } from "./oauthState.js";
import { projectStackInfo, stackOfProject } from "../stacks/index.js";
import { withBackend } from "../stacks/backend.js";
import {
  buildExportEntries,
  findAccessibleProject,
  findVersionWithFiles,
  rejectWhileGenerating,
} from "../projects/projectService.js";
import { createProjectVersion, loadVersionFiles } from "../projects/versionStore.js";
import { onVersionCreated } from "../projects/versionHooks.js";
import { GeneratedOutputError, splitSourceFiles, validateSourceFiles } from "../generation/parseFiles.js";

const log = logger.child({ component: "github" });

/**
 * GitHub for projects: connecting an account, creating or linking a
 * repository, pushing a project's code to a branch, pulling changes back
 * (with a choice when both sides changed), and importing a repository as a
 * new project. The Git work itself is in gitSync.js and gitImport.js; this
 * module adds the database, permissions and audit log.
 */

const LOCK_MS = 2 * 60 * 1000;
const REPO_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
const OWNER_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const BRANCH_NAME = /^(?!\/|.*(?:\/\/|\.\.|@\{|\\))[^\s~^:?*[]{1,200}(?<![/.])$/;
const TOKEN_FORMAT = /^[A-Za-z0-9_\-.]{20,255}$/;

/* ------------------------------------------------------------------ */
/* The connected account                                               */
/* ------------------------------------------------------------------ */

function storage() {
  const crypto = getCredentialCrypto();
  if (!crypto.enabled) {
    throw httpError(503, "Connecting GitHub isn't set up on this server yet (it needs AI_KEYS_ENCRYPTION_KEY, which also protects AI keys).", { code: "github_unavailable" });
  }
  return crypto;
}

const tokenContext = (userId) => ({ workspace: `u:${userId}`, provider: "github" });

function publicConnection(row) {
  return {
    login: row.login,
    avatarUrl: row.avatarUrl,
    scopes: row.scopes.split(/[\s,]+/).filter(Boolean),
    method: row.tokenKind === "oauth" ? "oauth" : "token",
    connectedAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    // GitHub refused the saved token: connect again to use GitHub.
    needsReconnect: Boolean(row.revokedAt),
  };
}

/** Whether "Connect GitHub" (OAuth) is set up here, and the caller's connection, if any. */
export async function getGithubStatus(access) {
  const row = await prisma.githubConnection.findUnique({ where: { userId: access.user.id } });
  const crypto = getCredentialCrypto();
  return {
    oauth: createGithubOAuth().enabled && crypto.enabled,
    canStoreToken: crypto.enabled,
    connection: row ? publicConnection(row) : null,
  };
}

const oauthRedirectUri = () => `${env.appUrl}/api/github/callback`;

/** The GitHub address to send the user to, to authorise Visual2Code. */
export function startOAuth(access, { returnTo } = {}) {
  storage();
  const oauth = createGithubOAuth();
  if (!oauth.enabled) {
    throw httpError(503, "Connect with GitHub isn't set up on this server. Use a personal access token instead.", { code: "github_unavailable" });
  }
  const key = parseMasterKey(env.aiKeysEncryptionKey);
  const state = signState({ userId: access.user.id, returnTo: safeReturnPath(returnTo) }, key);
  return { url: oauth.authorizeUrl({ state, redirectUri: oauthRedirectUri() }) };
}

async function saveConnection(userId, { token, kind, account }) {
  const tokenCipher = storage().encrypt(token, tokenContext(userId));
  const data = {
    githubUserId: account.id,
    login: account.login,
    avatarUrl: account.avatarUrl,
    scopes: account.scopes,
    tokenKind: kind,
    tokenCipher,
    revokedAt: null,
  };
  return prisma.githubConnection.upsert({ where: { userId }, create: { userId, ...data }, update: data });
}

/**
 * GitHub's redirect back to us: swaps the code for a token, saves it, and
 * says where to send the browser. Never throws: a failure becomes a short
 * reason for the page to explain.
 */
export async function completeOAuth({ code, state, error }) {
  const key = (() => {
    try {
      return parseMasterKey(env.aiKeysEncryptionKey);
    } catch {
      return null;
    }
  })();
  const verified = key ? verifyState(state, key) : null;
  const returnTo = verified?.returnTo ?? "/settings/github";
  if (!verified) return { returnTo, result: "invalid_state" };
  if (error || !code) return { returnTo, result: error === "access_denied" ? "denied" : "failed" };
  try {
    const oauth = createGithubOAuth();
    const { token } = await oauth.exchangeCode({ code, redirectUri: oauthRedirectUri() });
    const account = await createGithubApi({ token }).getUser();
    await saveConnection(verified.userId, { token, kind: "oauth", account });
    await recordAudit({ user: { id: verified.userId }, organizationId: null, request: {} }, AuditAction.GITHUB_CONNECTED, {
      targetType: "github", targetId: account.login, metadata: { method: "oauth", scopes: account.scopes },
    });
    return { returnTo, result: "connected" };
  } catch (failure) {
    log.warn("GitHub sign-in failed", { error: failure?.message });
    return { returnTo, result: "failed" };
  }
}

/** Connects with a personal access token the user created on GitHub. */
export async function connectWithToken(access, token) {
  storage();
  const cleaned = typeof token === "string" ? token.trim() : "";
  if (!TOKEN_FORMAT.test(cleaned)) throw badRequest("That doesn't look like a GitHub token. Copy it again from GitHub's token page.");
  let account;
  try {
    account = await createGithubApi({ token: cleaned }).getUser();
  } catch (error) {
    if (error instanceof GitHubError && error.code === "unauthorized") throw badRequest("GitHub didn't accept that token. Check that you copied all of it and that it hasn't expired.");
    throw asHttpError(error);
  }
  const row = await saveConnection(access.user.id, { token: cleaned, kind: "token", account });
  await recordAudit(access, AuditAction.GITHUB_CONNECTED, { targetType: "github", targetId: account.login, metadata: { method: "token", scopes: account.scopes } });
  return publicConnection(row);
}

export async function disconnectGithub(access) {
  const row = await prisma.githubConnection.findUnique({ where: { userId: access.user.id } });
  if (!row) return;
  if (row.tokenKind === "oauth") {
    try {
      await createGithubOAuth().revoke(storage().decrypt(row.tokenCipher, tokenContext(access.user.id)));
    } catch {
      // Forgetting the token here is what matters.
    }
  }
  await prisma.githubConnection.delete({ where: { userId: access.user.id } });
  await recordAudit(access, AuditAction.GITHUB_DISCONNECTED, { targetType: "github", targetId: row.login });
}

/**
 * The person's own GitHub token (from "Connect GitHub"), or null. Skills use
 * it to read and search GitHub under the person's own limit (5,000 requests
 * an hour) instead of the server's shared one. Never throws.
 */
export async function githubTokenFor(userId) {
  try {
    const row = await prisma.githubConnection.findUnique({ where: { userId } });
    if (!row || row.revokedAt) return null;
    return storage().decrypt(row.tokenCipher, tokenContext(userId));
  } catch (error) {
    log.warn("Couldn't read a GitHub connection for skills", { error: error?.message });
    return null;
  }
}

/**
 * Runs `fn` with a GitHub client for the caller. A token GitHub refuses is
 * remembered (so the UI asks to reconnect); GitHub's failures become the
 * app's own errors with a message the user can act on.
 */
async function withGithub(access, fn) {
  const row = await prisma.githubConnection.findUnique({ where: { userId: access.user.id } });
  if (!row) throw httpError(409, "Connect your GitHub account first.", { code: "github_not_connected" });
  if (row.revokedAt) throw httpError(409, "GitHub no longer accepts the saved connection. Connect GitHub again.", { code: "github_reconnect" });
  const token = storage().decrypt(row.tokenCipher, tokenContext(access.user.id));
  try {
    const result = await fn(createGithubApi({ token }), row);
    prisma.githubConnection.update({ where: { userId: access.user.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
    return result;
  } catch (error) {
    if (error instanceof GitHubError && error.code === "unauthorized") {
      await prisma.githubConnection.update({ where: { userId: access.user.id }, data: { revokedAt: new Date() } }).catch(() => {});
      throw httpError(409, "GitHub no longer accepts the saved connection. Connect GitHub again.", { code: "github_reconnect" });
    }
    throw asHttpError(error);
  }
}

/* ------------------------------------------------------------------ */
/* Browsing                                                            */
/* ------------------------------------------------------------------ */

/** Who can own a new repository: the user, then their organisations. */
export function listOwners(access) {
  return withGithub(access, async (api, row) => {
    const orgs = await api.listOrganizations().catch(() => []);
    return [{ login: row.login, type: "user", avatarUrl: row.avatarUrl }, ...orgs.map((org) => ({ ...org, type: "org" }))];
  });
}

/** Repositories the user can push to, newest activity first. */
export function listRepositories(access, { page = 1 } = {}) {
  const pageNumber = Number.isInteger(page) && page >= 1 && page <= 50 ? page : 1;
  return withGithub(access, async (api) => {
    const { repos, hasMore } = await api.listRepositories({ page: pageNumber });
    return { repos: repos.filter((repo) => repo.canPush), hasMore, page: pageNumber };
  });
}

/** A repository name made from a project's name: "My Bakery Site!" -> "my-bakery-site". */
export function repoNameFromProject(name) {
  const slug = String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-._]+|[-._]+$/g, "")
    .slice(0, 90)
    .replace(/[-._]+$/, "");
  return slug && !slug.endsWith(".git") ? slug : "my-site";
}

/** The first of name, name-2, name-3… that isn't taken by `owner` on GitHub. */
async function freeRepoName(api, owner, base) {
  for (let n = 1; n <= 20; n += 1) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    try {
      await api.getRepository(owner, candidate);
    } catch (error) {
      if (error instanceof GitHubError && error.code === "not_found") return candidate;
      throw error;
    }
  }
  throw httpError(409, "Couldn't find a free repository name. Choose a name yourself.", { code: "github_name_taken" });
}

function requireRepoName(owner, repo) {
  if (!OWNER_NAME.test(String(owner ?? ""))) throw badRequest("owner isn't a valid GitHub account name");
  if (!REPO_NAME.test(String(repo ?? ""))) throw badRequest("repo isn't a valid repository name");
}

export function listBranches(access, owner, repo) {
  requireRepoName(owner, repo);
  return withGithub(access, async (api) => {
    const [info, branches] = await Promise.all([api.getRepository(owner, repo), api.listBranches(owner, repo)]);
    return { defaultBranch: info.defaultBranch, branches };
  });
}

/* ------------------------------------------------------------------ */
/* A project's repository                                              */
/* ------------------------------------------------------------------ */

const shortSha = (sha) => (sha ? sha.slice(0, 7) : null);

function publicRepository(link) {
  return {
    owner: link.owner,
    name: link.name,
    fullName: `${link.owner}/${link.name}`,
    htmlUrl: link.htmlUrl,
    branchUrl: `${link.htmlUrl}/tree/${link.branch.split("/").map(encodeURIComponent).join("/")}`,
    isPrivate: link.isPrivate,
    branch: link.branch,
    defaultBranch: link.defaultBranch,
    lastSyncedAt: link.lastSyncedAt,
    syncedCommit: shortSha(link.syncedCommitSha),
    autoPush: link.autoPush,
    // Why the last automatic backup couldn't happen, in plain words (null when fine).
    problem: link.lastError ?? null,
    syncing: Boolean(link.syncingAt && Date.now() - link.syncingAt.getTime() < LOCK_MS),
  };
}

async function requireLink(projectId) {
  const link = await prisma.projectRepository.findUnique({ where: { projectId } });
  if (!link) throw httpError(409, "This project isn't linked to a GitHub repository yet.", { code: "github_not_linked" });
  return link;
}

const latestVersionOf = (projectId) =>
  prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" }, select: { id: true, number: true } });

/** Whether the project has a version newer than the last sync. */
const hasLocalChanges = (latest, link) => (latest ? latest.id !== link.syncedVersionId : false);

/** Only one push or pull per project at a time. */
async function withSyncLock(link, task) {
  const now = new Date();
  const claimed = await prisma.projectRepository.updateMany({
    where: { id: link.id, OR: [{ syncingAt: null }, { syncingAt: { lt: new Date(now.getTime() - LOCK_MS) } }] },
    data: { syncingAt: now },
  });
  if (claimed.count === 0) throw conflict("A push or pull is already running for this project. Wait for it to finish.", { code: "github_busy" });
  try {
    return await task();
  } finally {
    await prisma.projectRepository.update({ where: { id: link.id }, data: { syncingAt: null } }).catch(() => {});
  }
}

/** Where the project and its repository stand: the link, and what changed on each side. */
export async function getProjectGithub(access, projectId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  const [link, connection] = await Promise.all([
    prisma.projectRepository.findUnique({ where: { projectId } }),
    prisma.githubConnection.findUnique({ where: { userId: access.user.id } }),
  ]);
  const result = {
    connected: Boolean(connection && !connection.revokedAt),
    needsReconnect: Boolean(connection?.revokedAt),
    account: connection ? connection.login : null,
    canSync: can(access, Permission.PROJECT_EDIT),
    repository: link ? publicRepository(link) : null,
    status: null,
    problem: null,
  };
  if (!link || !result.connected) return result;

  const latest = await latestVersionOf(projectId);
  const stack = stackOfProject(project);
  try {
    const remote = await withGithub(access, (api) => readRemote({ api, link, rules: stack.rules }));
    const localChanged = hasLocalChanges(latest, link);
    const syncedVersion = link.syncedVersionId
      ? await prisma.projectVersion.findUnique({ where: { id: link.syncedVersionId }, select: { number: true } })
      : null;
    result.status = {
      state: remote.head ? syncState({ link, changes: remote.changes, hasRemoteCode: remote.hasRemoteCode, localChanged }) : "branch_missing",
      localChanged,
      latestVersion: latest?.number ?? null,
      syncedVersion: syncedVersion?.number ?? null,
      remoteChangeCount: remote.changes.length,
      remoteChanges: remote.changes.slice(0, 20),
      remoteCommit: shortSha(remote.head?.commitSha),
    };
  } catch (error) {
    result.problem = error.message;
  }
  return result;
}

function cleanText(value, max, label) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || value.length > max || /[\r\n]/.test(value)) throw badRequest(`${label} must be a single line of at most ${max} characters`);
  return value.trim();
}

function branchOf(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string" || !BRANCH_NAME.test(value)) throw badRequest("That isn't a valid branch name");
  return value;
}

function linkData(repo, branch, userId) {
  return {
    githubRepoId: repo.id,
    owner: repo.owner,
    name: repo.name,
    htmlUrl: repo.htmlUrl,
    isPrivate: repo.isPrivate,
    defaultBranch: repo.defaultBranch,
    branch,
    linkedById: userId,
    syncedCommitSha: null,
    syncedVersionId: null,
    manifest: {},
    lastSyncedAt: null,
    syncingAt: null,
  };
}

/**
 * After linking a repository or switching branch: if GitHub already has
 * exactly the project's code (a new branch made from one the project was
 * pushed to, a repository linked again after being unlinked), start out in
 * step instead of asking which side to keep.
 */
async function adoptIfIdentical({ api, link, project }) {
  const latest = await latestVersionOf(project.id);
  if (!latest) return link;
  const { rules } = stackOfProject(project);
  const head = await api.getBranch(link.owner, link.name, link.branch);
  if (!head) return link;
  const tree = await api.getTree(link.owner, link.name, head.treeSha);
  if (tree.truncated) return link;
  const remote = new Map(tree.files.filter((file) => isSyncedPath(rules, file.path)).map((file) => [file.path, file.sha]));
  const { source } = splitSourceFiles((await loadVersionFiles(project.id, latest.id)) ?? {}, rules);
  const same = remote.size > 0 && remote.size === Object.keys(source).length && Object.entries(source).every(([path, text]) => remote.get(path) === blobSha(text));
  if (!same) return link;
  return prisma.projectRepository.update({
    where: { id: link.id },
    data: { syncedCommitSha: head.commitSha, syncedVersionId: latest.id, manifest: Object.fromEntries(remote), lastSyncedAt: new Date() },
  });
}

/** Makes the first commit of an empty repository from the project's README, the only way GitHub allows one. */
async function initialiseEmptyRepository(api, repo, entries) {
  const readme = entries.find((entry) => entry.path === "README.md");
  const content = readme?.content ?? `# ${repo.name}\n`;
  const put = await api.putFile(repo.owner, repo.name, "README.md", { content, message: "Initial commit", branch: repo.defaultBranch });
  return { commitSha: put.commitSha, manifest: { "README.md": put.blobSha } };
}

/** Finds `branch` on GitHub; with `create`, makes it from the default branch if it isn't there. */
async function resolveBranch(api, repo, branch, { create, entries }) {
  const existing = await api.getBranch(repo.owner, repo.name, branch);
  if (existing) return { initial: null };
  const defaultHead = await api.getBranch(repo.owner, repo.name, repo.defaultBranch);
  if (!defaultHead) {
    // An empty repository: its first commit makes the default branch.
    if (!entries) throw httpError(409, "This repository is empty. Generate something in the project first, then link it.", { code: "github_empty_repository" });
    const initial = await initialiseEmptyRepository(api, repo, entries);
    if (branch !== repo.defaultBranch) await api.createBranch(repo.owner, repo.name, branch, initial.commitSha);
    return { initial };
  }
  if (!create) throw httpError(404, `The branch "${branch}" doesn't exist in ${repo.owner}/${repo.name}.`, { code: "github_branch_missing" });
  await api.createBranch(repo.owner, repo.name, branch, defaultHead.commitSha);
  return { initial: null };
}

async function exportEntries(project, projectId) {
  const latest = await latestVersionOf(projectId);
  if (!latest) throw conflict("This project has no code yet. Generate something first.", { code: "github_no_code" });
  const version = await findVersionWithFiles(projectId, latest.id);
  return { version, entries: await buildExportEntries(project, version) };
}

const defaultMessage = (version) => {
  const line = (version.prompt ?? "").split("\n")[0].trim().slice(0, 72);
  return `Visual2Code: version ${version.number}${line ? ` – ${line}` : ""}`;
};

/**
 * The shared part of every push: uploads the version's export, then records
 * the new state of the link.
 */
async function runPush({ access, project, link, version, entries, overwrite, message }) {
  const stack = stackOfProject(project);
  const localChanged = version.id !== link.syncedVersionId;
  const result = await withGithub(access, (api) => pushToGithub({
    api, link, rules: stack.rules, entries, overwrite, localChanged, message: message || defaultMessage(version),
  }));
  const updated = await prisma.projectRepository.update({
    where: { id: link.id },
    data: { syncedCommitSha: result.headSha, syncedVersionId: version.id, manifest: result.manifest, lastSyncedAt: new Date(), lastError: null, lastErrorAt: null },
  });
  await recordAudit(access, AuditAction.GITHUB_PUSHED, {
    projectId: project.id, targetType: "repository", targetId: `${link.owner}/${link.name}`,
    metadata: { branch: link.branch, version: version.number, commit: shortSha(result.commitSha), files: result.changedFiles, overwrite },
  });
  return {
    pushed: result.pushed,
    commit: result.pushed ? { sha: shortSha(result.commitSha), url: result.commitUrl } : null,
    changedFiles: result.changedFiles,
    version: version.number,
    repository: publicRepository(updated),
  };
}

/** Creates a new GitHub repository for the project and pushes its code. */
export async function createRepositoryForProject(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  rejectWhileGenerating(project, "creating a repository");
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw badRequest("Request body must be a JSON object");
  if (await prisma.projectRepository.findUnique({ where: { projectId } })) throw conflict("This project is already linked to a repository.");
  // With autoName the name comes from the project's, made unique below.
  const autoName = body.autoName === true;
  const name = autoName ? repoNameFromProject(project.name) : typeof body.name === "string" ? body.name.trim() : "";
  if (!REPO_NAME.test(name) || name.endsWith(".git")) throw badRequest("The repository name can use letters, numbers, dots, dashes and underscores (up to 100 characters).");
  const description = cleanText(body.description, 350, "description");
  const owner = body.owner === undefined || body.owner === null || body.owner === "" ? null : String(body.owner);
  if (owner !== null && !OWNER_NAME.test(owner)) throw badRequest("owner isn't a valid GitHub account name");
  const isPrivate = body.private === undefined ? true : body.private === true;

  const { version, entries } = await exportEntries(project, projectId);
  const link = await withGithub(access, async (api, row) => {
    const finalName = autoName ? await freeRepoName(api, owner ?? row.login, name) : name;
    const repo = await api.createRepository({ owner, login: row.login, name: finalName, description, isPrivate });
    const initial = await initialiseEmptyRepository(api, repo, entries);
    const created = await prisma.projectRepository.create({
      data: { projectId, ...linkData(repo, repo.defaultBranch, access.user.id), syncedCommitSha: initial.commitSha, manifest: initial.manifest, autoPush: body.autoPush === true },
    });
    await recordAudit(access, AuditAction.GITHUB_REPO_CREATED, {
      projectId, targetType: "repository", targetId: repo.fullName, metadata: { private: repo.isPrivate },
    });
    return created;
  });
  // From here the repository exists and is linked: a failed push can be retried from the project.
  return withSyncLock(link, () => runPush({ access, project, link, version, entries, overwrite: false, message: defaultMessage(version) }));
}

/** Links the project to a repository that already exists. */
export async function linkRepository(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw badRequest("Request body must be a JSON object");
  requireRepoName(body.owner, body.repo);
  if (await prisma.projectRepository.findUnique({ where: { projectId } })) throw conflict("This project is already linked to a repository. Unlink it first.");

  const needsEntries = async (api, repo) => (await api.getBranch(repo.owner, repo.name, repo.defaultBranch)) ? null : (await exportEntries(project, projectId)).entries;
  const link = await withGithub(access, async (api) => {
    const repo = await api.getRepository(body.owner, body.repo);
    if (!repo.canPush) throw badRequest("Your GitHub account can't push to that repository.");
    const branch = branchOf(body.branch, repo.defaultBranch);
    const { initial } = await resolveBranch(api, repo, branch, { create: body.createBranch === true, entries: await needsEntries(api, repo) });
    const created = await prisma.projectRepository.create({
      data: { projectId, ...linkData(repo, branch, access.user.id), ...(initial ? { syncedCommitSha: initial.commitSha, manifest: initial.manifest } : {}) },
    });
    return initial ? created : adoptIfIdentical({ api, link: created, project });
  });
  await recordAudit(access, AuditAction.GITHUB_REPO_LINKED, { projectId, targetType: "repository", targetId: `${link.owner}/${link.name}`, metadata: { branch: link.branch } });
  return getProjectGithub(access, projectId);
}

/** Switches the branch the project syncs with (it starts again from "not in step yet"). */
export async function changeBranch(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  rejectWhileGenerating(project, "changing the branch");
  const link = await requireLink(projectId);
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw badRequest("Request body must be a JSON object");
  const branch = branchOf(body.branch, null);
  if (!branch) throw badRequest("Choose a branch");
  await withSyncLock(link, () => withGithub(access, async (api) => {
    const repo = await api.getRepository(link.owner, link.name);
    await resolveBranch(api, repo, branch, { create: body.create === true, entries: null });
    const reset = await prisma.projectRepository.update({
      where: { id: link.id },
      data: { branch, syncedCommitSha: null, syncedVersionId: null, manifest: {}, lastSyncedAt: null },
    });
    await adoptIfIdentical({ api, link: reset, project });
  }));
  await recordAudit(access, AuditAction.GITHUB_REPO_LINKED, { projectId, targetType: "repository", targetId: `${link.owner}/${link.name}`, metadata: { branch } });
  return getProjectGithub(access, projectId);
}

export async function unlinkRepository(access, projectId) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const link = await requireLink(projectId);
  await prisma.projectRepository.delete({ where: { id: link.id } });
  await recordAudit(access, AuditAction.GITHUB_REPO_UNLINKED, { projectId, targetType: "repository", targetId: `${link.owner}/${link.name}` });
}

function resolutionOf(body, allowed) {
  const value = body?.resolution;
  if (value === undefined || value === null) return null;
  if (!allowed.includes(value)) throw badRequest(`resolution must be one of: ${allowed.join(", ")}`);
  return value;
}

/** Pushes the project's newest version to its branch. */
export async function pushProject(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  rejectWhileGenerating(project, "pushing to GitHub");
  const link = await requireLink(projectId);
  const overwrite = resolutionOf(body, ["overwrite"]) === "overwrite";
  const message = cleanText(body?.message, 200, "message");
  return withSyncLock(link, async () => {
    const { version, entries } = await exportEntries(project, projectId);
    return runPush({ access, project, link, version, entries, overwrite, message });
  });
}

// Files a hand-run push put into the pages that must not become part of the project's own code.
const stripPushedAdditions = (path, text) => (path.endsWith(".html") ? text.replace(/[ \t]*<link rel="stylesheet" href="\/assets\/fonts\.css" \/>\r?\n?/g, "") : text);

/** Brings GitHub's code into the project as a new version. */
export async function pullProject(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  rejectWhileGenerating(project, "pulling from GitHub");
  const link = await requireLink(projectId);
  const takeGithub = resolutionOf(body, ["github"]) === "github";
  const stack = stackOfProject(project);
  const { rules } = stack;

  return withSyncLock(link, async () => {
    const latest = await latestVersionOf(projectId);
    const pulled = await withGithub(access, (api) => pullFromGithub({ api, link, rules, localChanged: hasLocalChanges(latest, link), takeGithub }));
    const settle = (data) => prisma.projectRepository.update({ where: { id: link.id }, data: { ...data, lastSyncedAt: new Date() } });

    if (pulled.upToDate) {
      const updated = await settle({ syncedCommitSha: pulled.headSha });
      return { upToDate: true, version: null, warnings: [], skipped: [], repository: publicRepository(updated) };
    }

    let source;
    try {
      const cleaned = Object.fromEntries(Object.entries(pulled.files).map(([path, text]) => [path, stripPushedAdditions(path, text)]));
      source = validateSourceFiles(cleaned, { complete: true, rules });
    } catch (error) {
      if (error instanceof GeneratedOutputError) {
        throw httpError(422, `The code on GitHub isn't complete: ${error.message}`, { code: "github_incomplete", skipped: pulled.skipped });
      }
      throw error;
    }

    // Everything outside the project's code stays what the stack says it is.
    const scaffold = splitSourceFiles(stack.scaffold, rules).scaffold;
    const files = { ...scaffold, ...source };
    const previous = latest ? splitSourceFiles((await loadVersionFiles(projectId, latest.id)) ?? {}, rules).source : null;
    const same = previous && Object.keys(source).length === Object.keys(previous).length && Object.entries(source).every(([path, text]) => previous[path] === text);
    const manifest = { ...Object.fromEntries(Object.entries(link.manifest ?? {}).filter(([path]) => !isSyncedPath(rules, path))), ...pulled.remoteShas };
    const syncData = { syncedCommitSha: pulled.headSha, manifest };

    if (same) {
      const updated = await settle({ ...syncData, syncedVersionId: latest.id });
      return { upToDate: true, version: null, warnings: [], skipped: pulled.skipped, repository: publicRepository(updated) };
    }

    const version = await createProjectVersion({
      projectId,
      parentId: latest?.id ?? null,
      source: "GITHUB_PULL",
      prompt: `Pulled from GitHub: ${link.owner}/${link.name} (${link.branch}, ${shortSha(pulled.headSha)})`,
      createdById: access.user.id,
      meta: { github: { owner: link.owner, name: link.name, branch: link.branch, commit: pulled.headSha, changedFiles: pulled.changes.length } },
      files,
    });
    const updated = await settle({ ...syncData, syncedVersionId: version.id });
    await recordAudit(access, AuditAction.GITHUB_PULLED, {
      projectId, targetType: "repository", targetId: `${link.owner}/${link.name}`,
      metadata: { branch: link.branch, version: version.number, commit: shortSha(pulled.headSha), files: pulled.changes.length, takeGithub },
    });
    // The code is saved either way (like any hand edit); say if it won't build.
    const check = await stack.check(files).catch(() => ({ ok: true }));
    return {
      upToDate: false,
      version: version.number,
      warnings: check.ok ? [] : check.errors.slice(0, 3).map((e) => `${e.file ?? "project"}${e.line ? `:${e.line}` : ""}: ${e.message}`),
      skipped: pulled.skipped,
      repository: publicRepository(updated),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Backing up without thinking about it                                */
/* ------------------------------------------------------------------ */

/**
 * "Back up this project": for someone who doesn't know what a repository is.
 * Makes a private repository named after the project (made unique if the name
 * is taken), pushes the code, and turns on automatic backup so every new
 * version follows. A project that's already linked is just pushed, and
 * backed up automatically from now on.
 */
export async function backupProject(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const existing = await prisma.projectRepository.findUnique({ where: { projectId } });
  if (existing) {
    await prisma.projectRepository.update({ where: { id: existing.id }, data: { autoPush: true } });
    return pushProject(access, projectId, {});
  }
  const result = await createRepositoryForProject(access, projectId, {
    autoName: true,
    autoPush: true,
    private: body?.private !== false,
    description: (project.description || `${project.name}, made with Visual2Code`).replace(/\s+/g, " ").slice(0, 300),
  });
  return result;
}

/** Turns automatic backup on or off. Turning it on also backs up anything not yet pushed. */
export async function setAutoPush(access, projectId, body) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const link = await requireLink(projectId);
  if (typeof body?.enabled !== "boolean") throw badRequest("enabled must be true or false");
  // Whoever turns it on is the one whose GitHub connection does the pushing.
  const updated = await prisma.projectRepository.update({
    where: { id: link.id },
    data: { autoPush: body.enabled, ...(body.enabled ? { linkedById: access.user.id, lastError: null, lastErrorAt: null } : {}) },
  });
  if (body.enabled) scheduleAutoPush(projectId, { delayMs: 0 });
  return publicRepository(updated);
}

/** What went wrong with an automatic push, in words for someone who doesn't know git. */
function plainProblem(error) {
  const code = error?.details?.code;
  if (code === "github_behind" || code === "github_diverged") {
    return "GitHub has changes that aren't in this project, so automatic backup is paused to keep them safe. Open GitHub to choose which version to keep.";
  }
  if (code === "github_reconnect" || code === "github_not_connected") return "GitHub needs to be connected again before backups can continue.";
  if (code === "github_branch_missing") return "The branch this project backs up to is gone from GitHub. Open GitHub to choose another.";
  return `The last backup to GitHub didn't work: ${error?.message ?? "unknown problem"}`;
}

/**
 * Pushes the project's newest version when automatic backup is on and the
 * version isn't on GitHub yet. Never overwrites GitHub's own changes: it
 * stops and records why. Safe to call any time, and from any process.
 */
export async function autoPushProject(projectId) {
  const link = await prisma.projectRepository.findUnique({ where: { projectId } });
  if (!link?.autoPush || !link.linkedById) return;
  const latest = await latestVersionOf(projectId);
  if (!latest || latest.id === link.syncedVersionId) return;
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project || project.archivedAt || project.status === "GENERATING") return;
  const access = { user: { id: link.linkedById }, organizationId: project.organizationId ?? null, request: {} };
  try {
    await withSyncLock(link, async () => {
      const { version, entries } = await exportEntries(project, projectId);
      await runPush({ access, project, link, version, entries, overwrite: false, message: defaultMessage(version) });
    });
  } catch (error) {
    // Another push is already running: it will carry the newest version.
    if (error?.details?.code === "github_busy") return;
    log.warn("Automatic backup to GitHub didn't work", { projectId, error: error?.message });
    await prisma.projectRepository.update({ where: { id: link.id }, data: { lastError: plainProblem(error).slice(0, 500), lastErrorAt: new Date() } }).catch(() => {});
  }
}

const pendingBackups = new Map();

/**
 * Backs the project up shortly from now, once: versions made in quick
 * succession (a generation, then a fix) become one push. Does nothing for a
 * project without automatic backup.
 */
export function scheduleAutoPush(projectId, { delayMs = 4000 } = {}) {
  prisma.projectRepository.findUnique({ where: { projectId }, select: { autoPush: true } }).then((link) => {
    if (!link?.autoPush) return;
    clearTimeout(pendingBackups.get(projectId));
    const timer = setTimeout(() => {
      pendingBackups.delete(projectId);
      autoPushProject(projectId).catch((error) => log.warn("Automatic backup failed", { projectId, error: error?.message }));
    }, delayMs);
    timer.unref?.();
    pendingBackups.set(projectId, timer);
  }).catch(() => {});
}

// Every process that makes versions (the API for hand saves, the worker for
// generations) loads this module, so each one backs up its own versions.
onVersionCreated(({ projectId, source }) => {
  if (source !== "GITHUB_PULL" && source !== "GITHUB_IMPORT") scheduleAutoPush(projectId);
});

/* ------------------------------------------------------------------ */
/* Import                                                              */
/* ------------------------------------------------------------------ */

/** Turns a repository into a new project, linked to it. */
export async function importRepository(access, body) {
  assertCan(access, Permission.PROJECT_CREATE);
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw badRequest("Request body must be a JSON object");
  requireRepoName(body.owner, body.repo);
  const name = cleanText(body.name, 120, "name");

  const found = await withGithub(access, async (api) => {
    const repo = await api.getRepository(body.owner, body.repo);
    if (!repo.canPush) throw badRequest("Your GitHub account can't push to that repository, so changes made here couldn't be sent back. Ask for write access, or fork it first.");
    const branch = branchOf(body.branch, repo.defaultBranch);
    const head = await api.getBranch(repo.owner, repo.name, branch);
    if (!head) throw httpError(404, `The branch "${branch}" doesn't exist in ${repo.fullName}.`, { code: "github_branch_missing" });
    const tree = await api.getTree(repo.owner, repo.name, head.treeSha);
    if (tree.truncated) throw httpError(422, "This repository is too large for Visual2Code to import.", { code: "github_too_large" });

    try {
      const packageFile = tree.files.find((file) => file.path === "package.json");
      let packageJson = null;
      if (packageFile) {
        try {
          packageJson = JSON.parse((await api.getBlob(repo.owner, repo.name, packageFile.sha)).toString("utf8"));
        } catch {
          throw new ImportProblem("This repository's package.json couldn't be read.");
        }
      }
      const kind = detectProjectKind({ paths: tree.files.map((file) => file.path), packageJson });
      const stack = kind.backend ? withBackend(kind.stack) : kind.stack;
      const link = { owner: repo.owner, name: repo.name };
      const code = await readCode({ api, link, rules: stack.rules, files: tree.files });
      const files = await assembleImport({ stack, code: code.files, skipped: code.skipped });
      return { repo, branch, head, kind, files, remoteShas: code.remoteShas, skipped: code.skipped };
    } catch (error) {
      if (error instanceof ImportProblem) throw httpError(422, error.message, { code: "github_cannot_import", problems: error.problems });
      throw error;
    }
  });

  const { repo, branch, head, kind, files, remoteShas, skipped } = found;
  const project = await prisma.project.create({
    data: {
      name: name || repo.name.slice(0, 120),
      description: repo.description,
      framework: kind.stack.framework,
      sourceType: "SCREENSHOT",
      userId: access.user.id,
      organizationId: access.organizationId ?? null,
      settings: {
        stack: { mode: "user", chosenBy: "user" },
        backend: { enabled: kind.backend, mode: "user", chosenBy: "user" },
      },
    },
  });
  const version = await createProjectVersion({
    projectId: project.id,
    source: "GITHUB_IMPORT",
    prompt: `Imported from GitHub: ${repo.fullName} (${branch}, ${shortSha(head.commitSha)})`,
    createdById: access.user.id,
    meta: { github: { owner: repo.owner, name: repo.name, branch, commit: head.commitSha } },
    files,
  });
  await prisma.projectRepository.create({
    data: {
      projectId: project.id,
      ...linkData(repo, branch, access.user.id),
      syncedCommitSha: head.commitSha,
      syncedVersionId: version.id,
      manifest: remoteShas,
      lastSyncedAt: new Date(),
    },
  });
  await recordAudit(access, AuditAction.GITHUB_IMPORTED, {
    projectId: project.id, targetType: "repository", targetId: repo.fullName, metadata: { branch, stack: kind.stack.id, backend: kind.backend },
  });
  const fresh = await prisma.project.findUnique({ where: { id: project.id } });
  return { project: { ...fresh, ...projectStackInfo(fresh) }, skipped, stackLabel: kind.stack.label };
}
