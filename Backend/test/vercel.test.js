import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { startFakeVercel } from "./helpers/fakeVercel.js";
import { VercelError, createVercelApi, createVercelOAuth, sha1, siteAddress } from "../src/deploy/vercelClient.js";
import { signState, verifyState } from "../src/github/oauthState.js";
import { stateOf, vercelProjectName } from "../src/deploy/deployService.js";

let vercel;
const TOKEN = "vercel-token-ada-0123456789";
before(async () => {
  vercel = await startFakeVercel({ users: { [TOKEN]: { id: "u_1", username: "ada" } } });
});
after(() => vercel.close());
const api = (token = TOKEN, teamId = null) => createVercelApi({ token, teamId, apiUrl: vercel.url });

test("the client reads the account and explains a refused token", async () => {
  assert.deepEqual(await api().getUser(), { id: "u_1", username: "ada", name: null });
  await assert.rejects(api("nope").getUser(), (e) => e instanceof VercelError && e.code === "unauthorized" && /Connect Vercel again/.test(e.message));
  await api(TOKEN, "team_abc12345").getUser();
  assert.equal(vercel.requests.at(-1).query.teamId, "team_abc12345", "a team's requests carry its id");
});

test("files are uploaded once each by their SHA-1, then deployed with the Vite settings", async () => {
  const entries = [
    { path: "index.html", content: "<div id=root></div>" },
    { path: "src/a.js", content: "same" },
    { path: "src/b.js", content: "same" },
    { path: "public/logo.png", content: Buffer.from([1, 2, 3, 255]) },
  ];
  const before = vercel.requests.filter((r) => r.path === "/v2/files").length;
  const files = await api().uploadFiles(entries);
  assert.equal(vercel.requests.filter((r) => r.path === "/v2/files").length - before, 3, "identical files go up once");
  assert.deepEqual(files.map((f) => f.file), entries.map((e) => e.path));
  assert.equal(files[3].sha, sha1(Buffer.from([1, 2, 3, 255])));
  assert.equal(files[3].size, 4);

  const created = await api().createDeployment({ name: "my-site-1a2b3c4d", files, projectSettings: { framework: "vite", outputDirectory: "dist" } });
  assert.match(created.id, /^dpl_/);
  assert.equal(created.status, "QUEUED");
  assert.match(created.url, /^https:\/\/my-site-1a2b3c4d-/);
  const deploy = vercel.requests.findLast((r) => r.path === "/v13/deployments");
  assert.equal(deploy.query.skipAutoDetectionConfirmation, "1");
  assert.equal(vercel.deployments.get(created.id).input.target, "production");

  assert.equal((await api().getDeployment(created.id)).status, "BUILDING");
  const ready = await api().getDeployment(created.id);
  assert.equal(ready.status, "READY");
  assert.deepEqual(ready.alias, ["my-site-1a2b3c4d.vercel.app", "my-site-1a2b3c4d-team.vercel.app"], "the clean addresses come with the ready deployment");

  const remote = await api().getProject("my-site-1a2b3c4d");
  assert.deepEqual(remote, { domains: ["my-site-1a2b3c4d.vercel.app", "my-site-1a2b3c4d-team.vercel.app"] }, "read from targets.production.alias, like Vercel");
  assert.equal(await api().getProject("unknown-project"), null, "no such project is not an error");
});

test("a deployment that references a file that was never uploaded is refused with Vercel's reason", async () => {
  await assert.rejects(
    api().createDeployment({ name: "x", files: [{ file: "a.js", sha: "0".repeat(40), size: 1 }], projectSettings: { framework: "vite" } }),
    (e) => e.code === "invalid" && /Missing files: a\.js/.test(e.message),
  );
});

test("a failed build has a log without colours or noise", async () => {
  const files = await api().uploadFiles([{ path: "package.json", content: "FAIL_BUILD" }]);
  const { id } = await api().createDeployment({ name: "broken", files, projectSettings: { framework: "vite" } });
  await api().getDeployment(id);
  assert.equal((await api().getDeployment(id)).status, "ERROR");
  const log = await api().getBuildLog(id);
  assert.deepEqual(log.map((l) => l.type), ["command", "stdout", "stderr"], "only the build's own output");
});

test("Vercel's states become ours, and project names are stable and valid", () => {
  assert.deepEqual(["QUEUED", "INITIALIZING", "BUILDING", "READY", "ERROR", "CANCELED", "BLOCKED", "SOMETHING_NEW"].map(stateOf), ["queued", "building", "building", "ready", "error", "canceled", "error", "building"]);
  const id = "1a2b3c4d-0000-4000-8000-000000000000";
  assert.equal(vercelProjectName({ id, name: "My Bakery Site!" }), "my-bakery-site-1a2b3c4d");
  assert.equal(vercelProjectName({ id, name: "日本語" }), "site-1a2b3c4d", "a name with nothing usable still gives a valid one");
  assert.match(vercelProjectName({ id, name: "x".repeat(200) }), /^[a-z0-9-]{1,100}$/);
});

test("Connect with Vercel: the install address, the code exchange and fresh short-lived tokens", async () => {
  const server = await startFakeVercel({
    users: {},
    oauth: { clientId: "cid", clientSecret: "secret", redirectUri: "http://app.test/api/vercel/callback", codes: { good: { user: { id: "u_5", username: "lin" }, teamId: "team_abc12345", installationId: "icfg_1" } }, expiresInSeconds: 3600 },
  });
  try {
    const oauth = createVercelOAuth({ clientId: "cid", clientSecret: "secret", slug: "visual2code", webUrl: "https://vercel.test", apiUrl: server.url });
    assert.equal(oauth.enabled, true);
    assert.equal(createVercelOAuth({ clientId: "cid", clientSecret: "secret", slug: "" }).enabled, false, "all three are needed");
    const install = new URL(oauth.installUrl({ state: "abc" }));
    assert.deepEqual([install.origin, install.pathname, install.searchParams.get("state")], ["https://vercel.test", "/integrations/visual2code/new", "abc"]);

    const grant = await oauth.exchangeCode({ code: "good", redirectUri: "http://app.test/api/vercel/callback" });
    assert.deepEqual([grant.installationId, grant.userId, grant.teamId], ["icfg_1", "u_5", "team_abc12345"]);
    assert.ok(grant.expiresAt.getTime() > Date.now() + 3000 * 1000, "about an hour");
    assert.equal((await createVercelApi({ token: grant.token, apiUrl: server.url }).getUser()).username, "lin", "the token works");
    await assert.rejects(oauth.exchangeCode({ code: "good", redirectUri: "http://app.test/api/vercel/callback" }), (e) => e.code === "grant_invalid", "a code works once");
    await assert.rejects(oauth.exchangeCode({ code: "good", redirectUri: "http://elsewhere" }), (e) => e.code === "grant_invalid");

    const again = await oauth.clientCredentials({ installationId: "icfg_1" });
    assert.notEqual(again.token, grant.token, "a new token for the installation");
    assert.equal(server.exchanges.at(-1).grant, "client_credentials");
    await assert.rejects(oauth.clientCredentials({ installationId: "icfg_gone" }), (e) => e.code === "grant_invalid");
    const wrong = createVercelOAuth({ clientId: "cid", clientSecret: "wrong", slug: "x", apiUrl: server.url });
    await assert.rejects(wrong.clientCredentials({ installationId: "icfg_1" }), (e) => /doesn't recognise/.test(e.message));
  } finally {
    await server.close();
  }
});

test("a login state made for GitHub is not accepted for Vercel, or the other way round", () => {
  const key = Buffer.alloc(32, 3);
  const forVercel = signState({ userId: 4, returnTo: "/projects/x" }, key, Date.now(), "vercel-oauth");
  assert.deepEqual(verifyState(forVercel, key, Date.now(), "vercel-oauth"), { userId: 4, returnTo: "/projects/x" });
  assert.equal(verifyState(forVercel, key), null);
  assert.equal(verifyState(signState({ userId: 4, returnTo: "/" }, key), key, Date.now(), "vercel-oauth"), null);
});

test("the address people get is the clean one, never a single build's", () => {
  const vercelOnly = ["my-site-team.vercel.app", "my-site.vercel.app"];
  assert.equal(siteAddress(vercelOnly, "my-site"), "https://my-site.vercel.app");
  assert.equal(siteAddress([...vercelOnly, "www.bakery.example"], "my-site"), "https://www.bakery.example", "the owner's own domain first");
  assert.equal(siteAddress(["my-site-acme.vercel.app", "my-site-acme-team.vercel.app"], "my-site"), "https://my-site-acme.vercel.app", "the shortest when the name was taken");
  assert.equal(siteAddress(["My-Site.vercel.app"], "my-site"), "https://my-site.vercel.app");
  assert.equal(siteAddress([], "my-site"), null);
  assert.equal(siteAddress(undefined, "my-site"), null);
});

test("a domain points at Vercel through its address or a Vercel CNAME", async () => {
  const { pointsAtVercel } = await import("../src/deploy/domainService.js");
  const resolver = (a, c) => ({ resolve4: async () => a, resolveCname: async () => c });
  assert.equal(await pointsAtVercel("x", resolver(["76.76.21.21"], [])), true);
  assert.equal(await pointsAtVercel("x", resolver([], ["d1e2.vercel-dns-017.com"])), true);
  assert.equal(await pointsAtVercel("x", resolver([], ["cname.vercel-dns.com."])), true);
  assert.equal(await pointsAtVercel("x", resolver(["93.184.215.14"], ["shop.example.net"])), false);
  assert.equal(await pointsAtVercel("x", { resolve4: async () => { throw new Error("ENOTFOUND"); }, resolveCname: async () => { throw new Error("ENODATA"); } }), false);
});
