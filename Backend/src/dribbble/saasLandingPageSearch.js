import { closeDribbblePage, newDribbblePage, requireBrowser } from "./browser.js";
import { searchWords } from "./relatedWords.js";
import { httpError } from "../lib/httpError.js";

/**
 * SaaS Landing Page (a gallery of hand-picked SaaS landing pages) as a design
 * source. The site sits behind a small JavaScript browser check ("One moment,
 * please…"), so its pages are read in a real browser that lets the check run;
 * after it clears, the search results page and each entry's page are read
 * from the DOM. Each entry links out to the live site, so the reference is a
 * screenshot of that site (falling back to the gallery's own screenshot).
 */

export const SLP_BASE = "https://saaslandingpage.com";
const REQUEST_TIMEOUT_MS = 30_000;
const CHALLENGE_TIMEOUT_MS = 20_000;
// Hides the automation flag so the site's browser check finishes in headless Chromium.
const SLP_BROWSER_ARGS = ["--disable-blink-features=AutomationControlled"];

// Pages on the site that are not gallery entries.
const NAV_SLUGS = new Set([
  "pricing", "about-us", "features", "blog", "testimonials", "faq", "contact-us", "templates", "privacy-policy",
  "deals", "stacks", "tags", "fonts", "advertise", "login", "signup", "submit", "articles", "features",
]);
const ENTRY_PATH = /^https?:\/\/(?:www\.)?saaslandingpage\.com\/([a-z0-9-]+)\/?$/i;

/** The entry slug from a SaaS Landing Page URL ("https://saaslandingpage.com/<slug>/"), or "". */
export function slpEntrySlug(value) {
  const match = ENTRY_PATH.exec(String(value ?? "").trim());
  if (!match) return "";
  const slug = match[1].toLowerCase();
  return NAV_SLUGS.has(slug) ? "" : slug;
}

export function isSlpEntryUrl(value) {
  return Boolean(slpEntrySlug(value));
}

/** A gallery screenshot address (only the site's own uploads are accepted). */
export function slpImageUrl(url) {
  const value = String(url ?? "").trim();
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return "";
    if (!/(^|\.)saaslandingpage\.com$/i.test(parsed.hostname)) return "";
    if (!parsed.pathname.startsWith("/wp-content/uploads/")) return "";
    return parsed.href;
  } catch {
    return "";
  }
}

/**
 * Keeps entries that have a picture, each once. The site's own search
 * already matches the topic (its titles are product names, not niche
 * words, so a title check here would drop every real result):
 * [{ url, page, slug, title, image, liveUrl, source }].
 */
export function pickSlpSites(cards, { max = 12 } = {}) {
  const seen = new Set();
  const out = [];
  for (const card of Array.isArray(cards) ? cards : []) {
    const slug = slpEntrySlug(card?.page ?? card?.url ?? "");
    if (!slug || seen.has(slug)) continue;
    const image = slpImageUrl(card?.image);
    if (!image) continue;
    const title = String(card?.title ?? "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    seen.add(slug);
    const page = `${SLP_BASE}/${slug}/`;
    let liveUrl = "";
    try {
      const parsed = new URL(String(card?.liveUrl ?? "").trim());
      if (parsed.protocol === "https:" && !/(^|\.)saaslandingpage\.com$/i.test(parsed.hostname)) liveUrl = parsed.href;
    } catch {}
    out.push({ url: page, page, slug, title: title.slice(0, 160), image, liveUrl, source: "saaslandingpage" });
  }
  return out.slice(0, max);
}

// Waits for the "One moment, please…" browser check to hand over to the real page.
// Every real page's title ends with "SaaS Landing Page"; the check page's does not.
async function waitForChallenge(page) {
  const started = Date.now();
  while (Date.now() - started < CHALLENGE_TIMEOUT_MS) {
    let title = "";
    try {
      title = await page.title();
    } catch {}
    if (/saas landing page/i.test(title) && !/one moment|just a moment|attention required|please wait/i.test(title)) {
      await page.waitForTimeout(500);
      return true;
    }
    await page.waitForTimeout(500);
  }
  return false;
}

// Runs `reader` in the page, retrying if the page is still navigating (the
// check reloads once as it clears).
async function evaluateStable(page, reader, timeoutMs = 12_000) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      return await page.evaluate(reader);
    } catch (error) {
      lastError = error;
      await page.waitForTimeout(700);
    }
  }
  throw lastError;
}

async function openPage(url, executablePath) {
  const browserPath = executablePath ?? requireBrowser();
  const opened = await newDribbblePage(browserPath, SLP_BROWSER_ARGS);
  try {
    await opened.page.goto(url, { waitUntil: "domcontentloaded", timeout: REQUEST_TIMEOUT_MS });
    const ready = await waitForChallenge(opened.page);
    if (!ready) {
      await closeDribbblePage(opened);
      return null;
    }
    return opened;
  } catch (error) {
    await closeDribbblePage(opened).catch(() => {});
    if (error?.name === "TimeoutError") return null;
    throw error;
  }
}

// Runs in the page: one entry per gallery card (its entry page, title, picture and live link).
const READ_SLP_CARDS = () => {
  const NAV = /^\/(?:pricing|about-us|features|blog|testimonials|faq|contact-us|templates|privacy-policy|deals|stacks|tags|fonts|tag|font|technology|articles|submit|advertise|login|signup)\/?$/i;
  const isEntry = (href) => {
    try {
      const u = new URL(href);
      return u.hostname === "saaslandingpage.com" && /^\/[a-z0-9-]+\/$/i.test(u.pathname) && !NAV.test(u.pathname);
    } catch {
      return false;
    }
  };
  const SKIP_HOST = /(?:twitter\.com|x\.com|facebook\.com|instagram\.com|linkedin\.com|youtube\.com|dribbble\.com|threads\.net|tiktok\.com|saaslandingpage\.com|saasinterface\.com|framer\.website)/i;
  const out = [];
  const seen = new Set();
  for (const anchor of document.querySelectorAll("a[href]")) {
    const href = anchor.href;
    if (!isEntry(href)) continue;
    const page = href;
    if (seen.has(page)) continue;
    // Climb to the card: the largest ancestor that still holds only this entry.
    let scope = anchor;
    for (let depth = 0; depth < 6 && scope.parentElement; depth += 1) {
      const parent = scope.parentElement;
      const pages = new Set([...parent.querySelectorAll("a[href]")].filter((x) => isEntry(x.href)).map((x) => x.href));
      if (pages.size > 1) break;
      scope = parent;
    }
    seen.add(page);
    const title =
      ([...scope.querySelectorAll("a[href]")].find((x) => isEntry(x.href) && x.innerText.trim())?.innerText || "")
        .replace(/\s+/g, " ").trim() ||
      [...scope.querySelectorAll("h1,h2,h3,h4")].map((x) => x.innerText.replace(/\s+/g, " ").trim()).find(Boolean) ||
      "";
    const img = scope.querySelector('img[src*="/wp-content/uploads/"]');
    const srcset = img?.getAttribute("srcset") || "";
    const largest = srcset.split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean).pop();
    const image = largest || img?.getAttribute("src") || "";
    const liveUrl = [...scope.querySelectorAll('a[href^="http"]')].map((x) => x.href).find((h) => !SKIP_HOST.test(h)) || "";
    out.push({ page, title, image, liveUrl });
  }
  return out;
};

// Runs on an entry page: its title, the live site it links to and its big screenshot.
const READ_SLP_SITE = () => {
  const SKIP_HOST = /(?:twitter\.com|x\.com|facebook\.com|instagram\.com|linkedin\.com|youtube\.com|dribbble\.com|threads\.net|tiktok\.com|saaslandingpage\.com|saasinterface\.com|framer\.website)/i;
  const external = [...document.querySelectorAll('a[href^="http"]')]
    .map((a) => a.href)
    .filter((href) => !SKIP_HOST.test(href));
  const liveUrl = external[0] || "";
  const uploads = [...document.querySelectorAll('img[src*="/wp-content/uploads/"]')]
    .map((img) => img.getAttribute("src") || "")
    .filter(Boolean);
  const shot = uploads.find((src) => /\/uploads\/\d{4}\/\d{2}\//.test(src) && !/banner|advert|sponsor/i.test(src)) || uploads[0] || "";
  const ogImage = document.querySelector('meta[property="og:image"]')?.getAttribute("content") || "";
  const h1 = (document.querySelector("h1")?.innerText || "").replace(/\s+/g, " ").trim();
  const title = (h1 || document.title || "").replace(/\s*(?:page\s*)?-\s*SaaS Landing Page.*$/i, "").replace(/\s+/g, " ").trim();
  return { title, liveUrl, image: shot || ogImage };
};

/**
 * Searches SaaS Landing Page for the topic. Returns an empty list (not an
 * error) when nothing is found or the page can't be read.
 */
export async function searchSaasLandingPage(query, { max = 12, executablePath } = {}) {
  // The topic, then related words: the gallery is software companies only, so
  // "bakery" finds nothing but "food" finds food-ordering and restaurant software.
  const words = searchWords(query, { max: 4 });
  if (!words.length) return [];
  const found = [];
  const seen = new Set();
  for (const q of words.slice(0, 3)) {
    const params = new URLSearchParams({ s: q });
    const opened = await openPage(`${SLP_BASE}/?${params}`, executablePath);
    if (!opened) continue;
    let cards = [];
    try {
      cards = await evaluateStable(opened.page, READ_SLP_CARDS);
    } finally {
      await closeDribbblePage(opened);
    }
    for (const site of pickSlpSites(cards, { max })) {
      if (!seen.has(site.slug)) {
        seen.add(site.slug);
        found.push(site);
      }
    }
    // Enough to pick from: stop early (each search opens a browser).
    if (found.length >= 4) break;
  }
  return found.slice(0, max);
}

/** Reads one entry page: title, live site link and big screenshot. */
export async function slpSiteInfo(input, { executablePath } = {}) {
  const slug = slpEntrySlug(input) || (/^[a-z0-9-]+$/i.test(String(input ?? "").trim()) && !NAV_SLUGS.has(String(input).trim().toLowerCase()) ? String(input).trim().toLowerCase() : "");
  if (!slug) throw httpError(400, "That isn't a SaaS Landing Page link (https://saaslandingpage.com/<name>/).");
  const page = `${SLP_BASE}/${slug}/`;
  const opened = await openPage(page, executablePath);
  if (!opened) throw httpError(502, "SaaS Landing Page didn't answer. Try again in a moment.");
  let info;
  try {
    info = await evaluateStable(opened.page, READ_SLP_SITE);
  } finally {
    await closeDribbblePage(opened);
  }
  return {
    slug,
    url: page,
    page,
    title: String(info?.title || slug.replace(/-/g, " ")).replace(/\s+/g, " ").trim().slice(0, 160),
    image: slpImageUrl(info?.image),
    liveUrl: (() => {
      try {
        const parsed = new URL(String(info?.liveUrl ?? ""));
        if (parsed.protocol === "https:" && !/(^|\.)saaslandingpage\.com$/i.test(parsed.hostname)) return parsed.href;
      } catch {}
      return "";
    })(),
  };
}
