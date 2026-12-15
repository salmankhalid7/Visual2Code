import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS !== "1" && "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1";
let prisma, projects, live, redis, env, user, other, access;

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  ({ env } = await import("../src/env.js"));
  projects = await import("../src/projects/projectService.js");
  live = await import("../src/live/presenceService.js");
  redis = (await import("../src/redis/connection.js")).getRedisClient();
  user = await prisma.user.create({ data: { clerkId: `user_livetest_${randomUUID()}`, email: `live-${randomUUID()}@example.com`, name: "Sam Lee" } });
  other = await prisma.user.create({ data: { clerkId: `user_livetest_${randomUUID()}`, email: `live-${randomUUID()}@example.com` } });
  access = { user, organizationId: null, role: null };
});
after(async () => {
  if (skip) return;
  await prisma.project.deleteMany({ where: { userId: { in: [user.id, other.id] } } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [user.id, other.id] } } }).catch(() => {});
  await (await import("../src/redis/connection.js")).closeRedis();
  await prisma.$disconnect();
});

test("presence: open tabs show up with what they're doing, the newest version and running job, and fade when closed", { skip }, async () => {
  const project = await projects.createProject(access, { name: "Live", stack: "react" });
  const key = `${env.redisKeyPrefix}:presence:${project.id}`;
  try {
    let state = await live.heartbeat(access, project.id, { sessionId: "tab_aaaaaaaa", activity: "viewing" });
    assert.deepEqual(state.people.map((p) => [p.name, p.initials, p.activity, p.you]), [["Sam Lee", "SL", "viewing", true]]);
    assert.equal(state.latestVersion, null);
    assert.equal(state.job, null);

    // A teammate's tab (written as their heartbeat would be), and a closed tab.
    const now = Date.now();
    await redis.hset(key, "999:tab_bbbbbbbb", JSON.stringify({ userId: 999, name: "Ana", initials: "AN", color: "#db2777", activity: "editing", file: "src/App.jsx", dirty: true, at: now, since: now }));
    await redis.hset(key, "998:tab_cccccccc", JSON.stringify({ userId: 998, name: "Old", activity: "viewing", at: now - 60_000, since: 0 }));
    const { createProjectVersion } = await import("../src/projects/versionStore.js");
    await createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", createdById: user.id, files: { "src/App.jsx": "export default () => null;\n" } });

    state = await live.heartbeat(access, project.id, { sessionId: "tab_aaaaaaaa", activity: "asking" });
    assert.deepEqual(state.people.map((p) => [p.name, p.activity, p.file ?? null]), [["Sam Lee", "asking", null], ["Ana", "editing", "src/App.jsx"]]);
    assert.equal(state.latestVersion.number, 1);
    assert.equal(state.latestVersion.by.you, true);
    assert.equal(await redis.hexists(key, "998:tab_cccccccc"), 0, "closed tabs are tidied away");
    assert.ok((await redis.pttl(key)) > 0, "presence expires on its own");

    await live.leave(access, project.id, { sessionId: "tab_aaaaaaaa" });
    assert.equal(await redis.hexists(key, `${user.id}:tab_aaaaaaaa`), 0);
    await assert.rejects(live.heartbeat({ user: other, organizationId: null, role: null }, project.id, { sessionId: "tab_dddddddd" }), (e) => e.status === 404);
  } finally {
    await redis.del(key);
  }
});
