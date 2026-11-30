import { prisma } from "../prisma.js";
import { httpError } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { deleteStoredFile } from "../storage/assetStorage.js";

const log = logger.child({ component: "clerk-sync" });

/**
 * Keeps the app's User and Organization rows in step with Clerk, which owns
 * identities, sign-in and team membership. Rows are created on demand the
 * first time a user or team calls the API, and kept current by webhooks
 * (clerkWebhooks.js). `clerk` is a Clerk backend client (or a test double).
 */

/** The fields we keep from a Clerk user (API object or webhook payload). */
export function userFieldsFromClerk(clerkUser) {
  // API objects are camelCase; webhook payloads are snake_case.
  const emails = clerkUser.emailAddresses ?? clerkUser.email_addresses ?? [];
  const primaryId = clerkUser.primaryEmailAddressId ?? clerkUser.primary_email_address_id;
  const primary = emails.find((email) => email.id === primaryId) ?? null;
  const address = primary?.emailAddress ?? primary?.email_address ?? null;
  const first = clerkUser.firstName ?? clerkUser.first_name ?? "";
  const last = clerkUser.lastName ?? clerkUser.last_name ?? "";
  const name = `${first} ${last}`.trim() || clerkUser.username || null;
  return {
    clerkId: clerkUser.id,
    email: address ? address.toLowerCase() : null,
    emailVerified: primary?.verification?.status === "verified",
    name,
    imageUrl: clerkUser.imageUrl ?? clerkUser.image_url ?? null,
  };
}

/**
 * Returns the app user for a Clerk user ID, creating or linking it on first
 * use. An account that existed before Clerk (no clerkId) is linked by email,
 * but only when Clerk has verified that the address belongs to this person,
 * so nobody can take over old data by signing up with someone else's email.
 */
export async function findOrCreateUser(clerkUserId, { clerk }) {
  const existing = await prisma.user.findUnique({ where: { clerkId: clerkUserId } });
  if (existing) {
    refreshLater(existing, `user:${clerkUserId}`, async () =>
      upsertUserFromClerk(userFieldsFromClerk(await clerk.users.getUser(clerkUserId))));
    return existing;
  }

  const fields = userFieldsFromClerk(await clerk.users.getUser(clerkUserId));
  return upsertUserFromClerk(fields);
}

// Rows older than this are re-read from Clerk, so names, emails and team
// names stay current even without webhooks (which apply changes at once).
export const REFRESH_AFTER_MS = 60 * 60 * 1000;
const refreshing = new Set();

/**
 * Re-syncs a stale row from Clerk in the background: the request goes on
 * with the stored row and never waits for Clerk. One refresh per row at a
 * time; failures are logged and retried on a later request.
 */
function refreshLater(row, key, refresh) {
  if (Date.now() - row.updatedAt.getTime() < REFRESH_AFTER_MS || refreshing.has(key)) return;
  refreshing.add(key);
  refresh()
    .catch((error) => log.warn("Could not refresh details from Clerk", { key, error: error?.message }))
    .finally(() => refreshing.delete(key));
}

export async function upsertUserFromClerk({ clerkId, email, emailVerified, name, imageUrl }) {
  if (!email) throw httpError(403, "Add an email address to your account to use Visual2Code");
  const data = { clerkId, email, name, imageUrl };

  const byClerkId = await prisma.user.findUnique({ where: { clerkId } });
  if (byClerkId) {
    return updateUserIfEmailFree(byClerkId, data);
  }

  if (emailVerified) {
    const legacy = await prisma.user.findFirst({ where: { email, clerkId: null } });
    if (legacy) {
      log.info("Linked existing account to Clerk", { userId: legacy.id, clerkId });
      return prisma.user.update({ where: { id: legacy.id }, data });
    }
  }

  try {
    return await prisma.user.create({ data });
  } catch (error) {
    if (error?.code !== "P2002") throw error;
    // Another request created this user at the same moment.
    const raced = await prisma.user.findUnique({ where: { clerkId } });
    if (raced) return raced;
    // The email belongs to a different account (e.g. a pre-Clerk account
    // whose address this Clerk user hasn't verified yet).
    throw httpError(409, "An account with this email already exists. Verify your email address in your account settings, then try again.");
  }
}

// Always writes, even when nothing changed, so `updatedAt` records that the
// row was checked against Clerk and isn't refreshed again for an hour.
async function updateUserIfEmailFree(user, data) {
  const checkedAt = new Date();
  try {
    return await prisma.user.update({ where: { id: user.id }, data: { ...data, updatedAt: checkedAt } });
  } catch (error) {
    if (error?.code !== "P2002") throw error;
    // The new address is taken by another row; keep the old one for now.
    log.warn("Could not update email: already used by another account", { userId: user.id });
    return prisma.user.update({
      where: { id: user.id },
      data: { name: data.name, imageUrl: data.imageUrl, updatedAt: checkedAt },
    });
  }
}

/** Returns the app's Organization row for a Clerk organization, creating it on first use. */
export async function findOrCreateOrganization(clerkOrgId, { clerk }) {
  const existing = await prisma.organization.findUnique({ where: { clerkId: clerkOrgId } });
  if (existing) {
    refreshLater(existing, `org:${clerkOrgId}`, async () => {
      const org = await clerk.organizations.getOrganization({ organizationId: clerkOrgId });
      return upsertOrganizationFromClerk({ clerkId: org.id, name: org.name, slug: org.slug ?? null });
    });
    return existing;
  }

  const org = await clerk.organizations.getOrganization({ organizationId: clerkOrgId });
  return upsertOrganizationFromClerk({ clerkId: org.id, name: org.name, slug: org.slug ?? null });
}

export function upsertOrganizationFromClerk({ clerkId, name, slug }) {
  return prisma.organization.upsert({
    where: { clerkId },
    create: { clerkId, name, slug },
    // updatedAt is set explicitly: it marks when the row was last checked.
    update: { name, slug, updatedAt: new Date() },
  });
}

/**
 * Everything stored for a set of projects that a cascade would not remove:
 * the uploaded images on disk (Asset rows only hold a storage key) and the
 * generation jobs, whose `input` keeps the user's prompts and whose project
 * link is merely set to null when the project goes.
 */
async function collectProjectData(where) {
  const projects = await prisma.project.findMany({
    where,
    select: { id: true, assets: { select: { storageKey: true } } },
  });
  return {
    projectIds: projects.map((project) => project.id),
    storageKeys: projects.flatMap((project) => project.assets.map((asset) => asset.storageKey)),
  };
}

/** Deletes image files after their rows are gone; failures are logged, not thrown. */
async function removeStoredFiles(storageKeys, context) {
  const results = await Promise.allSettled(storageKeys.map((key) => deleteStoredFile(key)));
  const failed = results.filter((result) => result.status === "rejected").length;
  if (failed > 0) log.warn("Some uploaded images could not be deleted", { ...context, failed, total: storageKeys.length });
}

/**
 * Removes a user and everything personal to them: their personal projects
 * (with versions, images and generation prompts) and jobs not tied to a
 * project. Projects they made in a team stay with the team; the creator link
 * is cleared.
 */
export async function deleteUserByClerkId(clerkId) {
  const user = await prisma.user.findUnique({ where: { clerkId } });
  if (!user) return false;
  const { projectIds, storageKeys } = await collectProjectData({ userId: user.id, organizationId: null });
  await prisma.$transaction([
    prisma.generationJob.deleteMany({
      where: { OR: [{ projectId: { in: projectIds } }, { userId: user.id, projectId: null }] },
    }),
    // Their personal activity log; in teams the events stay, unattributed.
    prisma.auditEvent.deleteMany({ where: { actorUserId: user.id, organizationId: null } }),
    // Spending records stay (they were billed), no longer linked to the person.
    prisma.aiUsage.updateMany({ where: { userId: user.id }, data: { userId: null } }),
    prisma.workspaceBudget.deleteMany({ where: { workspace: `u:${user.id}` } }),
    prisma.project.deleteMany({ where: { id: { in: projectIds } } }),
    prisma.user.delete({ where: { id: user.id } }),
  ]);
  await removeStoredFiles(storageKeys, { userId: user.id });
  return true;
}

/** Removes a team with all of its projects, images and generation prompts. */
export async function deleteOrganizationByClerkId(clerkId) {
  const organization = await prisma.organization.findUnique({ where: { clerkId } });
  if (!organization) return false;
  const { projectIds, storageKeys } = await collectProjectData({ organizationId: organization.id });
  await prisma.$transaction([
    prisma.generationJob.deleteMany({ where: { projectId: { in: projectIds } } }),
    prisma.workspaceBudget.deleteMany({ where: { workspace: `o:${organization.id}` } }),
    // Cascades to the team's projects, their versions, files and assets.
    prisma.organization.delete({ where: { id: organization.id } }),
  ]);
  await removeStoredFiles(storageKeys, { organizationId: organization.id });
  return true;
}
