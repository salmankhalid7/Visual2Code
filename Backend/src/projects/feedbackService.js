import { prisma } from "../prisma.js";
import { badRequest, conflict, notFound } from "../lib/httpError.js";
import { Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { findAccessibleProject, requireId } from "./projectService.js";
import { sharedProject } from "./lifecycleService.js";

/**
 * Feedback on a shared preview: anyone with the link (no account) can pin a
 * note to a spot on a page, if the owner allows it. The project's people see
 * the notes, hand them to the AI, and mark them done.
 */

export const MAX_COMMENT_BODY = 1000;
export const MAX_AUTHOR_NAME = 60;
export const MAX_OPEN_COMMENTS = 300;
const MAX_ELEMENT = 200;
const SHOWN_ON_LINK = 100;

const cleanText = (value, max) => (typeof value === "string" ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max) : "");

function cleanRoute(value) {
  if (typeof value !== "string" || !value) return "/";
  return /^\/[A-Za-z0-9._~\-/]{0,200}$/.test(value) ? value : "/";
}

function finiteBetween(value, min, max) {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

/** A comment as people with the link see it: no ids of who resolved it, no share. */
function linkComment(row) {
  return {
    id: row.id,
    authorName: row.authorName,
    body: row.body,
    route: row.route,
    x: row.x,
    y: row.y,
    viewportWidth: row.viewportWidth,
    createdAt: row.createdAt,
  };
}

/** A comment as the project's people see it. */
function projectComment(row) {
  return {
    ...linkComment(row),
    element: row.element,
    versionNumber: row.versionNumber,
    resolvedAt: row.resolvedAt,
    fromLink: Boolean(row.shareId),
  };
}

/** The open comments shown on a share link (null when feedback is off). */
export async function linkComments(share) {
  if (!share.allowComments) return null;
  const rows = await prisma.projectComment.findMany({
    where: { projectId: share.projectId, resolvedAt: null },
    orderBy: { createdAt: "asc" },
    take: SHOWN_ON_LINK,
  });
  return rows.map(linkComment);
}

/** Someone with the link leaves feedback. */
export async function addLinkComment(token, body) {
  const share = await sharedProject(token);
  if (!share.allowComments) throw httpForbiddenComments();
  const authorName = cleanText(body?.name, MAX_AUTHOR_NAME);
  const text = cleanText(body?.body, MAX_COMMENT_BODY + 1);
  if (!authorName) throw badRequest("Add your name so they know who it's from.");
  if (!text) throw badRequest("Write your feedback first.");
  if (text.length > MAX_COMMENT_BODY) throw badRequest(`Feedback can be at most ${MAX_COMMENT_BODY} characters.`);
  const open = await prisma.projectComment.count({ where: { projectId: share.projectId, resolvedAt: null } });
  if (open >= MAX_OPEN_COMMENTS) throw conflict("This project has a lot of feedback waiting. Try again once some is done.");
  const latest = await prisma.projectVersion.findFirst({ where: { projectId: share.projectId }, orderBy: { number: "desc" }, select: { number: true } });
  const row = await prisma.projectComment.create({
    data: {
      projectId: share.projectId,
      shareId: share.id,
      authorName,
      body: text,
      route: cleanRoute(body?.route),
      x: finiteBetween(body?.x, 0, 1),
      y: finiteBetween(body?.y, 0, 1_000_000),
      viewportWidth: Number.isInteger(body?.width) && body.width > 0 && body.width < 10_000 ? body.width : null,
      element: cleanText(body?.element, MAX_ELEMENT) || null,
      versionNumber: latest?.number ?? null,
    },
  });
  return linkComment(row);
}

function httpForbiddenComments() {
  const error = badRequest("Feedback is turned off for this link.");
  error.status = 403;
  return error;
}

/** The project's feedback, newest first: open ones, or all with `status=all`. */
export async function listComments(access, projectId, { status } = {}) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  const rows = await prisma.projectComment.findMany({
    where: { projectId, ...(status === "all" ? {} : { resolvedAt: null }) },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return rows.map(projectComment);
}

async function findComment(access, projectId, commentId) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  requireId(commentId, "comment");
  const row = await prisma.projectComment.findFirst({ where: { id: commentId, projectId } });
  if (!row) throw notFound("Feedback not found");
  return row;
}

/** Marks feedback done (or not done again). */
export async function setCommentResolved(access, projectId, commentId, body) {
  if (typeof body?.resolved !== "boolean") throw badRequest('Send { "resolved": true } or false');
  await findComment(access, projectId, commentId);
  const row = await prisma.projectComment.update({
    where: { id: commentId },
    data: body.resolved ? { resolvedAt: new Date(), resolvedById: access.user.id } : { resolvedAt: null, resolvedById: null },
  });
  return projectComment(row);
}

export async function deleteComment(access, projectId, commentId) {
  await findComment(access, projectId, commentId);
  await prisma.projectComment.delete({ where: { id: commentId } });
  await recordAudit(access, AuditAction.COMMENT_DELETED, { projectId, targetType: "comment", targetId: commentId });
}

/** Turns feedback on the share link on or off. */
export async function setLinkComments(access, projectId, body) {
  if (typeof body?.allowComments !== "boolean") throw badRequest('Send { "allowComments": true } or false');
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const { count } = await prisma.projectShare.updateMany({ where: { projectId, revokedAt: null }, data: { allowComments: body.allowComments } });
  if (!count) throw notFound("This project has no share link.");
}
