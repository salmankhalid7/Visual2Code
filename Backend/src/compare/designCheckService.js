import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { httpError, notFound } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { Permission } from "../auth/permissions.js";
import { findBrowser } from "../generation/renderPreview.js";
import { stackOfProject } from "../stacks/index.js";
import { loadSiteAssets } from "../assets/assetStore.js";
import { readStoredFile } from "../storage/assetStorage.js";
import { loadVersionFiles } from "../projects/versionStore.js";
import { findAccessibleProject, requireId } from "../projects/projectService.js";
import { designCheck, differenceAreas, HOT_CELL, verdictFor } from "./designCheck.js";

const log = logger.child({ component: "design-check" });
const MAX_ANCESTORS = 30;

const referenceInfo = (asset) => ({ id: asset.id, label: asset.label, name: asset.originalName ?? asset.label ?? "Reference", fromWebsite: asset.details?.source === "website" });

/**
 * The picture to compare a version with: the one asked for, else the one the
 * version (or the generation it was edited from) was made from, preferring a
 * desktop one, else the project's newest desktop (or any) reference picture.
 */
async function pickReference(projectId, version, references, assetId) {
  if (assetId) {
    requireId(assetId, "reference");
    const chosen = references.find((asset) => asset.id === assetId);
    if (!chosen) throw notFound("That reference picture isn't in this project any more.");
    return chosen;
  }
  const byId = new Map(references.map((asset) => [asset.id, asset]));
  let current = version;
  for (let step = 0; current && step < MAX_ANCESTORS; step += 1) {
    if (current.generationJobId) {
      const job = await prisma.generationJob.findUnique({ where: { id: current.generationJobId }, select: { input: true } });
      const used = (job?.input?.assetIds ?? []).map((id) => byId.get(id)).filter(Boolean);
      if (used.length) return used.find((asset) => asset.label === "desktop") ?? used[0];
    }
    current = current.parentId ? await prisma.projectVersion.findFirst({ where: { id: current.parentId, projectId }, select: { id: true, parentId: true, generationJobId: true } }) : null;
  }
  return references.find((asset) => asset.label === "desktop") ?? references[0];
}

/** What the AI is asked to do to close the gap. */
export function designFixPrompt(score, areas) {
  return [
    `Make the page look more like the reference design (the attached picture). Right now it matches about ${score}%.`,
    areas.length ? `The biggest differences are in: ${areas.join("; ")}.` : null,
    "Compare the layout, spacing, sizes, colours, images and text in those areas with the picture, and change the code so they match it. Keep what already matches.",
  ].filter(Boolean).join("\n");
}

/**
 * "Does it match?": renders a version at the reference's width, compares it
 * with the reference picture, and says how close it is and where it differs.
 * The score is kept on the version (meta.designCheck).
 */
export async function checkDesign(access, projectId, versionId, body = {}) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_READ);
  if (versionId !== "latest") requireId(versionId, "version");
  const version = await prisma.projectVersion.findFirst({
    where: versionId === "latest" ? { projectId } : { id: versionId, projectId },
    orderBy: { number: "desc" },
  });
  if (!version) throw notFound("Version not found");

  const references = await prisma.asset.findMany({ where: { projectId, kind: "REFERENCE_IMAGE" }, orderBy: { createdAt: "desc" }, take: 50 });
  if (!references.length) {
    throw httpError(409, "There's no design to compare with: this project wasn't made from a screenshot or a website.", { code: "no_reference" });
  }
  const reference = await pickReference(projectId, version, references, body?.assetId);
  const browser = findBrowser(env.chromiumPath);
  if (!browser) throw httpError(503, "Checking the design isn't available on this server (no browser installed)");

  const [files, assets, buffer] = await Promise.all([
    loadVersionFiles(projectId, version.id),
    loadSiteAssets(projectId, { withContent: true }),
    readStoredFile(reference.storageKey),
  ]);
  let result;
  try {
    result = await designCheck(files, { mimeType: reference.mimeType, label: reference.label, base64: buffer.toString("base64") }, { executablePath: browser, stack: stackOfProject(project), assets });
  } catch (error) {
    log.warn("Couldn't check a version against its design", { projectId, versionId: version.id, error: error?.message });
    throw httpError(422, "This version couldn't be opened in a browser to compare it");
  }
  if (!result) throw httpError(422, "This version couldn't be compared with the design");

  const areas = differenceAreas(result.cells);
  const checkedAt = new Date().toISOString();
  await prisma.projectVersion.update({
    where: { id: version.id },
    data: { meta: { ...(version.meta ?? {}), designCheck: { assetId: reference.id, score: result.score, checkedAt } } },
  }).catch(() => {});
  return {
    versionId: version.id,
    versionNumber: version.number,
    reference: referenceInfo(reference),
    references: references.map(referenceInfo),
    score: result.score,
    verdict: verdictFor(result.score),
    width: result.width,
    aspect: result.aspect,
    // Where it differs: the grid's cells that differ noticeably (0-1 of the picture).
    differences: result.cells.filter((cell) => cell.diff >= HOT_CELL),
    areas,
    rendered: `data:image/jpeg;base64,${result.rendered.toString("base64")}`,
    fixPrompt: designFixPrompt(result.score, areas),
    checkedAt,
  };
}
