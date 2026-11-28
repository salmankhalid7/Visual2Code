import { prisma } from "../prisma.js";
import { httpError } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";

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
  if (existing) return existing;

  const fields = userFieldsFromClerk(await clerk.users.getUser(clerkUserId));
  return upsertUserFromClerk(fields);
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

async function updateUserIfEmailFree(user, data) {
  if (user.email === data.email && user.name === data.name && user.imageUrl === data.imageUrl) return user;
  try {
    return await prisma.user.update({ where: { id: user.id }, data });
  } catch (error) {
    if (error?.code !== "P2002") throw error;
    // The new address is taken by another row; keep the old one for now.
    log.warn("Could not update email: already used by another account", { userId: user.id });
    return prisma.user.update({ where: { id: user.id }, data: { name: data.name, imageUrl: data.imageUrl } });
  }
}

/** Returns the app's Organization row for a Clerk organization, creating it on first use. */
export async function findOrCreateOrganization(clerkOrgId, { clerk }) {
  const existing = await prisma.organization.findUnique({ where: { clerkId: clerkOrgId } });
  if (existing) return existing;

  const org = await clerk.organizations.getOrganization({ organizationId: clerkOrgId });
  return upsertOrganizationFromClerk({ clerkId: org.id, name: org.name, slug: org.slug ?? null });
}

export function upsertOrganizationFromClerk({ clerkId, name, slug }) {
  return prisma.organization.upsert({
    where: { clerkId },
    create: { clerkId, name, slug },
    update: { name, slug },
  });
}

/**
 * Removes a user. Their personal projects go with them; projects they made
 * in a team stay with the team (the creator link is cleared).
 */
export async function deleteUserByClerkId(clerkId) {
  const user = await prisma.user.findUnique({ where: { clerkId } });
  if (!user) return false;
  await prisma.$transaction([
    prisma.project.deleteMany({ where: { userId: user.id, organizationId: null } }),
    prisma.user.delete({ where: { id: user.id } }),
  ]);
  return true;
}

/** Removes a team and, by cascade, all of its projects. */
export async function deleteOrganizationByClerkId(clerkId) {
  const { count } = await prisma.organization.deleteMany({ where: { clerkId } });
  return count > 0;
}
