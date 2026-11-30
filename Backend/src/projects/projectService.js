import { GenerationJobStatus, ProjectStatus, ProjectVersionSource } from "../generated/prisma/client.ts";
import { getGenerationQueue } from "../queues/generationQueue.js";
import { prisma } from "../prisma.js";
import { badRequest, conflict, httpError, notFound } from "../lib/httpError.js";
import { isValidJobId } from "../jobs/generationValidation.js";
import { submitGenerationJob, toPublicJob } from "../jobs/generationService.js";
import { deleteStoredFile, readStoredFile, saveImage } from "../storage/assetStorage.js";
import { validateAssetLabel, validateCreateProject, validateOriginalName } from "./projectValidation.js";
import { createProjectVersion, loadVersionFiles } from "./versionStore.js";
import { createZip } from "./zip.js";
import { BUSINESS_TYPES, seoSettingsOf, validateSeoSettings } from "../seo/seoSettings.js";
import { prerenderProject } from "../seo/prerender.js";
import { AUDIT_FACTS_VERSION, collectPageFacts, fixInstructions, scoreAudit } from "../seo/audit.js";
import { findBrowser } from "../generation/renderPreview.js";
import { projectStackInfo, stackOfProject } from "../stacks/index.js";
import { validateStackChoice } from "./projectValidation.js";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";

const log = logger.child({ component: "projects" });
import { assertCan, can, Permission, projectPermissions } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { resolveAiChoice } from "../ai/resolve.js";
import { workspaceCredentialIds } from "../ai/credentials.js";
import { assertWithinBudget } from "../usage/usageService.js";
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

// Page facts are only for the score (see getVersionAudit).
function publicMeta(meta) {
  if (!meta?.pageFacts) return meta;
  const { pageFacts, ...rest } = meta;
  return rest;
}

function toPublicVersion(version) {
  return {
    id: version.id,
    number: version.number,
    parentId: version.parentId,
    source: version.source,
    prompt: version.prompt,
    generationJobId: version.generationJobId,
    meta: publicMeta(version.meta),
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

/**
 * Loads a project in the caller's workspace and checks they may do
 * `permission` on it (see auth/permissions.js). Outside the workspace: 404,
 * never 403, to avoid leaking IDs. Inside but not allowed: 403.
 */
export async function findAccessibleProject(access, projectId, permission = Permission.PROJECT_READ) {
  requireId(projectId, "project");
  const project = await prisma.project.findFirst({
    where: { id: projectId, archivedAt: null, ...workspaceFilter(access) },
  });
  if (!project) throw notFound("Project not found");
  assertCan(access, permission, project);
  return project;
}

export async function createProject(access, body) {
  assertCan(access, Permission.PROJECT_CREATE);
  const data = validateCreateProject(body);
  const project = await prisma.project.create({
    data: { ...data, userId: access.user.id, organizationId: access.organizationId ?? null },
  });
  await recordAudit(access, AuditAction.PROJECT_CREATED, { projectId: project.id, metadata: { name: project.name, stack: body?.stack ?? null } });
  return { ...project, ...projectStackInfo(project) };
}

/**
 * Changes the stack ("auto", "react", "html"…) of a project that has no
 * version yet. After the first version the code is in that stack, so it
 * stays: start a new project to use another.
 */
export async function setProjectStack(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  rejectWhileGenerating(project, "changing the stack");
  const { framework, stackSettings } = validateStackChoice(body?.stack);
  if (await prisma.projectVersion.count({ where: { projectId } })) {
    throw conflict("The stack can't be changed once the project has code. Start a new project to use another stack.");
  }
  const updated = await prisma.project.update({
    where: { id: project.id },
    data: { framework, settings: { ...(project.settings ?? {}), stack: stackSettings } },
  });
  return { ...updated, ...projectStackInfo(updated) };
}

export async function listProjects(access) {
  const projects = await prisma.project.findMany({
    where: { archivedAt: null, ...workspaceFilter(access) },
    orderBy: { updatedAt: "desc" },
    take: 100,
  });
  // Lets the dashboard show only the actions that would work.
  return projects.map((project) => ({
    ...project,
    ...projectStackInfo(project),
    canDelete: can(access, Permission.PROJECT_DELETE, project),
    permissions: projectPermissions(access, project),
  }));
}

/**
 * Removes a project from its workspace (soft delete: archivedAt is set and it
 * disappears from every API). In a team, only admins and the person who
 * created the project may do this.
 */
export async function archiveProject(access, projectId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_DELETE);
  rejectWhileGenerating(project, "deleting the project");
  await prisma.project.update({ where: { id: project.id }, data: { archivedAt: new Date() } });
  await recordAudit(access, AuditAction.PROJECT_DELETED, { projectId: project.id, metadata: { name: project.name } });
}

const RUNNING_JOB_STATUSES = [GenerationJobStatus.QUEUED, GenerationJobStatus.ACTIVE, GenerationJobStatus.RETRYING];

/** The generation currently running for a project, if any. */
function findRunningJob(projectId, { exceptIdempotencyKey } = {}) {
  return prisma.generationJob.findFirst({
    where: {
      projectId,
      // Comparison runs don't block or show as the project's generation.
      type: "generation",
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
    ...projectStackInfo(project),
    assets: assets.map(toPublicAsset),
    latestVersion: latestVersion ? toPublicVersion(latestVersion) : null,
    // Lets every team member, not only whoever started it, follow progress.
    activeJob: runningJob ? toPublicJob(runningJob) : null,
    // What the caller may do here, for the UI; the API checks each action.
    permissions: projectPermissions(access, project),
  };
}

export async function uploadAsset(access, projectId, { buffer, originalName, label }) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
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
    await recordAudit(access, AuditAction.ASSET_UPLOADED, {
      projectId,
      targetType: "asset",
      targetId: asset.id,
      metadata: { mimeType: asset.mimeType, sizeBytes: asset.sizeBytes, label: asset.label },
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
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  // Fix the AI and whose key pays now (the default, if none was named), so
  // the job runs with exactly what was chosen even if settings change while
  // it waits. The workspace's own key wins over the platform's.
  let ai = null;
  if (body !== null && typeof body === "object" && !Array.isArray(body)) {
    const hasImages = Array.isArray(body.assetIds) && body.assetIds.length > 0;
    const requested = body.ai !== null && typeof body.ai === "object" ? body.ai : undefined;
    ai = resolveAiChoice(requested, { hasImages, connected: await workspaceCredentialIds(access) });
    // Monthly limits: the allowance on platform keys, and the workspace's own.
    // A retry of a request that already made its job gets that job back
    // (below) even if the limit has been reached since.
    const retry = typeof idempotencyKey === "string"
      && await prisma.generationJob.count({ where: { idempotencyKey, userId: access.user.id, projectId: project.id } });
    if (!retry) await assertWithinBudget(access, ai);
  }

  const { job, created } = await submitGenerationJob(body, idempotencyKey, {
    userId: access.user.id,
    projectId: project.id,
    ...(ai ? { inputOverrides: { ai } } : {}),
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
    await recordAudit(access, AuditAction.GENERATION_STARTED, {
      projectId,
      targetType: "job",
      targetId: job.id,
      // The prompt itself stays in the job; the log notes only what kind of run it was.
      metadata: {
        edit: Boolean(body?.baseVersionId),
        imageCount: body?.assetIds?.length ?? 0,
        ai: ai ? { provider: ai.provider, model: ai.model, keySource: ai.keySource } : null,
      },
    });
  }
  return { job, created };
}

/**
 * Cancels a project's generation. Anyone who may edit the project can, so a
 * teammate can stop a run that's no longer wanted. A job still waiting in
 * the queue is removed at once; a running one is flagged and the worker
 * stops the AI call within about a second (generationProcessor.js).
 */
export async function cancelProjectGeneration(access, projectId, jobId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  requireId(jobId, "job");
  const record = await prisma.generationJob.findFirst({ where: { id: jobId, projectId: project.id } });
  if (!record) throw notFound("Generation not found");
  if ([GenerationJobStatus.COMPLETED, GenerationJobStatus.FAILED, GenerationJobStatus.CANCELLED].includes(record.status)) {
    throw conflict("This generation has already finished");
  }

  await prisma.generationJob.update({ where: { id: record.id }, data: { cancelRequestedAt: new Date() } });
  await recordAudit(access, AuditAction.GENERATION_CANCELLED, { projectId, targetType: "job", targetId: record.id });

  // Not started yet: take it off the queue and finish it here.
  if (record.status !== GenerationJobStatus.ACTIVE && await removeWaitingJob(record.id)) {
    await prisma.generationJob.update({
      where: { id: record.id },
      data: { status: GenerationJobStatus.CANCELLED, completedAt: new Date() },
    });
    if (record.type !== "comparison") {
      const hasVersion = await prisma.projectVersion.count({ where: { projectId } });
      await prisma.project.update({ where: { id: projectId }, data: { status: hasVersion ? ProjectStatus.READY : ProjectStatus.DRAFT } });
    }
  }
  return toPublicJob(await prisma.generationJob.findUniqueOrThrow({ where: { id: record.id } }));
}

/** Removes a job that is still waiting (or waiting to retry); false if it's already running. */
async function removeWaitingJob(jobId) {
  try {
    const queued = await getGenerationQueue().getJob(jobId);
    if (!queued) return true; // Never queued, or already gone: nothing will run it.
    const state = await queued.getState();
    if (!["waiting", "delayed", "prioritized", "paused"].includes(state)) return false;
    await queued.remove();
    return true;
  } catch {
    return false; // The worker sees the flag instead.
  }
}

/** The project's SEO settings, with the choices the form offers. */
export async function getSeoSettings(access, projectId) {
  const project = await findAccessibleProject(access, projectId);
  return {
    settings: seoSettingsOf(project),
    businessTypes: Object.entries(BUSINESS_TYPES).map(([id, type]) => ({ id, label: type.label })),
  };
}

/** Saves the SEO form. From now on the AI won't change these settings. */
export async function saveSeoSettings(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const settings = { ...validateSeoSettings(body, seoSettingsOf(project)), source: "user", updatedAt: new Date().toISOString() };
  await prisma.project.update({ where: { id: project.id }, data: { settings: { ...(project.settings ?? {}), seo: settings } } });
  await recordAudit(access, AuditAction.SEO_UPDATED, { projectId, metadata: { title: settings.title } });
  return { settings, businessTypes: Object.entries(BUSINESS_TYPES).map(([id, type]) => ({ id, label: type.label })) };
}

/**
 * The SEO / accessibility / speed score of a version: scores, every check,
 * and `fixPrompt`, the instructions for an AI edit that fixes the code
 * problems. Versions made before scoring existed, or by hand, are checked
 * now (needs a browser) and the result is kept.
 */
export async function getVersionAudit(access, projectId, versionId) {
  const project = await findAccessibleProject(access, projectId);
  if (versionId !== "latest") requireId(versionId, "version");
  const version = await prisma.projectVersion.findFirst({
    where: versionId === "latest" ? { projectId } : { id: versionId, projectId },
    orderBy: { number: "desc" },
  });
  if (!version) throw notFound("Version not found");

  let facts = version.meta?.pageFacts;
  if (facts?.version !== AUDIT_FACTS_VERSION) {
    const browser = findBrowser(env.chromiumPath);
    if (!browser) throw httpError(503, "Scoring isn't available on this server (no browser installed)");
    const files = await loadVersionFiles(projectId, version.id);
    try {
      facts = await collectPageFacts(files, { executablePath: browser, stack: stackOfProject(project) });
    } catch (error) {
      log.warn("Could not check the page for the score", { projectId, versionId: version.id, error: error?.message });
      throw httpError(422, "This version couldn't be opened in a browser to check it");
    }
    await prisma.projectVersion.update({ where: { id: version.id }, data: { meta: { ...(version.meta ?? {}), pageFacts: facts } } });
  }

  const report = scoreAudit(facts, seoSettingsOf(project));
  return { versionId: version.id, versionNumber: version.number, checkedAt: facts.collectedAt, ...report, fixPrompt: fixInstructions(report) };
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
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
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
  const { rules } = stackOfProject(project);
  const base = splitSourceFiles(baseFiles, rules);

  let source;
  try {
    const normalised = {};
    for (const [rawPath, content] of Object.entries(files)) {
      const filePath = normaliseGeneratedPath(rawPath, rules);
      if (filePath in normalised) throw new GeneratedOutputError(`Duplicate file path: ${filePath}`);
      normalised[filePath] = content;
    }
    source = validateSourceFiles(normalised, { complete: true, rules });
  } catch (error) {
    if (error instanceof GeneratedOutputError) throw badRequest(error.message);
    throw error;
  }

  const unchanged = Object.keys(source).length === Object.keys(base.source).length &&
    Object.entries(source).every(([filePath, content]) => base.source[filePath] === content);
  if (unchanged) throw conflict("No changes to save");

  // The stack's current fixed files, as for AI versions (pipeline.js).
  const saved = { ...splitSourceFiles(stackOfProject(project).scaffold, rules).scaffold, ...source };
  const version = await createProjectVersion({
    projectId,
    parentId: baseVersionId,
    source: ProjectVersionSource.MANUAL_EDIT,
    createdById: access.user.id,
    files: saved,
  });
  await recordAudit(access, AuditAction.VERSION_SAVED, {
    projectId, targetType: "version", targetId: version.id, metadata: { number: version.number, fileCount: Object.keys(source).length },
  });
  return toPublicVersionWithFiles(version, saved);
}

/**
 * Makes an older version current again by copying its files into a new
 * ROLLBACK version. History is never rewritten: the versions in between
 * stay, and the restore can itself be undone by restoring again.
 */
export async function restoreVersion(access, projectId, versionId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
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
  await recordAudit(access, AuditAction.VERSION_RESTORED, {
    projectId, targetType: "version", targetId: version.id, metadata: { number: version.number, restoredFromNumber: target.number },
  });
  return toPublicVersionWithFiles(version, files);
}

/**
 * Packs a version as a ZIP that runs on its own: `npm install && npm run dev`.
 * Files sit in one top-level folder so unzipping doesn't spill into the
 * current directory. `versionId` may be "latest".
 */
const MAX_PRERENDERED_PAGES = 10;

export async function exportVersion(access, projectId, versionId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EXPORT);
  if (versionId !== "latest") requireId(versionId, "version");
  const version = await prisma.projectVersion.findFirst({
    where: versionId === "latest" ? { projectId } : { id: versionId, projectId },
    orderBy: { number: "desc" },
    include: { files: { orderBy: { path: "asc" } } },
  });
  if (!version) throw notFound("Version not found");

  const folder = `${slugify(project.name)}-v${version.number}`;
  const files = Object.fromEntries(version.files.map((file) => [file.path, file.content]));

  // SEO: pre-rendered markup and a social image (when a browser is
  // available), then the head tags, robots.txt, sitemap and favicon from the
  // project's SEO settings (src/seo/seoFiles.js).
  const settings = seoSettingsOf(project);
  const stack = stackOfProject(project);
  // A multi-page React or Vue site: every page is pre-rendered (up to
  // MAX_PRERENDERED_PAGES), and a build step writes one HTML file per page.
  const routes = stack.routes(files);
  let prerendered = { html: "", socialImage: null };
  const pages = [];
  const browser = findBrowser(env.chromiumPath);
  if (browser) {
    try {
      prerendered = await prerenderProject(files, { executablePath: browser, stack });
    } catch (error) {
      log.warn("Export without pre-rendering: the page couldn't be rendered", { projectId, error: error?.message });
    }
  }
  if (stack.prerender) {
    for (const route of routes.filter((r) => r !== "/").slice(0, MAX_PRERENDERED_PAGES)) {
      let html = "";
      if (browser) {
        try {
          html = (await prerenderProject(files, { executablePath: browser, stack, route })).html;
        } catch (error) {
          log.warn("A page couldn't be pre-rendered", { projectId, route, error: error?.message });
        }
      }
      pages.push({ path: route, html });
    }
  }
  const socialImagePath = prerendered.socialImage && !settings.socialImageUrl ? "/og-image.jpg" : "";
  Object.assign(files, stack.seoFiles(files, settings, { prerendered: prerendered.html, socialImagePath, routes, pages }));

  const entries = Object.entries(files).map(([filePath, content]) => ({ path: `${folder}/${filePath}`, content }));
  if (socialImagePath) entries.push({ path: `${folder}/public/og-image.jpg`, content: prerendered.socialImage });
  if (!files["README.md"]) {
    entries.push({ path: `${folder}/README.md`, content: exportReadme(project, version, { prerendered: Boolean(prerendered.html), settings, stack, routes }) });
  }
  const buffer = createZip(entries, { modifiedAt: version.createdAt });
  await recordAudit(access, AuditAction.PROJECT_EXPORTED, {
    projectId, targetType: "version", targetId: version.id, metadata: { number: version.number },
  });
  return { filename: `${folder}.zip`, buffer };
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

function exportReadme(project, version, { prerendered = false, settings, stack, routes = ["/"] } = {}) {
  const seoNotes = [
    routes.length > 1 && stack?.id !== "html"
      ? `- The site has ${routes.length} pages (${routes.join(", ")}). \`npm run build\` also writes \`dist/<page>/index.html\` for each one (scripts/write-pages.mjs), with its own title, description and pre-rendered content, so every page works as a direct link on any static host.`
      : null,
    stack?.id === "html"
      ? "- Every page has the title, description, social preview (Open Graph / Twitter) tags, structured data (JSON-LD) and favicon, from the project's SEO settings in Visual2Code."
      : "- `index.html` has the page title, description, social preview (Open Graph / Twitter) tags, structured data (JSON-LD) and favicon, from the project's SEO settings in Visual2Code.",
    stack?.id === "html"
      ? "- The content is plain HTML, so search engines read it directly."
      : prerendered
        ? "- The page's content is pre-rendered into `index.html`, so search engines see it without running JavaScript."
        : "- The page wasn't pre-rendered in this export; search engines that run JavaScript still see it.",
    settings?.url
      ? `- \`public/robots.txt\` and \`public/sitemap.xml\` (all ${routes.length} page${routes.length === 1 ? "" : "s"}) point at ${settings.url}.`
      : "- Set the website address in Visual2Code's SEO settings to get a sitemap, canonical URL and absolute social image links.",
  ].filter(Boolean).join("\n");
  return `# ${project.name}

Exported from Visual2Code (version ${version.number}, ${version.createdAt.toISOString().slice(0, 10)}).
${{ html: "A plain HTML + Tailwind CSS site, built with Vite.", vue: "A Vue + Vite + Tailwind CSS project." }[stack?.id] ?? "A React + Vite + Tailwind CSS project."}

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

## Search engines

${seoNotes}
`;
}

export function rejectWhileGenerating(project, action) {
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
