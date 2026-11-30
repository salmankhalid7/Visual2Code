import { Router } from "express";
import { accessFrom } from "../auth/currentUser.js";
import { getUsage, setMonthlyLimit } from "./usageService.js";

/** Mounted at /usage (signed in). Workspace admins / personal owners only. */
export function createUsageRouter() {
  const router = Router();

  // This workspace's AI spending: ?month=2026-11 (default: this month).
  router.get("/", async (req, res) => {
    res.json({ data: await getUsage(accessFrom(req), { month: req.query.month }) });
  });

  // { "monthlyLimitUsd": 20 } or { "monthlyLimitUsd": null } for no limit.
  router.put("/limit", async (req, res) => {
    res.json({ data: await setMonthlyLimit(accessFrom(req), req.body) });
  });

  return router;
}
