import { randomBytes } from "node:crypto";
import { ProjectStatus } from "../generated/prisma/client.ts";
import { prisma } from "../prisma.js";
import { badRequest, notFound } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { Permission, assertCan, can, projectPermissions } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { deleteStoredFile, readStoredFile, saveFile } from "../storage/assetStorage.js";
import { projectStackInfo } from "../stacks/index.js";
import { createProjectVersion, loadVersionFiles } from "./versionStore.js";
import { findAccessibleProject, requireId, toPublicAsset, workspaceFilter } from "./projectService.js";
import { SITE_KINDS } from "../assets/assetStore.js";
import { linkComments } from "./feedbackService.js";

const log = logger.child({ component: "project-lifecycle" });

/**
 * A project's life beyond editing: copying it, bringing back a deleted one,
 * and sharing a read-only link to its preview.
 */

const MAX_NAME = 120;
const DELETED_LISTED = 50;

/* ------------------------------------------------------------------ */
/* Duplicate                                                           */
/* ------------------------------------------------------------------ */

const extensionOf = (storageKey) => storageKey.split(".").pop();

/** Copies one stored file to the new project; returns its new storage key. */
async function copyStored(storageKey, projectId, saved) {
  const copy = await saveFile({ projectId, buffer: await readStoredFile(storageKey), ext: extensionOf(storageKey) });
  saved.push(copy.storageKey);
  return copy.storageKey;
}

/**
 * Makes a new project in the same workspace from this one: the newest
 * version's code (as the copy's first version), its settings (stack, SEO…),
 * and every uploaded file (reference images and PDFs, logos, fonts). Not
 * copied: the version history, GitHub link, publishing, chat and share
 * link. The copy belongs to whoever made it.
 */
export async function duplicateProject(access, projectId, body = {}) {
  const source = await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  assertCan(access, Permission.PROJECT_CREATE);
  if (body !== null && typeof body !== "object") throw badRequest("Request body must be a JSON object");
  const wanted = typeof body?.name === "string" ? body.name.trim() : "";
  if (wanted.length > MAX_NAME) throw badRequest(`name must be at most ${MAX_NAME} characters`);
  const name = wanted || `${source.name} (copy)`.slice(0, MAX_NAME);

  const latest = await prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" } });
  const files = latest ? await loadVersionFiles(projectId, latest.id) : null;
  const assets = await prisma.asset.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } });

  const copy = await prisma.project.create({
    data: {
      name,
      description: source.description,
      framework: source.framework,
      sourceType: source.sourceType,
      status: ProjectStatus.DRAFT,
      // Stack, backend and SEO settings. Nothing in them points at the original.
      settings: source.settings ?? {},
      userId: access.user.id,
      organizationId: access.organizationId ?? null,
    },
  });

  const saved = [];
  try {
    for (const asset of assets) {
      const details = asset.details && typeof asset.details === "object" ? { ...asset.details } : {};
      if (Array.isArray(details.pages)) {
        // A PDF's page pictures are files of their own.
        details.pages = await Promise.all(details.pages.map(async (page) => ({ ...page, storageKey: await copyStored(page.storageKey, copy.id, saved) })));
      }
      await prisma.asset.create({
        data: {
          projectId: copy.id,
          userId: access.user.id,
          kind: asset.kind,
          mimeType: asset.mimeType,
          sizeBytes: asset.sizeBytes,
          sha256: asset.sha256,
          storageKey: await copyStored(asset.storageKey, copy.id, saved),
          originalName: asset.originalName,
          label: asset.label,
          fileName: asset.fileName,
          details,
          createdAt: asset.createdAt,
        },
      });
    }
    if (files) {
      await createProjectVersion({
        projectId: copy.id,
        source: "DUPLICATE",
        prompt: `Copied from "${source.name}" (version ${latest.number})`,
        createdById: access.user.id,
        meta: { copiedFrom: { projectId: source.id, name: source.name, version: latest.number } },
        files,
        endsGeneration: true,
      });
    }
  } catch (error) {
    // Half a copy is worse than none.
    await prisma.project.delete({ where: { id: copy.id } }).catch(() => {});
    await Promise.all(saved.map((key) => deleteStoredFile(key).catch(() => {})));
    log.error("A project couldn't be copied", { projectId, error });
    throw error;
  }

  await recordAudit(access, AuditAction.PROJECT_DUPLICATED, {
    projectId: copy.id, metadata: { from: source.id, fromName: source.name, version: latest?.number ?? null, files: assets.length },
  });
  const created = await prisma.project.findUnique({ where: { id: copy.id } });
  return { ...created, ...projectStackInfo(created), permissions: projectPermissions(access, created) };
}

/* ------------------------------------------------------------------ */
/* Deleted projects                                                    */
/* ------------------------------------------------------------------ */

/**
 * Projects deleted from this workspace that the caller may bring back: the
 * same people who may delete them (in a team, admins and each project's
 * creator). Newest first.
 */
export async function listDeletedProjects(access) {
  const projects = await prisma.project.findMany({
    where: { archivedAt: { not: null }, ...workspaceFilter(access) },
    orderBy: { archivedAt: "desc" },
    take: DELETED_LISTED * 2,
  });
  return projects
    .filter((project) => can(access, Permission.PROJECT_DELETE, project))
    .slice(0, DELETED_LISTED)
    .map((project) => ({ id: project.id, name: project.name, ...projectStackInfo(project), deletedAt: project.archivedAt, updatedAt: project.updatedAt }));
}

/** Brings back a deleted project, as it was. */
export async function restoreProject(access, projectId) {
  requireId(projectId, "project");
  const project = await prisma.project.findFirst({ where: { id: projectId, archivedAt: { not: null }, ...workspaceFilter(access) } });
  if (!project) throw notFound("Deleted project not found");
  assertCan(access, Permission.PROJECT_DELETE, project);
  // A generation that was running when it was deleted never finished.
  const restored = await prisma.project.update({
    where: { id: project.id },
    data: { archivedAt: null, ...(project.status === ProjectStatus.GENERATING ? { status: ProjectStatus.READY } : {}) },
  });
  await recordAudit(access, AuditAction.PROJECT_RESTORED, { projectId: project.id, metadata: { name: project.name } });
  return { ...restored, ...projectStackInfo(restored), permissions: projectPermissions(access, restored) };
}

/* ------------------------------------------------------------------ */
/* Share links                                                         */
/* ------------------------------------------------------------------ */

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{32}$/;
const newToken = () => randomBytes(24).toString("base64url");

const publicShare = (row) => (row
  ? { token: row.token, path: `/s/${row.token}`, createdAt: row.createdAt, viewCount: row.viewCount, lastViewedAt: row.lastViewedAt, allowComments: row.allowComments }
  : null);

const activeShare = (projectId) => prisma.projectShare.findFirst({ where: { projectId, revokedAt: null }, orderBy: { createdAt: "desc" } });

/** The project's active share link, if any. */
export async function getShareLink(access, projectId) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  return { link: publicShare(await activeShare(projectId)) };
}

/**
 * Turns the share link on. With `{ "renew": true }` the old link stops
 * working and a new one is made (for a link that went further than meant).
 */
export async function createShareLink(access, projectId, body = {}) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const current = await activeShare(projectId);
  if (current && body?.renew !== true) return { link: publicShare(current) };
  const row = await prisma.$transaction(async (tx) => {
    await tx.projectShare.updateMany({ where: { projectId, revokedAt: null }, data: { revokedAt: new Date() } });
    return tx.projectShare.create({ data: { projectId, token: newToken(), createdById: access.user.id, allowComments: current?.allowComments ?? true } });
  });
  await recordAudit(access, AuditAction.SHARE_LINK_CREATED, { projectId, targetType: "share_link", targetId: row.id, metadata: { renewed: Boolean(current) } });
  return { link: publicShare(row) };
}

/** Turns the share link off: anyone who has it sees "not available". */
export async function revokeShareLink(access, projectId) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const { count } = await prisma.projectShare.updateMany({ where: { projectId, revokedAt: null }, data: { revokedAt: new Date() } });
  if (count) await recordAudit(access, AuditAction.SHARE_LINK_REVOKED, { projectId, targetType: "share_link" });
}

/** The link's project, if the link still works (not turned off, project not deleted). */
export async function sharedProject(token) {
  if (typeof token !== "string" || !TOKEN_FORMAT.test(token)) throw notFound("This link doesn't work. It may have been turned off.");
  const share = await prisma.projectShare.findUnique({ where: { token }, include: { project: true } });
  if (!share || share.revokedAt || share.project.archivedAt) throw notFound("This link doesn't work. It may have been turned off.");
  return share;
}

/**
 * What a share link shows, to anyone: the project's name and stack, its
 * newest version's files (for the preview), and its site files (logo,
 * fonts…). Nothing else: no chat, prompts, history, people or settings.
 */
export async function viewSharedProject(token) {
  const share = await sharedProject(token);
  const { project } = share;
  const latest = await prisma.projectVersion.findFirst({ where: { projectId: project.id }, orderBy: { number: "desc" }, select: { id: true, number: true, createdAt: true } });
  const [files, assets] = await Promise.all([
    latest ? loadVersionFiles(project.id, latest.id) : null,
    prisma.asset.findMany({ where: { projectId: project.id, kind: { in: SITE_KINDS } }, orderBy: { createdAt: "asc" } }),
  ]);
  // Counted, not awaited: a view must not wait for it.
  prisma.projectShare.update({ where: { id: share.id }, data: { viewCount: { increment: 1 }, lastViewedAt: new Date() } }).catch(() => {});
  const { stack, backend } = projectStackInfo(project);
  return {
    name: project.name,
    stack,
    backend,
    version: latest ? { number: latest.number, createdAt: latest.createdAt } : null,
    files: files ?? null,
    assets: assets.map((asset) => {
      const { id, kind, mimeType, sizeBytes, label, fileName, url, details } = toPublicAsset(asset);
      return { id, kind, mimeType, sizeBytes, label, fileName, url, details };
    }),
    // Open feedback, shown as pins (null: feedback is off for this link).
    comments: await linkComments(share),
  };
}

/** One of the shared project's site files, for its preview. */
export async function sharedAssetContent(token, assetId) {
  const share = await sharedProject(token);
  requireId(assetId, "file");
  const asset = await prisma.asset.findFirst({ where: { id: assetId, projectId: share.projectId, kind: { in: SITE_KINDS } } });
  if (!asset) throw notFound("File not found");
  return { asset, buffer: await readStoredFile(asset.storageKey) };
}

