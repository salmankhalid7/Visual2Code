import { createHash } from "node:crypto";
import { env } from "../env.js";

/**
 * A small client for the parts of GitHub's REST API Visual2Code uses: the
 * signed-in account, repositories and branches, and Git's own objects (blobs,
 * trees, commits, refs), so code can be pushed and pulled without a git
 * binary. It talks to GitHub with a user's token and nothing else; the
 * address is configurable (GitHub Enterprise, and a fake GitHub in tests).
 */

export class GitHubError extends Error {
  constructor(status, message, { code = "error" } = {}) {
    super(message);
    this.name = "GitHubError";
    this.status = status;
    // "unauthorized" (token refused), "rate_limited", "forbidden", "not_found",
    // "conflict", "invalid", "unavailable" or "error".
    this.code = code;
  }
}

const API_VERSION = "2022-11-28";
const TIMEOUT_MS = 30_000;

const encodePath = (path) => String(path).split("/").map(encodeURIComponent).join("/");

/** The git object id of a file's content: sha1 of "blob <bytes>\0<bytes>". */
export function blobSha(content) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function classify(status, body, headers) {
  // GitHub's own words, with the first reason it gives ("name already exists on this account").
  const reason = Array.isArray(body?.errors) ? body.errors.map((e) => (typeof e === "string" ? e : e?.message)).find(Boolean) : "";
  const detail = [typeof body?.message === "string" ? body.message.replace(/\.$/, "") : "", reason].filter(Boolean).join(": ");
  if (status === 401) return new GitHubError(401, "GitHub didn't accept the saved connection. Connect GitHub again.", { code: "unauthorized" });
  if (status === 403 || status === 429) {
    const limited = headers.get("x-ratelimit-remaining") === "0" || /rate limit|abuse|secondary/i.test(detail);
    if (limited) return new GitHubError(429, "GitHub is limiting requests right now. Try again in a few minutes.", { code: "rate_limited" });
    return new GitHubError(403, detail ? `GitHub refused: ${detail}` : "GitHub refused this: the connection may not have access to that repository.", { code: "forbidden" });
  }
  if (status === 404) return new GitHubError(404, "GitHub couldn't find that (it may not exist, or the connection can't see it).", { code: "not_found" });
  if (status === 409) return new GitHubError(409, detail || "GitHub reports a conflict.", { code: "conflict" });
  if (status === 422) return new GitHubError(422, detail || "GitHub didn't accept that.", { code: "invalid" });
  if (status >= 500) return new GitHubError(502, "GitHub is having problems. Try again in a moment.", { code: "unavailable" });
  return new GitHubError(status, detail || `GitHub answered with status ${status}.`, { code: "error" });
}

/**
 * @param {{ token: string, apiUrl?: string, fetchImpl?: typeof fetch }} options
 */
export function createGithubApi({ token, apiUrl = env.githubApiUrl, fetchImpl = fetch }) {
  async function request(method, path, { body, query, accept = "application/vnd.github+json", retry = method === "GET" } = {}) {
    const url = new URL(`${apiUrl}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value));
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: {
          Accept: accept,
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": API_VERSION,
          "User-Agent": "Visual2Code",
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (retry) return request(method, path, { body, query, accept, retry: false });
      throw new GitHubError(502, "Couldn't reach GitHub. Try again in a moment.", { code: "unavailable" });
    }
    if (retry && response.status >= 502 && response.status <= 504) return request(method, path, { body, query, accept, retry: false });
    if (response.status === 204) return { data: null, headers: response.headers };
    let data = null;
    try {
      data = await response.json();
    } catch {
      // A body that isn't JSON: the status says what happened.
    }
    if (!response.ok) throw classify(response.status, data, response.headers);
    return { data, headers: response.headers };
  }

  const get = async (path, query) => (await request("GET", path, { query })).data;
  const repoPath = (owner, repo) => `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  return {
    /** The account the token belongs to, with the OAuth scopes the token has. */
    async getUser() {
      const { data, headers } = await request("GET", "/user");
      return { id: String(data.id), login: data.login, name: data.name ?? null, avatarUrl: data.avatar_url ?? null, scopes: headers.get("x-oauth-scopes") ?? "" };
    },

    /** Organisations the user belongs to. */
    async listOrganizations() {
      const orgs = await get("/user/orgs", { per_page: 100 });
      return orgs.map((org) => ({ login: org.login, avatarUrl: org.avatar_url ?? null }));
    },

    /** Repositories the user can push to, most recently updated first. */
    async listRepositories({ page = 1, perPage = 50 } = {}) {
      const repos = await get("/user/repos", { per_page: perPage, page, sort: "updated", affiliation: "owner,collaborator,organization_member" });
      return { repos: repos.map(publicRepo), hasMore: repos.length === perPage };
    },

    async getRepository(owner, repo) {
      return publicRepo(await get(repoPath(owner, repo)));
    },

    /** Creates an empty repository for the user, or for an organisation. */
    async createRepository({ owner, login, name, description, isPrivate }) {
      const body = { name, description: description || undefined, private: Boolean(isPrivate), auto_init: false };
      const path = owner && owner !== login ? `/orgs/${encodeURIComponent(owner)}/repos` : "/user/repos";
      const { data } = await request("POST", path, { body });
      return publicRepo(data);
    },

    /** Writes one file through the contents API: the only way to make the first commit of an empty repository. */
    async putFile(owner, repo, path, { content, message, branch }) {
      const { data } = await request("PUT", `${repoPath(owner, repo)}/contents/${encodePath(path)}`, {
        body: { message, content: Buffer.from(content).toString("base64"), ...(branch ? { branch } : {}) },
      });
      return { commitSha: data.commit.sha, blobSha: data.content.sha };
    },

    async listBranches(owner, repo) {
      const branches = await get(`${repoPath(owner, repo)}/branches`, { per_page: 100 });
      return branches.map((branch) => branch.name);
    },

    /** A branch's newest commit and that commit's tree, or null when the branch doesn't exist. */
    async getBranch(owner, repo, branch) {
      try {
        const data = await get(`${repoPath(owner, repo)}/branches/${encodePath(branch)}`);
        return { commitSha: data.commit.sha, treeSha: data.commit.commit.tree.sha };
      } catch (error) {
        if (error instanceof GitHubError && error.code === "not_found") return null;
        throw error;
      }
    },

    async createBranch(owner, repo, branch, fromSha) {
      await request("POST", `${repoPath(owner, repo)}/git/refs`, { body: { ref: `refs/heads/${branch}`, sha: fromSha } });
    },

    /** Every file in a tree: [{ path, mode, sha, size }]. `truncated` when GitHub cut a very large tree short. */
    async getTree(owner, repo, treeSha) {
      const data = await get(`${repoPath(owner, repo)}/git/trees/${treeSha}`, { recursive: 1 });
      return {
        files: data.tree.filter((entry) => entry.type === "blob").map((entry) => ({ path: entry.path, mode: entry.mode, sha: entry.sha, size: entry.size ?? null })),
        truncated: Boolean(data.truncated),
      };
    },

    /** A file's bytes. */
    async getBlob(owner, repo, sha) {
      const data = await get(`${repoPath(owner, repo)}/git/blobs/${sha}`);
      return Buffer.from(data.content, data.encoding === "base64" ? "base64" : "utf8");
    },

    async createBlob(owner, repo, content) {
      const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
      const { data } = await request("POST", `${repoPath(owner, repo)}/git/blobs`, { body: { content: bytes.toString("base64"), encoding: "base64" } });
      return data.sha;
    },

    /** A tree on top of `baseTree`: `entries` are { path, sha } to set, or { path, sha: null } to remove. */
    async createTree(owner, repo, { baseTree, entries }) {
      const tree = entries.map((entry) => ({ path: entry.path, mode: "100644", type: "blob", sha: entry.sha }));
      const { data } = await request("POST", `${repoPath(owner, repo)}/git/trees`, { body: { base_tree: baseTree, tree } });
      return data.sha;
    },

    async createCommit(owner, repo, { message, treeSha, parentSha }) {
      const { data } = await request("POST", `${repoPath(owner, repo)}/git/commits`, { body: { message, tree: treeSha, parents: [parentSha] } });
      return { sha: data.sha, url: data.html_url ?? null };
    },

    /** Moves a branch to a commit; GitHub refuses (422) unless it's a fast-forward. */
    async updateBranch(owner, repo, branch, commitSha) {
      await request("PATCH", `${repoPath(owner, repo)}/git/refs/heads/${encodePath(branch)}`, { body: { sha: commitSha, force: false } });
    },
  };
}

function publicRepo(repo) {
  return {
    id: String(repo.id),
    owner: repo.owner.login,
    name: repo.name,
    fullName: repo.full_name,
    description: repo.description ?? null,
    isPrivate: Boolean(repo.private),
    htmlUrl: repo.html_url,
    defaultBranch: repo.default_branch ?? "main",
    canPush: repo.permissions ? Boolean(repo.permissions.push || repo.permissions.admin || repo.permissions.maintain) : true,
    updatedAt: repo.pushed_at ?? repo.updated_at ?? null,
  };
}

/** The OAuth steps, which use GitHub's website rather than its API. */
export function createGithubOAuth({ clientId = env.githubClientId, clientSecret = env.githubClientSecret, webUrl = env.githubWebUrl, apiUrl = env.githubApiUrl, fetchImpl = fetch } = {}) {
  return {
    enabled: Boolean(clientId && clientSecret),

    authorizeUrl({ state, redirectUri, scope = "repo read:org" }) {
      const url = new URL(`${webUrl}/login/oauth/authorize`);
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, scope, state, allow_signup: "true" }).toString();
      return url.toString();
    },

    /** Swaps the one-time code from GitHub's redirect for an access token. */
    async exchangeCode({ code, redirectUri }) {
      let response;
      try {
        response = await fetchImpl(`${webUrl}/login/oauth/access_token`, {
          method: "POST",
          headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "Visual2Code" },
          body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw new GitHubError(502, "Couldn't reach GitHub. Try again in a moment.", { code: "unavailable" });
      }
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.access_token) {
        throw new GitHubError(400, data?.error_description || "GitHub didn't accept the sign-in. Try connecting again.", { code: "invalid" });
      }
      return { token: data.access_token, scope: data.scope ?? "" };
    },

    /** Takes back an OAuth token (best effort: failing to do so isn't an error). */
    async revoke(token) {
      if (!clientId || !clientSecret) return;
      try {
        await fetchImpl(`${apiUrl}/applications/${encodeURIComponent(clientId)}/grant`, {
          method: "DELETE",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
            "Content-Type": "application/json",
            "User-Agent": "Visual2Code",
          },
          body: JSON.stringify({ access_token: token }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        // The token is forgotten on our side either way.
      }
    },
  };
}
