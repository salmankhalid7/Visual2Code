import express, { Router } from "express";
import { handleWebhook, startCheckout } from "./paymentService.js";
import { logger } from "../lib/logger.js";

const log = logger.child({ component: "payments" });
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** A small page for the visitor when a Pay button can't open checkout. */
function problemPage(message, back) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Payment</title></head>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#18181b;line-height:1.5">
<h1 style="font-size:1.4rem">Payment couldn't start</h1><p>${escape(message)}</p>
${back ? `<p><a href="${escape(back)}" style="color:#4f46e5">← Back to the site</a></p>` : ""}</body></html>`;
}

/**
 * POST /pay/:token/:productId: a Pay button on a site (a plain HTML form).
 * Public and open to every site; sends the visitor on to Stripe's checkout.
 */
export function createPayRouter({ payLimit = (req, res, next) => next() } = {}) {
  const router = Router();
  router.use((req, res, next) => {
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer" });
    next();
  });
  router.post("/:token/:productId", payLimit, express.urlencoded({ extended: false, limit: "4kb" }), express.json({ limit: "4kb" }), async (req, res) => {
    const referer = req.get("Referer");
    try {
      const { url } = await startCheckout(req.params.token, req.params.productId, req.body ?? {}, { referer });
      res.redirect(303, url);
    } catch (error) {
      if (!error.status || error.status >= 500) log.error("Checkout failed", { error: error?.message });
      const message = error.status && error.status < 500 ? error.message : "Something went wrong. Please try again in a moment.";
      res.status(error.status ?? 500).type("html").send(problemPage(message, /^https?:\/\//.test(referer ?? "") ? referer : null));
    }
  });
  return router;
}

/** POST /payments/webhook: Stripe's events (checked by signature on the raw body). */
export function createPaymentWebhookRouter() {
  const router = Router();
  router.post("/webhook", express.raw({ type: "*/*", limit: "1mb" }), async (req, res) => {
    res.json(await handleWebhook(req.body, req.get("Stripe-Signature")));
  });
  return router;
}
