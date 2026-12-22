import { closeDribbblePage, newDribbblePage, requireBrowser } from "./browser.js";
import { isAboutTopic, matchWords, topicWords } from "./dribbbleSearch.js";
import { httpError } from "../lib/httpError.js";

/**
 * Lapa Ninja (a hand-picked gallery of landing pages) as a design source
 * alongside Dribbble, Behance, Awwwards, Made in Webflow and the others.
 * Lapa serves its search results as plain JSON (`/api/search/?q=…&page=1`)
 * and each entry's page links out to the live site, so the reference is a
 * screenshot of that site (falling back to Lapa's own big screenshot).
 */

export const LAPA_BASE = "https://www.lapa.ninja";
export const LAPA_IMAGE_BASE = "https://cdn.lapa.ninja/assets/images";
const LAPA_SEARCH_API = `${LAPA_BASE}/api/search/`;
const POST_PATH = /^https?:\/\/(?:www\.)?lapa\.ninja\/post\/([a-z0-9-]+)\/?$/i;
const IMAGE_PATH = /^https:\/\/cdn\.lapa\.ninja\/assets\/images\/(?:1x|2x)\/[a-z0-9._-]+$/i;
const REQUEST_TIMEOUT_MS = 15_000;

/** The post slug from an entry URL ("https://lapa.ninja/post/<slug>/"), or "". */
export function lapaPostSlug(value) {
  const match = POST_PATH.exec(String(value ?? "").trim());
  return match ? match[1].toLowerCase() : "";
}

export function isLapaPostUrl(value) {
  return Boolean(lapaPostSlug(value));
}

/** A Lapa CDN picture URL at the given size ("1x" thumbnails, "2x" full screenshots). */
export function lapaPicture(name, size = "1x") {
  const file = String(name ?? "").trim();
  if (!/^[a-z0-9._-]+$/i.test(file) || (size !== "1x" && size !== "2x")) return "";
  const url = `${LAPA_IMAGE_BASE}/${size}/${file}`;
  return IMAGE_PATH.test(url) ? url : "";
}

/** Validates a picture URL found on a Lapa page. */
export function lapaImageUrl(url) {
  const value = String(url ?? "").trim();
  return IMAGE_PATH.test(value) ? value : "";
}

/**
 * Keeps hits that are about the topic (by title, or by category for niche
 * galleries such as "Fintech"), each once: [{ url, page, slug, title, image, source }].
 */
export function pickLapaSites(hits, { query = "", max = 12 } = {}) {
  const seen = new Set();
  const out = [];
  for (const hit of Array.isArray(hits) ? hits : []) {
    const slug = String(hit?.slug ?? "").trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(slug) || seen.has(slug)) continue;
    const title = String(hit?.title ?? "").replace(/\s+/g, " ").trim();
    const categories = (Array.isArray(hit?.categories) ? hit.categories : []).join(" ");
    if (!title) continue;
    if (!isAboutTopic(title, query) && !isAboutTopic(categories, query)) continue;
    const image = lapaPicture(hit?.thumbName, "1x") || lapaPicture(`${slug}-thumb.webp`, "1x");
    seen.add(slug);
    const page = `${LAPA_BASE}/post/${slug}/`;
    out.push({ url: page, page, slug, title: title.slice(0, 160), image, source: "lapa" });
  }
  return out.slice(0, max);
}

// Lapa sits behind Cloudflare, which refuses plain requests: pages are read in
// a real browser (a test can pass `fetchImpl` instead).
const LAPA_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const PAGE_TIMEOUT_MS = 30_000;

async function browserText(url, { executablePath, json = false } = {}) {
  const { browser, context, page } = await newDribbblePage(executablePath ?? requireBrowser());
  try {
    let response;
    try {
      response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: PAGE_TIMEOUT_MS });
    } catch (error) {
      if (error?.name === "TimeoutError") return "";
      throw error;
    }
    if (!response || response.status() >= 400) return "";
    return json ? await page.evaluate(() => document.body?.innerText ?? "") : await page.content();
  } finally {
    await closeDribbblePage({ browser, context });
  }
}

async function getJson(url, { fetchImpl, executablePath } = {}) {
  if (fetchImpl) {
    let response;
    try {
      response = await fetchImpl(url, { headers: { Accept: "application/json", "user-agent": LAPA_UA }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch {
      return null;
    }
    if (!response?.ok) return null;
    try {
      return await response.json();
    } catch {
      return null;
    }
  }
  const text = await browserText(url, { executablePath, json: true });
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function getText(url, { fetchImpl, executablePath } = {}) {
  if (fetchImpl) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { Accept: "text/html", "user-agent": LAPA_UA },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return null;
    }
    if (!response?.ok) return null;
    return response.text().catch(() => null);
  }
  const html = await browserText(url, { executablePath, json: false });
  return html || null;
}

/**
 * Searches Lapa Ninja's search API. Returns an empty list (not an error) when
 * nothing is found or the API can't be read.
 */
export async function searchLapa(query, { max = 12, fetchImpl, executablePath } = {}) {
  const words = matchWords(query).length ? matchWords(query) : topicWords(query);
  if (!words.length) return [];
  const q = words.join(" ");
  const params = new URLSearchParams({ q, page: "1" });
  const data = await getJson(`${LAPA_SEARCH_API}?${params}`, { fetchImpl, executablePath });
  return pickLapaSites(data?.hits, { query, max });
}

function cleanSiteUrl(href) {
  try {
    const url = new URL(String(href ?? "").trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    if (/(^|\.)lapa\.ninja$/i.test(url.hostname)) return "";
    url.searchParams.delete("ref");
    url.hash = "";
    return url.href;
  } catch {
    return "";
  }
}

/**
 * Reads one Lapa entry page: the live site it links to, Lapa's big
 * screenshot and a clean title.
 */
export function parseLapaPost(html, slug = "") {
  const source = String(html ?? "");
  const titleTag = /<title>([^<]*)<\/title>/i.exec(source)?.[1] ?? "";
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(source)?.[1] ?? "";
  const h1Text = h1.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  const title = titleTag
    .replace(/\s*-\s*Landing Page Design\s*\|\s*Lapa Ninja.*$/i, "")
    .replace(/\s*\|\s*Lapa Ninja.*$/i, "")
    .replace(/\s+/g, " ")
    .trim() || h1Text.replace(/\s*Website Design$/i, "").trim();
  const refLink = /href="(https?:\/\/[^"]+[?&]ref=lapaninja[^"]*)"/i.exec(source)?.[1] ?? "";
  const liveUrl = cleanSiteUrl(refLink.replace(/&amp;/g, "&"));
  const image =
    /(https:\/\/cdn\.lapa\.ninja\/assets\/images\/2x\/[^"\s]+)/i.exec(source)?.[1] ??
    /(https:\/\/cdn\.lapa\.ninja\/assets\/images\/1x\/[^"\s]+)/i.exec(source)?.[1] ?? "";
  const fallback = lapaPicture(`${String(slug).toLowerCase()}.jpg`, "2x");
  return {
    title,
    liveUrl,
    image: lapaImageUrl(image.replace(/\\+$/, "")) || fallback,
  };
}

/** Reads one Lapa entry page from the web. */
export async function lapaSiteInfo(input, { fetchImpl, executablePath } = {}) {
  const slug = lapaPostSlug(input) || (/^[a-z0-9-]+$/i.test(String(input ?? "").trim()) ? String(input).trim().toLowerCase() : "");
  if (!slug) throw httpError(400, "That isn't a Lapa Ninja entry link (https://www.lapa.ninja/post/…).");
  const page = `${LAPA_BASE}/post/${slug}/`;
  const html = await getText(page, { fetchImpl, executablePath });
  if (!html) throw httpError(404, "That Lapa Ninja entry couldn't be found. Pick another.");
  const info = parseLapaPost(html, slug);
  const title = info.title || slug.replace(/-/g, " ");
  return {
    slug,
    url: page,
    page,
    title: title.slice(0, 160),
    image: info.image,
    liveUrl: info.liveUrl,
  };
}
