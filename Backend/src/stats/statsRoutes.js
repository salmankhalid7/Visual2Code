import express, { Router } from "express";
import { recordVisit } from "./statsService.js";

/**
 * POST /stats/:token: page views from published sites. Public and open to
 * every website; it only counts, never answers with data. Sent as text/plain
 * so browsers don't need to ask first (no CORS preflight).
 */
export function createStatsRouter({ visitLimit = (req, res, next) => next() } = {}) {
  const router = Router();
  router.use((req, res, next) => {
    res.set({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Max-Age": "86400",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    });
    if (req.method === "OPTIONS") return res.status(204).end();
    return next();
  });
  router.post("/:token", visitLimit, express.text({ type: () => true, limit: "4kb" }), async (req, res) => {
    await recordVisit(req.params.token, req.body, {
      ip: req.ip,
      userAgent: req.get("User-Agent") ?? "",
      // Set by Cloudflare or Vercel when the API runs behind them.
      country: req.get("CF-IPCountry") ?? req.get("X-Vercel-IP-Country") ?? undefined,
    });
    res.status(204).end();
  });
  return router;
}
