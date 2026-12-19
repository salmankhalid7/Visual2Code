import "./helpers/infrastructureTestEnv.js";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApp } from "../src/app.js";
import { createTestClerk } from "./helpers/clerkTokens.js";
import { prisma } from "../src/prisma.js";
import { connectRedis, closeRedis, getRedisClient } from "../src/redis/connection.js";
import { closeGenerationQueue, getGenerationQueue } from "../src/queues/generationQueue.js";
import { createGenerationWorker } from "../src/workers/generationWorker.js";
import { processGenerationJob } from "../src/jobs/generationProcessor.js";
import { recoverQueuedGenerationJobs } from "../src/jobs/generationOutbox.js";
import { env } from "../src/env.js";
import { deleteUserByClerkId } from "../src/auth/clerkSync.js";
import { readStoredFile } from "../src/storage/assetStorage.js";

const enabled = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS === "1";
const skipReason = enabled
  ? false
  : "Set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 with a migrated test PostgreSQL database and Redis.";
const createdJobIds = new Set();
let workerResources;
let server;
let baseUrl;
let resourcesClosed = false;
const testClerk = createTestClerk();
const testClerkUserId = `user_integration_${randomUUID()}`;
// Stands in for Clerk's API when the app looks up a new user's email.
const fakeClerk = {
  users: {
    getUser: async (id) => ({
      id,
      primaryEmailAddressId: "idn_1",
      emailAddresses: [{ id: "idn_1", emailAddress: `${id}@example.test`, verification: { status: "verified" } }],
      firstName: "Integration",
      lastName: "Test",
    }),
  },
  organizations: {
    getOrganization: async ({ organizationId }) => ({ id: organizationId, name: "Integration Team", slug: "integration-team" }),
  },
};

/** fetch() against the test server as the signed-in test user. */
function api(path, init = {}) {
  const token = testClerk.sessionToken(testClerkUserId);
  return fetch(`${baseUrl}${path}`, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
}

async function waitForStatus(jobId, status, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const record = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (record?.status === status) return record;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for job ${jobId} to reach ${status}`);
}

before(async () => {
  if (!enabled) return;

  await prisma.$connect();
  await prisma.$queryRaw`SELECT 1`;
  await connectRedis();
  await getGenerationQueue().waitUntilReady();

  workerResources = await createGenerationWorker(async (job) => {
    const record = await prisma.generationJob.findUnique({ where: { id: job.data.jobId } });
    if (record?.input.prompt === "integration:retry" && job.attemptsMade === 0) {
      throw new Error("expected first-attempt failure");
    }
    if (record?.input.prompt === "integration:fail") {
      throw new Error("expected terminal failure");
    }
    return processGenerationJob(job);
  });
  server = createApp({ clerkOptions: testClerk.middlewareOptions, clerk: fakeClerk }).listen(0);
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test("projects are isolated by personal and team workspace", { skip: skipReason }, async () => {
  const alice = `user_alice_${randomUUID()}`;
  const bob = `user_bob_${randomUUID()}`;
  const team = { id: `org_${randomUUID()}`, slug: "integration-team" };
  const as = (clerkUserId, org) => (path, init = {}) => fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${testClerk.sessionToken(clerkUserId, org ? { org } : {})}`,
    },
  });
  const alicePersonal = as(alice);
  const aliceAdmin = as(alice, { ...team, role: "admin" });
  const bobPersonal = as(bob);
  const bobMember = as(bob, { ...team, role: "member" });
  const create = async (call, name) => (await (await call("/projects", { method: "POST", body: JSON.stringify({ name }) })).json()).data;
  const names = async (call) => (await (await call("/projects")).json()).data.map((project) => project.name).sort();

  try {
    const mine = await create(alicePersonal, "alice personal");
    const shared = await create(aliceAdmin, "team project");
    await create(bobMember, "bob team project");

    assert.deepEqual(await names(alicePersonal), ["alice personal"]);
    assert.deepEqual(await names(bobPersonal), [], "Bob cannot see Alice's personal project");
    assert.deepEqual(await names(bobMember), ["bob team project", "team project"], "team members share projects");
    assert.equal((await bobMember(`/projects/${mine.id}`)).status, 404, "personal projects stay out of the team");
    assert.equal((await alicePersonal(`/projects/${shared.id}`)).status, 404, "team projects only open inside the team");

    assert.equal((await bobMember(`/projects/${shared.id}`, { method: "DELETE" })).status, 403, "members can't delete others' projects");
    assert.equal((await aliceAdmin(`/projects/${shared.id}`, { method: "DELETE" })).status, 204, "admins can");
    assert.deepEqual(await names(bobMember), ["bob team project"]);
  } finally {
    await prisma.organization.deleteMany({ where: { clerkId: team.id } });
    await prisma.project.deleteMany({ where: { user: { clerkId: { in: [alice, bob] } } } });
    await prisma.user.deleteMany({ where: { clerkId: { in: [alice, bob] } } });
  }
});

test("only one generation runs per project, and everyone can see it", { skip: skipReason }, async () => {
  const owner = `user_guard_${randomUUID()}`;
  const call = (path, init = {}) => fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${testClerk.sessionToken(owner)}` },
  });
  try {
    const project = (await (await call("/projects", { method: "POST", body: JSON.stringify({ name: "guard" }) })).json()).data;
    const user = await prisma.user.findUnique({ where: { clerkId: owner } });
    // A job someone else started is still queued for this project.
    const running = await prisma.generationJob.create({
      data: { id: randomUUID(), input: { prompt: "first" }, projectId: project.id, userId: user.id, status: "QUEUED" },
    });

    const second = await call(`/projects/${project.id}/generations`, { method: "POST", body: JSON.stringify({ prompt: "second" }) });
    assert.equal(second.status, 409);
    assert.match((await second.json()).error, /already running/);

    const detail = (await (await call(`/projects/${project.id}`)).json()).data;
    assert.equal(detail.activeJob.id, running.id, "the running job is visible in the project");
  } finally {
    await prisma.generationJob.deleteMany({ where: { user: { clerkId: owner } } });
    await prisma.project.deleteMany({ where: { user: { clerkId: owner } } });
    await prisma.user.deleteMany({ where: { clerkId: owner } });
  }
});

test("deleting a user removes their images, prompts and personal projects", { skip: skipReason }, async () => {
  const owner = `user_delete_${randomUUID()}`;
  const auth = { Authorization: `Bearer ${testClerk.sessionToken(owner)}` };
  const project = (await (await fetch(`${baseUrl}/projects`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "to delete" }),
  })).json()).data;
  // Smallest valid PNG (1x1).
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
  const asset = (await (await fetch(`${baseUrl}/projects/${project.id}/assets`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "image/png" },
    body: png,
  })).json()).data;
  const { storageKey } = await prisma.asset.findUnique({ where: { id: asset.id } });
  const user = await prisma.user.findUnique({ where: { clerkId: owner } });
  await prisma.generationJob.create({
    data: { id: randomUUID(), input: { prompt: "private prompt" }, projectId: project.id, userId: user.id, status: "COMPLETED" },
  });

  assert.equal(await deleteUserByClerkId(owner), true);
  assert.equal(await prisma.user.count({ where: { clerkId: owner } }), 0);
  assert.equal(await prisma.project.count({ where: { id: project.id } }), 0);
  assert.equal(await prisma.generationJob.count({ where: { userId: user.id } }), 0, "prompts are gone");
  await assert.rejects(readStoredFile(storageKey), { code: "ENOENT" }, "the image file is gone");
});

test("team roles: viewers read only, admins see the activity log", { skip: skipReason }, async () => {
  const admin = `user_admin_${randomUUID()}`;
  const viewer = `user_viewer_${randomUUID()}`;
  const team = { id: `org_${randomUUID()}`, slug: "roles-team" };
  const as = (clerkUserId, role) => (path, init = {}) => fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      Authorization: `Bearer ${testClerk.sessionToken(clerkUserId, { org: { ...team, role } })}`,
    },
  });
  const asAdmin = as(admin, "admin");
  const asViewer = as(viewer, "viewer");
  try {
    const project = (await (await asAdmin("/projects", { method: "POST", body: JSON.stringify({ name: "roles" }) })).json()).data;

    assert.equal((await asViewer(`/projects/${project.id}`)).status, 200, "viewers can open team projects");
    const detail = (await (await asViewer(`/projects/${project.id}`)).json()).data;
    assert.deepEqual(detail.permissions, ["project:read", "project:export"]);
    assert.equal((await asViewer("/projects", { method: "POST", body: JSON.stringify({ name: "nope" }) })).status, 403);
    assert.equal((await asViewer(`/projects/${project.id}/generations`, { method: "POST", body: JSON.stringify({ prompt: "x" }) })).status, 403);
    assert.equal((await asViewer(`/projects/${project.id}`, { method: "DELETE" })).status, 403);
    assert.equal((await asViewer("/audit-events")).status, 403);

    const me = (await (await asViewer("/me")).json()).data;
    assert.deepEqual(me.workspace.permissions, [], "viewers can neither create nor see activity");

    const log = (await (await asAdmin("/audit-events")).json()).data;
    assert.deepEqual(log.events.map((event) => event.action), ["project.created"]);
    assert.equal(log.events[0].projectId, project.id);
  } finally {
    await prisma.organization.deleteMany({ where: { clerkId: team.id } });
    await prisma.user.deleteMany({ where: { clerkId: { in: [admin, viewer] } } });
  }
});

test("job routes reject requests without a session", { skip: skipReason }, async () => {
  const response = await fetch(`${baseUrl}/jobs/generation/${randomUUID()}`);
  assert.equal(response.status, 401);
});

test("connects Redis and initializes the generation queue", { skip: skipReason }, async () => {
  assert.equal(await getRedisClient().ping(), "PONG");
  assert.equal(getGenerationQueue().name, env.generationQueueName);
});

test("submits a generation job and persists progress and result", { skip: skipReason }, async () => {
  const idempotencyKey = randomUUID();
  const response = await api(`/jobs/generation`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
    body: JSON.stringify({ prompt: "integration:success" }),
  });
  assert.equal(response.status, 202);
  const { data: submitted } = await response.json();
  createdJobIds.add(submitted.id);

  const duplicateResponse = await api(`/jobs/generation`, {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
    body: JSON.stringify({ prompt: "integration:success" }),
  });
  assert.equal(duplicateResponse.status, 200);
  assert.equal((await duplicateResponse.json()).data.id, submitted.id);

  const completed = await waitForStatus(submitted.id, "COMPLETED");
  assert.equal(completed.progress, 100);
  assert.ok(completed.startedAt);
  assert.ok(completed.completedAt);

  const resultResponse = await api(`/jobs/generation/${submitted.id}/result`);
  assert.equal(resultResponse.status, 200);
  const result = await resultResponse.json();
  assert.equal(result.data.result.message, "Mock generation completed");

  const statusResponse = await api(`/jobs/generation/${submitted.id}`);
  assert.equal(statusResponse.status, 200);
  assert.equal((await statusResponse.json()).data.status, "completed");

  const progressResponse = await api(`/jobs/generation/${submitted.id}/progress`);
  assert.equal(progressResponse.status, 200);
  assert.equal((await progressResponse.json()).data.progress, 100);
});

test("rejects invalid requests and returns not found for missing jobs", { skip: skipReason }, async () => {
  const invalidResponse = await api(`/jobs/generation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "", unexpected: true }),
  });
  assert.equal(invalidResponse.status, 400);

  const missingResponse = await api(`/jobs/generation/${randomUUID()}`);
  assert.equal(missingResponse.status, 404);

  const invalidIdResponse = await api(`/jobs/generation/not-a-uuid`);
  assert.equal(invalidIdResponse.status, 400);
});

test("recovers a PostgreSQL job missing from Redis", { skip: skipReason }, async () => {
  const jobId = randomUUID();
  createdJobIds.add(jobId);
  await prisma.generationJob.create({
    data: {
      id: jobId,
      input: { prompt: "integration:recovered" },
    },
  });

  await recoverQueuedGenerationJobs();
  const recovered = await waitForStatus(jobId, "COMPLETED");
  assert.equal(recovered.progress, 100);
});

test("retries a transient processor failure and persists terminal failures", { skip: skipReason }, async () => {
  for (const prompt of ["integration:retry", "integration:fail"]) {
    const response = await api(`/jobs/generation`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt }),
    });
    assert.equal(response.status, 202);
    const { data } = await response.json();
    createdJobIds.add(data.id);

    const terminalStatus = prompt.endsWith("retry") ? "COMPLETED" : "FAILED";
    const record = await waitForStatus(data.id, terminalStatus);
    if (terminalStatus === "COMPLETED") {
      assert.equal(record.progress, 100);
    } else {
      assert.match(record.error, /expected terminal failure/);
      assert.ok(record.completedAt);
    }
  }
});

test("cancels a delayed job before processing", { skip: skipReason }, async () => {
  const response = await api(`/jobs/generation`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "integration:cancel", delayMs: 60_000 }),
  });
  const { data } = await response.json();
  createdJobIds.add(data.id);

  const cancellation = await api(`/jobs/generation/${data.id}`, { method: "DELETE" });
  assert.equal(cancellation.status, 200);
  assert.equal((await cancellation.json()).data.status, "cancelled");
});

test("closes worker, queue, and Redis connections gracefully", { skip: skipReason }, async () => {
  if (createdJobIds.size > 0) {
    await prisma.generationJob.deleteMany({ where: { id: { in: [...createdJobIds] } } });
  }
  await workerResources.worker.close();
  assert.equal(workerResources.worker.closed, true);
  if (workerResources.connection.status !== "end") await workerResources.connection.quit();
  await closeGenerationQueue();
  await closeRedis();
  await prisma.$disconnect();
  resourcesClosed = true;
});

after(async () => {
  if (!enabled) return;

  if (server?.listening) {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
  if (!resourcesClosed && createdJobIds.size > 0) {
    await prisma.generationJob.deleteMany({ where: { id: { in: [...createdJobIds] } } });
  }
  if (!resourcesClosed) {
    await prisma.user.deleteMany({ where: { clerkId: testClerkUserId } });
  }
  if (!resourcesClosed) {
    await workerResources?.worker.close();
    if (workerResources?.connection.status !== "end") await workerResources?.connection.quit();
    await closeGenerationQueue();
    await closeRedis();
    await prisma.$disconnect();
  }
});
