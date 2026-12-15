// Visitor stats through the real HTTP route, service and database.
// Opt in with RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 (it uses the database in .env).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS === "1" ? false : "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 to run";
let prisma;
let projects;
let stats;
let user;
let other;
let access;
let server;
let baseUrl;

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  projects = await import("../src/projects/projectService.js");
  stats = await import("../src/stats/statsService.js");
  user = await prisma.user.create({ data: { clerkId: `user_stats_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  other = await prisma.user.create({ data: { clerkId: `user_stats_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  access = { user, organizationId: null, role: null, request: {} };
  const { createApp } = await import("../src/app.js");
  const { createTestClerk } = await import("./helpers/clerkTokens.js");
  const clerk = await createTestClerk();
  const app = createApp({ clerkOptions: clerk.middlewareOptions, rateLimiter: { check: async () => ({ allowed: true }) } });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (skip) return;
  server?.closeAllConnections();
  server?.close();
  await prisma.project.deleteMany({ where: { userId: { in: [user.id, other.id] } } });
  await prisma.user.deleteMany({ where: { id: { in: [user.id, other.id] } } });
  await prisma.$disconnect();
});

const send = (token, body, ua = "Mozilla/5.0 Chrome/140", headers = {}) =>
  fetch(`${baseUrl}/stats/${token}`, { method: "POST", headers: { "Content-Type": "text/plain", "User-Agent": ua, ...headers }, body: JSON.stringify(body) });

test("published sites report page views; the owner sees visitors, pages, sources and devices", { skip }, async () => {
  const project = await projects.createProject(access, { name: "Stats", stack: "react" });
  const endpoint = await stats.statsEndpoint(await prisma.project.findUnique({ where: { id: project.id } }));
  const token = endpoint.split("/stats/")[1];
  assert.equal(endpoint, await stats.statsEndpoint(await prisma.project.findUnique({ where: { id: project.id } })), "the same address every time");

  const preflight = await fetch(`${baseUrl}/stats/${token}`, { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

  // Phone visitor: home from Google, then the menu.
  assert.equal((await send(token, { p: "/", r: "https://www.google.com/", h: "bloom.example", w: 390, l: "ur-PK" }, "Phone/1", { "CF-IPCountry": "PK" })).status, 204);
  await send(token, { p: "/menu", r: "https://bloom.example/", h: "bloom.example", w: 390, l: "ur-PK" }, "Phone/1", { "CF-IPCountry": "PK" });
  // Desktop visitor, typed the address.
  await send(token, { p: "/", r: "", h: "bloom.example", w: 1440, l: "en-GB" }, "Desktop/1");
  // Ignored: a bot, junk, an unknown site.
  await send(token, { p: "/", w: 1440 }, "Googlebot/2.1");
  await fetch(`${baseUrl}/stats/${token}`, { method: "POST", headers: { "User-Agent": "Mozilla/5.0" }, body: "not json" });
  assert.equal((await send("unknownunknownunknown", { p: "/" })).status, 204, "answers the same, stores nothing");

  const result = await stats.getStats(access, project.id, { days: 7 });
  assert.equal(result.days, 7);
  assert.equal(result.series.length, 7, "every day, even empty ones");
  assert.deepEqual(result.totals, { views: 3, visitors: 2, live: 2 });
  assert.deepEqual(result.series.at(-1), { day: new Date().toISOString().slice(0, 10), views: 3, visitors: 2 });
  assert.deepEqual(result.pages, [{ name: "/", views: 2, visitors: 2 }, { name: "/menu", views: 1, visitors: 1 }]);
  assert.deepEqual(result.sources.map((s) => s.name).sort(), ["Direct", "google.com"]);
  assert.deepEqual(result.devices.map((d) => d.name).sort(), ["desktop", "mobile"]);
  assert.deepEqual(result.languages.map((d) => d.name).sort(), ["en", "ur"]);
  assert.deepEqual(result.countries, [{ name: "PK", visitors: 1 }]);
  assert.equal(result.published, false);
  assert.equal(result.enabled, true);

  // Turned off: views are no longer counted.
  await stats.setStatsEnabled(access, project.id, { enabled: false });
  await send(token, { p: "/", w: 1440 }, "Desktop/2");
  assert.equal((await stats.getStats(access, project.id, { days: 1 })).totals.views, 3);
  await assert.rejects(stats.getStats({ ...access, user: other }, project.id, {}), (e) => e.status === 404);
});

test("the counter goes into every page of a published build, not into downloads", { skip }, async () => {
  const versions = await import("../src/projects/versionStore.js");
  const project = await projects.createProject(access, { name: "Stats build", stack: "react" });
  await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default function App() { return <h1>Hi</h1>; }\n", "src/index.css": "" } });
  const full = await projects.findVersionWithFiles(project.id, "latest").catch(async () => {
    const latest = await prisma.projectVersion.findFirst({ where: { projectId: project.id }, orderBy: { number: "desc" } });
    return projects.findVersionWithFiles(project.id, latest.id);
  });
  const fresh = await prisma.project.findUnique({ where: { id: project.id } });
  const script = stats.statsScript(await stats.statsEndpoint(fresh));
  const published = await projects.buildExportEntries(fresh, full, { pageScript: script });
  const download = await projects.buildExportEntries(fresh, full);
  const html = (entries) => entries.find((e) => e.path === "index.html").content;
  assert.ok(html(published).includes(`${script}</head>`));
  assert.ok(!html(download).includes("/stats/"));
});
