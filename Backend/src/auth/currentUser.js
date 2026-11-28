import { clerkMiddleware, createClerkClient, getAuth } from "@clerk/express";
import { env } from "../env.js";
import { httpError } from "../lib/httpError.js";
import { findOrCreateOrganization, findOrCreateUser } from "./clerkSync.js";

/**
 * Authentication is done by Clerk. The browser sends the Clerk session token
 * as `Authorization: Bearer <token>` (see the frontend's lib/api/client.ts);
 * clerkMiddleware verifies its signature, expiry and `azp` (the site that
 * issued it), and requireUser turns it into the app's own user and workspace.
 */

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
    if (!auth.isAuthenticated || !auth.userId) return next(httpError(401, "Sign in to continue"));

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

/** What service functions need to know about the caller. */
export function accessFrom(req) {
  return { user: req.user, organizationId: req.workspace.organizationId, role: req.workspace.role };
}
