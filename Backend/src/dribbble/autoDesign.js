import { env } from "../env.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../prisma.js";
import { deleteStoredFile, saveImage } from "../storage/assetStorage.js";
import { referenceQuery } from "./dribbbleSearch.js";
import { searchWords } from "./relatedWords.js";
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

// Words too general to show what a site is about.
const GENERAL = new Set(["fine", "best", "new", "good", "top", "great", "local", "modern", "premium", "luxury"]);

/**
 * Whether a captured site's own text is about the topic: it names the topic
 * or a related word ("menu", "chef" for a restaurant). Awwwards lists sites
 * under categories their names don't reveal ("A Space Beyond", filed under
 * fine dining, is an investment fund). No text (a gallery picture): yes.
 */
export function textAbout(text, query) {
  const words = String(text ?? "").toLowerCase();
  if (words.trim().length < 80) return true;
  const wanted = searchWords(query, { max: 14 }).filter((word) => !GENERAL.has(word));
  if (!wanted.length) return true;
  return wanted.some((word) => new RegExp(`\\b${word.replace(/[^a-z0-9 ]/g, "").replace(/ /g, "\\s+")}`, "i").test(words));
}

// Which weak picture to fall back on: a small preview still shows a real
// design; a blank one shows nothing.
// How many sites the judge chooses between (each visit takes ~10–20s).
const JUDGE_POOL = 3;
const WEAK_ORDER = ["preview only", "one screen only", "mostly empty", "almost blank", "not about the topic"];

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
  // (candidates) -> { best, fits, businesses } | null: the AI judge (designJudge.js).
  judge = null,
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
  for (const attempt of tries) {
    query = attempt;
    found = await search(attempt, { max: count + (judge ? 7 : 4), used, executablePath });
    if (found.length) break;
  }

  // The pictures to keep: good ones first; a weak one (a single screen, or
  // almost blank) only if nothing better turned up. With a judge (the AI,
  // designJudge.js), up to JUDGE_POOL are visited and it picks the one that
  // is really the same kind of business; if none is, the next few are tried.
  const pool = judge ? Math.max(count, JUDGE_POOL) : count;
  // The build waits 140s for all of this (search included): past 55s, the
  // best picture so far will do (one more capture can take ~40s).
  const until = startedAt + tryForMs;
  const rank = (a, b) => WEAK_ORDER.indexOf(a.problem) - WEAK_ORDER.indexOf(b.problem);
  let picked = null;
  let next = 0;
  let weak = [];
  for (let round = 0; round < 2 && !picked; round += 1) {
    const good = [];
    // A second round only while there's time left and candidates to visit.
    if (round > 0 && (Date.now() > until || next >= found.length)) break;
    while (next < found.length && good.length < pool) {
      if ((good.length || weak.length) && Date.now() > until) break;
      const shot = found[next];
      next += 1;
      let picture;
      try {
        picture = await capture(shot, { executablePath });
      } catch (error) {
        log.warn("A design couldn't be used", { url: shot.url, source: shot.source, error: error?.message });
        continue;
      }
      const problem = weakPicture(picture) ?? (textAbout(picture.text, query) ? null : "not about the topic");
      if (problem) {
        log.info("A design's picture shows too little; trying the next", { url: shot.url, source: shot.source, problem });
        weak.push({ shot, picture, problem });
        continue;
      }
      good.push({ shot, picture });
    }
    // A site about something else is never used, even as a fallback.
    weak = weak.filter((item) => item.problem !== "not about the topic").sort(rank);
    if (!judge) {
      picked = good.slice(0, count);
      if (picked.length < count && weak.length) picked.push(weak[0]);
      break;
    }
    const candidates = [...good, ...weak.slice(0, 2)];
    if (!candidates.length) continue;
    const verdict = await judge(candidates.map(({ shot, picture, problem }) => ({
      title: picture.title || shot.title,
      url: picture.url || shot.url,
      source: SOURCE_LABEL[shot.source] ?? shot.source,
      text: picture.text,
      preview: Boolean(problem),
    }))).catch(() => null);
    if (!verdict) {
      // The judge couldn't decide: the word rules' order, as before.
      picked = good.slice(0, count);
      if (picked.length < count && weak.length) picked.push(weak[0]);
      break;
    }
    log.info("The AI judged the designs", {
      round,
      verdict: candidates.map((item, index) => ({ url: item.picture.url || item.shot.url, business: verdict.businesses[index] ?? null, fits: verdict.fits.includes(index) })),
      best: verdict.best === null ? null : candidates[verdict.best].picture.url,
    });
    if (verdict.best === null) {
      // None is the same kind of business: never used; the weak ones were judged too.
      weak = [];
      continue;
    }
    const order = [verdict.best, ...verdict.fits.filter((index) => index !== verdict.best)];
    picked = order.slice(0, count).map((index) => ({ ...candidates[index], business: verdict.businesses[index] ?? null }));
  }
  picked ??= [];

  const saved = [];
  const assets = [];
  try {
    for (const { shot, picture, business } of picked) {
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
          details: { source: shot.source ?? "dribbble", url: picture.url, title: picture.title, query, capturedAt: new Date().toISOString(), ...(business ? { business } : {}), ...(picture.motion ? { motion: picture.motion } : {}), ...(jobId ? { jobId } : {}) },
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
