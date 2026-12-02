// Publishing through the real service and database, with a fake Vercel.
// Opt in with RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 (it uses the database in .env).
process.env.VERCEL_API_URL = "http://127.0.0.1:48711";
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
  vercel = await startFakeVercel({ users: { [TOKEN]: { id: "u_9", username: "grace" } }, port: 48711 });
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

  await save({ ...files, "src/App.jsx": `${files["src/App.jsx"]}\n// changed\n` });
  state = await service.getProjectDeployments(access, project.id);
  assert.equal(state.outOfDate, true, "the live site is one version behind");
  assert.equal(state.live.version, v1.number);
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
