import { prisma } from "../prisma.js";
import { statsEnabled, statsEndpoint, statsScript } from "../stats/statsService.js";
import { env } from "../env.js";
import { badRequest, conflict, httpError } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { Permission, can } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { getCredentialCrypto } from "../ai/credentials.js";
import { parseMasterKey } from "../ai/credentialCrypto.js";
import { signState, verifyState } from "../github/oauthState.js";
import { stackOfProject } from "../stacks/index.js";
import { buildExportEntries, findAccessibleProject, findVersionWithFiles, rejectWhileGenerating } from "../projects/projectService.js";
import { VercelError, createVercelApi, createVercelOAuth, siteAddress } from "./vercelClient.js";

const log = logger.child({ component: "deploy" });

/**
 * Publishing a project as a live website on Vercel: connecting the user's
 * Vercel account (an access token, stored encrypted), uploading the project's
 * export, following Vercel's build, and remembering each deployment. Vercel
 * does the build (npm install + vite build), so a project publishes exactly
 * like its ZIP download builds.
 */

const TOKEN_FORMAT = /^[A-Za-z0-9_\-.]{20,255}$/;
const TEAM_FORMAT = /^team_[A-Za-z0-9]{8,64}$/;
const STALE_MS = 20 * 60 * 1000;
const HISTORY = 10;
const FINAL = new Set(["ready", "error", "canceled"]);

const STATES = { QUEUED: "queued", INITIALIZING: "building", BUILDING: "building", READY: "ready", ERROR: "error", CANCELED: "canceled", BLOCKED: "error" };
export const stateOf = (readyState) => STATES[readyState] ?? "building";

/* ------------------------------------------------------------------ */
/* The connected account                                               */
/* ------------------------------------------------------------------ */

function storage() {
  const crypto = getCredentialCrypto();
  if (!crypto.enabled) {
    throw httpError(503, "Publishing isn't set up on this server yet (it needs AI_KEYS_ENCRYPTION_KEY, which also protects AI keys).", { code: "vercel_unavailable" });
  }
  return crypto;
}

const tokenContext = (userId) => ({ workspace: `u:${userId}`, provider: "vercel" });

const publicConnection = (row) => ({
  username: row.username,
  method: row.authKind === "oauth" ? "oauth" : "token",
  team: Boolean(row.teamId),
  connectedAt: row.createdAt,
  lastUsedAt: row.lastUsedAt,
  needsReconnect: Boolean(row.revokedAt),
});

export async function getVercelStatus(access) {
  const row = await prisma.vercelConnection.findUnique({ where: { userId: access.user.id } });
  const crypto = getCredentialCrypto();
  return { oauth: createVercelOAuth().enabled && crypto.enabled, canStoreToken: crypto.enabled, connection: row ? publicConnection(row) : null };
}

function asHttpError(error) {
  if (error instanceof VercelError) {
    const status = error.status === 401 ? 409 : error.status;
    return httpError(status >= 400 && status < 600 ? status : 502, error.message, { code: `vercel_${error.code}` });
  }
  return error;
}

/** Connects with a Vercel access token (created at vercel.com/account/tokens). */
export async function connectVercel(access, body) {
  storage();
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  const teamId = typeof body?.teamId === "string" && body.teamId.trim() ? body.teamId.trim() : null;
  if (!TOKEN_FORMAT.test(token)) throw badRequest("That doesn't look like a Vercel token. Copy it again from Vercel's token page.");
  if (teamId && !TEAM_FORMAT.test(teamId)) throw badRequest("A Vercel team id looks like team_… (find it in your team's settings).");
  let account;
  try {
    account = await createVercelApi({ token, teamId }).getUser();
  } catch (error) {
    if (error instanceof VercelError && error.code === "unauthorized") throw badRequest("Vercel didn't accept that token. Check that you copied all of it and that it hasn't expired.");
    throw asHttpError(error);
  }
  const data = {
    vercelUserId: account.id, username: account.username, teamId, revokedAt: null,
    authKind: "token", installationId: null, accessExpiresAt: null,
    tokenCipher: storage().encrypt(token, tokenContext(access.user.id)),
  };
  const row = await prisma.vercelConnection.upsert({ where: { userId: access.user.id }, create: { userId: access.user.id, ...data }, update: data });
  await recordAudit(access, AuditAction.VERCEL_CONNECTED, { targetType: "vercel", targetId: account.username });
  return publicConnection(row);
}

export async function disconnectVercel(access) {
  const row = await prisma.vercelConnection.findUnique({ where: { userId: access.user.id } });
  if (!row) return;
  await prisma.vercelConnection.delete({ where: { userId: access.user.id } });
  await recordAudit(access, AuditAction.VERCEL_DISCONNECTED, { targetType: "vercel", targetId: row.username });
}

/* ------------------------------------------------------------------ */
/* Connect with Vercel (an integration)                                */
/* ------------------------------------------------------------------ */

const STATE_PURPOSE = "vercel-oauth";
const oauthRedirectUri = () => `${env.appUrl}/api/vercel/callback`;
const masterKey = () => {
  try {
    return parseMasterKey(env.aiKeysEncryptionKey);
  } catch {
    return null;
  }
};

/**
 * Where to send the user to install the integration, and the signed state
 * that says who started it. The state is also kept in a short cookie by the
 * route, in case Vercel doesn't send it back.
 */
export function startVercelOAuth(access, { returnTo } = {}) {
  storage();
  const oauth = createVercelOAuth();
  if (!oauth.enabled) throw httpError(503, "Connect with Vercel isn't set up on this server. Use an access token instead.", { code: "vercel_unavailable" });
  const state = signState({ userId: access.user.id, returnTo }, masterKey(), Date.now(), STATE_PURPOSE);
  return { url: oauth.installUrl({ state }), state };
}

/**
 * Vercel's redirect back to us: swaps the code for a token, saves the
 * connection, and says where to send the browser. Never throws: a failure
 * becomes a short reason for the page to explain.
 */
export async function completeVercelOAuth({ code, state, error }) {
  const key = masterKey();
  const verified = key ? verifyState(state, key, Date.now(), STATE_PURPOSE) : null;
  const returnTo = verified?.returnTo ?? "/";
  if (!verified) return { returnTo, result: "invalid_state" };
  if (error || !code) return { returnTo, result: error === "access_denied" ? "denied" : "failed" };
  try {
    const grant = await createVercelOAuth().exchangeCode({ code, redirectUri: oauthRedirectUri() });
    if (!grant.installationId) throw new VercelError(400, "No installation", { code: "invalid" });
    // The account's name, when this kind of token may ask for it.
    const account = await createVercelApi({ token: grant.token, teamId: grant.teamId }).getUser().catch(() => null);
    const data = {
      vercelUserId: String(grant.userId ?? account?.id ?? ""),
      username: account?.username || "Vercel account",
      teamId: grant.teamId, authKind: "oauth", installationId: grant.installationId,
      accessExpiresAt: grant.expiresAt, revokedAt: null,
      tokenCipher: storage().encrypt(grant.token, tokenContext(verified.userId)),
    };
    await prisma.vercelConnection.upsert({ where: { userId: verified.userId }, create: { userId: verified.userId, ...data }, update: data });
    await recordAudit({ user: { id: verified.userId }, organizationId: null, request: {} }, AuditAction.VERCEL_CONNECTED, {
      targetType: "vercel", targetId: data.username, metadata: { method: "oauth" },
    });
    return { returnTo, result: "connected" };
  } catch (failure) {
    log.warn("Vercel sign-in failed", { error: failure?.message });
    return { returnTo, result: "failed" };
  }
}

/** The token to use now: the saved one, or for an integration a fresh short-lived one when it's about to expire. */
async function usableToken(row, { refresh = false } = {}) {
  if (row.authKind !== "oauth") return storage().decrypt(row.tokenCipher, tokenContext(row.userId));
  const fresh = row.accessExpiresAt && row.accessExpiresAt.getTime() - Date.now() > 60_000;
  if (fresh && !refresh) return storage().decrypt(row.tokenCipher, tokenContext(row.userId));
  const grant = await createVercelOAuth().clientCredentials({ installationId: row.installationId });
  await prisma.vercelConnection.update({
    where: { userId: row.userId },
    data: { tokenCipher: storage().encrypt(grant.token, tokenContext(row.userId)), accessExpiresAt: grant.expiresAt },
  });
  return grant.token;
}

/** Runs `fn` with a Vercel client for the caller; a refused token is remembered so the UI asks to reconnect. */
export async function withVercel(access, fn) {
  const row = await prisma.vercelConnection.findUnique({ where: { userId: access.user.id } });
  if (!row) throw httpError(409, "Connect your Vercel account first.", { code: "vercel_not_connected" });
  if (row.revokedAt) throw httpError(409, "Vercel no longer accepts the saved connection. Connect Vercel again.", { code: "vercel_reconnect" });
  const reconnect = async () => {
    await prisma.vercelConnection.update({ where: { userId: access.user.id }, data: { revokedAt: new Date() } }).catch(() => {});
    return httpError(409, "Vercel no longer accepts the saved connection. Connect Vercel again.", { code: "vercel_reconnect" });
  };
  const run = async (refresh) => fn(createVercelApi({ token: await usableToken(row, { refresh }), teamId: row.teamId }), row);
  try {
    let result;
    try {
      result = await run(false);
    } catch (error) {
      // An integration's short-lived token can run out, or be taken back (Vercel
      // answers "not authorized" with a 403 once the integration is removed):
      // ask for a new one and try once more. If none can be had, the user
      // is asked to connect again.
      if (!(error instanceof VercelError && (error.code === "unauthorized" || error.code === "forbidden") && row.authKind === "oauth")) throw error;
      result = await run(true);
    }
    prisma.vercelConnection.update({ where: { userId: access.user.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
    return result;
  } catch (error) {
    // Refused, or the integration was uninstalled (no new token can be had).
    if (error instanceof VercelError && (error.code === "unauthorized" || error.code === "grant_invalid")) throw await reconnect();
    throw asHttpError(error);
  }
}

/* ------------------------------------------------------------------ */
/* Publishing                                                          */
/* ------------------------------------------------------------------ */

/** A stable Vercel project name for a Visual2Code project: "my-site-1a2b3c4d". */
export function vercelProjectName(project) {
  const slug = String(project.name ?? "").normalize("NFKD").replace(/[^\w\s-]/g, "").trim().toLowerCase().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  return `${slug || "site"}-${project.id.replace(/-/g, "").slice(0, 8)}`;
}

const publicDeployment = (row) => ({
  id: row.id,
  status: row.status,
  url: row.siteUrl ?? row.url,
  deploymentUrl: row.url,
  inspectorUrl: row.inspectorUrl,
  error: row.errorMessage,
  createdAt: row.createdAt,
  finishedAt: row.finishedAt,
  version: row.versionNumber ?? null,
});

/**
 * The project's production addresses, as Vercel lists them. The clean one
 * ("<project>.vercel.app") is what visitors get: on many accounts every other
 * address (a single build's, or the "-<team>" one) asks for a Vercel sign-in.
 * Never throws: without them the build's own address is shown.
 */
async function productionDomains(api, project, name) {
  try {
    // Own domains are shown only once they work (domainService.js).
    return ((await api.getProject(name))?.domains ?? []).filter((d) => d.endsWith(".vercel.app"));
  } catch (error) {
    log.warn("Couldn't read a site's addresses", { projectId: project.id, vercelProject: name, error: error?.message });
    return [];
  }
}

/** The last few lines that say why a build failed. */
function failureFrom(lines, fallback) {
  const text = lines.map((line) => line.text.replace(/\u001b\[[0-9;]*m/g, "").trimEnd()).filter(Boolean);
  const errors = text.filter((line) => /error|failed|cannot|not found|missing/i.test(line));
  const picked = (errors.length ? errors : text).slice(-6).join("\n");
  return (picked || fallback || "The build failed.").slice(0, 1500);
}

/** Asks Vercel how a running deployment is doing and saves the answer. */
async function refreshDeployment(access, row, project) {
  if (FINAL.has(row.status)) return row;
  if (Date.now() - row.createdAt.getTime() > STALE_MS) {
    return prisma.deployment.update({ where: { id: row.id }, data: { status: "error", errorMessage: "The build took too long, so it was stopped waiting for. Try publishing again.", finishedAt: new Date() } });
  }
  try {
    return await withVercel(access, async (api) => {
      const state = await api.getDeployment(row.vercelDeployment);
      const status = stateOf(state.status);
      const data = { status, inspectorUrl: state.inspectorUrl ?? row.inspectorUrl };
      if (status === "ready") {
        data.finishedAt = new Date();
        // Keep the address the site was already shown under (an own domain that
        // works), if it's still one of this build's; else pick one.
        const previous = await prisma.deployment.findFirst({
          where: { projectId: row.projectId, vercelProject: row.vercelProject, status: "ready", id: { not: row.id } },
          orderBy: { createdAt: "desc" },
          select: { siteUrl: true },
        });
        const aliases = (state.alias ?? []).map((a) => String(a).toLowerCase());
        const kept = previous?.siteUrl && aliases.includes(previous.siteUrl.replace(/^https:\/\//, "")) ? previous.siteUrl : null;
        data.siteUrl = kept
          ?? siteAddress(aliases.filter((a) => a.endsWith(".vercel.app")), row.vercelProject)
          ?? siteAddress(await productionDomains(api, project, row.vercelProject), row.vercelProject)
          ?? row.url;
      } else if (status === "error" || status === "canceled") {
        data.finishedAt = new Date();
        const lines = await api.getBuildLog(row.vercelDeployment).catch(() => []);
        data.errorMessage = status === "canceled" ? "The build was canceled." : failureFrom(lines, state.errorMessage);
      }
      return prisma.deployment.update({ where: { id: row.id }, data });
    });
  } catch (error) {
    // Vercel couldn't be asked just now; the next look tries again.
    log.warn("Couldn't read a deployment's state", { projectId: project.id, error: error?.message });
    return row;
  }
}

/**
 * Sites published before clean addresses were handled show the long address
 * of a single build, which asks visitors to sign in to Vercel. Fixed the
 * first time someone who can publish the project looks.
 */
async function repairLiveSite(access, project, rows) {
  const live = rows.find((row) => row.status === "ready");
  if (!live || (live.siteUrl && live.siteUrl !== live.url) || !can(access, Permission.PROJECT_EDIT, project)) return rows;
  try {
    const domains = await withVercel(access, (api) => productionDomains(api, project, live.vercelProject));
    const address = siteAddress(domains, live.vercelProject);
    if (!address) return rows;
    await prisma.deployment.updateMany({ where: { projectId: project.id, vercelProject: live.vercelProject, status: "ready" }, data: { siteUrl: address } });
    return rows.map((row) => (row.vercelProject === live.vercelProject && row.status === "ready" ? { ...row, siteUrl: address } : row));
  } catch (error) {
    // Not connected (a teammate), or Vercel couldn't be asked: nothing to fix right now.
    log.info("Live site not checked", { projectId: project.id, error: error?.message });
    return rows;
  }
}

async function withVersionNumbers(rows) {
  const ids = [...new Set(rows.map((row) => row.versionId).filter(Boolean))];
  const versions = ids.length ? await prisma.projectVersion.findMany({ where: { id: { in: ids } }, select: { id: true, number: true } }) : [];
  const numbers = new Map(versions.map((v) => [v.id, v.number]));
  return rows.map((row) => ({ ...row, versionNumber: numbers.get(row.versionId) ?? null }));
}

/** The project's publishing state: what's live, what's building, and whether the live site is behind the latest version. */
export async function getProjectDeployments(access, projectId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  let rows = await prisma.deployment.findMany({ where: { projectId }, orderBy: { createdAt: "desc" }, take: HISTORY });
  if (rows[0] && !FINAL.has(rows[0].status)) rows[0] = await refreshDeployment(access, rows[0], project);
  rows = await repairLiveSite(access, project, rows);
  const [latestVersion, listed] = await Promise.all([
    prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" }, select: { id: true, number: true } }),
    withVersionNumbers(rows),
  ]);
  const live = listed.find((row) => row.status === "ready") ?? null;
  const stack = stackOfProject(project);
  return {
    supported: !stack.backend,
    unsupportedReason: stack.backend ? "This project has its own database and server, so it can't be published as a simple website yet. Download it, or back it up to GitHub, and host it where Node.js apps run." : null,
    hasCode: Boolean(latestVersion),
    building: Boolean(listed[0] && !FINAL.has(listed[0].status)),
    live: live ? publicDeployment(live) : null,
    // The live site was built from an older version than the project's latest.
    outOfDate: Boolean(live && latestVersion && live.versionId !== latestVersion.id),
    latest: listed[0] ? publicDeployment(listed[0]) : null,
    history: listed.map(publicDeployment),
  };
}

/** Builds the project's latest version and starts publishing it. */
export async function publishProject(access, projectId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  rejectWhileGenerating(project, "publishing");
  const stack = stackOfProject(project);
  if (stack.backend) throw httpError(409, "This project has its own database and server, so it can't be published as a simple website yet.", { code: "vercel_unsupported_stack" });
  const running = await prisma.deployment.findFirst({ where: { projectId, status: { in: ["queued", "building"] }, createdAt: { gt: new Date(Date.now() - STALE_MS) } } });
  if (running) throw conflict("This project is already being published. Wait for it to finish.", { code: "vercel_busy" });
  const version = await prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" }, select: { id: true } });
  if (!version) throw conflict("This project has no code yet. Generate something first.", { code: "vercel_no_code" });

  const full = await findVersionWithFiles(projectId, version.id);
  // The visitor counter (src/stats/), unless the owner turned it off.
  const pageScript = statsEnabled(project) ? statsScript(await statsEndpoint(project)) : null;
  const entries = await buildExportEntries(project, full, { pageScript });
  const name = vercelProjectName(project);

  const created = await withVercel(access, async (api) => {
    const files = await api.uploadFiles(entries);
    return api.createDeployment({
      name,
      files,
      // Every stack builds with Vite into dist/.
      projectSettings: { framework: "vite", buildCommand: null, installCommand: null, outputDirectory: "dist" },
    });
  });
  const row = await prisma.deployment.create({
    data: {
      projectId, versionId: full.id, createdById: access.user.id, vercelProject: name, vercelDeployment: created.id,
      url: created.url ?? `https://${name}.vercel.app`, inspectorUrl: created.inspectorUrl, status: stateOf(created.status),
    },
  });
  await recordAudit(access, AuditAction.SITE_PUBLISHED, { projectId, targetType: "deployment", targetId: row.id, metadata: { version: full.number, vercelProject: name } });
  return publicDeployment({ ...row, versionNumber: full.number });
}

/** The build log of a deployment, to show why a publish failed or how it went. */
export async function getDeploymentLog(access, projectId, deploymentId) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  const row = await prisma.deployment.findFirst({ where: { id: String(deploymentId), projectId } });
  if (!row) throw httpError(404, "Deployment not found");
  const lines = await withVercel(access, (api) => api.getBuildLog(row.vercelDeployment));
  return { lines: lines.slice(-200).map((line) => line.text.replace(/\u001b\[[0-9;]*m/g, "").trimEnd()) };
}
