import { randomBytes, randomUUID } from "node:crypto";
import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { badRequest, conflict, httpError, notFound } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { findAccessibleProject, startGeneration } from "../projects/projectService.js";
import { notifyOwner } from "../forms/formService.js";
import { createStripe, StripeError, verifyWebhook } from "./stripeClient.js";

const log = logger.child({ component: "payments" });

/**
 * Payments on a project's site, through Stripe Connect. The site owner
 * connects their own Stripe account (Stripe's own sign-up and checks), adds
 * what they sell (a product, a service or a deposit), and the AI adds a Pay
 * button to the site. The button posts to `<FORMS_PUBLIC_URL>/pay/<token>/<id>`,
 * which opens Stripe's own checkout page on the owner's account: card
 * details never touch this app, and the money goes straight to the owner.
 * Paid orders show in the Payments panel and the Inbox, and are emailed.
 *
 * Kept in project.settings.payments: { accountId, ready, token, products[] }.
 */

export const CURRENCIES = ["usd", "eur", "gbp", "cad", "aud", "nzd", "chf", "sek", "aed", "sar", "inr", "pkr", "sgd", "zar", "brl", "mxn", "jpy"];
const ZERO_DECIMAL = new Set(["jpy"]);
export const MAX_PRODUCTS = 30;
const MAX_QUANTITY = 20;
const ID_FORMAT = /^[a-z0-9]{8,16}$/;
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{24}$/;

let stripeFactory = (config) => createStripe({ secretKey: config.stripe.secretKey });
/** For tests: how the Stripe client is made. */
export function setStripeFactory(factory) { stripeFactory = factory; }

function stripeOrThrow(config = env) {
  if (!config.stripe?.secretKey) throw httpError(503, "Payments aren't set up on this server yet (STRIPE_SECRET_KEY).");
  return stripeFactory(config);
}

/** Stripe's message, as a plain error for the person (their account, their details). */
async function callStripe(fn) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof StripeError) {
      log.warn("Stripe said no", { status: error.status, code: error.code, message: error.message });
      throw httpError(error.status >= 500 ? 502 : 400, `Stripe: ${error.message}`);
    }
    throw error;
  }
}

const paymentsOf = (project) => project.settings?.payments ?? {};

async function savePayments(projectId, change) {
  const fresh = await prisma.project.findUnique({ where: { id: projectId }, select: { settings: true } });
  const settings = fresh?.settings ?? {};
  const payments = { ...(settings.payments ?? {}), ...change };
  await prisma.project.update({ where: { id: projectId }, data: { settings: { ...settings, payments } } });
  return payments;
}

/** Only the person who made the project, or a team admin, connects where its money goes. */
function assertMoneyOwner(access, project) {
  const own = project.userId === access.user.id;
  const admin = access.organizationId && access.role === "org:admin";
  if (!own && !admin) throw httpError(403, "Only the project's creator or a team admin can connect or remove its Stripe account.");
}

/** "19.99" → 1999 (cents), or 1999 for yen. */
export function toMinorUnits(price, currency) {
  const value = typeof price === "number" ? price : Number(String(price ?? "").replace(/[, ]/g, ""));
  if (!Number.isFinite(value) || value <= 0) throw badRequest("Enter a price above 0.");
  const minor = Math.round(value * (ZERO_DECIMAL.has(currency) ? 1 : 100));
  if (minor > 99_999_999) throw badRequest("That price is too high.");
  return minor;
}

export function fromMinorUnits(amount, currency) {
  return ZERO_DECIMAL.has(currency) ? amount : amount / 100;
}

export function formatMoney(amount, currency) {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: currency.toUpperCase() }).format(fromMinorUnits(amount, currency));
  } catch {
    return `${fromMinorUnits(amount, currency)} ${currency.toUpperCase()}`;
  }
}

function publicProduct(product) {
  return { ...product, priceLabel: formatMoney(product.amount, product.currency) };
}

function payEndpoint(token) {
  return `${env.formsPublicUrl}/pay/${token}`;
}

/** The Payments panel: whether payments work here, the account's state, and what's for sale. */
export async function getPayments(access, projectId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  const payments = paymentsOf(project);
  return {
    available: Boolean(env.stripe?.secretKey),
    connected: Boolean(payments.accountId),
    ready: Boolean(payments.accountId && payments.ready),
    canConnect: project.userId === access.user.id || Boolean(access.organizationId && access.role === "org:admin"),
    feePercent: env.stripe?.feePercent ?? 0,
    currencies: CURRENCIES,
    products: (payments.products ?? []).map(publicProduct),
  };
}

/**
 * Connect (or finish connecting) Stripe: makes the owner's Stripe account
 * the first time, then gives Stripe's sign-up link. Stripe sends them back
 * to the project with ?payments=done (or =retry if the link ran out).
 */
export async function connectStripe(access, projectId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  assertMoneyOwner(access, project);
  const stripe = stripeOrThrow();
  let { accountId } = paymentsOf(project);
  if (!accountId) {
    const account = await callStripe(() => stripe.request("POST", "/accounts", {
      type: "standard",
      ...(access.user.email ? { email: access.user.email } : {}),
      metadata: { projectId: project.id },
    }, { idempotencyKey: `connect:${project.id}` }));
    accountId = account.id;
    await savePayments(project.id, { accountId, ready: Boolean(account.charges_enabled), token: paymentsOf(project).token ?? randomBytes(18).toString("base64url") });
    await recordAudit(access, AuditAction.PAYMENTS_CONNECTED, { projectId, targetType: "stripe_account", targetId: accountId });
  }
  const back = `${env.appUrl}/projects/${project.id}`;
  const link = await callStripe(() => stripe.request("POST", "/account_links", {
    account: accountId,
    type: "account_onboarding",
    refresh_url: `${back}?payments=retry`,
    return_url: `${back}?payments=done`,
  }));
  return { url: link.url };
}

/** Asks Stripe whether the account can take payments yet (after sign-up). */
export async function refreshStripe(access, projectId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  const { accountId } = paymentsOf(project);
  if (accountId && env.stripe?.secretKey) {
    const account = await callStripe(() => stripeOrThrow().request("GET", `/accounts/${accountId}`));
    await savePayments(project.id, { ready: Boolean(account.charges_enabled) });
  }
  return getPayments(access, projectId);
}

/** Stops payments on the site (the Stripe account itself stays the owner's). */
export async function disconnectStripe(access, projectId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  assertMoneyOwner(access, project);
  const { accountId } = paymentsOf(project);
  await savePayments(project.id, { accountId: null, ready: false });
  if (accountId) await recordAudit(access, AuditAction.PAYMENTS_DISCONNECTED, { projectId, targetType: "stripe_account", targetId: accountId });
  return getPayments(access, projectId);
}

function readProduct(body, existing) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw badRequest("Send the product as a JSON object");
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : existing?.name ?? "";
  if (!name) throw badRequest("Give it a name, e.g. \"Birthday cake\" or \"Booking deposit\".");
  const currency = typeof body.currency === "string" ? body.currency.trim().toLowerCase() : existing?.currency ?? "usd";
  if (!CURRENCIES.includes(currency)) throw badRequest("Pick one of the listed currencies.");
  const amount = body.price !== undefined ? toMinorUnits(body.price, currency) : existing?.amount;
  if (!amount) throw badRequest("Enter a price above 0.");
  const kind = body.kind === "deposit" ? "deposit" : body.kind === "buy" ? "buy" : existing?.kind ?? "buy";
  const description = typeof body.description === "string" ? body.description.trim().slice(0, 300) : existing?.description ?? "";
  const quantity = typeof body.quantity === "boolean" ? body.quantity : existing?.quantity ?? kind === "buy";
  const active = typeof body.active === "boolean" ? body.active : existing?.active ?? true;
  return { name, description, amount, currency, kind, quantity: kind === "deposit" ? false : quantity, active };
}

/** Adds something to sell: { name, price, currency, kind: "buy"|"deposit", description?, quantity? }. */
export async function addProduct(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const products = paymentsOf(project).products ?? [];
  if (products.length >= MAX_PRODUCTS) throw conflict(`A site can sell up to ${MAX_PRODUCTS} things. Remove one first.`);
  const product = { id: randomBytes(6).toString("hex"), ...readProduct(body), createdAt: new Date().toISOString() };
  await savePayments(project.id, { products: [...products, product], token: paymentsOf(project).token ?? randomBytes(18).toString("base64url") });
  return publicProduct(product);
}

export async function updateProduct(access, projectId, productId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const products = paymentsOf(project).products ?? [];
  const existing = products.find((p) => p.id === productId);
  if (!existing) throw notFound("That product isn't here any more.");
  const product = { ...existing, ...readProduct(body, existing) };
  await savePayments(project.id, { products: products.map((p) => (p.id === productId ? product : p)) });
  return publicProduct(product);
}

/** Removes it from sale (a Pay button already on the site then says it's no longer available). */
export async function removeProduct(access, projectId, productId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const products = paymentsOf(project).products ?? [];
  if (!products.some((p) => p.id === productId)) throw notFound("That product isn't here any more.");
  await savePayments(project.id, { products: products.filter((p) => p.id !== productId) });
}

/**
 * Has the AI add a Pay button for a product to the site, as a normal AI
 * change. The button is a plain HTML form, so it works on every stack and
 * without JavaScript, and holds no secret: only which product it's for.
 */
export async function addPayButton(access, projectId, productId, body = {}) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const payments = paymentsOf(project);
  const product = (payments.products ?? []).find((p) => p.id === productId);
  if (!product) throw notFound("That product isn't here any more.");
  if (!payments.token) throw conflict("Add a product first.");
  const latest = await prisma.projectVersion.findFirst({ where: { projectId: project.id }, orderBy: { number: "desc" }, select: { id: true } });
  if (!latest) throw conflict("Build the site first, then add a Pay button.");
  const where = typeof body?.where === "string" && body.where.trim() ? body.where.trim().slice(0, 300) : null;
  const price = formatMoney(product.amount, product.currency);
  const action = `${payEndpoint(payments.token)}/${product.id}`;
  const label = product.kind === "deposit" ? `Pay ${price} deposit` : `Buy now · ${price}`;
  const prompt = `Add a ${product.kind === "deposit" ? "deposit payment" : "Buy"} button for "${product.name}" (${price}${product.description ? `: ${product.description}` : ""}) to the site${where ? `, ${where}` : product.kind === "deposit" ? ", next to the booking section or call to action (or as a small section of its own if there's none)" : ", as a product card (name, short description, price) in a fitting section (make a small \"Shop\" section if there's none)"}. Match the site's style and make the button clearly the main action of that card or section.
The button must be a plain HTML form that posts to the payment page, exactly:
  <form method="POST" action="${action}">${product.quantity ? `\n    <label>Quantity <input type="number" name="quantity" value="1" min="1" max="${MAX_QUANTITY}"></label>` : ""}
    <button type="submit">${label}</button>
  </form>
Keep that method and action address exactly as written (styling, classes and wrapping elements are fine; in React use the same form as JSX). Don't add JavaScript to it, don't use any other payment service, and don't ask for card details on the site: the button takes the visitor to Stripe's secure checkout page. Below the button, add a small muted line: "Secure payment by Stripe".
Also: when the address has ?paid=1 (the visitor is back from paying; they may land on any page, often the home page), show a friendly "Thank you! Your payment went through." message near the top. Do this on every page: in the shared layout or a small shared script if there is one, otherwise on each page.`;
  const { job } = await startGeneration(access, project.id, {
    prompt,
    baseVersionId: latest.id,
    metadata: { label: `Added a Pay button: ${product.name}` },
  }, `pay-button:${randomUUID()}`);
  return { job };
}

/** The site page to come back to: where the button was, else the published site. */
async function returnAddress(project, referer) {
  if (typeof referer === "string" && /^https?:\/\//i.test(referer) && referer.length < 1000) {
    try {
      const url = new URL(referer);
      url.hash = "";
      url.searchParams.delete("paid");
      return url.toString();
    } catch { /* fall through */ }
  }
  const live = await prisma.deployment.findFirst({ where: { projectId: project.id, status: "ready", siteUrl: { not: null } }, orderBy: { createdAt: "desc" }, select: { siteUrl: true } });
  return live?.siteUrl ?? env.appUrl;
}

const withParam = (address, name, value) => {
  const url = new URL(address);
  url.searchParams.set(name, value);
  return url.toString();
};

/**
 * A visitor pressed a Pay button: opens a Stripe checkout on the owner's
 * account and returns its address (the route redirects there). Public.
 */
export async function startCheckout(token, productId, body, { referer } = {}) {
  if (!TOKEN_FORMAT.test(String(token)) || !ID_FORMAT.test(String(productId))) throw notFound("This payment link isn't valid.");
  const project = await prisma.project.findFirst({
    where: { archivedAt: null, settings: { path: ["payments", "token"], equals: token } },
  });
  const payments = project ? paymentsOf(project) : {};
  const product = (payments.products ?? []).find((p) => p.id === productId && p.active !== false);
  if (!project || !product) throw notFound("This item is no longer for sale.");
  if (!payments.accountId || !payments.ready) throw conflict("This shop can't take payments right now. Please contact the business.");
  const quantity = product.quantity ? Math.min(MAX_QUANTITY, Math.max(1, Math.floor(Number(body?.quantity) || 1))) : 1;
  const back = await returnAddress(project, referer);
  const total = product.amount * quantity;
  const fee = Math.round((total * (env.stripe?.feePercent ?? 0)) / 100);
  const stripe = stripeOrThrow();
  const metadata = { projectId: project.id, productId: product.id, kind: product.kind };
  const session = await callStripe(() => stripe.request("POST", "/checkout/sessions", {
    mode: "payment",
    line_items: [{
      quantity,
      price_data: {
        currency: product.currency,
        unit_amount: product.amount,
        product_data: { name: product.kind === "deposit" ? `${product.name} (deposit)` : product.name, ...(product.description ? { description: product.description } : {}) },
      },
    }],
    success_url: withParam(back, "paid", "1"),
    cancel_url: back,
    phone_number_collection: { enabled: product.kind === "deposit" },
    metadata,
    payment_intent_data: { metadata, ...(fee > 0 ? { application_fee_amount: fee } : {}) },
  }, { account: payments.accountId }));
  await prisma.paymentOrder.create({
    data: {
      projectId: project.id,
      productId: product.id,
      productName: product.name,
      kind: product.kind,
      sessionId: session.id,
      quantity,
      amount: total,
      currency: product.currency,
    },
  });
  return { url: session.url };
}

/**
 * Stripe's webhook (a Connect endpoint: events on the owners' accounts).
 * Marks orders paid / expired / refunded and keeps each account's state.
 * Safe to receive twice: an order is only marked paid (and announced) once.
 */
export async function handleWebhook(rawBody, signature, config = env) {
  if (!config.stripe?.webhookSecret) throw httpError(503, "Payments webhook isn't set up (STRIPE_WEBHOOK_SECRET).");
  let event;
  try {
    event = verifyWebhook(rawBody, signature, config.stripe.webhookSecret);
  } catch (error) {
    throw badRequest(error.message);
  }
  const object = event.data?.object ?? {};
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      if (object.payment_status === "paid") await markPaid(object);
      break;
    case "checkout.session.expired":
      await prisma.paymentOrder.updateMany({ where: { sessionId: object.id, status: "pending" }, data: { status: "expired" } });
      break;
    case "checkout.session.async_payment_failed":
      await prisma.paymentOrder.updateMany({ where: { sessionId: object.id, status: "pending" }, data: { status: "failed" } });
      break;
    case "charge.refunded":
      if (object.payment_intent && object.refunded) {
        await prisma.paymentOrder.updateMany({ where: { paymentIntentId: String(object.payment_intent) }, data: { status: "refunded" } });
      }
      break;
    case "account.updated": {
      const project = await prisma.project.findFirst({ where: { settings: { path: ["payments", "accountId"], equals: object.id } }, select: { id: true } });
      if (project) await savePayments(project.id, { ready: Boolean(object.charges_enabled) });
      break;
    }
    default:
      break;
  }
  return { received: true };
}

async function markPaid(session) {
  const customer = session.customer_details ?? {};
  const { count } = await prisma.paymentOrder.updateMany({
    where: { sessionId: session.id, status: { in: ["pending", "expired", "failed"] } },
    data: {
      status: "paid",
      paidAt: new Date(),
      paymentIntentId: typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null,
      customerEmail: customer.email ?? null,
      customerName: customer.name ?? null,
      ...(Number.isInteger(session.amount_total) ? { amount: session.amount_total } : {}),
    },
  });
  if (count !== 1) return; // Unknown session, or already announced.
  const order = await prisma.paymentOrder.findUnique({ where: { sessionId: session.id } });
  const project = await prisma.project.findUnique({ where: { id: order.projectId }, include: { user: { select: { email: true } } } });
  // In the Inbox (and emailed, if email is set up), like a form message.
  const fields = {
    Paid: formatMoney(order.amount, order.currency),
    For: `${order.productName}${order.quantity > 1 ? ` × ${order.quantity}` : ""}${order.kind === "deposit" ? " (deposit)" : ""}`,
    ...(order.customerName ? { Name: order.customerName } : {}),
    ...(order.customerEmail ? { Email: order.customerEmail } : {}),
    ...(customer.phone ? { Phone: customer.phone } : {}),
  };
  const row = await prisma.formSubmission.create({ data: { projectId: order.projectId, form: order.kind === "deposit" ? "deposit" : "order", fields } });
  notifyOwner(project, row).catch((error) => log.warn("Couldn't email about a payment", { projectId: order.projectId, error: error?.message }));
}

/** The project's payments, newest first (paid and pending ones; expired ones hidden). */
export async function listOrders(access, projectId, { all = false } = {}) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  const orders = await prisma.paymentOrder.findMany({
    where: { projectId: project.id, ...(all ? {} : { status: { in: ["paid", "refunded"] } }) },
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  const paid = orders.filter((o) => o.status === "paid");
  const totals = {};
  for (const order of paid) totals[order.currency] = (totals[order.currency] ?? 0) + order.amount;
  return {
    orders: orders.map((o) => ({
      id: o.id, productName: o.productName, kind: o.kind, status: o.status, quantity: o.quantity,
      amount: o.amount, currency: o.currency, amountLabel: formatMoney(o.amount, o.currency),
      customerEmail: o.customerEmail, customerName: o.customerName, createdAt: o.createdAt, paidAt: o.paidAt,
    })),
    totals: Object.entries(totals).map(([currency, amount]) => ({ currency, amount, label: formatMoney(amount, currency) })),
  };
}
