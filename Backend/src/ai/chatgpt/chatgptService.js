import { prisma } from "../../prisma.js";
import { env } from "../../env.js";
import { badRequest, httpError, notFound } from "../../lib/httpError.js";
import { logger } from "../../lib/logger.js";
import { getRedisClient } from "../../redis/connection.js";
import { AuditAction, recordAudit } from "../../audit/auditLog.js";
import { getCredentialCrypto } from "../credentials.js";
import { authorizeUrl, IdTokenError, newAttempt, PLAN_USAGE_SCOPE, readModels, scopeSet, TERMINAL_REFRESH_ERRORS, verifyIdToken } from "./oauth.js";

/**
 * "Connect ChatGPT": a person signs in with their ChatGPT account and allows
 * this app to use their ChatGPT plan, so their AI requests run on their own
 * plan (OpenAI's Sign in with ChatGPT, plan usage). The connection belongs to
 * the person (not the workspace), and their tokens are stored encrypted.
 *
 * Off until CHATGPT_CLIENT_ID is set: OpenAI approves hosted apps first.
 */

const log = logger.child({ component: "chatgpt" });
const ATTEMPT_TTL_SECONDS = 600;
const REFRESH_MARGIN_MS = 120_000;
const MODELS_MAX_AGE_MS = 6 * 3600_000;

// Network access, swappable in tests.
let fetchImpl = (...args) => fetch(...args);
export function setChatgptFetch(impl) {
  fetchImpl = impl ?? ((...args) => fetch(...args));
}
/** The fetch every ChatGPT call goes through (the provider uses it too). */
export const chatgptFetch = (...args) => fetchImpl(...args);

export const chatgptEnabled = (config = env) => Boolean(config.chatgpt?.clientId);

function requireEnabled(config = env) {
  if (!chatgptEnabled(config)) throw httpError(503, "Connecting ChatGPT isn't switched on for this app yet.");
}

const attemptKey = (state) => `${env.redisKeyPrefix}:chatgpt:attempt:${state}`;
const lockKey = (id) => `${env.redisKeyPrefix}:chatgpt:refresh:${id}`;
const tokenContext = (userId) => ({ workspace: `chatgpt:${userId}`, provider: "chatgpt" });

function encryptTokens(userId, tokens) {
  const crypto = getCredentialCrypto();
  if (!crypto.enabled) throw httpError(503, "Saving AI connections isn't set up on this server yet (AI_KEYS_ENCRYPTION_KEY).");
  return crypto.encrypt(JSON.stringify(tokens), tokenContext(userId));
}

function decryptTokens(connection) {
  if (!connection?.encryptedTokens) return null;
  return JSON.parse(getCredentialCrypto().decrypt(connection.encryptedTokens, tokenContext(connection.userId)));
}

/** Only addresses inside the app may be returned to. */
function safeReturnTo(value) {
  const text = typeof value === "string" ? value : "";
  return /^\/(?!\/)[\w\-./?=&%#]*$/.test(text) && text.length <= 300 ? text : "/settings/ai";
}

/** Step 1: the OpenAI address to send the person to, and the state for the cookie. */
export async function startChatgptConnect(access, { returnTo } = {}, { redis = getRedisClient(), config = env } = {}) {
  requireEnabled(config);
  if (!getCredentialCrypto().enabled) throw httpError(503, "Saving AI connections isn't set up on this server yet (AI_KEYS_ENCRYPTION_KEY).");
  const attempt = newAttempt();
  await redis.set(attemptKey(attempt.state), JSON.stringify({
    userId: access.user.id,
    verifier: attempt.verifier,
    nonce: attempt.nonce,
    returnTo: safeReturnTo(returnTo),
  }), "EX", ATTEMPT_TTL_SECONDS);
  return { url: authorizeUrl(config.chatgpt, { ...attempt, loginHint: access.user.email }), state: attempt.state };
}

let jwksCache = null;
async function jwks(config) {
  if (jwksCache && jwksCache.expires > Date.now()) return jwksCache.keys;
  const response = await fetchImpl(config.chatgpt.jwksUrl, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`JWKS ${response.status}`);
  jwksCache = { keys: await response.json(), expires: Date.now() + 3600_000 };
  return jwksCache.keys;
}

async function tokenRequest(config, form) {
  const response = await fetchImpl(config.chatgpt.tokenUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  let body = {};
  try {
    body = await response.json();
  } catch {
    // not JSON; the status says enough
  }
  return { ok: response.ok, status: response.status, body };
}

/** The models the account may use (needs a valid access token). */
async function fetchModels(config, accessToken) {
  const response = await fetchImpl(`${config.chatgpt.apiBaseUrl}/models`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`models ${response.status}`);
  return readModels(await response.json());
}

/**
 * Step 2, OpenAI's redirect back: checks the attempt, exchanges the code,
 * checks the ID token and saves the connection. Always answers with where
 * to send the browser and the outcome: connected, no_plan (signed in but
 * plan use not allowed), denied, expired or failed.
 */
export async function completeChatgptConnect({ code, state, cookieState, error }, { redis = getRedisClient(), config = env } = {}) {
  const raw = state ? await redis.getdel(attemptKey(state)) : null;
  const attempt = raw ? JSON.parse(raw) : null;
  if (!attempt) return { returnTo: "/settings/ai", result: "expired" };
  const done = (result) => ({ returnTo: attempt.returnTo, result });
  // The attempt must also be the one this browser started (login CSRF).
  if (!cookieState || cookieState !== state) return done("expired");
  if (error) return done(error === "access_denied" ? "denied" : "failed");
  if (!code || !chatgptEnabled(config)) return done("failed");

  try {
    const exchanged = await tokenRequest(config, {
      grant_type: "authorization_code",
      client_id: config.chatgpt.clientId,
      code,
      code_verifier: attempt.verifier,
      redirect_uri: config.chatgpt.redirectUrl,
      resource: config.chatgpt.resource,
    });
    if (!exchanged.ok || !exchanged.body.access_token) {
      log.warn("ChatGPT code exchange failed", { status: exchanged.status, error: exchanged.body?.error });
      return done("failed");
    }
    const tokens = exchanged.body;
    const claims = verifyIdToken(tokens.id_token, { jwks: await jwks(config), issuer: config.chatgpt.issuer, audience: config.chatgpt.clientId, nonce: attempt.nonce });
    const scopes = scopeSet(tokens.scope);
    const planUsage = scopes.has(PLAN_USAGE_SCOPE);
    const now = Date.now();
    let models = [];
    if (planUsage) {
      models = await fetchModels(config, tokens.access_token).catch((err) => {
        log.warn("Couldn't list ChatGPT models", { error: err?.message });
        return [];
      });
    }
    const data = {
      subject: String(claims.sub),
      email: claims.email_verified === true ? String(claims.email ?? "") || null : null,
      name: claims.name ? String(claims.name).slice(0, 120) : null,
      clientId: config.chatgpt.clientId,
      encryptedTokens: encryptTokens(attempt.userId, { accessToken: tokens.access_token, refreshToken: tokens.refresh_token ?? null, idToken: tokens.id_token ?? null }),
      scopes: [...scopes].join(" "),
      planUsage,
      accessExpiresAt: new Date(now + Number(tokens.expires_in ?? 3600) * 1000),
      models,
      modelsCheckedAt: planUsage ? new Date(now) : null,
      status: "active",
      statusMessage: null,
      statusAt: new Date(now),
    };
    const existing = await prisma.chatgptConnection.findUnique({ where: { userId: attempt.userId }, select: { subject: true } });
    await prisma.chatgptConnection.upsert({
      where: { userId: attempt.userId },
      create: { userId: attempt.userId, ...data },
      // Another ChatGPT account: show the plan notice again.
      update: { ...data, ...(existing && existing.subject !== data.subject ? { noticeSeenAt: null } : {}) },
    });
    const user = await prisma.user.findUnique({ where: { id: attempt.userId } });
    if (user) {
      await recordAudit({ user, organizationId: null, role: null }, AuditAction.AI_KEY_CONNECTED, {
        targetType: "ai_provider", targetId: "chatgpt", metadata: { provider: "ChatGPT plan", planUsage },
      }).catch(() => {});
    }
    return done(planUsage ? "connected" : "no_plan");
  } catch (err) {
    log.warn("Connecting ChatGPT failed", { error: err instanceof IdTokenError ? err.message : err?.message });
    return done("failed");
  }
}

function publicModels(connection) {
  return (Array.isArray(connection?.models) ? connection.models : []).map((m) => ({ id: m.slug, label: m.displayName, tier: "balanced", vision: true }));
}

/** The person's connection as the app shows it (never tokens). */
export async function getChatgptStatus(access, { config = env } = {}) {
  const enabled = chatgptEnabled(config);
  const connection = enabled ? await prisma.chatgptConnection.findUnique({ where: { userId: access.user.id } }) : null;
  if (connection?.planUsage && connection.encryptedTokens && connection.status !== "signin"
    && (!connection.modelsCheckedAt || Date.now() - connection.modelsCheckedAt.getTime() > MODELS_MAX_AGE_MS)) {
    try {
      const models = await fetchModels(config, await chatgptAccessToken(connection.id, { config }));
      Object.assign(connection, await prisma.chatgptConnection.update({ where: { id: connection.id }, data: { models, modelsCheckedAt: new Date() } }));
    } catch (err) {
      log.warn("Couldn't refresh ChatGPT models", { error: err?.message });
    }
  }
  return {
    enabled,
    connected: Boolean(connection?.encryptedTokens),
    email: connection?.email ?? null,
    name: connection?.name ?? null,
    planUsage: Boolean(connection?.planUsage),
    status: connection ? (connection.encryptedTokens ? connection.status : "signin") : null,
    statusMessage: connection?.statusMessage ?? null,
    noticeSeen: Boolean(connection?.noticeSeenAt),
    models: publicModels(connection),
    usageUrl: config.chatgpt.usageUrl,
  };
}

/** For resolving generations: this person's usable ChatGPT plan, or null. */
export async function chatgptConnectionEntry(access, { config = env } = {}) {
  if (!chatgptEnabled(config) || !access?.user?.id) return null;
  const connection = await prisma.chatgptConnection.findUnique({ where: { userId: access.user.id } });
  if (!connection?.planUsage || !connection.encryptedTokens) return null;
  const models = publicModels(connection);
  return {
    connectionId: connection.id,
    keyHint: connection.email ?? "ChatGPT",
    status: connection.status,
    statusMessage: connection.statusMessage,
    models,
    defaultModel: models[0]?.id ?? null,
  };
}

/**
 * A valid access token for a connection, refreshed when it's about to
 * expire. Refreshes are serialized across servers (refresh tokens rotate).
 * Throws { code: "chatgpt_signin" } when only signing in again helps.
 */
export async function chatgptAccessToken(connectionId, { config = env, redis = getRedisClient(), force = false } = {}) {
  const load = () => prisma.chatgptConnection.findUnique({ where: { id: connectionId } });
  let connection = await load();
  const signIn = () => Object.assign(new Error("Sign in to ChatGPT again to keep using your plan."), { code: "chatgpt_signin" });
  if (!connection?.encryptedTokens) throw signIn();
  // `force`: OpenAI turned the token down, so get a new one even if it looks valid.
  const stale = connection.accessExpiresAt?.getTime() ?? 0;
  const fresh = (c) => c.accessExpiresAt && c.accessExpiresAt.getTime() - Date.now() > REFRESH_MARGIN_MS && (!force || c.accessExpiresAt.getTime() !== stale);
  if (fresh(connection)) return decryptTokens(connection).accessToken;

  const lock = lockKey(connectionId);
  for (let i = 0; i < 40; i += 1) {
    if (await redis.set(lock, "1", "PX", 30_000, "NX")) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
    connection = await load();
    if (connection?.encryptedTokens && fresh(connection)) return decryptTokens(connection).accessToken;
  }
  try {
    connection = await load();
    if (!connection?.encryptedTokens) throw signIn();
    if (fresh(connection)) return decryptTokens(connection).accessToken;
    const tokens = decryptTokens(connection);
    if (!tokens.refreshToken) {
      await markChatgptStatus(connectionId, "signin", null, { clearTokens: true });
      throw signIn();
    }
    const refreshed = await tokenRequest(config, {
      grant_type: "refresh_token",
      client_id: connection.clientId,
      refresh_token: tokens.refreshToken,
      resource: config.chatgpt.resource,
    });
    if (!refreshed.ok) {
      const code = String(refreshed.body?.error ?? "");
      if (TERMINAL_REFRESH_ERRORS.has(code)) {
        await markChatgptStatus(connectionId, "signin", null, { clearTokens: true });
        throw signIn();
      }
      // A network or server problem: keep everything, try again later.
      throw Object.assign(new Error(`ChatGPT sign-in refresh failed (${refreshed.status})`), { code: "chatgpt_refresh_failed" });
    }
    const body = refreshed.body;
    await prisma.chatgptConnection.update({
      where: { id: connectionId },
      data: {
        encryptedTokens: encryptTokens(connection.userId, {
          accessToken: body.access_token,
          refreshToken: body.refresh_token ?? tokens.refreshToken,
          idToken: body.id_token ?? tokens.idToken,
        }),
        accessExpiresAt: new Date(Date.now() + Number(body.expires_in ?? 3600) * 1000),
        ...(body.scope ? { scopes: body.scope, planUsage: scopeSet(body.scope).has(PLAN_USAGE_SCOPE) } : {}),
      },
    });
    return body.access_token;
  } finally {
    await redis.del(lock).catch(() => {});
  }
}

const STATUS_MESSAGES = {
  limited: "Your ChatGPT plan's usage limit for this app is reached. Check Manage usage, pick another AI, or try again later.",
  signin: "Sign in to ChatGPT again to keep using your plan.",
  not_eligible: "This ChatGPT account can't use its plan in other apps (for example a work account whose admin turned it off).",
};

/** Records what happened with the plan (the provider calls this), in plain words. */
export async function markChatgptStatus(connectionId, status, message = null, { clearTokens = false } = {}) {
  await prisma.chatgptConnection.update({
    where: { id: connectionId },
    data: {
      status,
      statusMessage: status === "active" ? null : message ?? STATUS_MESSAGES[status] ?? null,
      statusAt: new Date(),
      ...(status === "active" ? { lastUsedAt: new Date() } : {}),
      ...(clearTokens ? { encryptedTokens: null, accessExpiresAt: null } : {}),
    },
  }).catch((err) => log.warn("Couldn't update the ChatGPT connection", { connectionId, error: err?.message }));
}

/** "I have usage again": plan requests may run again. */
export async function resumeChatgpt(access) {
  const connection = await prisma.chatgptConnection.findUnique({ where: { userId: access.user.id } });
  if (!connection?.encryptedTokens) throw notFound("ChatGPT isn't connected.");
  if (connection.status === "limited") await markChatgptStatus(connection.id, "active");
  return getChatgptStatus(access);
}

/** The person pressed "Got it" on "You're using your ChatGPT plan". */
export async function acknowledgeChatgptNotice(access) {
  const { count } = await prisma.chatgptConnection.updateMany({ where: { userId: access.user.id }, data: { noticeSeenAt: new Date() } });
  if (!count) throw notFound("ChatGPT isn't connected.");
}

let revocationEndpoint = null;
async function revokeUrl(config) {
  if (revocationEndpoint) return revocationEndpoint;
  const response = await fetchImpl(config.chatgpt.discoveryUrl, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) return null;
  revocationEndpoint = (await response.json())?.revocation_endpoint ?? null;
  return revocationEndpoint;
}

/** Disconnects: tells OpenAI to end the grant (best effort), then forgets it. */
export async function disconnectChatgpt(access, { config = env } = {}) {
  const connection = await prisma.chatgptConnection.findUnique({ where: { userId: access.user.id } });
  if (!connection) throw notFound("ChatGPT isn't connected.");
  try {
    const tokens = decryptTokens(connection);
    const url = tokens?.refreshToken ? await revokeUrl(config) : null;
    if (url) {
      await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: tokens.refreshToken, token_type_hint: "refresh_token", client_id: connection.clientId }).toString(),
        signal: AbortSignal.timeout(15_000),
      });
    }
  } catch (err) {
    log.warn("Couldn't revoke the ChatGPT grant", { error: err?.message });
  }
  await prisma.chatgptConnection.delete({ where: { id: connection.id } });
  await recordAudit(access, AuditAction.AI_KEY_REMOVED, { targetType: "ai_provider", targetId: "chatgpt", metadata: { provider: "ChatGPT plan" } }).catch(() => {});
}

export function assertNotChatgptKey(provider) {
  if (provider === "chatgpt") throw badRequest("ChatGPT plans connect with \"Connect ChatGPT\", not an API key.");
}
