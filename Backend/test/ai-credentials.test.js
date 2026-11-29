import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readEnv } from "../src/env.js";
import { createCredentialCrypto, keyHint, parseMasterKey } from "../src/ai/credentialCrypto.js";
import { verifyProviderKey } from "../src/ai/verifyKey.js";
import { defaultChoice, describeProviders, providerForJob, resolveAiChoice } from "../src/ai/resolve.js";
import { saveCredential } from "../src/ai/credentials.js";

const master = () => randomBytes(32);
const ctx = { workspace: "o:team-1", provider: "openai" };

test("keys are encrypted with a fresh IV and decrypt only in their own row", () => {
  const crypto = createCredentialCrypto({ current: master() });
  const secret = "sk-proj-THIS-IS-A-TEST-KEY-1234";
  const a = crypto.encrypt(secret, ctx);
  const b = crypto.encrypt(secret, ctx);
  assert.match(a, /^v1\.[\w-]{8}\.[\w-]+\.[\w-]+\.[\w-]+$/);
  assert.notEqual(a, b, "same key, different ciphertext");
  assert.ok(!a.includes(secret) && !a.includes(Buffer.from(secret).toString("base64")));
  assert.equal(crypto.decrypt(a, ctx), secret);

  assert.throws(() => crypto.decrypt(a, { ...ctx, workspace: "o:other-team" }), /could not be decrypted/, "copied to another workspace");
  assert.throws(() => crypto.decrypt(a, { ...ctx, provider: "gemini" }), /could not be decrypted/, "moved to another provider");
  const parts = a.split(".");
  parts[4] = parts[4].slice(0, -2) + (parts[4].endsWith("AA") ? "BB" : "AA");
  assert.throws(() => crypto.decrypt(parts.join("."), ctx), /could not be decrypted/, "tampered");
  assert.throws(() => createCredentialCrypto({ current: master() }).decrypt(a, ctx), /isn't configured/, "another master key");
});

test("master key rotation: old values still decrypt", () => {
  const oldKey = master();
  const stored = createCredentialCrypto({ current: oldKey }).encrypt("sk-old-key-0000000000", ctx);
  const rotated = createCredentialCrypto({ current: master(), previous: [oldKey] });
  assert.equal(rotated.decrypt(stored, ctx), "sk-old-key-0000000000");
  assert.notEqual(rotated.encrypt("x".repeat(20), ctx).split(".")[1], stored.split(".")[1], "new values use the new key");
});

test("master key configuration", () => {
  assert.equal(parseMasterKey(undefined), null);
  assert.throws(() => parseMasterKey(Buffer.alloc(16).toString("base64")), /32 bytes/);
  assert.equal(createCredentialCrypto({ current: null }).enabled, false);
  assert.throws(() => createCredentialCrypto({ current: null }).encrypt("k", ctx), /isn't configured/);
});

test("key hints show just enough to recognise a key", () => {
  assert.equal(keyHint("sk-proj-abcdefghijklmnop1a2b"), "sk-…1a2b");
  assert.equal(keyHint("AIzaSyD-abcdefghijklmnopXyZ9"), "…XyZ9");
  assert.equal(keyHint("sk-ant-api03-abcdefgh4321"), "sk-…4321");
});

test("key checks turn provider answers into plain advice", async () => {
  const answer = (status, body = {}) => async () => new Response(JSON.stringify(body), { status });
  await verifyProviderKey("openai", "sk-good-key-1234567890", { fetchImpl: answer(200, { data: [] }) });
  await assert.rejects(verifyProviderKey("openai", "sk-bad", { fetchImpl: answer(401) }), { status: 400, message: /OpenAI rejected this key/ });
  await assert.rejects(verifyProviderKey("deepseek", "sk-x", { fetchImpl: answer(402) }), { status: 400, message: /no credit left/ });
  await assert.rejects(verifyProviderKey("gemini", "k", { fetchImpl: answer(429) }), { status: 429 });
  await assert.rejects(verifyProviderKey("gemini", "k", { fetchImpl: answer(500) }), { status: 503 });
  await assert.rejects(verifyProviderKey("openai", "k", { fetchImpl: async () => { throw new TypeError("network"); } }), { status: 503, message: /Couldn't reach OpenAI/ });
  await assert.rejects(
    verifyProviderKey("openrouter", "sk-or-x", { fetchImpl: answer(200, { data: { limit_remaining: 0 } }) }),
    { status: 400, message: /no credit left/ },
  );
  let checked;
  await verifyProviderKey("openrouter", "sk-or-ok", { fetchImpl: async (url, init) => { checked = [url, init.headers.authorization]; return new Response("{}", { status: 200 }); } });
  assert.deepEqual(checked, ["https://openrouter.ai/api/v1/key", "Bearer sk-or-ok"]);
});

const config = readEnv({ NODE_ENV: "development", AI_PROVIDER: "mock", AI_OPENAI_API_KEY: "sk-platform-openai" }).values;
const connected = new Map([["gemini", { credentialId: "cred-gemini", keyHint: "…abcd" }], ["openai", { credentialId: "cred-openai", keyHint: "sk-…wxyz" }]]);

test("a workspace's own key wins over the platform's", () => {
  assert.deepEqual(resolveAiChoice({ provider: "openai" }, { config, connected }), {
    provider: "openai", model: "gpt-6.2-sol", keySource: "workspace", credentialId: "cred-openai",
  });
  assert.equal(resolveAiChoice({ provider: "openai" }, { config }).keySource, "platform", "without its own key");
  assert.deepEqual(defaultChoice({ config, connected }), { provider: "openai", model: "gpt-6.2-sol" }, "own keys come first");
  const listed = Object.fromEntries(describeProviders({ config, connected }).providers.map((p) => [p.id, p]));
  assert.equal(listed.gemini.keySource, "workspace");
  assert.equal(listed.gemini.keyHint, "…abcd");
  assert.equal(listed.openai.keySource, "workspace");
  assert.equal(listed.anthropic.keySource, null);
});

test("jobs on a workspace key load it; a removed key fails clearly", async () => {
  const loaded = [];
  const loadKey = async (id) => { loaded.push(id); return id === "cred-gemini" ? { provider: "gemini", apiKey: "g-own-key" } : null; };
  const client = await providerForJob({ ai: { provider: "gemini", model: "gemini-4-hydrogen", keySource: "workspace", credentialId: "cred-gemini" } }, { config, loadKey });
  assert.equal(client.name, "gemini");
  assert.deepEqual(loaded, ["cred-gemini"]);
  await assert.rejects(
    providerForJob({ ai: { provider: "openai", model: "gpt-6-luna", keySource: "workspace", credentialId: "cred-gone" } }, { config, loadKey }),
    /has been removed/,
  );
  await assert.rejects(
    providerForJob({ ai: { provider: "gemini", model: "gemini-4-hydrogen", keySource: "workspace", credentialId: "cred-openai-swapped" } }, { config, loadKey: async () => ({ provider: "openai", apiKey: "x" }) }),
    /has been removed/,
    "a credential for another provider is refused",
  );
});

test("only those who may manage keys can save one, and bad pastes are refused before any check", async () => {
  const member = { user: { id: 1 }, organizationId: "t", role: "org:member" };
  let checks = 0;
  const verify = async () => { checks += 1; };
  await assert.rejects(saveCredential(member, "openai", { apiKey: "sk-" + "a".repeat(30) }, { verify }), { status: 403 });
  const admin = { user: { id: 1 }, organizationId: "t", role: "org:admin" };
  await assert.rejects(saveCredential(admin, "nope", { apiKey: "x" }, { verify }), { status: 404 });
  await assert.rejects(saveCredential(admin, "openai", { apiKey: "short" }, { verify }), { status: 400, message: /doesn't look like a complete API key/ });
  await assert.rejects(saveCredential(admin, "openai", { apiKey: "sk-has spaces in it 123456" }, { verify }), { status: 400 });
  assert.equal(checks, 0);
});
