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
