import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { makeSigner, sse } from "./helpers/chatgptFakes.js";

// Switch the feature on for this test process (before the app's config loads).
process.env.CHATGPT_CLIENT_ID = "app_test_123";
process.env.APP_URL ??= "http://localhost:3001";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS !== "1" && "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1";
let prisma, chatgpt, credentials, resolve, user, access;
const signer = makeSigner();

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  chatgpt = await import("../src/ai/chatgpt/chatgptService.js");
  credentials = await import("../src/ai/credentials.js");
  resolve = await import("../src/ai/resolve.js");
  user = await prisma.user.create({ data: { clerkId: `user_gpttest_${randomUUID()}`, email: `gpt-${randomUUID()}@example.com`, name: "Sam" } });
  access = { user, organizationId: null, role: null };
});
after(async () => {
  if (skip) return;
  chatgpt.setChatgptFetch(null);
  await prisma.user.deleteMany({ where: { id: user.id } }).catch(() => {});
  await (await import("../src/redis/connection.js")).closeRedis();
  await prisma.$disconnect();
});

// A pretend OpenAI: sign-in, tokens, models, the Responses API and revocation.
function fakeOpenAI(state) {
  return async (url, init = {}) => {
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const u = String(url);
    state.calls.push(u);
    if (u.endsWith("/.well-known/jwks.json")) return json(signer.jwks);
    if (u.endsWith("/.well-known/openid-configuration")) return json({ revocation_endpoint: "https://auth.openai.com/oauth/revoke" });
    if (u.endsWith("/oauth/revoke")) { state.revoked = new URLSearchParams(init.body).get("token"); return new Response("", { status: 200 }); }
    if (u.endsWith("/oauth/token")) {
      const form = new URLSearchParams(init.body);
      state.tokenForms.push(Object.fromEntries(form));
      if (form.get("grant_type") === "authorization_code") {
        return json({
          access_token: "access-1", refresh_token: "refresh-1", token_type: "Bearer", expires_in: 3600,
          scope: state.scope,
          id_token: signer.jwt({ iss: "https://auth.openai.com", aud: "app_test_123", sub: "chatgpt-user-9", nonce: state.nonce, email: "sam@example.com", email_verified: true, name: "Sam Lee", exp: Math.floor(Date.now() / 1000) + 600 }),
        });
      }
      if (state.refreshError) return json({ error: state.refreshError }, 400);
      return json({ access_token: `access-${++state.refreshes + 1}`, refresh_token: `refresh-${state.refreshes + 1}`, expires_in: 3600 });
    }
    if (u.endsWith("/v1/models")) return json({ models: [{ slug: "gpt-6.2-sol", display_name: "GPT-6.2 Sol", visibility: "list" }] });
    if (u.endsWith("/v1/responses")) {
      state.auth.push(init.headers.Authorization);
      if (state.limit) return json({ error: { code: "subscription_sharing_usage_limit_exceeded", message: "limit" } }, 429);
      return sse([{ type: "response.output_text.delta", delta: "<h1>Hi</h1>" }, { type: "response.completed", response: { model: "gpt-6.2-sol", usage: { input_tokens: 5, output_tokens: 2 } } }]);
    }
    return json({ error: "unexpected" }, 500);
  };
}

test("Connect ChatGPT end to end: sign in, saved encrypted, used for generations, refreshed, paused at the limit, disconnected", { skip }, async () => {
  const state = { calls: [], tokenForms: [], auth: [], refreshes: 0, scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct" };
  chatgpt.setChatgptFetch(fakeOpenAI(state));

  // 1. Start: an OpenAI address with our client id; the attempt is remembered.
  const started = await chatgpt.startChatgptConnect(access, { returnTo: "/projects/abc" });
  const url = new URL(started.url);
  assert.equal(url.searchParams.get("client_id"), "app_test_123");
  assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:3001/api/chatgpt/callback");
  state.nonce = url.searchParams.get("nonce");

  // A callback from another browser (no matching cookie) is refused, and the attempt is used up.
  assert.deepEqual(await chatgpt.completeChatgptConnect({ code: "c", state: started.state, cookieState: "other" }), { returnTo: "/projects/abc", result: "expired" });
  assert.equal((await chatgpt.getChatgptStatus(access)).connected, false);

  // 2. The real round trip.
  const again = await chatgpt.startChatgptConnect(access, { returnTo: "https://evil.example/x" });
  state.nonce = new URL(again.url).searchParams.get("nonce");
  const done = await chatgpt.completeChatgptConnect({ code: "the-code", state: again.state, cookieState: again.state });
  assert.deepEqual(done, { returnTo: "/settings/ai", result: "connected" }, "only addresses inside the app are returned to");
  const exchange = state.tokenForms[0];
  assert.equal(exchange.grant_type, "authorization_code");
  assert.equal(exchange.code, "the-code");
  assert.ok(exchange.code_verifier.length > 40);
  assert.equal(exchange.resource, "https://api.openai.com/v1");

  const row = await prisma.chatgptConnection.findUnique({ where: { userId: user.id } });
  assert.equal(row.subject, "chatgpt-user-9");
  assert.equal(row.email, "sam@example.com");
  assert.equal(row.planUsage, true);
  assert.ok(!row.encryptedTokens.includes("access-1") && !row.encryptedTokens.includes("refresh-1"), "tokens are encrypted");
  const status = await chatgpt.getChatgptStatus(access);
  assert.deepEqual([status.connected, status.status, status.noticeSeen, status.models.map((m) => m.id)], [true, "active", false, ["gpt-6.2-sol"]]);
  await chatgpt.acknowledgeChatgptNotice(access);
  assert.equal((await chatgpt.getChatgptStatus(access)).noticeSeen, true);

  // 3. Generations use the plan by default (no workspace keys).
  const connected = await credentials.workspaceCredentialIds(access);
  const ai = resolve.resolveAiChoice(undefined, { connected });
  assert.equal(ai.provider, "chatgpt");
  assert.equal(ai.keySource, "chatgpt_plan");
  assert.equal((await credentials.listCredentials(access)).length, 0, "not listed as an API key");
  const provider = await resolve.providerForJob({ ai });
  const answer = await provider.generate({ system: "Make a page.", content: [{ type: "text", text: "A bakery" }] });
  assert.equal(answer.text, "<h1>Hi</h1>");
  assert.equal(state.auth.at(-1), "Bearer access-1");

  // 4. An expiring token is refreshed (rotated refresh token saved).
  await prisma.chatgptConnection.update({ where: { id: row.id }, data: { accessExpiresAt: new Date(Date.now() + 10_000) } });
  await provider.generate({ system: "s", content: [{ type: "text", text: "x" }] });
  assert.equal(state.auth.at(-1), "Bearer access-2");
  assert.equal(state.tokenForms.at(-1).grant_type, "refresh_token");
  assert.equal(state.tokenForms.at(-1).refresh_token, "refresh-1");

  // 5. The plan limit: the run fails with a plain message and the plan is paused until "try again".
  state.limit = true;
  await assert.rejects(provider.generate({ system: "s", content: [{ type: "text", text: "x" }] }), /limit for this app is reached/);
  assert.equal((await chatgpt.getChatgptStatus(access)).status, "limited");
  assert.equal(resolve.resolveAiChoice(undefined, { connected: await credentials.workspaceCredentialIds(access) }).provider === "chatgpt", false);
  state.limit = false;
  assert.equal((await chatgpt.resumeChatgpt(access)).status, "active");

  // 6. OpenAI ended the grant: only signing in again helps; the tokens are dropped.
  await prisma.chatgptConnection.update({ where: { id: row.id }, data: { accessExpiresAt: new Date(Date.now() - 1000) } });
  state.refreshError = "refresh_token_invalidated";
  await assert.rejects(provider.generate({ system: "s", content: [{ type: "text", text: "x" }] }), /Sign in to ChatGPT again/);
  const ended = await chatgpt.getChatgptStatus(access);
  assert.deepEqual([ended.connected, ended.status], [false, "signin"]);
  assert.equal((await credentials.workspaceCredentialIds(access)).has("chatgpt"), false);

  // 7. Disconnect: the grant is revoked at OpenAI (when there's one) and forgotten.
  state.refreshError = null;
  const third = await chatgpt.startChatgptConnect(access, {});
  state.nonce = new URL(third.url).searchParams.get("nonce");
  assert.equal((await chatgpt.completeChatgptConnect({ code: "c2", state: third.state, cookieState: third.state })).result, "connected");
  await chatgpt.disconnectChatgpt(access);
  assert.equal(state.revoked, "refresh-1");
  assert.equal(await prisma.chatgptConnection.count({ where: { userId: user.id } }), 0);

  // Signed in without allowing plan use: connected for nothing, said plainly.
  state.scope = "openid profile email";
  const fourth = await chatgpt.startChatgptConnect(access, {});
  state.nonce = new URL(fourth.url).searchParams.get("nonce");
  assert.equal((await chatgpt.completeChatgptConnect({ code: "c3", state: fourth.state, cookieState: fourth.state })).result, "no_plan");
  assert.equal((await credentials.workspaceCredentialIds(access)).has("chatgpt"), false);
});
