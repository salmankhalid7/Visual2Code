import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../env.js";

/**
 * Local-disk storage for uploaded files. Only storage keys are kept in the
 * database, so this module can later be swapped for S3-compatible storage
 * without touching callers.
 */

const IMAGE_SIGNATURES = [
  { mimeType: "image/png", ext: "png", test: (b) => b.length > 8 && b.readUInt32BE(0) === 0x89504e47 },
  { mimeType: "image/jpeg", ext: "jpg", test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    mimeType: "image/webp",
    ext: "webp",
    test: (b) => b.length > 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP",
  },
  { mimeType: "image/gif", ext: "gif", test: (b) => b.length > 6 && b.toString("ascii", 0, 4) === "GIF8" },
];

/** Detects the image type from the file's first bytes, ignoring the client's claim. */
export function sniffImageType(buffer) {
  return IMAGE_SIGNATURES.find((signature) => signature.test(buffer)) ?? null;
}

function rootDir() {
  return path.resolve(env.storageDir);
}

function resolveKey(storageKey) {
  const root = rootDir();
  const fullPath = path.resolve(root, storageKey);
  if (!fullPath.startsWith(root + path.sep)) {
    throw new Error("Storage key resolves outside the storage directory");
  }
  return fullPath;
}

export async function saveImage({ projectId, buffer }) {
  const type = sniffImageType(buffer);
  if (!type) return null;

  const storageKey = `assets/${projectId}/${randomUUID()}.${type.ext}`;
  const fullPath = resolveKey(storageKey);
  await mkdir(path.dirname(fullPath), { recursive: true });
  // flush: on disk before the database says it exists (a crash or power cut
  // right after would otherwise leave an empty file behind).
  await writeFile(fullPath, buffer, { flag: "wx", flush: true });

  return {
    storageKey,
    mimeType: type.mimeType,
    sizeBytes: buffer.length,
    sha256: createHash("sha256").update(buffer).digest("hex"),
  };
}

/** Saves any file whose type the caller already checked. */
export async function saveFile({ projectId, buffer, ext }) {
  const storageKey = `assets/${projectId}/${randomUUID()}.${ext}`;
  const fullPath = resolveKey(storageKey);
  await mkdir(path.dirname(fullPath), { recursive: true });
  // flush: on disk before the database says it exists (a crash or power cut
  // right after would otherwise leave an empty file behind).
  await writeFile(fullPath, buffer, { flag: "wx", flush: true });
  return { storageKey, sizeBytes: buffer.length, sha256: createHash("sha256").update(buffer).digest("hex") };
}

/** The stored file's size in bytes, or null if it is missing. */
export async function storedFileSize(storageKey) {
  try {
    return (await stat(resolveKey(storageKey))).size;
  } catch {
    return null;
  }
}

export function readStoredFile(storageKey) {
  return readFile(resolveKey(storageKey));
}

export function deleteStoredFile(storageKey) {
  return rm(resolveKey(storageKey), { force: true });
}
