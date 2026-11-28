import express, { Router } from "express";
import { verifyWebhook } from "@clerk/express/webhooks";
import { env } from "../env.js";
import { httpError } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import {
  deleteOrganizationByClerkId,
  deleteUserByClerkId,
  upsertOrganizationFromClerk,
  upsertUserFromClerk,
  userFieldsFromClerk,
} from "./clerkSync.js";

const log = logger.child({ component: "clerk-webhooks" });

/**
 * Applies one verified Clerk webhook event. Users and teams are also created
 * on demand by requireUser, so these events mainly keep names and emails
 * current and delete data when an account or team is deleted.
 */
export async function handleClerkEvent(event) {
  const { type, data } = event;
  switch (type) {
    case "user.created":
    case "user.updated": {
      const fields = userFieldsFromClerk(data);
      if (fields.email) await upsertUserFromClerk(fields);
      return "synced";
    }
    case "user.deleted":
      return data.id && await deleteUserByClerkId(data.id) ? "deleted" : "ignored";
    case "organization.created":
    case "organization.updated":
      await upsertOrganizationFromClerk({ clerkId: data.id, name: data.name, slug: data.slug ?? null });
      return "synced";
    case "organization.deleted":
      return data.id && await deleteOrganizationByClerkId(data.id) ? "deleted" : "ignored";
    default:
      return "ignored";
  }
}

/**
 * POST /webhooks/clerk. Clerk signs each delivery (Svix); the signature is
 * checked against the raw body before anything is trusted. Enabled only when
 * CLERK_WEBHOOK_SIGNING_SECRET is set.
 */
export function clerkWebhookRouter({ signingSecret = env.clerkWebhookSigningSecret } = {}) {
  const router = Router();
  router.post("/clerk", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
    if (!signingSecret) throw httpError(503, "Clerk webhooks are not configured");

    let event;
    try {
      event = await verifyWebhook(req, { signingSecret });
    } catch {
      throw httpError(400, "Webhook signature verification failed");
    }

    let outcome;
    try {
      outcome = await handleClerkEvent(event);
    } catch (error) {
      // A 4xx (e.g. the email belongs to another account) won't succeed on
      // retry, so acknowledge it; anything else is rethrown and Clerk retries.
      if (!(error.status >= 400 && error.status < 500)) throw error;
      outcome = `skipped: ${error.message}`;
    }
    log.info("Clerk webhook handled", { type: event.type, outcome });
    res.json({ received: true });
  });
  return router;
}
