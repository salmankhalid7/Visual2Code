import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";

/**
 * Sign in with ChatGPT, the OAuth parts that need no database: PKCE, the
 * authorize address, and checking the ID token OpenAI signs (no library:
 * Node's crypto, RS256 and ES256).
 */

/** Scopes: who the person is, plus permission to use their ChatGPT plan. */
export const IDENTITY_SCOPES = ["openid", "profile", "email"];
export const PLAN_SCOPES = ["offline_access", "resource.invoke", "chatgpt.tokens.use.direct"];
export const PLAN_USAGE_SCOPE = "chatgpt.tokens.use.direct";

// Refresh errors after which only signing in again helps.
export const TERMINAL_REFRESH_ERRORS = new Set([
  "invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused",
]);

const base64url = (buffer) => Buffer.from(buffer).toString("base64url");

/** A fresh state, nonce and PKCE pair for one sign-in attempt. */
export function newAttempt() {
  const verifier = base64url(randomBytes(48));
  return {
    state: base64url(randomBytes(32)),
    nonce: base64url(randomBytes(24)),
    verifier,
    challenge: base64url(createHash("sha256").update(verifier).digest()),
  };
}

/** The address that sends the person to OpenAI to sign in and approve. */
export function authorizeUrl(config, { state, nonce, challenge, loginHint }) {
  const url = new URL(config.authorizeUrl);
  const params = {
    client_id: config.clientId,
    ext_agent_host_id: config.hostId,
    response_type: "code",
    redirect_uri: config.redirectUrl,
    scope: [...IDENTITY_SCOPES, ...PLAN_SCOPES].join(" "),
    resource: config.resource,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(loginHint ? { login_hint: loginHint } : {}),
  };
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/** The granted scopes as a set (from "a b c"). */
export function scopeSet(scope) {
  return new Set(String(scope ?? "").split(/\s+/).filter(Boolean));
}

export class IdTokenError extends Error {}

function decodePart(part) {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new IdTokenError("The sign-in answer from OpenAI was malformed.");
  }
}

/**
 * Checks an ID token: OpenAI's signature (key from `jwks`), issuer,
 * audience (our client id), expiry and our nonce. Returns its claims.
 */
export function verifyIdToken(idToken, { jwks, issuer, audience, nonce, now = Date.now() }) {
  const parts = String(idToken ?? "").split(".");
  if (parts.length !== 3) throw new IdTokenError("The sign-in answer from OpenAI was malformed.");
  const header = decodePart(parts[0]);
  const claims = decodePart(parts[1]);
  const jwk = (jwks?.keys ?? []).find((key) => key.kid === header.kid) ?? (jwks?.keys?.length === 1 ? jwks.keys[0] : null);
  if (!jwk) throw new IdTokenError("OpenAI's signing key wasn't found.");
  const data = Buffer.from(`${parts[0]}.${parts[1]}`);
  const signature = Buffer.from(parts[2], "base64url");
  const key = createPublicKey({ key: jwk, format: "jwk" });
  let valid;
  if (header.alg === "RS256") valid = verify("RSA-SHA256", data, key, signature);
  else if (header.alg === "ES256") valid = verify("SHA256", data, { key, dsaEncoding: "ieee-p1363" }, signature);
  else throw new IdTokenError(`Unsupported signature type ${String(header.alg).slice(0, 10)}.`);
  if (!valid) throw new IdTokenError("The sign-in answer's signature didn't check out.");
  if (claims.iss !== issuer) throw new IdTokenError("The sign-in answer came from an unexpected issuer.");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(audience)) throw new IdTokenError("The sign-in answer was meant for another app.");
  if (typeof claims.exp !== "number" || claims.exp * 1000 < now - 60_000) throw new IdTokenError("The sign-in answer has expired. Try again.");
  if (claims.nonce !== nonce) throw new IdTokenError("The sign-in answer didn't match this attempt. Try again.");
  if (!claims.sub) throw new IdTokenError("The sign-in answer had no account id.");
  return claims;
}

/**
 * The models a ChatGPT account may use, from GET /v1/models: listed ones
 * only, in OpenAI's order ({ slug, displayName }).
 */
export function readModels(body) {
  if (Array.isArray(body?.models)) {
    return body.models
      .filter((model) => model?.slug && (model.visibility === undefined || model.visibility === "list"))
      .map((model) => ({ slug: String(model.slug), displayName: String(model.display_name ?? model.slug) }));
  }
  if (Array.isArray(body?.data)) return body.data.filter((m) => m?.id).map((m) => ({ slug: String(m.id), displayName: String(m.id) }));
  return [];
}
