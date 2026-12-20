import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { env } from "../env.js";
import { isPublicAddress } from "../assets/websiteCapture.js";
import { SkillFormatError } from "./skillFormat.js";

/**
 * Reads skills from where people keep them:
 *
 *   - GitHub: a repository, a folder (…/tree/main/skills/x), a file
 *     (…/blob/main/skills/x/SKILL.md) or a raw.githubusercontent.com link;
 *   - any other public https address of a SKILL.md / .md file.
 *
 * A GitHub skill folder's other text files (references, themes…) come too,
 * as the skill may point at them. Every request has a time and size limit;
 * addresses other than GitHub must be on the public internet.
 */

const MAX_FILE_BYTES = 400_000;
// GitHub's answers (a big repository's file list runs to megabytes).
const MAX_API_BYTES = 10_000_000;
const MAX_EXTRA_FILES = 12;
const TIMEOUT_MS = 15_000;
const EXTRA_FILE = /\.(md|markdown|txt)$/i;
const SKIP_FILE = /(^|\/)(license|licence|changelog|readme|contributing|code_of_conduct|security)(\.[a-z]+)?$/i;

export class SkillSourceError extends Error {}

const defaultResolve = (host) => lookup(host, { all: true, verbatim: true });

/** Text from `url`, at most MAX_FILE_BYTES. `headers` for GitHub's API. */
async function readText(url, { fetchImpl, headers = {}, redirect = "follow" }) {
  let response;
  try {
    response = await fetchImpl(url, { headers: { "user-agent": "Visual2Code-skills", ...headers }, redirect, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") throw new SkillSourceError("That address took too long to answer.");
    throw new SkillSourceError("Couldn't reach that address.");
  }
  return response;
}

async function bodyText(response, limit = MAX_FILE_BYTES) {
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > limit) throw new SkillSourceError("That file is too big to be a skill.");
  const text = await response.text();
  if (text.length > limit) throw new SkillSourceError("That file is too big to be a skill.");
  return text;
}

/** Splits a GitHub web or raw address into { owner, repo, kind, ref, path }. */
export function parseGithubUrl(url) {
  const host = url.hostname.toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (host === "raw.githubusercontent.com") {
    if (parts.length < 4) return null;
    const [owner, repo, ref, ...rest] = parts;
    return { owner, repo, kind: "file", ref, path: rest.join("/") };
  }
  if (host !== "github.com" && host !== "www.github.com") return null;
  if (parts.length < 2) return null;
  const [owner, rawRepo, mode, ref, ...rest] = parts;
  const repo = rawRepo.replace(/\.git$/, "");
  if (!mode) return { owner, repo, kind: "repo", ref: null, path: "" };
  if ((mode === "tree" || mode === "blob") && ref) {
    return { owner, repo, kind: mode === "blob" ? "file" : "folder", ref, path: rest.join("/") };
  }
  return { owner, repo, kind: "repo", ref: null, path: "" };
}

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;

// GitHub allows 60 API requests an hour without a token, so answers are
// kept for a while, keyed by the address and the token (a person's own token
// may see their private repositories: those answers are only theirs). When
// GitHub is limiting requests, an older answer is better than none.
const API_CACHE_MS = 10 * 60 * 1000;
const STALE_CACHE_MS = 24 * 60 * 60 * 1000;
const tokenKey = (token) => (token ? createHash("sha256").update(token).digest("hex").slice(0, 16) : "-");
const apiCache = new Map();

export function clearGithubCache() {
  apiCache.clear();
}

class GithubLimitError extends SkillSourceError {}

function createGithub({ fetchImpl, token, apiUrl }) {
  const headers = { accept: "application/vnd.github+json", ...(token ? { authorization: `Bearer ${token}` } : {}) };
  const api = async (path) => {
    const key = `${tokenKey(token)}${apiUrl}${path}`;
    const hit = apiCache.get(key);
    if (hit && hit.at > Date.now() - API_CACHE_MS) return hit.value;
    let value;
    try {
      value = await apiUncached(path);
    } catch (error) {
      if (error instanceof GithubLimitError && hit && hit.at > Date.now() - STALE_CACHE_MS) return hit.value;
      throw error;
    }
    if (apiCache.size > 300) apiCache.delete(apiCache.keys().next().value);
    apiCache.set(key, { at: Date.now(), value });
    return value;
  };
  const apiUncached = async (path) => {
    const response = await readText(`${apiUrl}${path}`, { fetchImpl, headers });
    if (response.status === 404) throw new SkillSourceError("Couldn't find that on GitHub. Is the repository public and the link right?");
    if (response.status === 403 || response.status === 429) throw new GithubLimitError("GitHub is limiting requests right now. Try again in a few minutes, or paste the link to the SKILL.md file itself.");
    if (!response.ok) throw new SkillSourceError("GitHub didn't answer. Try again in a moment.");
    return JSON.parse(await bodyText(response, MAX_API_BYTES));
  };
  const raw = async (owner, repo, ref, path, { missingOk = false } = {}) => {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const response = await readText(`https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref)}/${encoded}`, { fetchImpl });
    if (missingOk && response.status === 404) return null;
    if (!response.ok) throw new SkillSourceError(`Couldn't read ${path} from GitHub.`);
    return bodyText(response);
  };
  return { api, raw };
}

/** All files of a repository at `ref` (default branch when null): { ref, paths }. */
async function repoFiles(github, owner, repo, ref) {
  let branch = ref;
  if (!branch) branch = (await github.api(`/repos/${owner}/${repo}`)).default_branch;
  const tree = await github.api(`/repos/${owner}/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`);
  const paths = (tree.tree ?? []).filter((item) => item.type === "blob" && (item.size ?? 0) <= MAX_FILE_BYTES).map((item) => item.path);
  return { ref: branch, paths };
}

const folderOf = (path) => path.split("/").slice(0, -1).join("/");
const isSkillFile = (path) => /(^|\/)SKILL\.md$/i.test(path);

/**
 * The SKILL.md folders of a repository, as choices: [{ path, url, folder }].
 * Copies of the same skill (e.g. packaged for several apps) are listed once,
 * by their shortest path.
 */
function skillChoices(owner, repo, ref, paths) {
  const byName = new Map();
  for (const path of paths.filter(isSkillFile).sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))) {
    const folder = folderOf(path);
    const name = folder.split("/").at(-1) || repo;
    if (!byName.has(name)) byName.set(name, { name, path, folder, url: `https://github.com/${owner}/${repo}/tree/${ref}/${folder}` });
  }
  return [...byName.values()].slice(0, 40);
}

/** The other text files of a skill folder, from the repository's file list. */
async function extraFiles(github, { owner, repo, ref, folder, skillPath, paths }) {
  const prefix = folder ? `${folder}/` : "";
  const extras = paths
    .filter((path) => path.startsWith(prefix) && path !== skillPath && EXTRA_FILE.test(path) && !SKIP_FILE.test(path) && !isSkillFile(path))
    .sort()
    .slice(0, MAX_EXTRA_FILES);
  const files = [];
  for (const path of extras) {
    try {
      files.push({ path: path.slice(prefix.length), text: await github.raw(owner, repo, ref, path) });
    } catch {
      // A missing extra file never stops the skill itself.
    }
  }
  return files;
}

const folderUrl = (owner, repo, ref, folder) => `https://github.com/${owner}/${repo}/tree/${ref}/${folder}`.replace(/\/$/, "");

/**
 * A skill folder with a known branch: SKILL.md straight from
 * raw.githubusercontent.com (no API limit), then the folder's other text
 * files when GitHub's API answers. Null when there's no SKILL.md there.
 */
async function readKnownFolder(github, { owner, repo, ref, folder }) {
  const skillPath = folder ? `${folder}/SKILL.md` : "SKILL.md";
  const text = await github.raw(owner, repo, ref, skillPath, { missingOk: true });
  if (text == null) return null;
  let files = [];
  try {
    const { paths } = await repoFiles(github, owner, repo, ref);
    files = await extraFiles(github, { owner, repo, ref, folder, skillPath, paths });
  } catch (error) {
    if (!(error instanceof SkillSourceError)) throw error;
    // Without the file list the skill still works, just without extra files.
  }
  return { text, files, folderName: folder.split("/").at(-1) || repo, sourceUrl: folderUrl(owner, repo, ref, folder) };
}

/** Checks an address someone typed; returns a URL or throws. */
export function readSkillUrl(input) {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) throw new SkillSourceError("Paste the link to a skill, like a GitHub folder with a SKILL.md.");
  if (raw.length > 2000) throw new SkillSourceError("That link is too long.");
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new SkillSourceError("That doesn't look like a link.");
  }
  if (url.protocol !== "https:") throw new SkillSourceError("Only https links can be used.");
  if (url.username || url.password || (url.port && url.port !== "443")) throw new SkillSourceError("That link can't be used.");
  url.hash = "";
  return url;
}

/**
 * Reads what a link points at. Returns either
 *   { kind: "skill", text, files, folderName, sourceUrl }  or
 *   { kind: "choices", repo: "owner/name", choices: [{ name, path, url }] }
 * when a repository holds several skills.
 */
export async function fetchSkillSource(input, { fetchImpl = fetch, token = env.skillsGithubToken, apiUrl = env.githubApiUrl, resolve = defaultResolve } = {}) {
  const url = readSkillUrl(input);
  const gh = parseGithubUrl(url);
  if (gh) {
    if (!NAME.test(gh.owner) || !NAME.test(gh.repo)) throw new SkillSourceError("That GitHub link doesn't look right.");
    const github = createGithub({ fetchImpl, token, apiUrl });
    let folder = gh.path.replace(/\/+$/, "");
    if (gh.kind === "file") {
      if (isSkillFile(folder)) folder = folderOf(folder);
      else if (EXTRA_FILE.test(folder)) {
        const text = await github.raw(gh.owner, gh.repo, gh.ref, folder, { missingOk: true });
        if (text == null) throw new SkillSourceError("Couldn't find that file on GitHub.");
        return { kind: "skill", text, files: [], folderName: folder.split("/").at(-1).replace(EXTRA_FILE, ""), sourceUrl: url.toString() };
      } else throw new SkillSourceError("Link to a SKILL.md file or the folder it's in.");
    }
    // A folder (or file) on a known branch: read it directly.
    if (gh.kind !== "repo") {
      const known = await readKnownFolder(github, { owner: gh.owner, repo: gh.repo, ref: gh.ref, folder });
      if (known) return { kind: "skill", ...known };
    }
    // Otherwise look through the repository for SKILL.md files.
    let listing;
    try {
      listing = await repoFiles(github, gh.owner, gh.repo, gh.ref);
    } catch (error) {
      // Rate limited: a skill at the top of the repository still works.
      if (!(error instanceof GithubLimitError) || gh.kind !== "repo") throw error;
      const top = await readKnownFolder(github, { owner: gh.owner, repo: gh.repo, ref: "HEAD", folder: "" });
      if (top) return { kind: "skill", ...top };
      throw error;
    }
    const inside = folder ? listing.paths.filter((path) => path.startsWith(`${folder}/`)) : listing.paths;
    const choices = skillChoices(gh.owner, gh.repo, listing.ref, inside);
    if (choices.length === 0) throw new SkillSourceError("No skills found there. A skill is a folder with a SKILL.md file.");
    if (choices.length > 1) return { kind: "choices", repo: `${gh.owner}/${gh.repo}`, choices };
    const only = await readKnownFolder(github, { owner: gh.owner, repo: gh.repo, ref: listing.ref, folder: choices[0].folder });
    if (!only) throw new SkillSourceError("Couldn't read that skill from GitHub.");
    return { kind: "skill", ...only };
  }

  // Any other website: one text file, on a public address, no redirects elsewhere.
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host.includes(".") || /(^|\.)(localhost|local|internal|lan|home|corp|test|invalid)$/i.test(host)) {
    throw new SkillSourceError("Only public addresses can be used.");
  }
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw new SkillSourceError("Only public addresses can be used.");
  } else {
    let addresses;
    try {
      addresses = await resolve(host);
    } catch {
      throw new SkillSourceError("Couldn't find that website.");
    }
    if (!addresses.length || !addresses.every((entry) => isPublicAddress(entry.address))) throw new SkillSourceError("Only public addresses can be used.");
  }
  const response = await readText(url.toString(), { fetchImpl, redirect: "manual" });
  if (response.status >= 300 && response.status < 400) throw new SkillSourceError("That link redirects somewhere else. Paste the final address of the file.");
  if (!response.ok) throw new SkillSourceError(`That address answered with an error (${response.status}).`);
  const type = response.headers.get("content-type") ?? "";
  if (type && !/text\/|markdown|octet-stream/i.test(type)) throw new SkillSourceError("That link isn't a text file. Link to a SKILL.md file.");
  const name = url.pathname.split("/").filter(Boolean);
  const fileName = name.at(-1) ?? "";
  const folderName = /^skill\.md$/i.test(fileName) ? name.at(-2) : fileName.replace(EXTRA_FILE, "");
  return { kind: "skill", text: await bodyText(response), files: [], folderName, sourceUrl: url.toString() };
}

/** Public GitHub repositories that look like skills for `query`. */
export async function searchGithubSkills(query, { fetchImpl = fetch, token = env.skillsGithubToken, apiUrl = env.githubApiUrl } = {}) {
  const words = String(query ?? "").replace(/[^\p{L}\p{N}\s/._-]/gu, " ").trim().slice(0, 80);
  if (words.length < 2) return [];
  const github = createGithub({ fetchImpl, token, apiUrl });
  // Public repositories only: with a person's token GitHub would also list their private ones.
  const q = encodeURIComponent(`${words} skill in:name,description,topics fork:false is:public`);
  const data = await github.api(`/search/repositories?q=${q}&sort=stars&order=desc&per_page=12`);
  return (data.items ?? []).map((repo) => ({
    repo: repo.full_name,
    description: (repo.description ?? "").slice(0, 300),
    stars: repo.stargazers_count ?? 0,
    license: repo.license?.spdx_id && repo.license.spdx_id !== "NOASSERTION" ? repo.license.spdx_id : null,
    url: repo.html_url,
    updatedAt: repo.pushed_at ?? null,
  }));
}
