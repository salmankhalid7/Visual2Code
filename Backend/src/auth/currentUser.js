import { clerkMiddleware, createClerkClient, getAuth } from "@clerk/express";
import { env } from "../env.js";
import { httpError } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { findOrCreateOrganization, findOrCreateUser } from "./clerkSync.js";

/**
 * Authentication is done by Clerk. The browser sends the Clerk session token
 * as `Authorization: Bearer <token>` (see the frontend's lib/api/client.ts);
 * clerkMiddleware verifies its signature, expiry and `azp` (the site that
 * issued it), and requireUser turns it into the app's own user and workspace.
 */

const log = logger.child({ component: "auth" });

let defaultClerk;
export function getClerkClient() {
  defaultClerk ??= createClerkClient({
    secretKey: env.clerkSecretKey,
    publishableKey: env.clerkPublishableKey,
    jwtKey: env.clerkJwtKey,
  });
  return defaultClerk;
}

/** Verifies the session token on every request; tests pass their own options. */
export function clerkAuth(options = {}) {
  return clerkMiddleware({
    secretKey: env.clerkSecretKey,
    publishableKey: env.clerkPublishableKey,
    jwtKey: env.clerkJwtKey,
    authorizedParties: env.clerkAuthorizedParties,
    clerkClient: options.clerkClient ?? getClerkClient(),
    ...options,
  });
}

/**
 * Requires a signed-in user. Sets:
 * - req.user: the app's User row (created or linked on first visit);
 * - req.workspace: { organizationId, clerkOrgId, role } for the team the user
 *   has selected in Clerk's organization switcher, or nulls for their
 *   personal workspace. Clerk puts the active team and the user's role in
 *   it into the session token, so membership is never taken from the client.
 */
export function requireUser({ clerk } = {}) {
  return async (req, res, next) => {
    const auth = getAuth(req);
    if (!auth.isAuthenticated || !auth.userId) {
      logRejectedToken(req, res);
      return next(httpError(401, "Sign in to continue"));
    }

    const client = clerk ?? getClerkClient();
    req.user = await findOrCreateUser(auth.userId, { clerk: client });
    if (auth.orgId) {
      const organization = await findOrCreateOrganization(auth.orgId, { clerk: client });
      req.workspace = { organizationId: organization.id, clerkOrgId: auth.orgId, role: auth.orgRole };
    } else {
      req.workspace = { organizationId: null, clerkOrgId: null, role: null };
    }
    next();
  };
}

const REJECTION_LOG_INTERVAL_MS = 60_000;
const lastRejectionLog = new Map();

/**
 * A token that was sent but refused is almost always a setup problem: an
 * expired token from a wrong system clock, a frontend origin missing from
 * CLERK_AUTHORIZED_PARTIES, or keys from another Clerk instance. Clerk
 * explains why in the x-clerk-auth-reason / -message response headers; log
 * that (once a minute per reason) so the cause shows up in the API logs.
 * Requests with no token at all are just signed out and are not logged.
 */
function logRejectedToken(req, res) {
  if (!req.get("Authorization")) return;
  const reason = String(res.getHeader("x-clerk-auth-reason") ?? "unknown");
  const now = Date.now();
  if (now - (lastRejectionLog.get(reason) ?? 0) < REJECTION_LOG_INTERVAL_MS) return;
  lastRejectionLog.set(reason, now);
  log.warn("Rejected a Clerk session token", {
    reason,
    detail: String(res.getHeader("x-clerk-auth-message") ?? "").slice(0, 300),
    origin: req.get("Origin") ?? null,
    authorizedParties: env.clerkAuthorizedParties,
  });
}

/** What service functions need to know about the caller. */
export function accessFrom(req) {
  return {
    user: req.user,
    organizationId: req.workspace.organizationId,
    role: req.workspace.role,
    // For the audit log.
    request: { ip: req.ip, userAgent: req.get("User-Agent") ?? null },
  };
}
