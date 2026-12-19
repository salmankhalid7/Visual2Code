import { prisma } from "../prisma.js";
import { badRequest } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { assertCan, Permission } from "../auth/permissions.js";

const log = logger.child({ component: "audit" });

/** Everything the audit log records. Add new actions here. */
export const AuditAction = Object.freeze({
  PROJECT_CREATED: "project.created",
  PROJECT_DELETED: "project.deleted",
  PROJECT_RESTORED: "project.restored",
  PROJECT_DUPLICATED: "project.duplicated",
  SHARE_LINK_CREATED: "share_link.created",
  SHARE_LINK_REVOKED: "share_link.revoked",
  COMMENT_DELETED: "comment.deleted",
  DOMAIN_ADDED: "domain.added",
  DOMAIN_REMOVED: "domain.removed",
  PROJECT_EXPORTED: "project.exported",
  ASSET_UPLOADED: "asset.uploaded",
  ASSET_UPDATED: "asset.updated",
  ASSET_DELETED: "asset.deleted",
  GENERATION_STARTED: "generation.started",
  GENERATION_CANCELLED: "generation.cancelled",
  VERSION_SAVED: "version.saved",
  VERSION_RESTORED: "version.restored",
  SEO_UPDATED: "seo.updated",
  AI_KEY_CONNECTED: "ai_key.connected",
  AI_KEY_REPLACED: "ai_key.replaced",
  AI_KEY_REMOVED: "ai_key.removed",
  USAGE_LIMIT_CHANGED: "usage.limit_changed",
  COMPARISON_STARTED: "comparison.started",
  GITHUB_CONNECTED: "github.connected",
  GITHUB_DISCONNECTED: "github.disconnected",
  GITHUB_REPO_CREATED: "github.repo_created",
  GITHUB_REPO_LINKED: "github.repo_linked",
  GITHUB_REPO_UNLINKED: "github.repo_unlinked",
  GITHUB_PUSHED: "github.pushed",
  GITHUB_PULLED: "github.pulled",
  GITHUB_IMPORTED: "github.imported",
  VERCEL_CONNECTED: "vercel.connected",
  VERCEL_DISCONNECTED: "vercel.disconnected",
  SITE_PUBLISHED: "site.published",
  SKILL_ADDED: "skill.added",
  SKILL_REMOVED: "skill.removed",
  SKILL_TOGGLED: "skill.toggled",
  SKILL_EDITED: "skill.edited",
  PAYMENTS_CONNECTED: "payments.connected",
  PAYMENTS_DISCONNECTED: "payments.disconnected",
});

/**
 * Records that the caller did `action`. Called after the action succeeded.
 * A failed write is logged, not thrown: the user's action already happened
 * and must not be reported as failed because the log write was not.
 */
export async function recordAudit(access, action, { projectId = null, targetType = null, targetId = null, metadata = {} } = {}) {
  try {
    await prisma.auditEvent.create({
      data: {
        action,
        actorUserId: access.user.id,
        organizationId: access.organizationId ?? null,
        projectId,
        targetType,
        targetId: targetId == null ? null : String(targetId),
        metadata,
        ip: access.request?.ip ?? null,
        userAgent: access.request?.userAgent?.slice(0, 300) ?? null,
      },
    });
  } catch (error) {
    log.error("Could not write audit event", { action, projectId, error });
  }
}

const MAX_PAGE = 100;

/**
 * Newest-first activity of the caller's workspace. A team's log is for its
 * admins; in a personal workspace it is the user's own activity. Pages with
 * `before` (the `nextCursor` of the previous page).
 */
export async function listAuditEvents(access, { before, limit } = {}) {
  assertCan(access, Permission.AUDIT_READ);

  const take = limit === undefined ? 50 : Number(limit);
  if (!Number.isInteger(take) || take < 1 || take > MAX_PAGE) {
    throw badRequest(`limit must be between 1 and ${MAX_PAGE}`);
  }
  if (before !== undefined && !/^[0-9a-f-]{36}$/i.test(String(before))) {
    throw badRequest("before must be an event ID");
  }

  const where = access.organizationId
    ? { organizationId: access.organizationId }
    : { organizationId: null, actorUserId: access.user.id };

  const events = await prisma.auditEvent.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(before ? { cursor: { id: String(before) }, skip: 1 } : {}),
    include: { actor: { select: { id: true, name: true, email: true, imageUrl: true } } },
  });

  const page = events.slice(0, take);
  return {
    events: page.map((event) => ({
      id: event.id,
      createdAt: event.createdAt,
      action: event.action,
      actor: event.actor,
      projectId: event.projectId,
      targetType: event.targetType,
      targetId: event.targetId,
      metadata: event.metadata,
      ip: event.ip,
    })),
    nextCursor: events.length > take ? page.at(-1).id : null,
  };
}
