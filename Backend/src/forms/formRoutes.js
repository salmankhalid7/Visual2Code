import express, { Router } from "express";
import { receiveSubmission } from "./formService.js";

/**
 * POST /forms/:token: where forms on generated sites send. Public and open to
 * every website (the sites live on their own domains), but it only accepts
 * a message: no cookies, nothing read back.
 */
export function createFormRouter({ submitLimit = (req, res, next) => next() } = {}) {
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
  router.post(
    "/:token",
    submitLimit,
    express.json({ limit: "32kb" }),
    express.urlencoded({ extended: false, limit: "32kb" }),
    async (req, res) => {
      res.status(201).json({ data: await receiveSubmission(req.params.token, req.body, { referer: req.get("Referer") }) });
    },
  );
  return router;
}
