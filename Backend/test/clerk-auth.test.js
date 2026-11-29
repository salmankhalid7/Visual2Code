import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import express from "express";
import { getAuth } from "@clerk/express";
import { clerkAuth } from "../src/auth/currentUser.js";
import { clerkWebhookRouter } from "../src/auth/clerkWebhooks.js";
import { userFieldsFromClerk } from "../src/auth/clerkSync.js";
import { workspaceFilter } from "../src/projects/projectService.js";
import { clerkConfigProblems, readEnv } from "../src/env.js";
import { createTestClerk } from "./helpers/clerkTokens.js";

const clerk = createTestClerk();
const webhookSecret = `whsec_${randomBytes(24).toString("base64")}`;
let server;
let baseUrl;

before(async () => {
  const app = express();
  app.use(clerkAuth(clerk.middlewareOptions));
  app.get("/whoami", (req, res) => {
    const auth = getAuth(req);
    // Clerk leaves the org fields undefined (not null) when no team is active.
    res.json({ authenticated: auth.isAuthenticated, userId: auth.userId, orgId: auth.orgId ?? null, orgRole: auth.orgRole ?? null });
  });
  app.use("/webhooks", clerkWebhookRouter({ signingSecret: webhookSecret }));
  app.use("/webhooks-off", clerkWebhookRouter({ signingSecret: null }));
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));

  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const whoami = (token) => fetch(`${baseUrl}/whoami`, token ? { headers: { Authorization: `Bearer ${token}` } } : {})
  .then((response) => response.json());

test("a valid Clerk session token signs the user in", async () => {
  assert.deepEqual(await whoami(clerk.sessionToken("user_abc")), {
    authenticated: true,
    userId: "user_abc",
    orgId: null,
    orgRole: null,
  });
});

test("the active team and role come from the token", async () => {
  const token = clerk.sessionToken("user_abc", { org: { id: "org_123", role: "admin", slug: "acme" } });
  assert.deepEqual(await whoami(token), {
    authenticated: true,
    userId: "user_abc",
    orgId: "org_123",
    orgRole: "org:admin",
  });
});

test("missing, expired, foreign and tampered tokens are signed out", async () => {
  assert.equal((await whoami()).authenticated, false);
  assert.equal((await whoami(clerk.sessionToken("user_abc", { expiresInSeconds: -120 }))).authenticated, false);
  assert.equal((await whoami(clerk.sessionToken("user_abc", { azp: "https://evil.example" }))).authenticated, false);

  const otherKey = createTestClerk();
  assert.equal((await whoami(otherKey.sessionToken("user_abc"))).authenticated, false, "signed by another key");

  const [header, , signature] = clerk.sessionToken("user_abc").split(".");
  const forged = Buffer.from(JSON.stringify({ sub: "user_admin", azp: "http://localhost:3001", exp: 9e9, iat: 0, nbf: 0, sid: "x", v: 2 })).toString("base64url");
  assert.equal((await whoami(`${header}.${forged}.${signature}`)).authenticated, false, "claims changed after signing");
});

/** Signs a webhook body the way Clerk (Svix) does. */
function signWebhook(secret, body, { id = `msg_${randomBytes(6).toString("hex")}`, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return { "svix-id": id, "svix-timestamp": String(timestamp), "svix-signature": `v1,${signature}`, "content-type": "application/json" };
}

test("webhooks need a valid Clerk signature", async () => {
  // An event type the app ignores, so this needs no database.
  const body = JSON.stringify({ type: "session.created", data: { id: "sess_1" }, object: "event" });
  const post = (path, headers, payload = body) => fetch(`${baseUrl}${path}`, { method: "POST", headers, body: payload });

  const ok = await post("/webhooks/clerk", signWebhook(webhookSecret, body));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { received: true });

  const wrongSecret = `whsec_${randomBytes(24).toString("base64")}`;
  assert.equal((await post("/webhooks/clerk", signWebhook(wrongSecret, body))).status, 400, "signed with another secret");
  assert.equal((await post("/webhooks/clerk", signWebhook(webhookSecret, body), body.replace("sess_1", "sess_2"))).status, 400, "body changed after signing");
  assert.equal((await post("/webhooks/clerk", { "content-type": "application/json" })).status, 400, "unsigned");
  const stale = signWebhook(webhookSecret, body, { timestamp: Math.floor(Date.now() / 1000) - 3600 });
  assert.equal((await post("/webhooks/clerk", stale)).status, 400, "replayed an hour later");

  assert.equal((await post("/webhooks-off/clerk", signWebhook(webhookSecret, body))).status, 503, "disabled without a secret");
});

test("reads users from both Clerk API objects and webhook payloads", () => {
  const api = {
    id: "user_1",
    primaryEmailAddressId: "idn_2",
    emailAddresses: [
      { id: "idn_1", emailAddress: "old@example.com", verification: { status: "verified" } },
      { id: "idn_2", emailAddress: "Ada@Example.com", verification: { status: "verified" } },
    ],
    firstName: "Ada",
    lastName: "Lovelace",
    imageUrl: "https://img.example/ada.png",
  };
  const webhook = {
    id: "user_1",
    primary_email_address_id: "idn_2",
    email_addresses: [{ id: "idn_2", email_address: "Ada@Example.com", verification: { status: "unverified" } }],
    first_name: "Ada",
    last_name: null,
    username: null,
    image_url: null,
  };
  assert.deepEqual(userFieldsFromClerk(api), {
    clerkId: "user_1", email: "ada@example.com", emailVerified: true, name: "Ada Lovelace", imageUrl: "https://img.example/ada.png",
  });
  assert.deepEqual(userFieldsFromClerk(webhook), {
    clerkId: "user_1", email: "ada@example.com", emailVerified: false, name: "Ada", imageUrl: null,
  });
  assert.equal(userFieldsFromClerk({ id: "user_2", emailAddresses: [] }).email, null);
});

test("each workspace sees only its own projects", () => {
  const user = { id: 7 };
  assert.deepEqual(workspaceFilter({ user, organizationId: null }), { organizationId: null, userId: 7 });
  assert.deepEqual(workspaceFilter({ user, organizationId: "team-uuid" }), { organizationId: "team-uuid" });
});

test("the API refuses to start without Clerk keys", () => {
  const problems = clerkConfigProblems(readEnv({ NODE_ENV: "production", REDIS_URL: "redis://localhost:6379" }).values);
  assert.equal(problems.length, 3);
  assert.match(problems.join("\n"), /CLERK_SECRET_KEY.*\n.*CLERK_PUBLISHABLE_KEY.*\n.*CLERK_AUTHORIZED_PARTIES/);

  const good = readEnv({
    CLERK_SECRET_KEY: "sk_test_x",
    CLERK_PUBLISHABLE_KEY: "pk_test_x",
    CLERK_AUTHORIZED_PARTIES: "https://app.example.com, http://localhost:3001",
  }).values;
  assert.deepEqual(good.clerkAuthorizedParties, ["https://app.example.com", "http://localhost:3001"]);
  assert.deepEqual(clerkConfigProblems(good), []);
  assert.equal(clerkConfigProblems({ ...good, clerkAuthorizedParties: ["https://app.example.com/path"] }).length, 1);
});

test("who may delete a project", async () => {
  const { canDeleteProject } = await import("../src/projects/projectService.js");
  const me = { id: 1 };
  const personal = { organizationId: null, userId: 1 };
  const teamMine = { organizationId: "t", userId: 1 };
  const teamOther = { organizationId: "t", userId: 2 };
  assert.equal(canDeleteProject({ user: me, role: null }, personal), true);
  assert.equal(canDeleteProject({ user: { id: 2 }, role: null }, personal), false);
  assert.equal(canDeleteProject({ user: me, role: "org:member" }, teamMine), true, "creator");
  assert.equal(canDeleteProject({ user: me, role: "org:member" }, teamOther), false, "other member's project");
  assert.equal(canDeleteProject({ user: me, role: "org:admin" }, teamOther), true, "admin");
  assert.equal(canDeleteProject({ user: me, role: "org:member" }, { organizationId: "t", userId: null }), false, "creator deleted");
});

test("development accepts the frontend on any local port 3000-3010", () => {
  const dev = readEnv({ NODE_ENV: "development" }).values.clerkAuthorizedParties;
  for (const origin of ["http://localhost:3001", "http://localhost:3002", "http://127.0.0.1:3010", "http://localhost:3000"]) {
    assert.ok(dev.includes(origin), origin);
  }
  assert.ok(!dev.includes("http://localhost:3011"));
  assert.deepEqual(readEnv({ NODE_ENV: "production", REDIS_URL: "redis://x:6379" }).values.clerkAuthorizedParties, []);
  assert.deepEqual(readEnv({ CLERK_AUTHORIZED_PARTIES: "https://app.example.com" }).values.clerkAuthorizedParties, ["https://app.example.com"]);
});

test("a rejected token is logged with Clerk's reason; no token is not", async () => {
  const { requireUser } = await import("../src/auth/currentUser.js");
  const app = express();
  app.use(clerkAuth(clerk.middlewareOptions));
  app.get("/me", requireUser({ clerk: {} }), (req, res) => res.json({ ok: true }));
  app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message }));
  const local = app.listen(0);
  await new Promise((resolve) => local.once("listening", resolve));
  const url = `http://127.0.0.1:${local.address().port}/me`;

  const warnings = [];
  const original = console.warn;
  console.warn = (line) => warnings.push(String(line));
  try {
    assert.equal((await fetch(url)).status, 401);
    assert.equal(warnings.length, 0, "a signed-out request is not a problem worth logging");

    const expired = clerk.sessionToken("user_abc", { expiresInSeconds: -120 });
    assert.equal((await fetch(url, { headers: { Authorization: `Bearer ${expired}` } })).status, 401);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Rejected a Clerk session token/);
    assert.match(warnings[0], /expired/i);
    assert.ok(!warnings[0].includes(expired), "the token itself is never logged");

    await fetch(url, { headers: { Authorization: `Bearer ${expired}` } });
    assert.equal(warnings.length, 1, "repeats of the same reason are rate-limited");
  } finally {
    console.warn = original;
    await new Promise((resolve) => local.close(resolve));
  }
});
