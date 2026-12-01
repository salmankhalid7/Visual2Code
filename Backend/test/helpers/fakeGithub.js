import { createHash } from "node:crypto";
import http from "node:http";
import { blobSha } from "../../src/github/githubClient.js";

/**
 * A small GitHub for tests: an HTTP server that speaks the parts of the REST
 * API src/github/githubClient.js uses, with real git semantics where they
 * matter (content-addressed blobs, trees built on a base tree, commits with
 * parents, fast-forward-only branch updates). Everything lives in memory.
 *
 *   const github = await startFakeGithub({ users: { "token-ada": { id: 1, login: "ada" } } });
 *   github.url          // pass as apiUrl / webUrl
 *   github.requests     // [{ method, path }] in the order they came in
 *   github.commitFiles(...)  // someone else pushes to a branch
 */

const sha1 = (text) => createHash("sha1").update(text).digest("hex");

class Repo {
  constructor({ id, owner, name, isPrivate, description, defaultBranch = "main", pushers }) {
    Object.assign(this, { id, owner, name, isPrivate, description: description ?? null, defaultBranch, pushers });
    this.blobs = new Map();
    this.trees = new Map(); // sha -> Map(path -> blob sha)
    this.commits = new Map(); // sha -> { tree, parents, message }
    this.branches = new Map(); // name -> commit sha
    this.commitCount = 0;
  }

  addBlob(bytes) {
    const sha = blobSha(bytes);
    this.blobs.set(sha, Buffer.from(bytes));
    return sha;
  }

  addTree(files) {
    const sorted = [...files].sort(([a], [b]) => a.localeCompare(b));
    const sha = sha1(`tree\n${JSON.stringify(sorted)}`);
    this.trees.set(sha, new Map(sorted));
    return sha;
  }

  addCommit({ tree, parents, message }) {
    this.commitCount += 1;
    const sha = sha1(`commit\n${JSON.stringify({ tree, parents, message, n: this.commitCount })}`);
    this.commits.set(sha, { tree, parents, message });
    return sha;
  }

  isAncestor(ancestor, of) {
    const seen = new Set();
    const stack = [of];
    while (stack.length) {
      const sha = stack.pop();
      if (sha === ancestor) return true;
      if (seen.has(sha) || !this.commits.has(sha)) continue;
      seen.add(sha);
      stack.push(...this.commits.get(sha).parents);
    }
    return false;
  }

  headFiles(branch) {
    const head = this.branches.get(branch);
    return head ? new Map(this.trees.get(this.commits.get(head).tree)) : new Map();
  }
}

export async function startFakeGithub({ users = {}, codes = {}, clientId = "client-id", clientSecret = "client-secret", port = 0 } = {}) {
  const repos = new Map(); // "owner/name" -> Repo
  const requests = [];
  const revoked = [];
  let nextRepoId = 100;

  const authorise = (req) => {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const user = token ? users[token] : null;
    return user ? { token, ...user } : null;
  };

  const repoJson = (repo, user) => ({
    id: repo.id,
    name: repo.name,
    full_name: `${repo.owner}/${repo.name}`,
    owner: { login: repo.owner },
    private: repo.isPrivate,
    description: repo.description,
    html_url: `https://github.example/${repo.owner}/${repo.name}`,
    default_branch: repo.defaultBranch,
    pushed_at: "2026-01-01T00:00:00Z",
    permissions: { push: repo.pushers.includes(user.login), admin: repo.owner === user.login },
  });

  const canSee = (repo, user) => repo.pushers.includes(user.login) || !repo.isPrivate;

  async function handle(req, res) {
    const url = new URL(req.url, "http://fake.github");
    const path = url.pathname;
    requests.push({ method: req.method, path });
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString("utf8");
    const body = raw ? JSON.parse(raw) : {};
    const send = (status, data, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(data === null ? "" : JSON.stringify(data));
    };

    // OAuth: GitHub's website, not its API.
    if (req.method === "POST" && path === "/login/oauth/access_token") {
      const token = body.client_id === clientId && body.client_secret === clientSecret ? codes[body.code] : null;
      return token ? send(200, { access_token: token, scope: "repo,read:org", token_type: "bearer" }) : send(200, { error: "bad_verification_code", error_description: "The code passed is incorrect or expired." });
    }
    const grant = /^\/applications\/([^/]+)\/grant$/.exec(path);
    if (req.method === "DELETE" && grant) {
      revoked.push(body.access_token);
      return send(204, null);
    }

    const user = authorise(req);
    if (!user) return send(401, { message: "Bad credentials" });
    if (req.method === "GET" && path === "/user") return send(200, { id: user.id, login: user.login, name: user.name ?? null, avatar_url: `https://avatars.example/${user.login}` }, { "x-oauth-scopes": user.scopes ?? "repo, read:org" });
    if (req.method === "GET" && path === "/user/orgs") return send(200, (user.orgs ?? []).map((login) => ({ login, avatar_url: null })));
    if (req.method === "GET" && path === "/user/repos") {
      const mine = [...repos.values()].filter((repo) => repo.pushers.includes(user.login) || repo.owner === user.login);
      const perPage = Number(url.searchParams.get("per_page") ?? 30);
      const page = Number(url.searchParams.get("page") ?? 1);
      return send(200, mine.slice((page - 1) * perPage, page * perPage).map((repo) => repoJson(repo, user)));
    }
    const create = /^\/(?:user|orgs\/([^/]+))\/repos$/.exec(path);
    if (req.method === "POST" && create) {
      const owner = create[1] ?? user.login;
      if (create[1] && !(user.orgs ?? []).includes(owner)) return send(404, { message: "Not Found" });
      if (!body.name || !/^[\w.-]+$/.test(body.name)) return send(422, { message: "Repository creation failed.", errors: [{ message: "name is invalid" }] });
      if (repos.has(`${owner}/${body.name}`)) return send(422, { message: "Repository creation failed.", errors: [{ message: "name already exists on this account" }] });
      const repo = new Repo({ id: nextRepoId++, owner, name: body.name, isPrivate: body.private, description: body.description, pushers: [user.login] });
      repos.set(`${owner}/${body.name}`, repo);
      return send(201, repoJson(repo, user));
    }

    const match = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
    if (!match) return send(404, { message: "Not Found" });
    const repo = repos.get(`${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`);
    if (!repo || !canSee(repo, user)) return send(404, { message: "Not Found" });
    const rest = match[3] ?? "";
    const writeAccess = repo.pushers.includes(user.login);

    if (req.method === "GET" && rest === "") return send(200, repoJson(repo, user));
    if (req.method === "GET" && rest === "/branches") return send(200, [...repo.branches.keys()].map((name) => ({ name })));
    const branchMatch = /^\/branches\/(.+)$/.exec(rest);
    if (req.method === "GET" && branchMatch) {
      const sha = repo.branches.get(decodeURIComponent(branchMatch[1]));
      if (!sha) return send(404, { message: "Branch not found" });
      return send(200, { name: decodeURIComponent(branchMatch[1]), commit: { sha, commit: { tree: { sha: repo.commits.get(sha).tree } } } });
    }
    const treeMatch = /^\/git\/trees\/([0-9a-f]+)$/.exec(rest);
    if (req.method === "GET" && treeMatch) {
      const files = repo.trees.get(treeMatch[1]);
      if (!files) return send(404, { message: "Not Found" });
      return send(200, { sha: treeMatch[1], truncated: false, tree: [...files].map(([filePath, sha]) => ({ path: filePath, mode: "100644", type: "blob", sha, size: repo.blobs.get(sha).length })) });
    }
    const blobMatch = /^\/git\/blobs\/([0-9a-f]+)$/.exec(rest);
    if (req.method === "GET" && blobMatch) {
      const bytes = repo.blobs.get(blobMatch[1]);
      return bytes ? send(200, { sha: blobMatch[1], encoding: "base64", content: bytes.toString("base64") }) : send(404, { message: "Not Found" });
    }

    // Everything below writes.
    if (!writeAccess) return send(403, { message: "Resource not accessible by personal access token" });
    const contents = /^\/contents\/(.+)$/.exec(rest);
    if (req.method === "PUT" && contents) {
      const filePath = decodeURIComponent(contents[1]);
      const branch = body.branch ?? repo.defaultBranch;
      const files = repo.headFiles(branch);
      const sha = repo.addBlob(Buffer.from(body.content, "base64"));
      files.set(filePath, sha);
      const parent = repo.branches.get(branch);
      const commit = repo.addCommit({ tree: repo.addTree(files), parents: parent ? [parent] : [], message: body.message });
      repo.branches.set(branch, commit);
      return send(201, { content: { sha, path: filePath }, commit: { sha: commit } });
    }
    if (req.method === "POST" && rest === "/git/blobs") {
      if (repo.branches.size === 0) return send(409, { message: "Git Repository is empty." });
      return send(201, { sha: repo.addBlob(Buffer.from(body.content, body.encoding === "base64" ? "base64" : "utf8")) });
    }
    if (req.method === "POST" && rest === "/git/trees") {
      const files = body.base_tree ? new Map(repo.trees.get(body.base_tree)) : new Map();
      for (const entry of body.tree) {
        if (entry.sha === null) files.delete(entry.path);
        else if (!repo.blobs.has(entry.sha)) return send(422, { message: `Tree contains unknown blob ${entry.sha}` });
        else files.set(entry.path, entry.sha);
      }
      return send(201, { sha: repo.addTree(files) });
    }
    if (req.method === "POST" && rest === "/git/commits") {
      if (!repo.trees.has(body.tree)) return send(422, { message: "Tree SHA does not exist" });
      const sha = repo.addCommit({ tree: body.tree, parents: body.parents, message: body.message });
      return send(201, { sha, html_url: `https://github.example/${repo.owner}/${repo.name}/commit/${sha}` });
    }
    if (req.method === "POST" && rest === "/git/refs") {
      const name = /^refs\/heads\/(.+)$/.exec(body.ref)?.[1];
      if (!name || !repo.commits.has(body.sha)) return send(422, { message: "Reference update failed" });
      if (repo.branches.has(name)) return send(422, { message: "Reference already exists" });
      repo.branches.set(name, body.sha);
      return send(201, { ref: body.ref });
    }
    const refMatch = /^\/git\/refs\/heads\/(.+)$/.exec(rest);
    if (req.method === "PATCH" && refMatch) {
      const name = decodeURIComponent(refMatch[1]);
      const current = repo.branches.get(name);
      if (!current) return send(422, { message: "Reference does not exist" });
      if (!repo.commits.has(body.sha) || !repo.isAncestor(current, body.sha)) return send(422, { message: "Update is not a fast forward" });
      repo.branches.set(name, body.sha);
      return send(200, { ref: `refs/heads/${name}` });
    }
    return send(404, { message: "Not Found" });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      res.writeHead(500);
      res.end(String(error?.stack ?? error));
    });
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  return {
    url,
    requests,
    revoked,
    repos,
    /** Creates a repository directly, optionally with a first commit of `files`. */
    createRepo({ owner, name, files, pushers = [owner], isPrivate = true, defaultBranch = "main" }) {
      const repo = new Repo({ id: nextRepoId++, owner, name, isPrivate, pushers, defaultBranch });
      repos.set(`${owner}/${name}`, repo);
      if (files) fakeCommit(repo, defaultBranch, files, "Initial commit");
      return repo;
    },
    /** Someone else pushes `files` ({ path: content | null }) to a branch. */
    commitFiles(owner, name, branch, files, message = "Change from GitHub") {
      return fakeCommit(repos.get(`${owner}/${name}`), branch, files, message);
    },
    /** The text of a file on a branch, or undefined. */
    read(owner, name, branch, filePath) {
      const repo = repos.get(`${owner}/${name}`);
      const sha = repo.headFiles(branch).get(filePath);
      return sha ? repo.blobs.get(sha).toString("utf8") : undefined;
    },
    files(owner, name, branch) {
      return [...repos.get(`${owner}/${name}`).headFiles(branch).keys()].sort();
    },
    head(owner, name, branch) {
      return repos.get(`${owner}/${name}`).branches.get(branch);
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function fakeCommit(repo, branch, files, message) {
  const tree = repo.headFiles(branch);
  for (const [filePath, content] of Object.entries(files)) {
    if (content === null) tree.delete(filePath);
    else tree.set(filePath, repo.addBlob(Buffer.from(content)));
  }
  const parent = repo.branches.get(branch);
  const sha = repo.addCommit({ tree: repo.addTree(tree), parents: parent ? [parent] : [], message });
  repo.branches.set(branch, sha);
  return sha;
}
