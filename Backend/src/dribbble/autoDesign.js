import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../prisma.js";
import { deleteStoredFile, saveImage } from "../storage/assetStorage.js";
import { referenceQuery } from "./dribbbleSearch.js";
import { DESIGN_SOURCES, searchDesigns, SOURCE_LABEL } from "./designSearch.js";
import { captureReference } from "./dribbbleCapture.js";

const log = logger.child({ component: "auto-design" });

/**
 * Finds designs for the site described and saves their pictures in the
 * project as reference pictures (REFERENCE_IMAGE assets). Designs this person
 * already used are skipped, so new sites start from new designs.
 *
 * Returns { query, assets } — assets is empty when nothing about the topic
 * was found or nothing could be downloaded (the caller decides what then).
 * `search` and `capture` can be swapped in tests.
 */
/**
 * Why a captured design would show the AI too little, or null. A live page
 * that is only one screen tall is a 3D/scroll-animated "experience" site
 * caught mid-intro; a picture with almost no detail is a blank or loading
 * screen (normal pages are 40+ bytes per 1000 pixels; "The Watch"'s intro was 12).
 */
export function weakPicture(picture) {
  const { width, height, buffer, blank } = picture ?? {};
  // A gallery's own picture (the live site was blocked or unreachable): usually
  // just the top of the page. Fine if nothing better turns up.
  if (!width || !height) return "preview only";
  if (height <= Math.round(width * 0.7)) return "one screen only";
  if (buffer?.length && (buffer.length / (width * height)) * 1000 < 20) return "almost blank";
  if (typeof blank === "number" && blank > 0.55) return "mostly empty";
  return null;
}

// Which weak picture to fall back on: a small preview still shows a real
// design; a blank one shows nothing.
const WEAK_ORDER = ["preview only", "one screen only", "mostly empty", "almost blank"];

export async function findDesignsForProject({
  projectId,
  userId,
  prompt,
  count = 1,
  jobId = null,
  queries = null,
  tryForMs = 55_000,
  search = searchDesigns,
  capture = captureReference,
  executablePath = env.chromiumPath,
}) {
  const startedAt = Date.now();
  // The searches to try in order (the AI's topic, then broader); else the word rules'.
  const tries = queries?.length ? queries : [referenceQuery(prompt)];
  if (!tries[0]) return { query: tries[0], assets: [] };
  const usedAssets = await prisma.asset.findMany({
    where: { userId, kind: "REFERENCE_IMAGE", OR: DESIGN_SOURCES.map((source) => ({ details: { path: ["source"], equals: source } })) },
    select: { details: true },
  });
  const used = new Set(usedAssets.map((asset) => asset.details?.url).filter(Boolean));
  // A few spares: a design can be a video or fail to download.
  let query = tries[0];
  let found = [];
  for (const next of tries) {
    query = next;
    found = await search(next, { max: count + 4, used, executablePath });
    if (found.length) break;
  }

  // The pictures to keep: good ones first; a weak one (a single screen, or
  // almost blank) only if nothing better turned up.
  const picked = [];
  let weak = null;
  // The build waits 120s for all of this (search included): past 55s, the
  // best picture so far will do (one more capture can take ~40s).
  const until = startedAt + tryForMs;
  for (const shot of found) {
    if (picked.length >= count) break;
    if (weak && Date.now() > until) break;
    let picture;
    try {
      picture = await capture(shot, { executablePath });
    } catch (error) {
      log.warn("A design couldn't be used", { url: shot.url, source: shot.source, error: error?.message });
      continue;
    }
    const problem = weakPicture(picture);
    if (problem) {
      log.info("A design's picture shows too little; trying the next", { url: shot.url, source: shot.source, problem });
      if (!weak || WEAK_ORDER.indexOf(problem) < WEAK_ORDER.indexOf(weak.problem)) weak = { shot, picture, problem };
      continue;
    }
    picked.push({ shot, picture });
  }
  if (picked.length < count && weak) picked.push(weak);

  const saved = [];
  const assets = [];
  try {
    for (const { shot, picture } of picked) {
      const stored = await saveImage({ projectId, buffer: picture.buffer });
      if (!stored) continue;
      saved.push(stored.storageKey);
      assets.push(await prisma.asset.create({
        data: {
          ...stored,
          kind: "REFERENCE_IMAGE",
          projectId,
          userId,
          originalName: `${shot.source ?? "dribbble"}-${assets.length + 1}.${picture.ext}`,
          label: "desktop",
          details: { source: shot.source ?? "dribbble", url: picture.url, title: picture.title, query, capturedAt: new Date().toISOString(), ...(jobId ? { jobId } : {}) },
        },
      }));
    }
  } catch (error) {
    await prisma.asset.deleteMany({ where: { storageKey: { in: saved } } }).catch(() => {});
    await Promise.all(saved.map((key) => deleteStoredFile(key).catch(() => {})));
    throw error;
  }
  return { query, assets };
}

/** What the page is told about a design that was picked. */
export function designSummary(asset) {
  const source = asset.details?.source;
  return { title: asset.details?.title ?? "", source, sourceLabel: SOURCE_LABEL[source] ?? "Design", url: asset.details?.url ?? "" };
}
