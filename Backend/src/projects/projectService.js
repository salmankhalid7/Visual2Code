import { GenerationJobStatus, ProjectStatus, ProjectVersionSource } from "../generated/prisma/client.ts";
import { getGenerationQueue } from "../queues/generationQueue.js";
import { prisma } from "../prisma.js";
import { badRequest, conflict, httpError, notFound } from "../lib/httpError.js";
import { isValidJobId } from "../jobs/generationValidation.js";
import { submitGenerationJob, toPublicJob } from "../jobs/generationService.js";
import { deleteStoredFile, readStoredFile, saveFile, saveImage } from "../storage/assetStorage.js";
import {
  addFontsToPage,
  assetUrl,
  fontDetails,
  fontFaceCss,
  FONTS_CSS_FILE,
  imageSize,
  siteFileName,
  sniffSiteFile,
  SUPPORTED_SITE_FILES,
  svgProblem,
} from "../assets/siteAssets.js";
import { loadSiteAssets, referenceProblem, SITE_KINDS } from "../assets/assetStore.js";
import { PdfError, renderPdf } from "../assets/pdfPages.js";
import { CaptureError, captureWebsite } from "../assets/websiteCapture.js";
import { validateAssetLabel, validateCreateProject, validateOriginalName } from "./projectValidation.js";
import { createProjectVersion, loadVersionFiles } from "./versionStore.js";
import { createZip } from "./zip.js";
import { BUSINESS_TYPES, seoSettingsOf, validateSeoSettings } from "../seo/seoSettings.js";
import { prerenderProject } from "../seo/prerender.js";
import { AUDIT_FACTS_VERSION, collectPageFacts, fixInstructions, scoreAudit } from "../seo/audit.js";
import { findBrowser } from "../generation/renderPreview.js";
import { projectStackInfo, stackOfProject } from "../stacks/index.js";
import { BACKEND_README } from "../stacks/backend.js";
import { validateBackendChoice, validateStackChoice } from "./projectValidation.js";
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

// Room for uploads plus the stock photos copied in for the site (src/photos/photoCopies.js).
export const MAX_ASSETS_PER_PROJECT = 150;


export function toPublicAsset(asset) {
  return {
    id: asset.id,
    kind: asset.kind,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    originalName: asset.originalName,
    label: asset.label,
    // Site files: the address the site uses, and image size or font details.
    fileName: asset.fileName ?? null,
    url: asset.fileName ? assetUrl(asset.fileName) : null,
    details: asset.kind === "REFERENCE_PDF"
      ? publicPdfDetails(asset.details)
      : asset.details?.source === "website" ? publicWebsiteDetails(asset.details) : asset.details ?? {},
    createdAt: asset.createdAt,
  };
}

/**
 * How the project's GitHub copy stands, from what's stored (no call to
 * GitHub): "attention" when the last automatic backup couldn't happen,
 * "pending" when the newest version isn't on GitHub yet, else "backed_up".
 */
function githubSummary(repository, latestVersion) {
  const pending = latestVersion ? latestVersion.id !== repository.syncedVersionId : false;
  return {
    repository: `${repository.owner}/${repository.name}`,
    autoPush: repository.autoPush,
    lastSyncedAt: repository.lastSyncedAt,
    problem: repository.lastError ?? null,
    state: repository.lastError ? "attention" : pending ? "pending" : "backed_up",
  };
}

// A PDF's storage keys and text stay on the server.
// A captured website's picture: where it came from, not the page's whole text.
function publicWebsiteDetails(details) {
  const { source, url, finalUrl, title, viewport, width, height, cut, capturedAt } = details;
  return { source, url, finalUrl, title, viewport, width, height, cut, capturedAt };
}

function publicPdfDetails(details) {
  return {
    pageCount: details?.pageCount ?? 0,
    renderedPages: details?.pages?.length ?? 0,
    hasText: Boolean(details?.text),
  };
}

const isPdf = (buffer) => buffer.length > 5 && buffer.toString("ascii", 0, 5) === "%PDF-";

/**
 * A PDF as reference material: renders its first pages to pictures and
 * reads its text (src/assets/pdfPages.js), and stores the file and pictures.
 */
async function storeReferencePdf(projectId, buffer) {
  if (buffer.length > env.maxSiteFileBytes) throw httpError(413, `PDFs can be at most ${formatMb(env.maxSiteFileBytes)}`);
  const browser = findBrowser(env.chromiumPath);
  if (!browser) throw httpError(503, "PDF uploads need Chromium on the server (see the README). Upload screenshots of the pages instead.");
  let rendered;
  try {
    rendered = await renderPdf(buffer, { executablePath: browser, maxPages: env.maxPdfPages });
  } catch (error) {
    if (error instanceof PdfError) throw httpError(422, error.message);
    log.warn("A PDF couldn't be rendered", { projectId, error: error?.message });
    throw httpError(422, "This PDF couldn't be read. Try exporting it again, or upload screenshots of its pages instead.");
  }
  const saved = [];
  try {
    const file = await saveFile({ projectId, buffer, ext: "pdf" });
    saved.push(file.storageKey);
    const pages = [];
    for (const page of rendered.pages) {
      const picture = await saveFile({ projectId, buffer: page.jpeg, ext: "jpg" });
      saved.push(picture.storageKey);
      pages.push({ number: page.number, storageKey: picture.storageKey, width: page.width, height: page.height });
    }
    return {
      stored: { ...file, mimeType: "application/pdf" },
      kind: "REFERENCE_PDF",
      details: { pageCount: rendered.pageCount, pages, text: rendered.text },
      extraKeys: saved.slice(1),
    };
  } catch (error) {
    await Promise.all(saved.map((key) => deleteStoredFile(key).catch(() => {})));
    throw error;
  }
}

// Page facts are only for the score (see getVersionAudit).
function publicMeta(meta) {
  if (!meta?.pageFacts) return meta;
  const { pageFacts, ...rest } = meta;
  return rest;
}

export function toPublicVersion(version) {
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

export function requireId(id, label) {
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
  // The backend can be set along with the stack; left out, it keeps its setting.
  const backendSettings = body?.backend === undefined ? null : validateBackendChoice(body.backend);
  if (await prisma.projectVersion.count({ where: { projectId } })) {
    throw conflict("The stack can't be changed once the project has code. Start a new project to use another stack.");
  }
  const updated = await prisma.project.update({
    where: { id: project.id },
    data: { framework, settings: { ...(project.settings ?? {}), stack: stackSettings, ...(backendSettings ? { backend: backendSettings } : {}) } },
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
  const [assets, latestVersion, runningJob, repository] = await Promise.all([
    prisma.asset.findMany({ where: { projectId }, orderBy: { createdAt: "asc" } }),
    prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" } }),
    findRunningJob(projectId),
    prisma.projectRepository.findUnique({ where: { projectId } }),
  ]);
  return {
    ...project,
    ...projectStackInfo(project),
    assets: assets.map(toPublicAsset),
    latestVersion: latestVersion ? toPublicVersion(latestVersion) : null,
    // A glance at GitHub for the workspace's button; no call to GitHub (the panel makes those).
    github: repository ? githubSummary(repository, latestVersion) : null,
    // Lets every team member, not only whoever started it, follow progress.
    activeJob: runningJob ? toPublicJob(runningJob) : null,
    // What the caller may do here, for the UI; the API checks each action.
    permissions: projectPermissions(access, project),
  };
}

export async function uploadAsset(access, projectId, { buffer, originalName, label, purpose = "reference" }) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  if (purpose !== "reference" && purpose !== "site") throw badRequest('purpose must be "reference" or "site"');
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw badRequest("Send the file's bytes as the request body");
  }
  const cleanName = validateOriginalName(originalName);
  let cleanLabel = validateAssetLabel(label);

  const count = await prisma.asset.count({ where: { projectId } });
  if (count >= MAX_ASSETS_PER_PROJECT) {
    throw conflict(`A project can hold at most ${MAX_ASSETS_PER_PROJECT} files. Delete some you no longer need first.`);
  }

  let stored;
  let site = null;
  let extraKeys = [];
  if (purpose === "reference" && isPdf(buffer)) {
    const pdf = await storeReferencePdf(projectId, buffer);
    stored = pdf.stored;
    extraKeys = pdf.extraKeys;
    site = { kind: pdf.kind, details: pdf.details };
  } else if (purpose === "reference") {
    if (buffer.length > env.maxUploadBytes) throw httpError(413, `Reference images can be at most ${formatMb(env.maxUploadBytes)}`);
    stored = await saveImage({ projectId, buffer });
    if (!stored) throw httpError(415, "Only PNG, JPEG, WebP and GIF images, or PDFs, are supported");
  } else {
    const type = sniffSiteFile(buffer);
    if (!type) throw httpError(415, `This kind of file isn't supported. You can upload ${SUPPORTED_SITE_FILES}.`);
    if (buffer.length > env.maxSiteFileBytes) throw httpError(413, `Files can be at most ${formatMb(env.maxSiteFileBytes)}`);
    if (type.mimeType === "image/svg+xml") {
      const problem = svgProblem(buffer);
      if (problem) throw httpError(415, problem);
    }
    const used = await prisma.asset.aggregate({ where: { projectId, kind: { in: SITE_KINDS } }, _sum: { sizeBytes: true } });
    if ((used._sum.sizeBytes ?? 0) + buffer.length > env.maxProjectAssetBytes) {
      throw conflict(`A project's files can take up at most ${formatMb(env.maxProjectAssetBytes)}. Delete some you no longer need first.`);
    }
    const taken = new Set((await prisma.asset.findMany({ where: { projectId, fileName: { not: null } }, select: { fileName: true } })).map((a) => a.fileName));
    const fileName = siteFileName(cleanName, type.ext, taken);
    let details = {};
    if (type.kind === "IMAGE") details = imageSize(buffer, type.mimeType);
    if (type.kind === "FONT") {
      const font = fontDetails(cleanName ?? fileName);
      details = { weight: font.weight, style: font.style };
      // For fonts the label is the family the code uses.
      cleanLabel = cleanLabel ?? font.family;
    }
    site = { kind: type.kind, fileName, details };
    stored = { ...(await saveFile({ projectId, buffer, ext: type.ext })), mimeType: type.mimeType };
  }

  try {
    const asset = await prisma.asset.create({
      data: {
        ...stored,
        ...(site ?? {}),
        projectId,
        userId: access.user.id,
        originalName: cleanName,
        label: cleanLabel,
      },
    });
    await recordAudit(access, AuditAction.ASSET_UPLOADED, {
      projectId,
      targetType: "asset",
      targetId: asset.id,
      metadata: { kind: asset.kind, mimeType: asset.mimeType, sizeBytes: asset.sizeBytes, label: asset.label },
    });
    return toPublicAsset(asset);
  } catch (error) {
    await Promise.all([stored.storageKey, ...extraKeys].map((key) => deleteStoredFile(key).catch(() => {})));
    // Two uploads with the same name at once: the other one got the name.
    if (error?.code === "P2002") throw conflict("Another file with this name was just uploaded. Try again.");
    throw error;
  }
}

/**
 * "Start from a website's address": screenshots of a public web page at
 * desktop and phone widths become two reference pictures ("desktop",
 * "mobile"), and the page's text comes along for the AI. Then generate as
 * with uploaded screenshots.
 */
export async function captureWebsiteReferences(access, projectId, body) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const count = await prisma.asset.count({ where: { projectId } });
  if (count + 2 > MAX_ASSETS_PER_PROJECT) {
    throw conflict(`A project can hold at most ${MAX_ASSETS_PER_PROJECT} files. Delete some you no longer need first.`);
  }
  const browser = findBrowser(env.chromiumPath);
  if (!browser) throw httpError(503, "Starting from a website needs Chromium on the server (see the README). Upload screenshots instead.");
  let captured;
  try {
    captured = await captureWebsite(body?.url, { executablePath: browser, withMotion: true });
  } catch (error) {
    if (error instanceof CaptureError) throw httpError(422, error.message, { code: "website_capture_failed" });
    log.warn("A website couldn't be captured", { projectId, error: error?.message });
    throw httpError(422, "The website couldn't be captured. Try again, or upload screenshots instead.", { code: "website_capture_failed" });
  }
  const capturedAt = new Date().toISOString();
  const host = new URL(captured.finalUrl || captured.url).hostname.replace(/^www\./, "");
  const saved = [];
  try {
    const created = [];
    for (const shot of captured.shots) {
      const stored = await saveFile({ projectId, buffer: shot.jpeg, ext: "jpg" });
      saved.push(stored.storageKey);
      const asset = await prisma.asset.create({
        data: {
          ...stored,
          mimeType: "image/jpeg",
          kind: "REFERENCE_IMAGE",
          projectId,
          userId: access.user.id,
          originalName: `${host}-${shot.viewport}.jpg`,
          label: shot.viewport,
          details: {
            source: "website",
            url: captured.url,
            finalUrl: captured.finalUrl,
            title: captured.title,
            viewport: shot.viewport,
            width: shot.width,
            height: shot.height,
            cut: shot.cut,
            capturedAt,
            // The page's words travel once, with the desktop picture.
            ...(shot.viewport === "desktop" ? { text: captured.text, textTruncated: captured.textTruncated, ...(captured.motion ? { motion: captured.motion } : {}) } : {}),
          },
        },
      });
      created.push(asset);
    }
    await recordAudit(access, AuditAction.ASSET_UPLOADED, {
      projectId, targetType: "asset", targetId: created[0]?.id, metadata: { kind: "WEBSITE", url: captured.url, pictures: created.length },
    });
    return { url: captured.url, title: captured.title, assets: created.map(toPublicAsset) };
  } catch (error) {
    await prisma.asset.deleteMany({ where: { storageKey: { in: saved } } }).catch(() => {});
    await Promise.all(saved.map((key) => deleteStoredFile(key).catch(() => {})));
    throw error;
  }
}

function formatMb(bytes) {
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
}

async function findAsset(access, projectId, assetId, permission) {
  await findAccessibleProject(access, projectId, permission);
  requireId(assetId, "asset");
  const asset = await prisma.asset.findFirst({ where: { id: assetId, projectId } });
  if (!asset) throw notFound("Asset not found");
  return asset;
}

/**
 * Changes a file's description (for fonts: its family name, and weight and
 * style). The file name stays: the site's code refers to it.
 */
export async function updateAsset(access, projectId, assetId, body) {
  const asset = await findAsset(access, projectId, assetId, Permission.PROJECT_EDIT);
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw badRequest("Send a JSON object");
  const unknown = Object.keys(body).filter((key) => !["label", "weight", "style"].includes(key));
  if (unknown.length) throw badRequest(`Unknown field: ${unknown[0]}`);

  const data = {};
  if (body.label !== undefined) {
    data.label = validateAssetLabel(body.label);
    if (asset.kind === "FONT" && !data.label) throw badRequest("A font needs a family name");
    if (asset.kind === "FONT" && /["\\<>]/.test(data.label)) throw badRequest("A font family name can't contain quotes, backslashes or < >");
  }
  if (body.weight !== undefined || body.style !== undefined) {
    if (asset.kind !== "FONT") throw badRequest("Only fonts have a weight and style");
    const details = { ...(asset.details ?? {}) };
    if (body.weight !== undefined) {
      if (!Number.isInteger(body.weight) || body.weight < 100 || body.weight > 900 || body.weight % 100 !== 0) {
        throw badRequest("weight must be 100, 200 … 900");
      }
      details.weight = body.weight;
    }
    if (body.style !== undefined) {
      if (body.style !== "normal" && body.style !== "italic") throw badRequest('style must be "normal" or "italic"');
      details.style = body.style;
    }
    data.details = details;
  }

  const updated = await prisma.asset.update({ where: { id: asset.id }, data });
  await recordAudit(access, AuditAction.ASSET_UPDATED, {
    projectId,
    targetType: "asset",
    targetId: asset.id,
    metadata: { fields: Object.keys(body) },
  });
  return toPublicAsset(updated);
}

/**
 * Deletes a file. A site that still uses it shows a broken image or link
 * until the code stops referring to it; the next AI edit is told it's gone.
 */
export async function deleteAsset(access, projectId, assetId) {
  const asset = await findAsset(access, projectId, assetId, Permission.PROJECT_EDIT);
  await prisma.asset.delete({ where: { id: asset.id } });
  for (const page of asset.kind === "REFERENCE_PDF" ? asset.details?.pages ?? [] : []) {
    await deleteStoredFile(page.storageKey).catch(() => {});
  }
  await deleteStoredFile(asset.storageKey).catch((error) => log.warn({ err: error, assetId }, "couldn't remove a deleted file from storage"));
  await recordAudit(access, AuditAction.ASSET_DELETED, {
    projectId,
    targetType: "asset",
    targetId: asset.id,
    metadata: { kind: asset.kind, fileName: asset.fileName, label: asset.label },
  });
}

export async function getAssetContent(access, projectId, assetId) {
  const asset = await findAsset(access, projectId, assetId);
  return { asset, buffer: await readStoredFile(asset.storageKey) };
}

/** A picture of one page of a reference PDF (JPEG). */
export async function getPdfPage(access, projectId, assetId, number) {
  const asset = await findAsset(access, projectId, assetId);
  const page = asset.kind === "REFERENCE_PDF" ? asset.details?.pages?.find((p) => String(p.number) === String(number)) : null;
  if (!page) throw notFound("Page not found");
  return readStoredFile(page.storageKey);
}

export async function startGeneration(access, projectId, body, idempotencyKey, { extraInput = null } = {}) {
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
    // extraInput: fields the server adds itself (e.g. the other design to mix in), never from the request.
    ...(ai || extraInput ? { inputOverrides: { ...(extraInput ?? {}), ...(ai ? { ai } : {}) } } : {}),
    beforeCreate: async (input) => {
      // One generation at a time per project. In a team, two members' AI edits
      // would otherwise each start from the version they had open, and the
      // later result would silently drop the earlier one's changes. A retry
      // of the same request (same Idempotency-Key) still returns its job.
      if (await findRunningJob(projectId, { exceptIdempotencyKey: idempotencyKey })) {
        throw conflict("A generation is already running for this project. Wait for it to finish, then try again.");
      }
      if (input.assetIds) {
        const problem = await referenceProblem(projectId, input.assetIds, env.maxReferenceImages);
        if (problem) throw badRequest(problem);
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
      facts = await collectPageFacts(files, { executablePath: browser, stack: stackOfProject(project), assets: await loadSiteAssets(projectId, { withContent: true }) });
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
export async function saveManualVersion(access, projectId, body, { label = null } = {}) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  rejectWhileGenerating(project, "saving");
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw badRequest("Request body must be a JSON object");
  }
  const { baseVersionId, files } = body;
  requireId(baseVersionId, "base version");
  // An optional short caption from the app (e.g. "Visual edits: text, photo").
  const caption = label ?? (typeof body.label === "string" ? body.label.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 120) || null : null);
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
    // A caption for built-in changes (e.g. "Real photos added"); hand edits have none.
    prompt: caption,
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
  const version = await findVersionWithFiles(projectId, versionId);
  const folder = `${slugify(project.name)}-v${version.number}`;
  const entries = (await buildExportEntries(project, version)).map((entry) => ({ ...entry, path: `${folder}/${entry.path}` }));
  const buffer = createZip(entries, { modifiedAt: version.createdAt });
  await recordAudit(access, AuditAction.PROJECT_EXPORTED, {
    projectId, targetType: "version", targetId: version.id, metadata: { number: version.number },
  });
  return { filename: `${folder}.zip`, buffer };
}

/** A version with its files ("latest" for the newest), or 404. */
export async function findVersionWithFiles(projectId, versionId) {
  if (versionId !== "latest") requireId(versionId, "version");
  const version = await prisma.projectVersion.findFirst({
    where: versionId === "latest" ? { projectId } : { id: versionId, projectId },
    orderBy: { number: "desc" },
    include: { files: { orderBy: { path: "asc" } } },
  });
  if (!version) throw notFound("Version not found");
  return version;
}

/**
 * Everything an export contains, as [{ path, content }] (content is text, or
 * bytes for images and fonts): the version's files, the SEO files (with
 * pre-rendered pages when a browser is available), uploaded site files in
 * public/assets/, and a README. A ZIP download and a push to GitHub both
 * use this, so a repository deploys exactly like the download.
 */
/**
 * `pageScript`: HTML added to every page before </head> (the visitor counter
 * on published sites; downloads don't get it).
 */
export async function buildExportEntries(project, version, { pageScript = null } = {}) {
  const projectId = project.id;
  const files = Object.fromEntries(version.files.map((file) => [file.path, file.content]));

  // SEO: pre-rendered markup and a social image (when a browser is
  // available), then the head tags, robots.txt, sitemap and favicon from the
  // project's SEO settings (src/seo/seoFiles.js).
  const settings = seoSettingsOf(project);
  const stack = stackOfProject(project);
  // A multi-page React or Vue site: every page is pre-rendered (up to
  // MAX_PRERENDERED_PAGES), and a build step writes one HTML file per page.
  const routes = stack.routes(files);
  // The project's images, fonts and files go in public/assets/ (Vite copies
  // public/ to the site root, so /assets/<name> works in dev and builds).
  const assets = await loadSiteAssets(projectId, { withContent: true });
  let prerendered = { html: "", socialImage: null };
  const pages = [];
  const browser = findBrowser(env.chromiumPath);
  if (browser) {
    try {
      prerendered = await prerenderProject(files, { executablePath: browser, stack, assets });
    } catch (error) {
      log.warn("Export without pre-rendering: the page couldn't be rendered", { projectId, error: error?.message });
    }
  }
  if (stack.prerender) {
    for (const route of routes.filter((r) => r !== "/").slice(0, MAX_PRERENDERED_PAGES)) {
      let html = "";
      if (browser) {
        try {
          html = (await prerenderProject(files, { executablePath: browser, stack, route, assets })).html;
        } catch (error) {
          log.warn("A page couldn't be pre-rendered", { projectId, route, error: error?.message });
        }
      }
      pages.push({ path: route, html });
    }
  }
  const socialImagePath = prerendered.socialImage && !settings.socialImageUrl ? "/og-image.jpg" : "";
  Object.assign(files, stack.seoFiles(files, settings, { prerendered: prerendered.html, socialImagePath, routes, pages }));
  const fontsCss = fontFaceCss(assets);
  if (fontsCss) {
    // Every page loads the uploaded fonts (multi-page builds copy index.html).
    for (const filePath of Object.keys(files).filter((p) => /^[^/]+\.html$/.test(p))) {
      files[filePath] = addFontsToPage(files[filePath], assets, { inline: false });
    }
    files[`public/assets/${FONTS_CSS_FILE}`] = `${fontsCss}\n`;
  }

  if (pageScript) {
    for (const filePath of Object.keys(files).filter((p) => /^[^/]+\.html$/.test(p))) {
      if (typeof files[filePath] === "string") files[filePath] = /<\/head>/i.test(files[filePath]) ? files[filePath].replace(/<\/head>/i, `${pageScript}</head>`) : `${pageScript}${files[filePath]}`;
    }
  }

  const entries = Object.entries(files).map(([filePath, content]) => ({ path: filePath, content }));
  for (const asset of assets) entries.push({ path: `public/assets/${asset.fileName}`, content: asset.buffer });
  if (socialImagePath) entries.push({ path: "public/og-image.jpg", content: prerendered.socialImage });
  if (!files["README.md"]) {
    entries.push({ path: "README.md", content: exportReadme(project, version, { prerendered: Boolean(prerendered.html), settings, stack, routes, assets }) });
  }
  return entries;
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

function exportReadme(project, version, { prerendered = false, settings, stack, routes = ["/"], assets = [] } = {}) {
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

## What's inside

- Pages: ${routes.map((route) => `\`${route}\``).join(", ")}.
- ${stack?.id === "html" ? "Each page is an HTML file in \`src/\`; shared styles and scripts sit next to them." : "The site's code is in \`src/\`: pages, the components they use, and the styles."}
- Styling uses Tailwind CSS classes written in the markup, so most look changes are edits to class names.
- To change the words or the look without code, open the project in Visual2Code and ask for the change; to keep both in step, connect the project to GitHub there.
${stack?.backend ? `
${BACKEND_README}` : ""}${assets.length ? `
## Files

The project's uploaded files are in \`public/assets/\` (${assets.length} file${assets.length === 1 ? "" : "s"}) and are served at \`/assets/<name>\`.${assets.some((a) => a.kind === "FONT") ? " Its fonts are loaded by \`public/assets/fonts.css\`, which every page links to." : ""}
` : ""}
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
