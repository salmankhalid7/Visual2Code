import { prisma } from "../prisma.js";
import { readStoredFile } from "../storage/assetStorage.js";

export const SITE_KINDS = ["IMAGE", "FONT", "FILE"];

/**
 * The project's site files (images, fonts, other files), oldest first.
 * With `withContent`, each also has its bytes (`buffer`), for rendering and
 * exports.
 */
export async function loadSiteAssets(projectId, { withContent = false } = {}) {
  const assets = await prisma.asset.findMany({
    where: { projectId, kind: { in: SITE_KINDS } },
    orderBy: { createdAt: "asc" },
  });
  if (!withContent) return assets;
  return Promise.all(assets.map(async (asset) => ({ ...asset, buffer: await readStoredFile(asset.storageKey) })));
}

export const REFERENCE_KINDS = ["REFERENCE_IMAGE", "REFERENCE_PDF"];

/** How many pictures a reference sends the AI: 1, or a PDF's rendered pages. */
export function referencePictureCount(asset) {
  return asset.kind === "REFERENCE_PDF" ? (asset.details?.pages?.length ?? 0) : 1;
}

/**
 * Checks that `assetIds` are this project's reference images or PDFs and
 * that together they stay within `maxPictures` pictures. Returns an error
 * message, or null when they're fine.
 */
export async function referenceProblem(projectId, assetIds, maxPictures) {
  const unique = [...new Set(assetIds)];
  const assets = await prisma.asset.findMany({ where: { projectId, id: { in: unique }, kind: { in: REFERENCE_KINDS } } });
  if (assets.length !== unique.length) return "One or more reference images or PDFs do not belong to this project";
  const pictures = assets.reduce((sum, asset) => sum + referencePictureCount(asset), 0);
  if (pictures > maxPictures) {
    return `That's ${pictures} pictures for the AI (PDF pages count one each); one request can send at most ${maxPictures}. Attach fewer files or a shorter PDF.`;
  }
  return null;
}
