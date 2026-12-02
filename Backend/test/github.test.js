import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { startFakeGithub } from "./helpers/fakeGithub.js";
import { GitHubError, blobSha, createGithubApi, createGithubOAuth } from "../src/github/githubClient.js";
import { isSyncedPath, pullFromGithub, pushToGithub, readCode, readRemote, remoteChanges, syncState } from "../src/github/gitSync.js";
import { ImportProblem, assembleImport, detectProjectKind } from "../src/github/gitImport.js";
import { safeReturnPath, signState, verifyState } from "../src/github/oauthState.js";
import { STACKS } from "../src/stacks/index.js";
import { withBackend } from "../src/stacks/backend.js";
import { runGeneration } from "../src/generation/pipeline.js";
import { createMockProvider } from "../src/ai/providers/mock.js";
import { splitSourceFiles } from "../src/generation/parseFiles.js";

let github;
const TOKEN = "token-ada-0123456789abcdef";
before(async () => {
  github = await startFakeGithub({
    users: { [TOKEN]: { id: 7, login: "ada", name: "Ada", orgs: ["lovelace-labs"] }, "token-bob-0123456789abcdef": { id: 8, login: "bob" } },
    codes: { "good-code": TOKEN },
  });
});
after(() => github.close());

const api = (token = TOKEN) => createGithubApi({ token, apiUrl: github.url });
const reactRules = STACKS.react.rules;
let repoCounter = 0;
const newLink = (overrides = {}) => {
  const name = `site-${++repoCounter}`;
  github.createRepo({ owner: "ada", name, files: { "README.md": "# hello\n" } });
  return { owner: "ada", name, branch: "main", syncedCommitSha: null, manifest: {}, ...overrides };
};
const entriesOf = (files) => Object.entries(files).map(([path, content]) => ({ path, content }));
const generated = async (stack = STACKS.react) => (await runGeneration({ provider: createMockProvider(), stack, base: null, images: [], prompt: "a bakery site" })).files;

test("git object ids match git's own", () => {
  assert.equal(blobSha("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a", "the id git gives a file containing hello and a newline");
  assert.equal(blobSha(Buffer.from("hello\n")), blobSha("hello\n"));
  assert.equal(blobSha(""), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391", "the empty file");
});

test("the client reads the account, repositories and branches, and explains failures", async () => {
  const user = await api().getUser();
  assert.deepEqual([user.id, user.login, user.scopes], ["7", "ada", "repo, read:org"]);
  assert.deepEqual(await api().listOrganizations(), [{ login: "lovelace-labs", avatarUrl: null }]);

  github.createRepo({ owner: "ada", name: "listed" });
  github.createRepo({ owner: "carol", name: "read-only", pushers: ["carol"], isPrivate: false });
  const { repos } = await api().listRepositories();
  assert.ok(repos.some((repo) => repo.fullName === "ada/listed" && repo.canPush));

  await assert.rejects(api("token-nobody").getUser(), (e) => e instanceof GitHubError && e.code === "unauthorized" && /Connect GitHub again/.test(e.message));
  await assert.rejects(api().getRepository("ada", "does-not-exist"), (e) => e.code === "not_found");
  await assert.rejects(api().createRepository({ login: "ada", name: "listed" }), (e) => e.code === "invalid" && /already exists/.test(e.message), "GitHub's reason is passed on");
  await assert.rejects(api("token-bob-0123456789abcdef").createBlob("carol", "read-only", "x"), (e) => e.code === "forbidden");
  assert.equal(await api().getBranch("ada", "listed", "main"), null, "a branch that isn't there is null, not an error");
});

test("OAuth: the authorise address, the code exchange and revoking", async () => {
  const oauth = createGithubOAuth({ clientId: "client-id", clientSecret: "client-secret", webUrl: github.url, apiUrl: github.url });
  assert.equal(oauth.enabled, true);
  assert.equal(createGithubOAuth({ clientId: "x", clientSecret: "", webUrl: github.url }).enabled, false);
  const url = new URL(oauth.authorizeUrl({ state: "abc", redirectUri: "http://localhost:3001/api/github/callback" }));
  assert.equal(url.pathname, "/login/oauth/authorize");
  assert.deepEqual([url.searchParams.get("client_id"), url.searchParams.get("state"), url.searchParams.get("scope")], ["client-id", "abc", "repo read:org"]);
  assert.deepEqual(await oauth.exchangeCode({ code: "good-code", redirectUri: "x" }), { token: TOKEN, scope: "repo,read:org" });
  await assert.rejects(oauth.exchangeCode({ code: "bad", redirectUri: "x" }), (e) => e.code === "invalid" && /incorrect or expired/.test(e.message));
  await oauth.revoke(TOKEN);
  assert.deepEqual(github.revoked, [TOKEN]);
});

test("OAuth state: signed, expiring, tamper-proof, and only ever back to this app", () => {
  const key = Buffer.alloc(32, 7);
  const state = signState({ userId: 42, returnTo: "/projects/abc?x=1" }, key);
  assert.deepEqual(verifyState(state, key), { userId: 42, returnTo: "/projects/abc?x=1" });
  assert.equal(verifyState(state, Buffer.alloc(32, 8)), null, "another key");
  const [payload, signature] = state.split(".");
  const forged = Buffer.from(JSON.stringify({ u: 1, r: "/", e: Date.now() + 1e6, n: "x" })).toString("base64url");
  assert.equal(verifyState(`${forged}.${signature}`, key), null, "a changed payload");
  assert.equal(verifyState(`${payload}.${signature}x`, key), null);
  assert.equal(verifyState(state, key, Date.now() + 11 * 60 * 1000), null, "expired after ten minutes");
  assert.equal(verifyState("", key), null);
  assert.equal(verifyState(null, key), null);
  for (const bad of ["//evil.example", "https://evil.example", "/\\evil", "projects", "/a b", "/" + "x".repeat(300), undefined, 5]) {
    assert.equal(safeReturnPath(bad), "/settings/github", String(bad));
  }
  assert.equal(safeReturnPath("/projects/1"), "/projects/1");
});

test("which paths are the project's own code", () => {
  for (const path of ["src/App.jsx", "src/components/Hero.jsx", "src/index.css"]) assert.equal(isSyncedPath(reactRules, path), true, path);
  for (const path of ["package.json", "index.html", "vite.config.js", "README.md", "public/robots.txt", "src/main.jsx", "src/logo.png", "scripts/write-pages.mjs"]) assert.equal(isSyncedPath(reactRules, path), false, path);
  assert.equal(isSyncedPath(STACKS.html.rules, "about.html"), true, "an HTML site's pages are its code");
  assert.equal(isSyncedPath(withBackend(STACKS.react).rules, "server/routes.js"), true);
  assert.equal(isSyncedPath(withBackend(STACKS.react).rules, "server/db.js"), false, "the fixed server files aren't");
});

test("push: first push, nothing to push, one changed file, a removed file", async () => {
  const files = await generated();
  const link = newLink();
  const first = await pushToGithub({ api: api(), link, rules: reactRules, entries: entriesOf(files), message: "First", localChanged: true });
  assert.equal(first.pushed, true);
  assert.ok(first.changedFiles >= Object.keys(files).length - 1);
  assert.equal(github.read("ada", link.name, "main", "src/App.jsx"), files["src/App.jsx"]);
  assert.equal(github.read("ada", link.name, "main", "README.md"), "# hello\n", "someone's own README is not replaced");
  assert.equal(first.manifest["src/App.jsx"], blobSha(files["src/App.jsx"]));
  assert.equal(first.manifest["README.md"], undefined);

  const synced = { ...link, syncedCommitSha: first.headSha, manifest: first.manifest };
  const before = github.requests.length;
  const again = await pushToGithub({ api: api(), link: synced, rules: reactRules, entries: entriesOf(files), message: "Again", localChanged: false });
  assert.equal(again.pushed, false, "identical files make no commit");
  assert.equal(github.requests.slice(before).filter((r) => r.method === "POST").length, 0, "and upload nothing");

  const edited = { ...files, "src/App.jsx": `${files["src/App.jsx"]}\n// edited\n` };
  const mark = github.requests.length;
  const second = await pushToGithub({ api: api(), link: synced, rules: reactRules, entries: entriesOf(edited), message: "Edit", localChanged: true });
  assert.equal(second.pushed, true);
  assert.equal(second.changedFiles, 1);
  assert.equal(github.requests.slice(mark).filter((r) => r.path.endsWith("/git/blobs")).length, 1, "only the changed file is uploaded");
  assert.equal(github.read("ada", link.name, "main", "src/App.jsx"), edited["src/App.jsx"]);

  const { "src/components/Hero.jsx": removed, ...without } = edited;
  assert.ok(removed);
  const third = await pushToGithub({ api: api(), link: { ...synced, syncedCommitSha: second.headSha, manifest: second.manifest }, rules: reactRules, entries: entriesOf(without), message: "Remove", localChanged: true });
  assert.equal(third.pushed, true);
  assert.ok(!github.files("ada", link.name, "main").includes("src/components/Hero.jsx"), "a file the project dropped is removed from the repository");
});

test("push: binary files, and a repository's own files are left alone", async () => {
  const link = newLink();
  github.commitFiles("ada", link.name, "main", { LICENSE: "MIT", ".github/workflows/ci.yml": "name: ci" });
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 128, 3]);
  const files = await generated();
  const result = await pushToGithub({ api: api(), link, rules: reactRules, entries: [...entriesOf(files), { path: "public/assets/logo.png", content: png }], message: "x", localChanged: true });
  const stored = github.repos.get(`ada/${link.name}`);
  assert.deepEqual(stored.blobs.get(stored.headFiles("main").get("public/assets/logo.png")), png, "bytes survive");
  assert.equal(github.read("ada", link.name, "main", "LICENSE"), "MIT");
  assert.ok(github.files("ada", link.name, "main").includes(".github/workflows/ci.yml"));
  assert.equal(result.manifest["public/assets/logo.png"], blobSha(png));
});

test("push: refuses when GitHub changed the code, and says whether that's 'behind' or 'diverged'", async () => {
  const files = await generated();
  const link = newLink();
  const first = await pushToGithub({ api: api(), link, rules: reactRules, entries: entriesOf(files), message: "x", localChanged: true });
  const synced = { ...link, syncedCommitSha: first.headSha, manifest: first.manifest };

  // Someone edits a file on GitHub, and adds one.
  github.commitFiles("ada", link.name, "main", { "src/App.jsx": "// changed on GitHub\n", "src/components/New.jsx": "export default () => null;\n", "NOTES.md": "irrelevant" });
  const behind = await pushToGithub({ api: api(), link: synced, rules: reactRules, entries: entriesOf(files), message: "x", localChanged: false }).catch((e) => e);
  assert.equal(behind.status, 409);
  assert.equal(behind.details.code, "github_behind");
  assert.deepEqual(behind.details.files.map((f) => [f.path, f.kind]), [["src/App.jsx", "changed"], ["src/components/New.jsx", "added"]], "only code counts: NOTES.md is not a change");
  const diverged = await pushToGithub({ api: api(), link: synced, rules: reactRules, entries: entriesOf(files), message: "x", localChanged: true }).catch((e) => e);
  assert.equal(diverged.details.code, "github_diverged");
  assert.equal(github.read("ada", link.name, "main", "src/App.jsx"), "// changed on GitHub\n", "nothing was overwritten");

  // Choosing the project's code replaces GitHub's code files, and leaves the rest.
  const forced = await pushToGithub({ api: api(), link: synced, rules: reactRules, entries: entriesOf(files), message: "Keep mine", overwrite: true, localChanged: true });
  assert.equal(forced.pushed, true);
  assert.equal(github.read("ada", link.name, "main", "src/App.jsx"), files["src/App.jsx"]);
  assert.ok(!github.files("ada", link.name, "main").includes("src/components/New.jsx"), "GitHub's extra code file goes");
  assert.ok(github.files("ada", link.name, "main").includes("NOTES.md"), "its other files stay");

  // A change that is the same as the project's isn't a conflict.
  const link2 = newLink();
  github.commitFiles("ada", link2.name, "main", { "src/App.jsx": files["src/App.jsx"] });
  const same = await pushToGithub({ api: api(), link: link2, rules: reactRules, entries: entriesOf(files), message: "x", localChanged: true });
  assert.equal(same.pushed, true);
});

test("push: a branch that moved while pushing, and a branch that's gone", async () => {
  const files = await generated();
  const link = newLink();
  await assert.rejects(pushToGithub({ api: api(), link: { ...link, branch: "ghost" }, rules: reactRules, entries: entriesOf(files), message: "x", localChanged: true }), (e) => e.details.code === "github_branch_missing");
  // Someone else's commit lands between our reading the branch and moving it.
  const racing = api();
  const realUpdate = racing.updateBranch;
  racing.updateBranch = async (...args) => {
    github.commitFiles("ada", link.name, "main", { "OTHER.md": "x" });
    return realUpdate(...args);
  };
  const error = await pushToGithub({ api: racing, link, rules: reactRules, entries: entriesOf(files), message: "x", localChanged: true }).catch((e) => e);
  assert.equal(error.details?.code, "github_moved");
});

test("status: what changed on each side decides the state", async () => {
  const files = await generated();
  const link = newLink();
  const read = async (l, localChanged) => {
    const remote = await readRemote({ api: api(), link: l, rules: reactRules });
    return { remote, state: syncState({ link: l, changes: remote.changes, hasRemoteCode: remote.hasRemoteCode, localChanged }) };
  };
  assert.equal((await read(link, true)).state, "not_pushed", "a repository with none of the project's code");
  const pushed = await pushToGithub({ api: api(), link, rules: reactRules, entries: entriesOf(files), message: "x", localChanged: true });
  const synced = { ...link, syncedCommitSha: pushed.headSha, manifest: pushed.manifest };
  assert.equal((await read(synced, false)).state, "in_sync");
  assert.equal((await read(synced, true)).state, "ahead");
  const mark = github.requests.length;
  await read(synced, false);
  assert.equal(github.requests.slice(mark).some((r) => r.path.includes("/git/trees/")), false, "an unchanged branch isn't even listed");
  github.commitFiles("ada", link.name, "main", { "README.md": "# edited" });
  assert.equal((await read(synced, false)).state, "in_sync", "edits to files that aren't the project's code don't count");
  github.commitFiles("ada", link.name, "main", { "src/index.css": "body{}\n" });
  assert.equal((await read(synced, false)).state, "behind");
  assert.equal((await read(synced, true)).state, "diverged");
  assert.equal((await read({ ...synced, branch: "nope" }, true)).remote.head, null, "a branch that's gone");
  assert.deepEqual(remoteChanges({ rules: reactRules, manifest: { "src/a.jsx": "1", "README.md": "2" }, files: [] }), [{ path: "src/a.jsx", kind: "removed" }]);
});

test("pull: reads the code, skips what can't be used, and asks first when both sides changed", async () => {
  const files = await generated();
  const link = newLink();
  const pushed = await pushToGithub({ api: api(), link, rules: reactRules, entries: entriesOf(files), message: "x", localChanged: true });
  const synced = { ...link, syncedCommitSha: pushed.headSha, manifest: pushed.manifest };

  const none = await pullFromGithub({ api: api(), link: synced, rules: reactRules, localChanged: false });
  assert.equal(none.upToDate, true);

  github.commitFiles("ada", link.name, "main", {
    "src/App.jsx": "export default function App() { return <p>edited on GitHub</p>; }\n",
    "src/components/Extra.jsx": "export default function Extra() { return null; }\n",
    "src/logo.png": "not text \u0000 binary",
    "src/types.d.ts": "declare const x: number;",
  });
  const pulled = await pullFromGithub({ api: api(), link: synced, rules: reactRules, localChanged: false });
  assert.match(pulled.files["src/App.jsx"], /edited on GitHub/);
  assert.ok(pulled.files["src/components/Extra.jsx"] && pulled.files["src/index.css"]);
  assert.deepEqual(pulled.skipped, ["src/logo.png", "src/types.d.ts"], "paths in src/ that can't be used are reported, but not the stack's own src/main.jsx");
  assert.equal(pulled.remoteShas["src/App.jsx"], blobSha(pulled.files["src/App.jsx"]));
  assert.ok(!("package.json" in pulled.files) && !("README.md" in pulled.files), "only the project's own code");
  assert.deepEqual(pulled.changes.map((c) => c.path), ["src/App.jsx", "src/components/Extra.jsx"]);

  const clash = await pullFromGithub({ api: api(), link: synced, rules: reactRules, localChanged: true }).catch((e) => e);
  assert.equal(clash.status, 409);
  assert.equal(clash.details.code, "github_diverged");
  const forced = await pullFromGithub({ api: api(), link: synced, rules: reactRules, localChanged: true, takeGithub: true });
  assert.ok(forced.files["src/App.jsx"]);
});

test("a project round-trips: push every stack, then read its code back identical", async () => {
  for (const stack of [STACKS.react, STACKS.html, STACKS.vue, STACKS.angular, withBackend(STACKS.react)]) {
    const files = await generated(stack);
    const link = newLink();
    const pushed = await pushToGithub({ api: api(), link, rules: stack.rules, entries: entriesOf(files), message: "x", localChanged: true });
    const synced = { ...link, syncedCommitSha: pushed.headSha, manifest: pushed.manifest };
    // A pull that finds nothing new, then one after a change on GitHub.
    assert.equal((await pullFromGithub({ api: api(), link: synced, rules: stack.rules, localChanged: false })).upToDate, true, stack.id);
    const app = stack.rules.appFile;
    github.commitFiles("ada", link.name, "main", { [app]: `${files[app]}\n` });
    const pulled = await pullFromGithub({ api: api(), link: synced, rules: stack.rules, localChanged: false });
    const { source } = splitSourceFiles(files, stack.rules);
    assert.deepEqual(Object.keys(pulled.files).sort(), Object.keys(source).sort(), `${stack.id}${stack.backend ? "+server" : ""}: the same files`);
    assert.equal(pulled.files[app], `${files[app]}\n`);
    for (const [path, text] of Object.entries(source)) if (path !== app) assert.equal(pulled.files[path], text, `${stack.id}: ${path}`);
  }
});

test("import: which repositories are projects Visual2Code can open", async () => {
  const pkg = (deps = {}, dev = {}) => ({ dependencies: deps, devDependencies: dev });
  const kind = (paths, packageJson) => detectProjectKind({ paths, packageJson });
  assert.equal(kind(["index.html"], pkg({ react: "^19" })).stack.id, "react");
  assert.equal(kind([], pkg({ vue: "^3" })).stack.id, "vue");
  assert.equal(kind([], pkg({ "@angular/core": "^22" })).stack.id, "angular");
  assert.equal(kind(["index.html", "src/main.js"], pkg()).stack.id, "html");
  assert.deepEqual([kind([], pkg({ react: "1" })).backend, kind(["server/index.js", "server/routes.js", "server/schema.sql"], pkg({ react: "1", express: "5" })).backend], [false, true]);
  assert.throws(() => kind([], null), /no package.json/);
  assert.throws(() => kind([], pkg({ next: "16", react: "19" })), /Next\.js, which Visual2Code can't edit yet/);
  assert.throws(() => kind(["package.json"], pkg()), /couldn't tell which kind of project/);
  assert.throws(() => kind([], pkg({ react: "19", "chart.js": "4", lodash: "4" })), (e) => e instanceof ImportProblem && /can't add: chart\.js, lodash/.test(e.message));
  assert.throws(() => kind(["server/index.js"], pkg({ react: "19" })), /server folder that isn't the layout/);
  assert.throws(() => kind([], pkg({ react: "19", "lucide-vue-next": "1" })), /can't add: lucide-vue-next/, "each stack allows its own packages only");

  // A project exported from here comes in; one that doesn't build is refused with the reason.
  const files = await generated();
  const { source } = splitSourceFiles(files, reactRules);
  const assembled = await assembleImport({ stack: STACKS.react, code: source, skipped: [] });
  assert.equal(assembled["package.json"], STACKS.react.scaffold["package.json"], "the stack's own fixed files");
  assert.equal(assembled["src/App.jsx"], files["src/App.jsx"]);
  await assert.rejects(assembleImport({ stack: STACKS.react, code: { ...source, "src/App.jsx": 'import x from "./missing.jsx"; export default function App() { return x; }' }, skipped: ["src/logo.png"] }),
    (e) => e instanceof ImportProblem && /doesn't build/.test(e.message) && /logo\.png/.test(e.message));
  await assert.rejects(assembleImport({ stack: STACKS.react, code: { "src/index.css": "" }, skipped: [] }), /isn't complete/);

  // And through GitHub itself.
  const link = newLink();
  await pushToGithub({ api: api(), link, rules: reactRules, entries: entriesOf(files), message: "x", localChanged: true });
  const head = await api().getBranch("ada", link.name, "main");
  const tree = await api().getTree("ada", link.name, head.treeSha);
  const paths = tree.files.map((f) => f.path);
  const packageJson = JSON.parse((await api().getBlob("ada", link.name, tree.files.find((f) => f.path === "package.json").sha)).toString("utf8"));
  const detected = detectProjectKind({ paths, packageJson });
  assert.equal(detected.stack.id, "react");
  const code = await readCode({ api: api(), link, rules: detected.stack.rules, files: tree.files });
  assert.deepEqual(code.files, source);
});

test("a repository is named after the project, in a form GitHub accepts", async () => {
  const { repoNameFromProject } = await import("../src/github/githubService.js");
  const cases = [
    ["Bakery Site!", "bakery-site"],
    ["  My  Café — Menu  ", "my-cafe-menu"],
    ["Landing page v2", "landing-page-v2"],
    ["...hidden", "hidden"],
    ["trailing---", "trailing"],
    ["日本語のサイト", "my-site"],
    ["", "my-site"],
    ["x".repeat(300), "x".repeat(90)],
    ["site.git", "my-site"],
  ];
  for (const [name, expected] of cases) assert.equal(repoNameFromProject(name), expected, JSON.stringify(name));
  for (const [name] of cases) assert.match(repoNameFromProject(name), /^[A-Za-z0-9._-]{1,100}$/);
});

test("saving a version tells whoever is listening, and a listener can't break the save", async () => {
  const { notifyVersionCreated, onVersionCreated } = await import("../src/projects/versionHooks.js");
  const seen = [];
  const stop = onVersionCreated((event) => seen.push(event));
  const stopBroken = onVersionCreated(() => { throw new Error("listener bug"); });
  notifyVersionCreated({ projectId: "p", versionId: "v", source: "CHAT_EDIT" });
  assert.deepEqual(seen, [{ projectId: "p", versionId: "v", source: "CHAT_EDIT" }]);
  stop();
  stopBroken();
  notifyVersionCreated({ projectId: "p", versionId: "w", source: "MANUAL_EDIT" });
  assert.equal(seen.length, 1, "after unsubscribing nothing arrives");
});
