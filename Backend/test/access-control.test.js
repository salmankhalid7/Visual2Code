import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { can, Permission as P, projectPermissions, workspacePermissions } from "../src/auth/permissions.js";
import { listAuditEvents } from "../src/audit/auditLog.js";
import { createRateLimiter, rateLimit } from "../src/lib/rateLimit.js";

const me = { id: 1 };
const personal = { user: me, organizationId: null, role: null };
const team = (role) => ({ user: me, organizationId: "team-1", role });
const mine = { organizationId: "team-1", userId: 1 };
const theirs = { organizationId: "team-1", userId: 2 };

test("permission matrix by role", () => {
  const actions = [P.PROJECT_READ, P.PROJECT_CREATE, P.PROJECT_EDIT, P.PROJECT_EXPORT, P.AUDIT_READ, P.AI_KEYS_MANAGE];
  const matrix = (access) => actions.filter((permission) => can(access, permission));
  assert.deepEqual(matrix(personal), actions, "you own your personal workspace");
  assert.deepEqual(matrix(team("org:admin")), actions);
  assert.deepEqual(matrix(team("org:member")), [P.PROJECT_READ, P.PROJECT_CREATE, P.PROJECT_EDIT, P.PROJECT_EXPORT]);
  assert.deepEqual(matrix(team("org:viewer")), [P.PROJECT_READ, P.PROJECT_EXPORT]);
  assert.deepEqual(matrix(team("org:some_new_role")), [P.PROJECT_READ, P.PROJECT_EXPORT], "unknown roles get read-only");
});

test("deleting: admins anything, members their own, viewers nothing", () => {
  assert.equal(can(team("org:admin"), P.PROJECT_DELETE, theirs), true);
  assert.equal(can(team("org:member"), P.PROJECT_DELETE, mine), true);
  assert.equal(can(team("org:member"), P.PROJECT_DELETE, theirs), false);
  assert.equal(can(team("org:member"), P.PROJECT_DELETE, { organizationId: "team-1", userId: null }), false, "creator deleted");
  assert.equal(can(team("org:viewer"), P.PROJECT_DELETE, mine), false);
  assert.equal(can(personal, P.PROJECT_DELETE, { organizationId: null, userId: 1 }), true);
});

test("the UI gets the same answers the API enforces", () => {
  assert.deepEqual(projectPermissions(team("org:viewer"), mine), [P.PROJECT_READ, P.PROJECT_EXPORT]);
  assert.deepEqual(projectPermissions(team("org:member"), theirs), [P.PROJECT_READ, P.PROJECT_EDIT, P.PROJECT_EXPORT]);
  assert.deepEqual(workspacePermissions(team("org:member")), [P.PROJECT_CREATE]);
  assert.deepEqual(workspacePermissions(team("org:admin")), [P.PROJECT_CREATE, P.AUDIT_READ, P.AI_KEYS_MANAGE]);
  assert.deepEqual(workspacePermissions(personal), [P.PROJECT_CREATE, P.AUDIT_READ, P.AI_KEYS_MANAGE]);
});

test("only team admins can read a team's activity", async () => {
  await assert.rejects(listAuditEvents(team("org:member")), { status: 403 });
  await assert.rejects(listAuditEvents(team("org:viewer")), { status: 403 });
});

/** In-memory stand-in for the Redis calls the limiter makes. */
function fakeRedis() {
  const counts = new Map();
  return {
    counts,
    multi() {
      const ops = [];
      const chain = {
        incr(key) { ops.push(() => { const n = (counts.get(key) ?? 0) + 1; counts.set(key, n); return [null, n]; }); return chain; },
        expire() { ops.push(() => [null, 1]); return chain; },
        async exec() { return ops.map((op) => op()); },
      };
      return chain;
    },
  };
}

test("rate limiter counts per key and window", async () => {
  let clock = 1_000_000_000;
  const redis = fakeRedis();
  const limiter = createRateLimiter(() => redis, { now: () => clock });
  const results = [];
  for (let i = 0; i < 4; i += 1) results.push(await limiter.hit("api:u1", 3, 60));
  assert.deepEqual(results.map((r) => [r.allowed, r.remaining]), [[true, 2], [true, 1], [true, 0], [false, 0]]);
  assert.equal((await limiter.hit("api:u2", 3, 60)).allowed, true, "other users have their own budget");

  clock += 60_000; // next window
  assert.equal((await limiter.hit("api:u1", 3, 60)).allowed, true, "a new window starts over");
});

test("rate limit middleware answers 429 with Retry-After, and fails open", async () => {
  const redis = fakeRedis();
  const limiter = createRateLimiter(() => redis);
  const broken = createRateLimiter(() => { throw new Error("redis down"); });
  const app = express();
  app.use((req, res, next) => { req.user = { id: 7 }; next(); });
  app.get("/limited", rateLimit(limiter, [{ name: "t", limit: 2, windowSeconds: 60, key: (req) => `u${req.user.id}`, message: "slow down" }]), (req, res) => res.json({ ok: true }));
  app.get("/broken", rateLimit(broken, [{ name: "t", limit: 1, windowSeconds: 60, key: () => "x" }]), (req, res) => res.json({ ok: true }));
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const first = await fetch(`${base}/limited`);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("ratelimit-remaining"), "1");
    assert.equal((await fetch(`${base}/limited`)).status, 200);
    const third = await fetch(`${base}/limited`);
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get("retry-after")) >= 1);
    assert.deepEqual(await third.json(), { error: "slow down" });

    assert.equal((await fetch(`${base}/broken`)).status, 200, "a Redis outage lets requests through");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
