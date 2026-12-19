import test from "node:test";
import assert from "node:assert/strict";
import { createStripe, encodeForm, signWebhook, verifyWebhook } from "../src/payments/stripeClient.js";

test("Stripe form encoding handles nested objects and arrays", () => {
  const form = encodeForm({ mode: "payment", line_items: [{ quantity: 2, price_data: { currency: "usd", unit_amount: 500 } }], metadata: { a: "1" }, skip: undefined });
  assert.equal(decodeURIComponent(form.toString()), "mode=payment&line_items[0][quantity]=2&line_items[0][price_data][currency]=usd&line_items[0][price_data][unit_amount]=500&metadata[a]=1");
});

test("Stripe requests carry the key, the connected account and form body; errors become StripeError", async () => {
  const seen = [];
  const stripe = createStripe({
    secretKey: "sk_test_x",
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return url.endsWith("/bad") ? new Response(JSON.stringify({ error: { message: "No such thing", code: "resource_missing" } }), { status: 404 }) : new Response(JSON.stringify({ id: "cs_1" }));
    },
  });
  assert.deepEqual(await stripe.request("POST", "/checkout/sessions", { mode: "payment" }, { account: "acct_9" }), { id: "cs_1" });
  assert.equal(seen[0].url, "https://api.stripe.com/v1/checkout/sessions");
  assert.equal(seen[0].init.headers.Authorization, "Bearer sk_test_x");
  assert.equal(seen[0].init.headers["Stripe-Account"], "acct_9");
  assert.equal(seen[0].init.body, "mode=payment");
  await assert.rejects(stripe.request("GET", "/bad"), (e) => e.name === "Error" && e.status === 404 && e.code === "resource_missing");
});

test("webhook signatures: right secret passes, wrong secret, tampering or old ones fail", () => {
  const body = JSON.stringify({ type: "checkout.session.completed", data: { object: { id: "cs_1" } } });
  const header = signWebhook(body, "whsec_a");
  assert.equal(verifyWebhook(Buffer.from(body), header, "whsec_a").data.object.id, "cs_1");
  assert.throws(() => verifyWebhook(body, header, "whsec_b"), /doesn't match/);
  assert.throws(() => verifyWebhook(body.replace("cs_1", "cs_2"), header, "whsec_a"), /doesn't match/);
  assert.throws(() => verifyWebhook(body, signWebhook(body, "whsec_a", Math.floor(Date.now() / 1000) - 3600), "whsec_a"), /too old/);
  assert.throws(() => verifyWebhook(body, "", "whsec_a"), /Missing/);
});

test("prices: to and from the currency's smallest unit", async () => {
  process.env.DATABASE_URL ??= "postgresql://x@localhost/x";
  const { toMinorUnits, formatMoney } = await import("../src/payments/paymentService.js");
  assert.equal(toMinorUnits("19.99", "usd"), 1999);
  assert.equal(toMinorUnits("1,250", "jpy"), 1250);
  assert.equal(toMinorUnits(5, "gbp"), 500);
  assert.throws(() => toMinorUnits("0", "usd"), /above 0/);
  assert.throws(() => toMinorUnits("abc", "usd"), /above 0/);
  assert.equal(formatMoney(1999, "usd"), "$19.99");
  assert.equal(formatMoney(1250, "jpy"), "¥1,250");
});
