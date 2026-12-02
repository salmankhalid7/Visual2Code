import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The "state" that travels to GitHub and back during "Connect GitHub". GitHub
 * sends the browser back to the callback address with no session of ours, so
 * the state itself says who started the flow: the user's id, where to send
 * them afterwards, an expiry and a random value, signed with a key only the
 * server has. A forged or altered state fails the signature; an old one has
 * expired; and the one-time code GitHub also sends can only be used once.
 */

const MAX_AGE_MS = 10 * 60 * 1000;
const ALLOWED_RETURN = /^\/(?!\/)[A-Za-z0-9/_\-.?=&%]*$/;

const sign = (payload, key, purpose = "github-oauth") => createHmac("sha256", key).update(`visual2code:${purpose}:${payload}`).digest("base64url");

/** A path on this app ("/projects/abc"), never another site. */
export function safeReturnPath(value, fallback = "/settings/github") {
  return typeof value === "string" && value.length <= 200 && ALLOWED_RETURN.test(value) ? value : fallback;
}

/** `purpose` keeps a state made for one service from being accepted by another. */
export function signState({ userId, returnTo }, key, now = Date.now(), purpose = "github-oauth") {
  const payload = Buffer.from(JSON.stringify({ u: userId, r: safeReturnPath(returnTo), e: now + MAX_AGE_MS, n: randomBytes(8).toString("base64url") })).toString("base64url");
  return `${payload}.${sign(payload, key, purpose)}`;
}

/** The state's contents ({ userId, returnTo }), or null when it isn't ours, was altered, or has expired. */
export function verifyState(state, key, now = Date.now(), purpose = "github-oauth") {
  const [payload, signature] = String(state ?? "").split(".");
  if (!payload || !signature) return null;
  const expected = Buffer.from(sign(payload, key, purpose));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!Number.isInteger(data.u) || typeof data.e !== "number" || data.e < now) return null;
    return { userId: data.u, returnTo: safeReturnPath(data.r) };
  } catch {
    return null;
  }
}
