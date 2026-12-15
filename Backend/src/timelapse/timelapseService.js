import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { httpError, notFound } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { findBrowser, withRenderedProject } from "../generation/renderPreview.js";
import { stackOfProject } from "../stacks/index.js";
import { loadSiteAssets } from "../assets/assetStore.js";
import { readStoredFile, saveFile } from "../storage/assetStorage.js";
import { loadVersionFiles } from "../projects/versionStore.js";
import { findAccessibleProject, requireId } from "../projects/projectService.js";

/**
 * Version time-lapse: every version of a site as a picture (the top of the
 * page on a computer), played one after another to show how it grew. Each
 * picture is taken once, when first needed, and kept (version meta.frame).
 */

const log = logger.child({ component: "timelapse" });
export const FRAME = { width: 1280, height: 800 };
const MAX_VERSIONS = 300;

const SOURCE_WORDS = {
  GENERATION: "Made by the AI",
  CHAT_EDIT: "AI change",
  MANUAL_EDIT: "Code edit",
  ROLLBACK: "Went back to an earlier version",
  GITHUB_PULL: "Changes from GitHub",
  GITHUB_IMPORT: "Imported from GitHub",
};

/** A short caption for a version (its label, or the request that made it). */
export function captionOf(version) {
  const label = version.meta?.label;
  if (typeof label === "string" && label.trim()) return label.trim().slice(0, 120);
  const prompt = String(version.prompt ?? "").replace(/\s+/g, " ").trim();
  if (prompt) return prompt.length > 120 ? `${prompt.slice(0, 117)}…` : prompt;
  return version.number === 1 ? "First version" : SOURCE_WORDS[version.source] ?? "New version";
}

/** The versions to play, oldest first, with captions and who made them. */
export async function listTimelapse(access, projectId) {
  await findAccessibleProject(access, projectId);
  const rows = await prisma.projectVersion.findMany({
    where: { projectId },
    orderBy: { number: "asc" },
    take: MAX_VERSIONS,
    select: { id: true, number: true, source: true, prompt: true, meta: true, createdAt: true, createdBy: { select: { name: true, email: true } } },
  });
  return {
    frame: FRAME,
    renderable: Boolean(findBrowser(env.chromiumPath)),
    versions: rows.map((row) => ({
      id: row.id,
      number: row.number,
      source: row.source,
      caption: captionOf(row),
      createdAt: row.createdAt,
      by: row.createdBy ? row.createdBy.name || row.createdBy.email.split("@")[0] : null,
      ready: Boolean(row.meta?.frame?.storageKey),
    })),
  };
}

// One picture at a time per server: each needs a browser.
let queue = Promise.resolve();
function oneAtATime(task) {
  const run = queue.then(task, task);
  queue = run.catch(() => {});
  return run;
}

/** The picture of one version (taken now if it wasn't yet): { buffer, mimeType }. */
export async function versionFrame(access, projectId, versionId) {
  const project = await findAccessibleProject(access, projectId);
  requireId(versionId, "version");
  const version = await prisma.projectVersion.findFirst({ where: { id: versionId, projectId }, select: { id: true, meta: true } });
  if (!version) throw notFound("Version not found");
  const cached = version.meta?.frame?.storageKey;
  if (cached) {
    try {
      return { buffer: await readStoredFile(cached), mimeType: "image/jpeg" };
    } catch {
      // The file is gone; take it again.
    }
  }
  const browser = findBrowser(env.chromiumPath);
  if (!browser) throw httpError(503, "Pictures of versions need Chromium on the server (see the README).");

  return oneAtATime(async () => {
    // Another request may have taken it while this one waited.
    const fresh = await prisma.projectVersion.findUnique({ where: { id: versionId }, select: { meta: true } });
    if (fresh?.meta?.frame?.storageKey) {
      try {
        return { buffer: await readStoredFile(fresh.meta.frame.storageKey), mimeType: "image/jpeg" };
      } catch {
        // take it again below
      }
    }
    const files = await loadVersionFiles(projectId, versionId);
    const stack = stackOfProject(project);
    let buffer;
    try {
      const { results } = await withRenderedProject(
        files,
        { executablePath: browser, widths: [{ label: "computer", width: FRAME.width }], html: await stack.previewPage(files), assets: await loadSiteAssets(projectId, { withContent: true }) },
        async (page) => {
          await page.setViewportSize(FRAME);
          await page.waitForTimeout(300);
          return page.screenshot({ type: "jpeg", quality: 70, clip: { x: 0, y: 0, ...FRAME } });
        },
      );
      buffer = results[0];
    } catch (error) {
      log.warn("A version couldn't be pictured", { projectId, versionId, error: error?.message });
      throw httpError(422, "This version couldn't be shown (it may not have worked).", { code: "frame_failed" });
    }
    const stored = await saveFile({ projectId, buffer, ext: "jpg" });
    await prisma.projectVersion.update({
      where: { id: versionId },
      data: { meta: { ...(fresh?.meta ?? version.meta ?? {}), frame: { storageKey: stored.storageKey, width: FRAME.width, height: FRAME.height, takenAt: new Date().toISOString() } } },
    });
    return { buffer, mimeType: "image/jpeg" };
  });
}
