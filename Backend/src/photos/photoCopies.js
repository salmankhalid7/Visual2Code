import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import { assetUrl, imageSize, siteFileName, sniffSiteFile } from "../assets/siteAssets.js";
import { SITE_KINDS } from "../assets/assetStore.js";
import { deleteStoredFile, saveFile, storedFileSize } from "../storage/assetStorage.js";

/**
 * Stock photos that may not be linked to for good (Pixabay: its addresses
 * expire, and its rules ask for a copy) are copied into the project as a
 * site image, served at /assets/<name>. The site then keeps working, and
 * the photo goes with it when published or exported. The same photo is
 * copied once per project.
 */

const log = logger.child({ component: "photo-copies" });
const TIMEOUT_MS = 20_000;
// The hosts copies are made from: only the photo services' own servers.
const COPY_HOSTS = /(^|\.)pixabay\.com$/i;

export class PhotoCopyError extends Error {}

/** True for an address whose photo must be copied rather than linked to. */
export function mustCopy(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && COPY_HOSTS.test(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Copies a photo into the project: { url: "/assets/<name>", asset }.
 * photo: { id, url, alt, credit }; `name` says what it shows (the file's name).
 * Throws PhotoCopyError when it can't (too big, project full, not an image).
 */
export async function copyPhotoToProject({ projectId, userId = null, photo, name, fetchImpl = fetch, maxAssets }) {
  if (!mustCopy(photo.url)) throw new PhotoCopyError("That photo can't be copied.");
  if (photo.id) {
    const existing = await prisma.asset.findFirst({ where: { projectId, kind: "IMAGE", details: { path: ["photoId"], equals: photo.id } } });
    // Reused only if its file is really there: a crash while it was being
    // saved can leave an empty file (the photo then shows broken).
    if (existing?.fileName) {
      const size = await storedFileSize(existing.storageKey);
      if (size && size === existing.sizeBytes) return { url: assetUrl(existing.fileName), asset: existing };
      log.warn("A saved photo's file was missing or empty; downloading it again", { projectId, fileName: existing.fileName });
      await prisma.asset.delete({ where: { id: existing.id } }).catch(() => {});
      await deleteStoredFile(existing.storageKey).catch(() => {});
      // Same name as before, so pages already using it show the new copy.
      name = String(existing.fileName).replace(/^photo-/, "").replace(/\.[a-z0-9]+$/i, "").replace(/-/g, " ");
    }
  }

  let response;
  try {
    response = await fetchImpl(photo.url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { "user-agent": "Visual2Code-photos" } });
  } catch {
    throw new PhotoCopyError("Couldn't download the photo.");
  }
  if (!response.ok) throw new PhotoCopyError(`Couldn't download the photo (${response.status}).`);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > env.maxSiteFileBytes) throw new PhotoCopyError("The photo is too big.");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0 || buffer.length > env.maxSiteFileBytes) throw new PhotoCopyError("The photo is too big.");
  const type = sniffSiteFile(buffer);
  if (!type || type.kind !== "IMAGE" || type.mimeType === "image/svg+xml") throw new PhotoCopyError("That isn't a photo.");

  const [count, used, names] = await Promise.all([
    prisma.asset.count({ where: { projectId } }),
    prisma.asset.aggregate({ where: { projectId, kind: { in: SITE_KINDS } }, _sum: { sizeBytes: true } }),
    prisma.asset.findMany({ where: { projectId, fileName: { not: null } }, select: { fileName: true } }),
  ]);
  if (maxAssets && count >= maxAssets) throw new PhotoCopyError("The project has no room for more files.");
  if ((used._sum.sizeBytes ?? 0) + buffer.length > env.maxProjectAssetBytes) throw new PhotoCopyError("The project's files are full.");
  const label = String(name || photo.alt || "photo").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 100) || "photo";
  const fileName = siteFileName(`photo-${label}`, type.ext, new Set(names.map((row) => row.fileName)));

  const stored = await saveFile({ projectId, buffer, ext: type.ext });
  try {
    const asset = await prisma.asset.create({
      data: {
        ...stored,
        mimeType: type.mimeType,
        kind: "IMAGE",
        fileName,
        projectId,
        userId,
        originalName: `${fileName}`,
        label,
        details: { ...imageSize(buffer, type.mimeType), photoId: photo.id ?? null, credit: photo.credit ?? null },
      },
    });
    return { url: assetUrl(fileName), asset };
  } catch (error) {
    await deleteStoredFile(stored.storageKey).catch(() => {});
    // The same name taken a moment ago by another copy: try once more.
    if (error?.code === "P2002") {
      log.warn("Photo name taken; trying again", { projectId });
      return copyPhotoToProject({ projectId, userId, photo, name: `${label} ${Date.now() % 1000}`, fetchImpl, maxAssets });
    }
    throw error;
  }
}
