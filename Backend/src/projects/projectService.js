import { ProjectStatus, ProjectVersionSource } from "../generated/prisma/client.ts";
import { prisma } from "../prisma.js";
import { badRequest, conflict, httpError, notFound } from "../lib/httpError.js";
import { isValidJobId } from "../jobs/generationValidation.js";
import { submitGenerationJob } from "../jobs/generationService.js";
import { deleteStoredFile, readStoredFile, saveImage } from "../storage/assetStorage.js";
import { validateAssetLabel, validateCreateProject, validateOriginalName } from "./projectValidation.js";
import { createProjectVersion, loadVersionFiles } from "./versionStore.js";
import {
  GeneratedOutputError,
  normaliseGeneratedPath,
  splitSourceFiles,
  validateSourceFiles,
} from "../generation/parseFiles.js";

const MAX_ASSETS_PER_PROJECT = 50;

function toPublicAsset(asset) {
  return {
    id: asset.id,
    kind: asset.kind,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    originalName: asset.originalName,
    label: asset.label,
    createdAt: asset.createdAt,
  };
}

function toPublicVersion(version) {
  return {
    id: version.id,
    number: version.number,
    parentId: version.parentId,
    source: version.source,
    prompt: version.prompt,
    generationJobId: version.generationJobId,
    meta: version.meta,
    createdAt: version.createdAt,
    ...(version.files
      ? { files: version.files.map((file) => ({ path: file.path, content: file.content })) }
      : {}),
  };
}

function requireId(id, label) {
  if (!isValidJobId(id)) throw badRequest(`Invalid ${label} ID`);
}

/** Loads a project the user owns, or 404 (never 403, to avoid leaking IDs). */
async function findOwnedProject(user, projectId) {
  requireId(projectId, "project");
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: user.id, archivedAt: null },
  });
  if (!project) throw notFound("Project not found");
  return project;
}

export async function createProject(user, body) {
  const data = validateCreateProject(body);
  return prisma.project.create({ data: { ...data, userId: user.id } });
}

export function listProjects(user) {
  return prisma.project.findMany({
    where: { userId: user.id, archivedAt: null },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
}

export async function getProject(user, projectId) {
  const project = await findOwnedProject(user, projectId);
  const [assets, latestVersion] = await Promise.all([
    prisma.asset.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } }),
    prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" } }),
  ]);
  return {
    ...project,
    assets: assets.map(toPublicAsset),
    latestVersion: latestVersion ? toPublicVersion(latestVersion) : null,
  };
}

export async function uploadAsset(user, projectId, { buffer, originalName, label }) {
  await findOwnedProject(user, projectId);
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw badRequest("Send the image bytes as the request body with an image/* Content-Type");
  }
  const cleanLabel = validateAssetLabel(label);

  const count = await prisma.asset.count({ where: { projectId } });
  if (count >= MAX_ASSETS_PER_PROJECT) {
    throw conflict(`A project can hold at most ${MAX_ASSETS_PER_PROJECT} assets`);
  }

  const stored = await saveImage({ projectId, buffer });
  if (!stored) throw httpError(415, "Only PNG, JPEG, WebP and GIF images are supported");

  try {
    const asset = await prisma.asset.create({
      data: {
        ...stored,
        projectId,
        userId: user.id,
        originalName: validateOriginalName(originalName),
        label: cleanLabel,
      },
    });
    return toPublicAsset(asset);
  } catch (error) {
    await deleteStoredFile(stored.storageKey).catch(() => {});
    throw error;
  }
}

export async function getAssetContent(user, projectId, assetId) {
  await findOwnedProject(user, projectId);
  requireId(assetId, "asset");
  const asset = await prisma.asset.findFirst({ where: { id: assetId, projectId } });
  if (!asset) throw notFound("Asset not found");
  return { asset, buffer: await readStoredFile(asset.storageKey) };
}

export async function startGeneration(user, projectId, body, idempotencyKey) {
  const project = await findOwnedProject(user, projectId);

  const { job, created } = await submitGenerationJob(body, idempotencyKey, {
    userId: user.id,
    projectId: project.id,
    beforeCreate: async (input) => {
      if (input.assetIds) {
        const found = await prisma.asset.count({ where: { projectId, id: { in: input.assetIds } } });
        if (found !== input.assetIds.length) throw badRequest("One or more assets do not belong to this project");
      }
      if (input.baseVersionId) {
        const base = await prisma.projectVersion.count({ where: { projectId, id: input.baseVersionId } });
        if (base !== 1) throw badRequest("baseVersionId does not belong to this project");
      }
    },
  });

  if (created) {
    await prisma.project.update({ where: { id: projectId }, data: { status: ProjectStatus.GENERATING } });
  }
  return { job, created };
}

export async function listVersions(user, projectId) {
  await findOwnedProject(user, projectId);
  const versions = await prisma.projectVersion.findMany({
    where: { projectId },
    orderBy: { number: "desc" },
  });
  return versions.map(toPublicVersion);
}

/** `versionId` may be a version UUID or "latest". */
export async function getVersion(user, projectId, versionId) {
  await findOwnedProject(user, projectId);
  if (versionId !== "latest") requireId(versionId, "version");

  const version = await prisma.projectVersion.findFirst({
    where: versionId === "latest" ? { projectId } : { id: versionId, projectId },
    orderBy: { number: "desc" },
    include: { files: { orderBy: { path: "asc" } } },
  });
  if (!version) throw notFound("Version not found");
  return toPublicVersion(version);
}

/**
 * Saves code edited by hand as a new version. `files` is the complete set of
 * src/ files; scaffold files are carried over from the base version.
 */
export async function saveManualVersion(user, projectId, body) {
  const project = await findOwnedProject(user, projectId);
  // A running job would put its own version on top of this one and the
  // project would be marked READY while it is still generating.
  if (project.status === ProjectStatus.GENERATING) {
    throw conflict("Wait for the running generation to finish before saving");
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Request body must be a JSON object");
  }
  const { baseVersionId, files } = body;
  requireId(baseVersionId, "base version");
  if (files === null || typeof files !== "object" || Array.isArray(files)) {
    throw badRequest("files must be an object of { path: contents }");
  }

  const baseFiles = await loadVersionFiles(projectId, baseVersionId);
  if (!baseFiles) throw badRequest("baseVersionId does not belong to this project");
  const base = splitSourceFiles(baseFiles);

  let source;
  try {
    const normalised = {};
    for (const [rawPath, content] of Object.entries(files)) {
      const filePath = normaliseGeneratedPath(rawPath);
      if (filePath in normalised) throw new GeneratedOutputError(`Duplicate file path: ${filePath}`);
      normalised[filePath] = content;
    }
    source = validateSourceFiles(normalised, { complete: true });
  } catch (error) {
    if (error instanceof GeneratedOutputError) throw badRequest(error.message);
    throw error;
  }

  const unchanged = Object.keys(source).length === Object.keys(base.source).length &&
    Object.entries(source).every(([filePath, content]) => base.source[filePath] === content);
  if (unchanged) throw conflict("No changes to save");

  const saved = { ...base.scaffold, ...source };
  const version = await createProjectVersion({
    projectId,
    parentId: baseVersionId,
    source: ProjectVersionSource.MANUAL_EDIT,
    createdById: user.id,
    files: saved,
  });
  // Same shape as getVersion, built from what was just written.
  const fileList = Object.keys(saved).sort().map((filePath) => ({ path: filePath, content: saved[filePath] }));
  return toPublicVersion({ ...version, files: fileList });
}
