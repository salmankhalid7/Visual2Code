import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { createTestClerk } from "./helpers/clerkTokens.js";
import { env } from "../src/env.js";
import { parseMasterKey } from "../src/ai/credentialCrypto.js";
import { signState } from "../src/github/oauthState.js";

// The parts of the GitHub routes that need neither the database nor GitHub:
// who may call what, and what the browser is sent back with.
const clerk = createTestClerk();
let server;
let baseUrl;

before(async () => {
  const app = createApp({ clerkOptions: clerk.middlewareOptions, rateLimiter: { check: async () => ({ allowed: true }) } });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((resolve) => server.close(resolve)));

const call = (path, init) => fetch(`${baseUrl}${path}`, { redirect: "manual", ...init });

test("everything about GitHub except the redirect back from GitHub needs a signed-in user", async () => {
  for (const [method, path] of [
    ["GET", "/github"], ["POST", "/github/connect"], ["PUT", "/github/token"], ["DELETE", "/github"],
    ["GET", "/github/owners"], ["GET", "/github/repos"], ["GET", "/github/repos/a/b/branches"], ["POST", "/github/import"],
    ["GET", "/projects/3f2b8c1e-0000-4000-8000-000000000000/github"], ["POST", "/projects/3f2b8c1e-0000-4000-8000-000000000000/github/push"],
  ]) {
    const response = await call(path, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" || method === "DELETE" ? undefined : "{}" });
    assert.equal(response.status, 401, `${method} ${path}`);
  }
});

test("GitHub's redirect always ends back in the app, with the outcome in the address", async () => {
  const location = async (query) => {
    const response = await call(`/github/callback${query}`);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return new URL(response.headers.get("location"));
  };
  const app = new URL(env.appUrl);

  const nothing = await location("");
  assert.equal(nothing.origin, app.origin);
  assert.equal(nothing.pathname, "/settings/github");
  assert.equal(nothing.searchParams.get("github"), "invalid_state", "no state at all");
  assert.equal((await location("?code=x&state=forged.value")).searchParams.get("github"), "invalid_state");

  const key = parseMasterKey(env.aiKeysEncryptionKey);
  if (!key) return; // no key configured here: the signed-state cases need one
  const state = signState({ userId: 1, returnTo: "/projects/abc" }, key);
  const denied = await location(`?error=access_denied&state=${encodeURIComponent(state)}`);
  assert.deepEqual([denied.pathname, denied.searchParams.get("github")], ["/projects/abc", "denied"], "the user said no: back to where they were");
  const missing = await location(`?state=${encodeURIComponent(state)}`);
  assert.equal(missing.searchParams.get("github"), "failed", "no code");
  // A return address on another site is never followed, even in a validly signed state.
  const evil = signState({ userId: 1, returnTo: "//evil.example/x" }, key);
  const redirected = await location(`?error=access_denied&state=${encodeURIComponent(evil)}`);
  assert.equal(redirected.origin, app.origin);
  assert.equal(redirected.pathname, "/settings/github");
});

test("everything about publishing needs a signed-in user", async () => {
  const project = "/projects/3f2b8c1e-0000-4000-8000-000000000000/deployments";
  for (const [method, path] of [
    ["GET", "/vercel"], ["POST", "/vercel/connect"], ["PUT", "/vercel/token"], ["DELETE", "/vercel"],
    ["GET", project], ["POST", project], ["GET", `${project}/3f2b8c1e-0000-4000-8000-000000000001/log`],
  ]) {
    const response = await call(path, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" || method === "DELETE" ? undefined : "{}" });
    assert.equal(response.status, 401, `${method} ${path}`);
  }
});

test("Vercel's redirect always ends back in the app, with the outcome in the address", async () => {
  const response = await call("/vercel/callback?code=x&state=forged.value");
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const location = new URL(response.headers.get("location"));
  assert.equal(location.origin, new URL(env.appUrl).origin);
  assert.equal(location.searchParams.get("vercel"), "invalid_state");
  assert.equal((await call("/vercel/callback")).status, 302, "even with nothing at all");
});

test("copying, bringing back and sharing projects need a signed-in user; opening a share link doesn't", async () => {
  const project = "/projects/3f2b8c1e-0000-4000-8000-000000000000";
  for (const [method, path] of [
    ["GET", "/projects/deleted"], ["POST", `${project}/restore`], ["POST", `${project}/duplicate`],
    ["GET", `${project}/share`], ["POST", `${project}/share`], ["DELETE", `${project}/share`],
  ]) {
    const response = await call(path, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" || method === "DELETE" ? undefined : "{}" });
    assert.equal(response.status, 401, `${method} ${path}`);
  }
  // A malformed token is turned away before anything is looked up.
  for (const path of ["/share/not-a-token", "/share/not-a-token/assets/3f2b8c1e-0000-4000-8000-000000000000/content"]) {
    const response = await call(path);
    assert.equal(response.status, 404, path);
    assert.match((await response.json()).error, /turned off/);
  }
});
