// Payments on sites, through the real database with a stand-in Stripe.
// Opt in with RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 (it uses the database in .env).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";

process.env.REDIS_KEY_PREFIX = `v2c-test-payments-${process.pid}`;
process.env.STRIPE_SECRET_KEY = "sk_test_fake";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
process.env.PAYMENTS_FEE_PERCENT = "2";
const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS === "1" ? false : "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 to run";
let prisma;
let user;
const calls = [];

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  user = await prisma.user.create({ data: { clerkId: `user_pay_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  const payments = await import("../src/payments/paymentService.js");
  payments.setStripeFactory(() => ({
    async request(method, path, params, options = {}) {
      calls.push({ method, path, params, options });
      if (path === "/accounts") return { id: "acct_test123", charges_enabled: false };
      if (path === "/account_links") return { url: "https://connect.stripe.com/setup/s/test" };
      if (path === "/checkout/sessions") return { id: `cs_test_${randomUUID()}`, url: "https://checkout.stripe.com/c/pay/cs_test" };
      if (path.startsWith("/accounts/")) return { id: "acct_test123", charges_enabled: true };
      throw new Error(`unexpected ${method} ${path}`);
    },
  }));
});

after(async () => {
  if (skip) return;
  await prisma.project.deleteMany({ where: { userId: user.id } });
  await prisma.user.delete({ where: { id: user.id } });
  const queue = await import("../src/queues/generationQueue.js");
  await queue.getGenerationQueue().obliterate({ force: true }).catch(() => {});
  await queue.closeGenerationQueue();
  await (await import("../src/redis/connection.js")).closeRedis();
  await prisma.$disconnect();
});

test("connect Stripe, sell something, pay, and the order arrives once", { skip }, async () => {
  const access = { user, organizationId: null, role: null, request: {} };
  const projects = await import("../src/projects/projectService.js");
  const versions = await import("../src/projects/versionStore.js");
  const pay = await import("../src/payments/paymentService.js");
  const { signWebhook } = await import("../src/payments/stripeClient.js");
  const webhook = (event) => { const body = JSON.stringify(event); return pay.handleWebhook(Buffer.from(body), signWebhook(body, "whsec_test")); };

  const project = await projects.createProject(access, { name: "Bakery", stack: "html" });
  await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", createdById: user.id, files: { "index.html": "<h1>Bakery</h1>" } });
  assert.deepEqual((await pay.getPayments(access, project.id)).products, []);

  // Connect: makes the owner's Stripe account once, then gives Stripe's sign-up link.
  const { url } = await pay.connectStripe(access, project.id);
  assert.equal(url, "https://connect.stripe.com/setup/s/test");
  await pay.connectStripe(access, project.id);
  assert.equal(calls.filter((c) => c.path === "/accounts").length, 1);
  assert.match(calls.find((c) => c.path === "/account_links").params.return_url, new RegExp(`/projects/${project.id}\\?payments=done$`));

  // Sell a cake.
  const cake = await pay.addProduct(access, project.id, { name: "Birthday cake", price: "24.50", currency: "gbp", description: "Serves 10" });
  assert.equal(cake.amount, 2450);
  assert.equal(cake.priceLabel, "£24.50");
  await assert.rejects(pay.addProduct(access, project.id, { name: "Bad", price: "-1" }), (e) => e.status === 400);
  const { token } = (await prisma.project.findUnique({ where: { id: project.id } })).settings.payments;

  // Not signed up with Stripe yet: the button explains instead.
  await assert.rejects(pay.startCheckout(token, cake.id, {}, {}), (e) => e.status === 409);
  await webhook({ type: "account.updated", data: { object: { id: "acct_test123", charges_enabled: true } } });
  assert.equal((await pay.getPayments(access, project.id)).ready, true);

  // A visitor buys two.
  const checkout = await pay.startCheckout(token, cake.id, { quantity: "2" }, { referer: "https://bakery.example/shop?paid=1#top" });
  assert.equal(checkout.url, "https://checkout.stripe.com/c/pay/cs_test");
  const session = calls.findLast((c) => c.path === "/checkout/sessions");
  assert.equal(session.options.account, "acct_test123", "on the owner's own account");
  assert.equal(session.params.line_items[0].quantity, 2);
  assert.equal(session.params.line_items[0].price_data.unit_amount, 2450);
  assert.equal(session.params.success_url, "https://bakery.example/shop?paid=1");
  assert.equal(session.params.cancel_url, "https://bakery.example/shop");
  assert.equal(session.params.payment_intent_data.application_fee_amount, 98, "2% of £49");
  await assert.rejects(pay.startCheckout(token, "000000000000", {}, {}), (e) => e.status === 404);
  await assert.rejects(pay.startCheckout("x".repeat(24), cake.id, {}, {}), (e) => e.status === 404);

  // Stripe says it's paid (twice, as webhooks can be): one paid order, one Inbox message.
  const order = await prisma.paymentOrder.findFirst({ where: { projectId: project.id } });
  assert.equal(order.status, "pending");
  const paid = { type: "checkout.session.completed", account: "acct_test123", data: { object: { id: order.sessionId, payment_status: "paid", amount_total: 4900, payment_intent: "pi_1", customer_details: { email: "ana@example.test", name: "Ana" } } } };
  await webhook(paid);
  await webhook(paid);
  const orders = await pay.listOrders(access, project.id);
  assert.equal(orders.orders.length, 1);
  assert.equal(orders.orders[0].status, "paid");
  assert.equal(orders.orders[0].customerEmail, "ana@example.test");
  assert.deepEqual(orders.totals, [{ currency: "gbp", amount: 4900, label: "£49.00" }]);
  const inbox = await prisma.formSubmission.findMany({ where: { projectId: project.id } });
  assert.equal(inbox.length, 1);
  assert.deepEqual(inbox[0].fields, { Paid: "£49.00", For: "Birthday cake × 2", Name: "Ana", Email: "ana@example.test" });

  // A refund, and a forged event.
  await webhook({ type: "charge.refunded", data: { object: { payment_intent: "pi_1", refunded: true } } });
  assert.equal((await pay.listOrders(access, project.id)).orders[0].status, "refunded");
  await assert.rejects(pay.handleWebhook(Buffer.from("{}"), "t=1,v1=abc"), (e) => e.status === 400);

  // The Pay button: an AI change with a plain form posting to this product's address.
  const { job } = await pay.addPayButton(access, project.id, cake.id, {});
  const input = (await prisma.generationJob.findUnique({ where: { id: job.id } })).input;
  assert.ok(input.prompt.includes(`<form method="POST" action="${(await import("../src/env.js")).env.formsPublicUrl}/pay/${token}/${cake.id}">`));
  assert.match(input.prompt, /name="quantity"/);
  assert.equal(input.metadata.label, "Added a Pay button: Birthday cake");

  // The public route: a problem shows the visitor a small page; success redirects to Stripe.
  const { createPayRouter } = await import("../src/payments/paymentRoutes.js");
  const app = express().use("/pay", createPayRouter());
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}/pay`;
    const bad = await fetch(`${base}/${"y".repeat(24)}/${cake.id}`, { method: "POST" });
    assert.equal(bad.status, 404);
    assert.match(await bad.text(), /no longer for sale/);
    const good = await fetch(`${base}/${token}/${cake.id}`, { method: "POST", body: new URLSearchParams({ quantity: "1" }), redirect: "manual" });
    assert.equal(good.status, 303);
    assert.equal(good.headers.get("location"), "https://checkout.stripe.com/c/pay/cs_test");
  } finally {
    server.close();
  }
});
