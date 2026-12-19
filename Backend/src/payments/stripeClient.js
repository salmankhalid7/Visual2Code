import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * A small Stripe API client (https://docs.stripe.com/api): form-encoded
 * requests with the secret key, optionally on behalf of a connected account
 * (the Stripe-Account header). No SDK, so tests can hand in their own fetch.
 */
export class StripeError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Stripe's form encoding: nested objects as a[b]=…, arrays as a[0]=…. */
export function encodeForm(params, prefix = "", out = new URLSearchParams()) {
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (Array.isArray(value)) value.forEach((item, i) => (item !== null && typeof item === "object" ? encodeForm(item, `${name}[${i}]`, out) : out.append(`${name}[${i}]`, String(item))));
    else if (typeof value === "object") encodeForm(value, name, out);
    else out.append(name, String(value));
  }
  return out;
}

export function createStripe({ secretKey, fetchImpl = fetch, baseUrl = "https://api.stripe.com" }) {
  return {
    async request(method, path, params, { account, idempotencyKey } = {}) {
      const query = method === "GET" && params ? `?${encodeForm(params)}` : "";
      const response = await fetchImpl(`${baseUrl}/v1${path}${query}`, {
        method,
        headers: {
          Authorization: `Bearer ${secretKey}`,
          ...(method === "GET" ? {} : { "Content-Type": "application/x-www-form-urlencoded" }),
          ...(account ? { "Stripe-Account": account } : {}),
          ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
        },
        ...(method === "GET" ? {} : { body: encodeForm(params).toString() }),
        signal: AbortSignal.timeout(20_000),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new StripeError(body?.error?.message ?? `Stripe answered ${response.status}`, { status: response.status, code: body?.error?.code });
      }
      return body;
    },
  };
}

/**
 * Checks a webhook's Stripe-Signature header ("t=…,v1=…") against the raw
 * body: HMAC-SHA256 of "<t>.<body>" with the endpoint's secret, and not older
 * than `toleranceSeconds`. Returns the parsed event, or throws.
 */
export function verifyWebhook(rawBody, header, secret, { toleranceSeconds = 300, now = Date.now() } = {}) {
  const parts = Object.groupBy(String(header ?? "").split(",").map((p) => p.trim().split("=")), ([k]) => k);
  const timestamp = Number(parts.t?.[0]?.[1]);
  const signatures = (parts.v1 ?? []).map(([, v]) => v).filter(Boolean);
  if (!Number.isFinite(timestamp) || !signatures.length) throw new StripeError("Missing Stripe signature", { status: 400 });
  if (Math.abs(now / 1000 - timestamp) > toleranceSeconds) throw new StripeError("Stripe signature is too old", { status: 400 });
  const payload = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody);
  const expected = Buffer.from(createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex"));
  const ok = signatures.some((sig) => {
    const given = Buffer.from(sig);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!ok) throw new StripeError("Stripe signature doesn't match", { status: 400 });
  return JSON.parse(payload);
}

/** Signs a payload like Stripe does (for tests and local trials). */
export function signWebhook(payload, secret, timestamp = Math.floor(Date.now() / 1000)) {
  return `t=${timestamp},v1=${createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex")}`;
}
