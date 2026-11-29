import { GenerationJobStatus, ProjectStatus, ProjectVersionSource } from "../generated/prisma/client.ts";
import { prisma } from "../prisma.js";
import { badRequest, conflict, httpError, notFound } from "../lib/httpError.js";
import { isValidJobId } from "../jobs/generationValidation.js";
import { submitGenerationJob, toPublicJob } from "../jobs/generationService.js";
import { deleteStoredFile, readStoredFile, saveImage } from "../storage/assetStorage.js";
import { validateAssetLabel, validateCreateProject, validateOriginalName } from "./projectValidation.js";
import { createProjectVersion, loadVersionFiles } from "./versionStore.js";
import { createZip } from "./zip.js";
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

/**
 * `access` describes the caller (see auth/currentUser.js accessFrom):
 * { user, organizationId, role }. organizationId is the team selected in
 * Clerk's organization switcher, or null for the personal workspace.
 *
 * A caller sees exactly the projects of their current workspace:
 * - personal: projects they own that belong to no team;
 * - team: every project of that team (Clerk vouches for membership).
 */
export function workspaceFilter(access) {
  return access.organizationId
    ? { organizationId: access.organizationId }
    : { organizationId: null, userId: access.user.id };
}

/** Loads a project in the caller's workspace, or 404 (never 403, to avoid leaking IDs). */
async function findAccessibleProject(access, projectId) {
  requireId(projectId, "project");
  const project = await prisma.project.findFirst({
    where: { id: projectId, archivedAt: null, ...workspaceFilter(access) },
  });
  if (!project) throw notFound("Project not found");
  return project;
}

export async function createProject(access, body) {
  const data = validateCreateProject(body);
  return prisma.project.create({
    data: { ...data, userId: access.user.id, organizationId: access.organizationId ?? null },
  });
}

export async function listProjects(access) {
  const projects = await prisma.project.findMany({
    where: { archivedAt: null, ...workspaceFilter(access) },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  // Lets the dashboard show a Delete button only where it would work.
  return projects.map((project) => ({ ...project, canDelete: canDeleteProject(access, project) }));
}

/** Personal projects: the owner. Team projects: team admins and the creator. */
export function canDeleteProject(access, project) {
  if (!project.organizationId) return project.userId === access.user.id;
  return access.role === "org:admin" || project.userId === access.user.id;
}

/**
 * Removes a project from its workspace (soft delete: archivedAt is set and it
 * disappears from every API). In a team, only admins and the person who
 * created the project may do this.
 */
export async function archiveProject(access, projectId) {
  const project = await findAccessibleProject(access, projectId);
  if (!canDeleteProject(access, project)) {
    throw httpError(403, "Only team admins and the project's creator can delete it");
  }
  rejectWhileGenerating(project, "deleting the project");
  await prisma.project.update({ where: { id: project.id }, data: { archivedAt: new Date() } });
}

const RUNNING_JOB_STATUSES = [GenerationJobStatus.QUEUED, GenerationJobStatus.ACTIVE, GenerationJobStatus.RETRYING];

/** The generation currently running for a project, if any. */
function findRunningJob(projectId, { exceptIdempotencyKey } = {}) {
  return prisma.generationJob.findFirst({
    where: {
      projectId,
      status: { in: RUNNING_JOB_STATUSES },
      // `not` alone would skip rows whose key is NULL (SQL three-valued logic).
      ...(exceptIdempotencyKey
        ? { OR: [{ idempotencyKey: null }, { idempotencyKey: { not: exceptIdempotencyKey } }] }
        : {}),
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function getProject(access, projectId) {
  const project = await findAccessibleProject(access, projectId);
  const [assets, latestVersion, runningJob] = await Promise.all([
    prisma.asset.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } }),
    prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" } }),
    findRunningJob(projectId),
  ]);
  return {
    ...project,
    assets: assets.map(toPublicAsset),
    latestVersion: latestVersion ? toPublicVersion(latestVersion) : null,
    // Lets every team member, not only whoever started it, follow progress.
    activeJob: runningJob ? toPublicJob(runningJob) : null,
  };
}

export async function uploadAsset(access, projectId, { buffer, originalName, label }) {
  await findAccessibleProject(access, projectId);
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
        userId: access.user.id,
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

export async function getAssetContent(access, projectId, assetId) {
  await findAccessibleProject(access, projectId);
  requireId(assetId, "asset");
  const asset = await prisma.asset.findFirst({ where: { id: assetId, projectId } });
  if (!asset) throw notFound("Asset not found");
  return { asset, buffer: await readStoredFile(asset.storageKey) };
}

export async function startGeneration(access, projectId, body, idempotencyKey) {
  const project = await findAccessibleProject(access, projectId);

  const { job, created } = await submitGenerationJob(body, idempotencyKey, {
    userId: access.user.id,
    projectId: project.id,
    beforeCreate: async (input) => {
      // One generation at a time per project. In a team, two members' AI edits
      // would otherwise each start from the version they had open, and the
      // later result would silently drop the earlier one's changes. A retry
      // of the same request (same Idempotency-Key) still returns its job.
      if (await findRunningJob(projectId, { exceptIdempotencyKey: idempotencyKey })) {
        throw conflict("A generation is already running for this project. Wait for it to finish, then try again.");
      }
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

export async function listVersions(access, projectId) {
  await findAccessibleProject(access, projectId);
  const versions = await prisma.projectVersion.findMany({
    where: { projectId },
    orderBy: { number: "desc" },
  });
  return versions.map(toPublicVersion);
}

/** `versionId` may be a version UUID or "latest". */
export async function getVersion(access, projectId, versionId) {
  await findAccessibleProject(access, projectId);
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
export async function saveManualVersion(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId);
  rejectWhileGenerating(project, "saving");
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
    createdById: access.user.id,
    files: saved,
  });
  return toPublicVersionWithFiles(version, saved);
}

/**
 * Makes an older version current again by copying its files into a new
 * ROLLBACK version. History is never rewritten: the versions in between
 * stay, and the restore can itself be undone by restoring again.
 */
export async function restoreVersion(access, projectId, versionId) {
  const project = await findAccessibleProject(access, projectId);
  rejectWhileGenerating(project, "restoring a version");
  requireId(versionId, "version");

  const [target, latest] = await Promise.all([
    prisma.projectVersion.findFirst({ where: { id: versionId, projectId }, include: { files: true } }),
    prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" }, select: { id: true } }),
  ]);
  if (!target) throw notFound("Version not found");
  if (target.id === latest?.id) throw conflict("This is already the latest version");

  const files = Object.fromEntries(target.files.map((file) => [file.path, file.content]));
  const version = await createProjectVersion({
    projectId,
    parentId: target.id,
    source: ProjectVersionSource.ROLLBACK,
    createdById: access.user.id,
    meta: { restoredFromId: target.id, restoredFromNumber: target.number },
    files,
  });
  return toPublicVersionWithFiles(version, files);
}

/**
 * Packs a version as a ZIP that runs on its own: `npm install && npm run dev`.
 * Files sit in one top-level folder so unzipping doesn't spill into the
 * current directory. `versionId` may be "latest".
 */
export async function exportVersion(access, projectId, versionId) {
  const project = await findAccessibleProject(access, projectId);
  if (versionId !== "latest") requireId(versionId, "version");
  const version = await prisma.projectVersion.findFirst({
    where: versionId === "latest" ? { projectId } : { id: versionId, projectId },
    orderBy: { number: "desc" },
    include: { files: { orderBy: { path: "asc" } } },
  });
  if (!version) throw notFound("Version not found");

  const folder = `${slugify(project.name)}-v${version.number}`;
  const entries = version.files.map((file) => ({ path: `${folder}/${file.path}`, content: file.content }));
  if (!version.files.some((file) => file.path === "README.md")) {
    entries.push({ path: `${folder}/README.md`, content: exportReadme(project, version) });
  }
  return { filename: `${folder}.zip`, buffer: createZip(entries, { modifiedAt: version.createdAt }) };
}

/** ASCII-only, so it is safe in file names and the Content-Disposition header. */
function slugify(name) {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/, "");
  return slug || "project";
}

function exportReadme(project, version) {
  return `# ${project.name}

Exported from Visual2Code (version ${version.number}, ${version.createdAt.toISOString().slice(0, 10)}).
A React + Vite + Tailwind CSS project.

## Run it

\`\`\`bash
npm install
npm run dev
\`\`\`

Then open the URL Vite prints (usually http://localhost:5173).

## Build for production

\`\`\`bash
npm run build
\`\`\`

The static site is written to \`dist/\`.
`;
}

function rejectWhileGenerating(project, action) {
  // A running job would put its own version on top of this one and the
  // project would be marked READY while it is still generating.
  if (project.status === ProjectStatus.GENERATING) {
    throw conflict(`Wait for the running generation to finish before ${action}`);
  }
}

/** Same shape as getVersion, built from files already in memory. */
function toPublicVersionWithFiles(version, files) {
  const list = Object.keys(files).sort().map((filePath) => ({ path: filePath, content: files[filePath] }));
  return toPublicVersion({ ...version, files: list });
}
