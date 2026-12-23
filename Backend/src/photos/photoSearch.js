import { env } from "../env.js";
import { logger } from "../lib/logger.js";

/**
 * Searches free stock photos. Pexels or Unsplash when a key is set (better
 * photos), otherwise Openverse: public-domain photos from Flickr and
 * Wikimedia that need no key and no credit.
 *
 * Each photo: { id, source, url(width, height) -> sized address, thumb,
 * width, height, alt, credit: { name, link, license } }.
 */

// Openverse often takes 8-12 seconds.
const TIMEOUT_MS = 20_000;
const CACHE_MS = 10 * 60_000;
// Pixabay asks that search answers be kept for 24 hours rather than asked again.
const PIXABAY_CACHE_MS = 24 * 60 * 60_000;
const cache = new Map();
// Openverse said "too many requests": no searches there until this time.
const OPENVERSE_REST_MS = 10 * 60_000;
let openverseRestingUntil = 0;

/**
 * Every photo library with a key, best first: Unsplash (magazine-quality),
 * Pexels, Pixabay (largest, more dated). Searched together, so a photo spot
 * gets the best match from all of them. With no key: Openverse alone.
 */
export function photoProviders(config = env) {
  const list = [];
  if (config.unsplashAccessKey) list.push("unsplash");
  if (config.pexelsApiKey) list.push("pexels");
  if (config.pixabayApiKey) list.push("pixabay");
  return list.length ? list : ["openverse"];
}

/** The libraries searched, as one name ("unsplash+pixabay"). */
export function photoProvider(config = env) {
  return photoProviders(config).join("+");
}

/** "landscape" | "portrait" | "square" for a width and height. */
export function orientationOf(width, height) {
  if (!width || !height) return "landscape";
  const ratio = width / height;
  return ratio > 1.15 ? "landscape" : ratio < 0.87 ? "portrait" : "square";
}

const clampSize = (n) => Math.max(16, Math.min(2400, Math.round(n)));

function pexels(photo) {
  return {
    id: `pexels:${photo.id}`,
    source: "pexels",
    base: photo.src.original,
    thumb: photo.src.medium,
    width: photo.width,
    height: photo.height,
    alt: photo.alt || "",
    credit: { name: photo.photographer, link: photo.url, license: "Pexels License" },
  };
}

// Pixabay's photo addresses expire and mustn't be linked to for good: a
// photo used on a site is copied into the project (photoCopies.js), so
// `copy: true`. Its search answers may be kept for a day.
function pixabay(hit) {
  return {
    id: `pixabay:${hit.id}`,
    source: "pixabay",
    base: hit.largeImageURL,
    thumb: hit.webformatURL || hit.previewURL,
    width: hit.imageWidth ?? null,
    height: hit.imageHeight ?? null,
    alt: hit.tags || "",
    credit: { name: hit.user || "Pixabay", link: hit.pageURL || "https://pixabay.com", license: "Pixabay Content License" },
    copy: true,
  };
}

function unsplash(photo) {
  return {
    id: `unsplash:${photo.id}`,
    source: "unsplash",
    base: photo.urls.raw,
    thumb: photo.urls.small,
    width: photo.width,
    height: photo.height,
    alt: photo.alt_description || photo.description || "",
    credit: { name: photo.user?.name ?? "Unsplash", link: `${photo.user?.links?.html ?? "https://unsplash.com"}?utm_source=visual2code&utm_medium=referral`, license: "Unsplash License" },
    download: photo.links?.download_location,
  };
}

function openverse(photo) {
  return {
    id: `openverse:${photo.id}`,
    source: "openverse",
    base: photo.url,
    thumb: photo.thumbnail || photo.url,
    width: photo.width ?? null,
    height: photo.height ?? null,
    alt: photo.title || "",
    credit: { name: photo.creator || photo.source, link: photo.foreign_landing_url, license: photo.license === "pdm" ? "Public domain" : "CC0 (no rights reserved)" },
  };
}

/** The photo's address at about this size (cropped to fill when the service can). */
export function sizedUrl(photo, width, height) {
  const w = clampSize(width || 1600);
  const h = clampSize(height || Math.round(w * 0.66));
  if (photo.source === "pexels") return `${photo.base}?auto=compress&cs=tinysrgb&fit=crop&w=${w}&h=${h}`;
  if (photo.source === "unsplash") return `${photo.base}${photo.base.includes("?") ? "&" : "?"}auto=format&fit=crop&q=80&w=${w}&h=${h}`;
  return photo.base;
}

async function getJson(url, headers, fetchImpl, retry = true) {
  const response = await fetchImpl(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (response.status >= 500 && retry) return getJson(url, headers, fetchImpl, false);
  if (!response.ok) {
    const error = new Error(`Photo search failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

const STOP_WORDS = new Set("a an the of on in at to for with and or by from our your my their its is are this that these those some photo photos image picture showing shot view close up closeup".split(" "));

/** Shorter searches to try when a long description finds nothing: "Fresh bread on the counter" → "Fresh bread counter" → "Fresh bread" → "bread counter" (never one word: "Head baker" isn't "Head"). */
export function fallbackQueries(query) {
  const words = query.split(/[\s,.;:!?/|()-]+/).filter((w) => w && !STOP_WORDS.has(w.toLowerCase()));
  const tries = words.length >= 2 ? [words.join(" "), words.slice(0, 2).join(" "), words.slice(-2).join(" ")] : [];
  return [...new Set(tries.filter((t) => t && t.toLowerCase() !== query.toLowerCase()))];
}

/** True when an Openverse photo's title and tags mention every key word of the search (word starts, so "cups" matches "cup"). */
export function describes(photo, query) {
  const text = ` ${[photo.title, ...(photo.tags ?? []).map((tag) => tag?.name)].filter(Boolean).join(" ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP_WORDS.has(w));
  return words.length > 0 && words.every((word) => text.includes(` ${word.slice(0, Math.max(3, Math.min(word.length - 1, 5)))}`));
}

/**
 * Up to `perPage` photos for a search; a long description that finds nothing
 * is tried again with its key words. Errors become an empty list (the caller
 * says "no photos found"), logged once.
 */
export async function searchPhotos(query, options = {}) {
  const q = String(query ?? "").trim().replace(/\s+/g, " ").slice(0, 100);
  if (!q) return [];
  const first = await searchOnce(q, options);
  if (first.length || (options.page ?? 1) > 1) return first;
  for (const shorter of fallbackQueries(q).slice(0, 3)) {
    const found = await searchOnce(shorter, options);
    if (found.length) return found;
  }
  return [];
}

async function searchOnce(q, options = {}) {
  const lists = await Promise.all(photoProviders(options.config ?? env).map((provider) => searchProvider(provider, q, options)));
  // Take turns, best library first: Unsplash's 1st, Pexels' 1st, Pixabay's 1st,
  // then each one's 2nd… Equal matches then favour the better library.
  const merged = [];
  for (let i = 0; i < Math.max(0, ...lists.map((list) => list.length)); i += 1) {
    for (const list of lists) if (list[i]) merged.push(list[i]);
  }
  return merged;
}

async function searchProvider(provider, q, { orientation = "landscape", perPage = 15, page = 1, config = env, fetchImpl = fetch } = {}) {
  const key = `${provider}|${orientation}|${perPage}|${page}|${q.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && hit.at > Date.now() - (provider === "pixabay" ? PIXABAY_CACHE_MS : CACHE_MS)) return hit.photos;

  let photos = [];
  try {
    if (provider === "pixabay") {
      const url = `https://pixabay.com/api/?${new URLSearchParams({ key: config.pixabayApiKey, q, image_type: "photo", orientation: orientation === "portrait" ? "vertical" : orientation === "landscape" ? "horizontal" : "all", safesearch: "true", per_page: String(Math.max(3, Math.min(200, perPage))), page: String(page) })}`;
      photos = ((await getJson(url, {}, fetchImpl)).hits ?? []).filter((hit) => /^https:\/\//.test(hit.largeImageURL ?? "")).map(pixabay);
    } else if (provider === "pexels") {
      const url = `https://api.pexels.com/v1/search?${new URLSearchParams({ query: q, per_page: String(perPage), page: String(page), orientation })}`;
      photos = (await getJson(url, { Authorization: config.pexelsApiKey }, fetchImpl)).photos.map(pexels);
    } else if (provider === "unsplash") {
      const url = `https://api.unsplash.com/search/photos?${new URLSearchParams({ query: q, per_page: String(perPage), page: String(page), orientation: orientation === "square" ? "squarish" : orientation, content_filter: "high" })}`;
      photos = (await getJson(url, { Authorization: `Client-ID ${config.unsplashAccessKey}`, "Accept-Version": "v1" }, fetchImpl)).results.map(unsplash);
    } else {
      // Openverse limits callers without a key: after a "too many requests",
      // don't ask again for a while (each refusal only adds to the wait).
      if (Date.now() < openverseRestingUntil) return [];
      // No shape filter: Openverse has far fewer photos, and the site crops them to fit.
      const url = `https://api.openverse.org/v1/images/?${new URLSearchParams({ q, license: "cc0,pdm", source: "flickr,wikimedia", category: "photograph", mature: "false", page_size: String(perPage), page: String(page) })}`;
      // Openverse matches loosely ("karak chai" finds a Viking at Karak
      // castle): keep only photos whose title or tags have every search word.
      photos = (await getJson(url, {}, fetchImpl)).results.filter((p) => /^https:\/\//.test(p.url ?? "") && describes(p, q)).map(openverse);
    }
  } catch (error) {
    if (provider === "openverse" && error?.status === 429) {
      openverseRestingUntil = Date.now() + OPENVERSE_REST_MS;
      logger.warn("Free photo search is limiting requests; pausing it. Set PEXELS_API_KEY for reliable photos.", { component: "photos", provider });
      return [];
    }
    logger.warn("Photo search failed", { component: "photos", provider, error });
    return [];
  }
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  cache.set(key, { at: Date.now(), photos });
  return photos;
}

/** Unsplash asks to be told when one of its photos is used. */
export function reportPhotoUse(photo, { config = env, fetchImpl = fetch } = {}) {
  if (photo.source !== "unsplash" || !photo.download || !config.unsplashAccessKey) return;
  fetchImpl(photo.download, { headers: { Authorization: `Client-ID ${config.unsplashAccessKey}` }, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => undefined);
}

export function clearPhotoCache() {
  cache.clear();
  openverseRestingUntil = 0;
}
