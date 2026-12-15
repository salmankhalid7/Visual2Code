import test from "node:test";
import assert from "node:assert/strict";
import { makeSigner, sse } from "./helpers/chatgptFakes.js";
import { authorizeUrl, newAttempt, readModels, scopeSet, verifyIdToken } from "../src/ai/chatgpt/oauth.js";
import { createChatgptProvider, explainChatgptError, readResponsesStream } from "../src/ai/providers/chatgpt.js";
import { budgetProblem } from "../src/usage/usageService.js";
import { defaultChoice, describeProviders, keySource, resolveAiChoice } from "../src/ai/resolve.js";

const CONFIG = {
  clientId: "app_123", hostId: "visual2code-web", redirectUrl: "https://app.example/api/chatgpt/callback",
  authorizeUrl: "https://auth.openai.com/api/accounts/authorize", resource: "https://api.openai.com/v1",
};

test("the authorize address asks for sign-in plus plan use, with PKCE", () => {
  const attempt = newAttempt();
  assert.notEqual(attempt.verifier, attempt.challenge);
  const url = new URL(authorizeUrl(CONFIG, { ...attempt, loginHint: "sam@example.com" }));
  const q = Object.fromEntries(url.searchParams);
  assert.equal(url.origin + url.pathname, CONFIG.authorizeUrl);
  assert.equal(q.client_id, "app_123");
  assert.equal(q.response_type, "code");
  assert.equal(q.code_challenge_method, "S256");
  assert.equal(q.code_challenge, attempt.challenge);
  assert.equal(q.resource, "https://api.openai.com/v1");
  assert.equal(q.ext_agent_host_id, "visual2code-web");
  assert.deepEqual([...scopeSet(q.scope)], ["openid", "profile", "email", "offline_access", "resource.invoke", "chatgpt.tokens.use.direct"]);
  assert.equal(q.login_hint, "sam@example.com");
  assert.equal(q.prompt, undefined, "consent isn't forced every time");
});

test("ID tokens: OpenAI's signature, issuer, audience, expiry and nonce are all checked", () => {
  const { jwks, jwt } = makeSigner();
  const good = { iss: "https://auth.openai.com", aud: "app_123", sub: "user-1", nonce: "n1", exp: Math.floor(Date.now() / 1000) + 600, email: "a@b.c", email_verified: true };
  const check = (token, over = {}) => verifyIdToken(token, { jwks, issuer: "https://auth.openai.com", audience: "app_123", nonce: "n1", ...over });
  assert.equal(check(jwt(good)).sub, "user-1");
  assert.throws(() => check(jwt({ ...good, nonce: "other" })), /didn't match/);
  assert.throws(() => check(jwt({ ...good, aud: "someone-else" })), /another app/);
  assert.throws(() => check(jwt({ ...good, iss: "https://evil.example" })), /issuer/);
  assert.throws(() => check(jwt({ ...good, exp: 1 })), /expired/);
  const forged = jwt(good).split(".");
  forged[1] = Buffer.from(JSON.stringify({ ...good, sub: "attacker" })).toString("base64url");
  assert.throws(() => check(forged.join(".")), /signature/);
  assert.throws(() => check("not.a.jwt"), /malformed/);
});

test("models: only listed ones, in OpenAI's order", () => {
  assert.deepEqual(readModels({ models: [
    { slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" },
    { slug: "hidden", visibility: "hide" },
    { slug: "gpt-6.1-sol", display_name: "GPT-6.1 Sol", visibility: "list" },
  ] }), [{ slug: "gpt-6.2-sol", displayName: "GPT-6.2 Sol" }, { slug: "gpt-6.1-sol", displayName: "GPT-6.1 Sol" }]);
});

test("ChatGPT plan errors become plain messages and statuses", () => {
  assert.deepEqual(
    [explainChatgptError({ code: "subscription_sharing_usage_limit_exceeded", httpStatus: 429 }).status, explainChatgptError({ code: "subscription_sharing_usage_limit_exceeded" }).kind],
    ["limited", "permanent"],
  );
  assert.equal(explainChatgptError({ code: "subscription_sharing_user_not_eligible" }).status, "not_eligible");
  assert.equal(explainChatgptError({ code: "subscription_sharing_usage_unavailable" }).kind, "transient");
  assert.match(explainChatgptError({ code: "subscription_sharing_unsupported_capability", param: "tools" }).message, /\(tools\)/);
  assert.equal(explainChatgptError({ httpStatus: 401 }).kind, "auth");
});

test("the provider: Responses API with store:false and streaming; text, usage and the plan limit", async () => {
  const sent = [];
  const reports = [];
  let tokens = 0;
  const answers = [
    () => sse([
      { type: "response.created", response: {} },
      { type: "response.output_text.delta", delta: "Hello " },
      { type: "response.output_text.delta", delta: "world" },
      { type: "response.completed", response: { model: "gpt-6.2-sol", usage: { input_tokens: 12, output_tokens: 3 } } },
    ]),
    // A turned-down token, then success after a refresh.
    () => new Response(JSON.stringify({ error: { code: "subscription_sharing_invalid_user", message: "no" } }), { status: 401 }),
    () => sse([{ type: "response.output_text.delta", delta: "ok" }, { type: "response.completed", response: { usage: {} } }]),
    // The plan limit after the stream opened.
    () => sse([{ type: "response.output_text.delta", delta: "par" }, { type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" } } }]),
  ];
  const provider = createChatgptProvider({
    model: "gpt-6.2-sol",
    baseUrl: "https://api.openai.com/v1/",
    getToken: async ({ force } = {}) => `token-${++tokens}${force ? "-forced" : ""}`,
    report: async (status) => reports.push(status),
    fetchImpl: async (url, init) => { sent.push({ url, init }); return answers.shift()(); },
    sleep: async () => {},
  });
  const streamed = [];
  const first = await provider.generate({ system: "Be brief.", content: [{ type: "text", text: "Hi" }, { type: "image", mimeType: "image/png", base64: "AAA" }], onText: (t) => streamed.push(t) });
  assert.equal(first.text, "Hello world");
  assert.deepEqual(streamed, ["Hello ", "world"]);
  assert.deepEqual(first.usage, { inputTokens: 12, outputTokens: 3 });
  assert.equal(sent[0].url, "https://api.openai.com/v1/responses");
  const body = JSON.parse(sent[0].init.body);
  assert.equal(body.store, false);
  assert.equal(body.stream, true);
  assert.equal(body.instructions, "Be brief.");
  assert.equal(body.max_output_tokens, undefined);
  assert.deepEqual(body.input[0].content.map((p) => p.type), ["input_text", "input_image"]);
  assert.equal(sent[0].init.headers.Authorization, "Bearer token-1");

  assert.equal((await provider.generate({ system: "s", content: [{ type: "text", text: "x" }] })).text, "ok");
  assert.equal(sent[2].init.headers.Authorization, "Bearer token-3-forced", "refreshed once after a 401");

  await assert.rejects(provider.generate({ system: "s", content: [{ type: "text", text: "x" }] }), /limit for this app is reached/);
  assert.deepEqual(reports, ["active", "active", "limited"]);
});

test("a stream that ends without response.completed is a retryable failure", async () => {
  await assert.rejects(readResponsesStream(sse([{ type: "response.output_text.delta", delta: "half" }]), { model: "m" }), /cut off/);
  const cut = await readResponsesStream(sse([{ type: "response.output_text.delta", delta: "long" }, { type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } }]), { model: "m" });
  assert.equal(cut.truncated, true);
});

test("choosing an AI: the person's ChatGPT plan comes after workspace keys, is free to the workspace, and pauses at its limit", () => {
  const config = { nodeEnv: "development", aiProvider: "mock", chatgpt: { clientId: "app_123" }, aiPlatformKeys: {} };
  const plan = (status = "active") => new Map([["chatgpt", { connectionId: "c1", keyHint: "a@b.c", status, statusMessage: status === "limited" ? "Limit reached" : null, defaultModel: "gpt-6.2-sol", models: [{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol" }] }]]);
  assert.equal(keySource("chatgpt", { config, connected: plan() }), "chatgpt_plan");
  assert.equal(keySource("chatgpt", { config: { ...config, chatgpt: {} }, connected: plan() }), null, "off without a client id");
  assert.deepEqual(defaultChoice({ config, connected: plan() }), { provider: "chatgpt", model: "gpt-6.2-sol" });
  const withKey = plan();
  withKey.set("anthropic", { credentialId: "k", keyHint: "…abcd" });
  assert.equal(defaultChoice({ config, connected: withKey }).provider, "anthropic", "a workspace key still wins");
  assert.equal(defaultChoice({ config, connected: plan("limited") }).provider, "mock", "a paused plan isn't picked by default");

  const chosen = resolveAiChoice({ provider: "chatgpt" }, { config, connected: plan(), hasImages: true });
  assert.deepEqual(chosen, { provider: "chatgpt", model: "gpt-6.2-sol", keySource: "chatgpt_plan", connectionId: "c1" });
  assert.throws(() => resolveAiChoice({ provider: "chatgpt" }, { config, connected: plan("limited") }), (e) => e.status === 409 && e.details.code === "chatgpt_limited");
  assert.throws(() => resolveAiChoice({ provider: "chatgpt" }, { config, connected: new Map() }), /Connect ChatGPT/);

  const listed = describeProviders({ config, connected: plan() }).providers.find((p) => p.id === "chatgpt");
  assert.equal(listed.connectWith, "chatgpt");
  assert.equal(listed.keySource, "chatgpt_plan");
  assert.equal(listed.keyHint, "a@b.c");
  assert.equal(listed.models[0].id, "gpt-6.2-sol");
  assert.equal(describeProviders({ config: { ...config, chatgpt: {} } }).providers.some((p) => p.id === "chatgpt"), false);

  const status = { resetsAt: new Date().toISOString(), workspaceLimit: { limitMicros: 1, spentMicros: 5 }, included: { limitMicros: 0, spentMicros: 0 } };
  assert.equal(budgetProblem(status, chosen), null, "the workspace's spending limit doesn't block the person's own plan");
  assert.match(budgetProblem(status, { provider: "anthropic", keySource: "platform" }), /limit/);
});
