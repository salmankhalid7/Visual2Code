// Publishing through the real service and database, with a fake Vercel.
// Opt in with RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 (it uses the database in .env).
process.env.VERCEL_API_URL = "http://127.0.0.1:48711";
process.env.VERCEL_CLIENT_ID = "test-client";
process.env.VERCEL_CLIENT_SECRET = "test-secret";
process.env.VERCEL_INTEGRATION_SLUG = "visual2code-test";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startFakeVercel } from "./helpers/fakeVercel.js";
import { runGeneration } from "../src/generation/pipeline.js";
import { createMockProvider } from "../src/ai/providers/mock.js";
import { STACKS } from "../src/stacks/index.js";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS === "1" ? false : "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 to run";
const TOKEN = "vercel-token-grace-0123456789";
let vercel;
let prisma;
let service;
let versions;
let user;
let access;
let project;

before(async () => {
  if (skip) return;
  const { env } = await import("../src/env.js");
  vercel = await startFakeVercel({
    users: { [TOKEN]: { id: "u_9", username: "grace" } }, port: 48711,
    oauth: {
      clientId: "test-client", clientSecret: "test-secret", redirectUri: `${env.appUrl}/api/vercel/callback`, userLookup: false,
      codes: { "code-1": { user: { id: "u_9", username: "grace" }, teamId: null, installationId: "icfg_9" }, "code-2": { user: { id: "u_9", username: "grace" }, teamId: null, installationId: "icfg_9" } },
    },
  });
  ({ prisma } = await import("../src/prisma.js"));
  service = await import("../src/deploy/deployService.js");
  versions = await import("../src/projects/versionStore.js");
  user = await prisma.user.create({ data: { clerkId: `user_pub_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  access = { user, organizationId: null, role: null, request: {} };
  project = await prisma.project.create({ data: { name: "Grace's Bakery", userId: user.id, framework: "REACT", sourceType: "PROMPT", settings: { stack: { mode: "user", chosenBy: "user" } } } });
});
after(async () => {
  if (skip) return;
  await prisma.project.deleteMany({ where: { userId: user.id } });
  await prisma.user.deleteMany({ where: { id: user.id } });
  await vercel.close();
  await prisma.$disconnect();
});

const save = async (files) => versions.createProjectVersion({ projectId: project.id, source: "GENERATION", prompt: "a bakery", files });

test("a project without code can't be published", { skip }, async () => {
  await assert.rejects(service.publishProject(access, project.id), (e) => e.status === 409 && e.details?.code === "vercel_no_code");
});

test("publishing needs a connected account, and a bad token is explained", { skip }, async () => {
  const { files } = await runGeneration({ provider: createMockProvider(), stack: STACKS.react, base: null, images: [], prompt: "a bakery site" });
  await save(files);
  await assert.rejects(service.publishProject(access, project.id), (e) => e.status === 409 && e.details?.code === "vercel_not_connected");
  await assert.rejects(service.connectVercel(access, { token: "short" }), (e) => e.status === 400);
  await assert.rejects(service.connectVercel(access, { token: "not-a-real-token-0123456789" }), (e) => e.status === 400 && /didn't accept/.test(e.message));
  const connection = await service.connectVercel(access, { token: TOKEN });
  assert.equal(connection.username, "grace");
  const stored = await prisma.vercelConnection.findUnique({ where: { userId: user.id } });
  assert.ok(!stored.tokenCipher.includes(TOKEN), "the token is stored encrypted");
  assert.equal((await service.getVercelStatus(access)).connection.username, "grace");
});

test("publish, follow the build to a live address, then notice a newer version", { skip }, async () => {
  const { files } = await runGeneration({ provider: createMockProvider(), stack: STACKS.react, base: null, images: [], prompt: "a bakery site" });
  const v1 = { number: 1 };
  const started = await service.publishProject(access, project.id);
  assert.equal(started.status, "queued");
  assert.equal(started.version, 1);
  assert.ok(vercel.uploaded.size > 0);
  const sent = [...vercel.deployments.values()].at(-1).input;
  assert.equal(sent.name, service.vercelProjectName(project));
  assert.ok(sent.files.some((f) => f.file === "package.json") && sent.files.some((f) => f.file === "src/App.jsx"), "the whole export goes up");

  await assert.rejects(service.publishProject(access, project.id), (e) => e.status === 409 && e.details?.code === "vercel_busy", "one publish at a time");

  let state = await service.getProjectDeployments(access, project.id);
  assert.equal(state.building, true);
  assert.equal(state.live, null);
  state = await service.getProjectDeployments(access, project.id);
  assert.equal(state.building, false);
  assert.equal(state.live.status, "ready");
  assert.equal(state.live.url, `https://${service.vercelProjectName(project)}.vercel.app`, "the stable address, not the build's own");
  assert.equal(state.outOfDate, false);
  const name = service.vercelProjectName(project);

  // A site published before clean addresses were handled shows a single build's address (private to the team). Repaired on the next look.
  const liveRow = await prisma.deployment.findFirst({ where: { projectId: project.id, status: "ready" } });
  await prisma.deployment.update({ where: { id: liveRow.id }, data: { siteUrl: liveRow.url } });
  state = await service.getProjectDeployments(access, project.id);
  assert.equal(state.live.url, `https://${name}.vercel.app`, "the clean address again");
  assert.notEqual(state.live.url, liveRow.url);

  await save({ ...files, "src/App.jsx": `${files["src/App.jsx"]}\n// changed\n` });
  state = await service.getProjectDeployments(access, project.id);
  assert.equal(state.outOfDate, true, "the live site is one version behind");
  assert.equal(state.live.version, v1.number);
});

test("own domains: add, see the DNS record to set, prove ownership, go live under it, remove", { skip }, async () => {
  const domains = await import("../src/deploy/domainService.js");
  const name = service.vercelProjectName(project);
  assert.equal(domains.normalizeDomain(" https://WWW.Grace-Bakery.com/menu "), "www.grace-bakery.com");
  for (const bad of ["", "bakery", "-x.com", "grace.vercel.app", "a b.com"]) assert.throws(() => domains.normalizeDomain(bad), { status: 400 }, bad);

  // A subdomain: a CNAME, with the record Vercel recommends.
  const www = await domains.addDomain(access, project.id, { domain: "www.grace-bakery.com" });
  assert.equal(www.status, "dns");
  assert.deepEqual(www.records, [{ type: "CNAME", name: "www", value: "d1e2f3.vercel-dns-017.com" }]);
  await assert.rejects(domains.addDomain(access, project.id, { domain: "www.grace-bakery.com" }), { status: 409 });

  // The top of a domain that someone else uses on Vercel: an A record, and a TXT record to prove it's theirs.
  vercel.domainControls.taken.add("grace-bakery.com");
  const apex = await domains.addDomain(access, project.id, { domain: "grace-bakery.com" });
  assert.equal(apex.status, "verify");
  assert.deepEqual(apex.records, [
    { type: "A", name: "@", value: "76.76.21.21" },
    { type: "TXT", name: "_vercel", value: "vc-domain-verify=grace-bakery.com,abc123", purpose: "verify" },
  ]);
  assert.equal((await domains.checkDomain(access, project.id, "grace-bakery.com")).status, "verify", "no proof yet");

  // DNS set for www: it's live, and the site is shown under it.
  vercel.domainControls.configured.add("www.grace-bakery.com");
  assert.equal((await domains.checkDomain(access, project.id, "www.grace-bakery.com")).status, "ready");
  let state = await service.getProjectDeployments(access, project.id);
  assert.equal(state.live.url, "https://www.grace-bakery.com");

  vercel.domainControls.provable.add("grace-bakery.com");
  const proven = await domains.checkDomain(access, project.id, "grace-bakery.com");
  assert.equal(proven.status, "dns", "proven, DNS still to set");
  assert.equal(proven.records.length, 1);
  const listed = await domains.listDomains(access, project.id);
  assert.deepEqual(listed.domains.map((d) => [d.name, d.status]), [["www.grace-bakery.com", "ready"], ["grace-bakery.com", "dns"]]);
  assert.equal(listed.liveUrl, "https://www.grace-bakery.com");

  // Removing it shows the Vercel address again.
  await domains.removeDomain(access, project.id, "www.grace-bakery.com");
  state = await service.getProjectDeployments(access, project.id);
  assert.equal(state.live.url, `https://${name}.vercel.app`);
  await domains.removeDomain(access, project.id, "grace-bakery.com");
  assert.deepEqual((await domains.listDomains(access, project.id)).domains, []);

  // Someone who can only look can't change domains.
  const viewer = await prisma.user.create({ data: { clerkId: `user_pub_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  try {
    await assert.rejects(domains.addDomain({ user: viewer, organizationId: null, role: null, request: {} }, project.id, { domain: "x.grace-bakery.com" }), { status: 404 });
  } finally {
    await prisma.user.delete({ where: { id: viewer.id } });
  }
});

test("a failed build says why, and the log is available", { skip }, async () => {
  const { files } = await runGeneration({ provider: createMockProvider(), stack: STACKS.react, base: null, images: [], prompt: "a bakery site" });
  await save({ ...files, "src/Broken.jsx": "// FAIL_BUILD\n" });
  const started = await service.publishProject(access, project.id);
  await service.getProjectDeployments(access, project.id);
  const state = await service.getProjectDeployments(access, project.id);
  assert.equal(state.latest.status, "error");
  assert.match(state.latest.error, /Could not resolve/);
  assert.equal(state.live.status, "ready", "the earlier live site stays live");
  const log = await service.getDeploymentLog(access, project.id, started.id);
  assert.ok(log.lines.some((line) => line.includes("Could not resolve")));
  assert.ok(!log.lines.some((line) => line.includes("\u001b")), "no colour codes");
});

test("a project with its own server can't be published as a website", { skip }, async () => {
  const backend = await prisma.project.create({ data: { name: "Guestbook", userId: user.id, framework: "REACT", sourceType: "PROMPT", settings: { stack: { mode: "user", chosenBy: "user" }, backend: { enabled: true, mode: "user", chosenBy: "user" } } } });
  const state = await service.getProjectDeployments(access, backend.id);
  assert.equal(state.supported, false);
  assert.match(state.unsupportedReason, /database and server/);
});

test("disconnecting forgets the token but keeps the history", { skip }, async () => {
  await service.disconnectVercel(access);
  assert.equal((await service.getVercelStatus(access)).connection, null);
  assert.ok((await service.getProjectDeployments(access, project.id)).history.length >= 2);
});

const callback = async (query, headers = {}) => {
  const { createVercelCallbackRouter } = await import("../src/deploy/deployRoutes.js");
  const { default: express } = await import("express");
  const app = express().use("/vercel/callback", createVercelCallbackRouter());
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/vercel/callback${query}`, { redirect: "manual", headers });
    return { status: response.status, location: new URL(response.headers.get("location")), cookie: response.headers.get("set-cookie") };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

test("Connect with Vercel: install, publish with a short-lived token, refresh it, and notice an uninstall", { skip }, async () => {
  assert.equal((await service.getVercelStatus(access)).oauth, true, "the button is offered");
  const { url, state } = service.startVercelOAuth(access, { returnTo: `/projects/${project.id}?then=publish` });
  assert.equal(new URL(url).pathname, "/integrations/visual2code-test/new");
  assert.equal(new URL(url).searchParams.get("state"), state);

  // Vercel brings the state back in the address or, if it doesn't, the cookie set when we started.
  const forged = await callback("?code=code-1&state=forged.value");
  assert.equal(forged.location.searchParams.get("vercel"), "invalid_state");
  const denied = await callback(`?error=access_denied&state=${encodeURIComponent(state)}`);
  assert.deepEqual([denied.location.pathname, denied.location.searchParams.get("vercel")], [`/projects/${project.id}`, "denied"]);
  assert.match(denied.cookie, /Max-Age=0/, "the cookie is cleared");
  const done = await callback("?code=code-1&configurationId=icfg_9", { Cookie: `v2c_vercel_state=${state}` });
  assert.equal(done.status, 302);
  assert.equal(done.location.searchParams.get("vercel"), "connected");
  assert.equal(done.location.searchParams.get("then"), "publish");

  const status = (await service.getVercelStatus(access)).connection;
  assert.deepEqual([status.method, status.username], ["oauth", "Vercel account"], "no name when the token can't ask for it");
  const stored = await prisma.vercelConnection.findUnique({ where: { userId: user.id } });
  assert.deepEqual([stored.authKind, stored.installationId], ["oauth", "icfg_9"]);
  assert.ok(!stored.tokenCipher.includes("oauth-"), "stored encrypted");

  const before = vercel.exchanges.length;
  await service.publishProject(access, project.id).catch((e) => assert.equal(e.details?.code, "vercel_busy"));
  assert.equal(vercel.exchanges.length, before, "the token from the install is used while it lasts");

  // An hour later: the saved token has run out, so a new one is requested.
  await prisma.deployment.updateMany({ where: { projectId: project.id }, data: { status: "ready", finishedAt: new Date() } });
  await prisma.vercelConnection.update({ where: { userId: user.id }, data: { accessExpiresAt: new Date(Date.now() - 1000) } });
  const published = await service.publishProject(access, project.id);
  assert.equal(published.status, "queued");
  assert.equal(vercel.exchanges.at(-1).grant, "client_credentials");

  // The token is refused early (revoked on Vercel's side): one new token, and it goes through.
  await prisma.deployment.updateMany({ where: { projectId: project.id }, data: { status: "ready", finishedAt: new Date() } });
  vercel.expire(vercel.issued.at(-1));
  await service.publishProject(access, project.id);
  assert.equal(vercel.exchanges.at(-1).grant, "client_credentials");

  // Uninstalled in Vercel: the saved token is taken back (a 403) and no new one can be had, so ask to connect again.
  await prisma.deployment.updateMany({ where: { projectId: project.id }, data: { status: "ready", finishedAt: new Date() } });
  vercel.revoke(vercel.issued.at(-1));
  Object.values(vercel.oauthConfig.codes).forEach((grant) => { grant.uninstalled = true; });
  await assert.rejects(service.publishProject(access, project.id), (e) => e.status === 409 && e.details?.code === "vercel_reconnect");
  assert.equal((await service.getVercelStatus(access)).connection.needsReconnect, true);
});
