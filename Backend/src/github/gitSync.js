import { conflict, httpError } from "../lib/httpError.js";
import { GitHubError, blobSha } from "./githubClient.js";
import { GeneratedOutputError, normaliseGeneratedPath } from "../generation/parseFiles.js";

/**
 * Keeping a project and a GitHub branch in step, with no git binary: files
 * are pushed as git objects (blobs, a tree on top of the branch's own tree,
 * a commit, a fast-forward branch update) and pulled by reading the branch's
 * tree. This module knows nothing about the database: it takes the link's
 * state (the commit and file ids of the last sync) and returns the new one.
 *
 * What is synced back from GitHub is only the project's own code: the files
 * the stack lets the AI and the editor write (src/…, the pages of an HTML
 * site, server/routes.js and schema.sql). Everything else Visual2Code writes
 * (package.json, vite.config, the SEO files, uploaded images) is pushed but
 * never pulled: those files belong to the stack, not to the project's code.
 *
 * Last-sync state, per path, is the git blob id: "src/App.jsx" -> sha. Three
 * things then decide what happens: what GitHub has now, what it had at the
 * last sync (the manifest), and whether the project has a newer version.
 */

const CONCURRENCY = 4;
const README = "README.md";

/** Whether a repository path is part of the project's own code (what a pull brings back). */
export function isSyncedPath(rules, filePath) {
  return rules.isSource(filePath) && !rules.pathProblem(filePath);
}

/**
 * Runs `task` over `items` a few at a time, keeping the results in order.
 */
export async function mapLimit(items, task, limit = CONCURRENCY) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index], index);
    }
  }));
  return results;
}

/** Turns GitHub's failures into the app's own errors, with the user's next step in the message. */
export function asHttpError(error) {
  if (!(error instanceof GitHubError)) return error;
  const details = { code: `github_${error.code}` };
  return httpError(error.status === 401 ? 409 : error.status, error.message, details);
}

/** The code GitHub has now that differs from the last sync: [{ path, kind: "added" | "changed" | "removed" }]. */
export function remoteChanges({ rules, manifest, files }) {
  const remote = new Map(files.filter((file) => isSyncedPath(rules, file.path)).map((file) => [file.path, file.sha]));
  const changes = [];
  for (const [path, sha] of remote) {
    if (manifest[path] !== sha) changes.push({ path, kind: path in manifest ? "changed" : "added" });
  }
  for (const path of Object.keys(manifest)) {
    if (isSyncedPath(rules, path) && !remote.has(path)) changes.push({ path, kind: "removed" });
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Where the project and the branch stand, from the link and what GitHub has.
 *   not_pushed  GitHub has none of the project's code yet
 *   in_sync     the same as at the last sync, on both sides
 *   ahead       the project has a newer version than GitHub
 *   behind      GitHub has code changes the project doesn't
 *   diverged    both changed since the last sync
 */
export function syncState({ link, changes, hasRemoteCode, localChanged }) {
  const remoteChanged = changes.length > 0;
  if (!link.syncedCommitSha && !hasRemoteCode) return "not_pushed";
  if (remoteChanged && localChanged) return "diverged";
  if (remoteChanged) return "behind";
  if (localChanged) return "ahead";
  return "in_sync";
}

async function remoteTree(api, link, treeSha) {
  const tree = await api.getTree(link.owner, link.name, treeSha);
  if (tree.truncated) throw httpError(422, "This repository is too large for Visual2Code to sync.", { code: "github_too_large" });
  return tree.files;
}

/**
 * Reads the branch for the status view: its newest commit, and what changed
 * on GitHub since the last sync. Returns null for `head` when the branch is gone.
 */
export async function readRemote({ api, link, rules }) {
  const head = await api.getBranch(link.owner, link.name, link.branch);
  if (!head) return { head: null, files: [], changes: [], hasRemoteCode: false };
  const files = head.commitSha === link.syncedCommitSha && link.syncedCommitSha
    ? null // unchanged since the last sync: nothing to look at
    : await remoteTree(api, link, head.treeSha);
  const changes = files ? remoteChanges({ rules, manifest: link.manifest ?? {}, files }) : [];
  return { head, files, changes, hasRemoteCode: files ? files.some((file) => isSyncedPath(rules, file.path)) : true };
}

/**
 * Pushes `entries` ([{ path, content }]) as one commit on the link's branch.
 *
 * Unless `overwrite`, it refuses (409) when GitHub has code changes the
 * project doesn't. With `overwrite` the project's code wins: GitHub's other
 * code files are removed, but files that aren't the project's (a LICENSE, CI
 * settings) are left alone, since the tree is built on top of the branch's.
 *
 * Returns { pushed, commitSha, commitUrl, headSha, manifest, changedFiles }.
 */
export async function pushToGithub({ api, link, rules, entries, message, overwrite = false, localChanged }) {
  const { owner, name, branch } = link;
  const head = await api.getBranch(owner, name, branch);
  if (!head) {
    throw conflict(`The branch "${branch}" doesn't exist on GitHub any more. Choose another branch, or unlink the repository.`, { code: "github_branch_missing" });
  }
  const files = await remoteTree(api, link, head.treeSha);
  const remote = new Map(files.map((file) => [file.path, file.sha]));
  const manifest = link.manifest ?? {};

  // The project's files, each with its git id. The README is only ours while
  // GitHub has none, or the one we wrote: never replace someone's own.
  const ours = new Map();
  for (const entry of entries) {
    if (entry.path === README && remote.has(README) && !(README in manifest)) continue;
    ours.set(entry.path, { path: entry.path, content: entry.content, sha: blobSha(entry.content) });
  }

  const conflicts = remoteChanges({ rules, manifest, files }).filter((change) => {
    const mine = ours.get(change.path);
    return change.kind === "removed" ? Boolean(mine) : mine?.sha !== remote.get(change.path);
  });
  if (conflicts.length > 0 && !overwrite) {
    const state = localChanged ? "diverged" : "behind";
    throw conflict(
      state === "behind"
        ? "GitHub has newer code than this project. Pull it first, or replace it with this project's code."
        : "GitHub and this project both changed since they were last in step. Choose which one to keep.",
      { code: `github_${state}`, state, files: conflicts.slice(0, 20), fileCount: conflicts.length },
    );
  }

  // What to change in the branch's tree: new or changed files, and removals.
  const changes = [];
  for (const mine of ours.values()) if (remote.get(mine.path) !== mine.sha) changes.push({ path: mine.path, sha: mine.sha, content: mine.content });
  const removals = new Set(Object.keys(manifest).filter((path) => !ours.has(path) && remote.has(path)));
  if (overwrite) for (const file of files) if (isSyncedPath(rules, file.path) && !ours.has(file.path)) removals.add(file.path);
  for (const path of removals) changes.push({ path, sha: null });

  const newManifest = Object.fromEntries([...ours.values()].map((mine) => [mine.path, mine.sha]));
  if (changes.length === 0) return { pushed: false, commitSha: null, commitUrl: null, headSha: head.commitSha, manifest: newManifest, changedFiles: 0 };

  // Upload only the files GitHub doesn't have, then build the new tree on top of the branch's.
  const uploads = changes.filter((change) => change.sha !== null);
  const known = new Set(remote.values());
  await mapLimit(uploads.filter((change) => !known.has(change.sha)), async (change) => {
    const created = await api.createBlob(owner, name, change.content);
    if (created !== change.sha) throw httpError(502, "GitHub stored a file differently from how it was sent. Try again.", { code: "github_error" });
  });
  const treeSha = await api.createTree(owner, name, { baseTree: head.treeSha, entries: changes.map(({ path, sha }) => ({ path, sha })) });
  if (treeSha === head.treeSha) return { pushed: false, commitSha: null, commitUrl: null, headSha: head.commitSha, manifest: newManifest, changedFiles: 0 };
  const commit = await api.createCommit(owner, name, { message, treeSha, parentSha: head.commitSha });
  try {
    await api.updateBranch(owner, name, branch, commit.sha);
  } catch (error) {
    if (error instanceof GitHubError && error.code === "invalid") {
      throw conflict("The branch changed on GitHub while pushing. Try again.", { code: "github_moved" });
    }
    throw error;
  }
  return { pushed: true, commitSha: commit.sha, commitUrl: commit.url, headSha: commit.sha, manifest: newManifest, changedFiles: changes.length };
}

/** Directories whose files belong to the project; a file there that isn't its code is worth telling the user about. */
const PROJECT_DIRECTORIES = /^(src|server)\//;

/**
 * Reads the project's code from the link's branch.
 *
 * Unless `takeGithub`, it refuses (409) when the project has a newer version
 * than the last sync and GitHub changed too. Returns
 *   { upToDate: true, headSha }                          when GitHub's code is as at the last sync, or
 *   { files, remoteShas, skipped, headSha, changes }     the code ({ path: text }), each file's git id,
 *                                                        and paths in src/ or server/ that can't be used.
 */
export async function pullFromGithub({ api, link, rules, localChanged, takeGithub = false }) {
  const { owner, name } = link;
  const head = await api.getBranch(owner, name, link.branch);
  if (!head) throw conflict(`The branch "${link.branch}" doesn't exist on GitHub any more.`, { code: "github_branch_missing" });
  const all = await remoteTree(api, link, head.treeSha);
  const changes = remoteChanges({ rules, manifest: link.manifest ?? {}, files: all });
  if (changes.length === 0) return { upToDate: true, headSha: head.commitSha, treeFiles: all };
  if (localChanged && !takeGithub) {
    throw conflict("This project changed since it was last in step with GitHub, and so did GitHub. Choose which one to keep.", {
      code: "github_diverged", state: "diverged", files: changes.slice(0, 20), fileCount: changes.length,
    });
  }
  return { ...(await readCode({ api, link, rules, files: all })), headSha: head.commitSha, changes };
}

/** Downloads the project's code files from a list of a tree's files. */
export async function readCode({ api, link, rules, files }) {
  const code = [];
  const skipped = [];
  for (const file of files) {
    let usable = isSyncedPath(rules, file.path);
    if (usable) {
      try {
        usable = normaliseGeneratedPath(file.path, rules) === file.path;
      } catch (error) {
        if (!(error instanceof GeneratedOutputError)) throw error;
        usable = false;
      }
    }
    if (usable) code.push(file);
    // The stack's own fixed files (src/main.jsx) are expected there; anything else in src/ or server/ is news.
    else if (PROJECT_DIRECTORIES.test(file.path) && !rules.protectedPaths.has(file.path)) skipped.push(file.path);
  }
  const contents = await mapLimit(code, async (file) => ({ file, bytes: await api.getBlob(link.owner, link.name, file.sha) }));
  const texts = {};
  const remoteShas = {};
  for (const { file, bytes } of contents) {
    if (bytes.includes(0)) {
      skipped.push(file.path);
      continue;
    }
    texts[file.path] = bytes.toString("utf8");
    remoteShas[file.path] = file.sha;
  }
  return { files: texts, remoteShas, skipped: skipped.sort() };
}
