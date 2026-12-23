import { closeDribbblePage, newDribbblePage, requireBrowser } from "./browser.js";
import { isAboutTopic, matchWords, topicWords } from "./dribbbleSearch.js";
import { isKnownTopic, relatedTo, topicList } from "./relatedWords.js";
import { httpError } from "../lib/httpError.js";

/**
 * Awwwards (the awards gallery of the best real websites) as a design source,
 * alongside Dribbble, Behance and the galleries. Each entry is a live site the
 * awards jury picked, so the reference is a screenshot of that site (like
 * One Page Love and Land-book); its Awwwards preview picture is the fallback.
 *
 * Awwwards has no keyless API. Its topic pages (`/websites/<topic>/`) and
 * entry pages (`/sites/<slug>`), which its robots.txt allows, are fetched with
 * a plain request that says plainly who is asking (it turns away automated
 * browsers, and we don't try to look like one), then read offline in a
 * browser with every network request blocked. Like the other sources, a page
 * that can't be read simply returns nothing so "Find designs" still works.
 */

export const AWWWARDS_BASE = "https://www.awwwards.com";
const SEARCH_TIMEOUT_MS = 30_000;
const PREVIEW_WIDTH = 880;

/** An Awwwards preview picture at the large size, or "" for anything else. */
export function awwwardsPreview(url) {
  const value = String(url ?? "").split(/\s/)[0].trim();
  if (!/^https:\/\/assets\.awwwards\.com\/awards\//.test(value)) return "";
  return value.replace(/\/cache\/thumb_\d+_\d+\//, `/cache/thumb_${PREVIEW_WIDTH}_660/`);
}

// Awwwards categories about how a site is made, not what it's about.
const AWWWARDS_STYLE = new Set(["mobile", "responsive", "animation", "interaction", "typography", "minimal", "colorful", "illustration", "3d", "ui", "ux", "web", "design", "transitions", "scrolling", "storytelling"]);

/** The relative topic slugs to try for a request, best first ("coffee shop website" -> ["coffee"]). */
export function awwwardsSlugs(query) {
  const topics = matchWords(query);
  const words = (topics.length ? topics : topicWords(query)).filter((word) => word.length > 1 && !AWWWARDS_STYLE.has(word)).slice(0, 3);
  if (!words.length) return [];
  const slugs = [words.join("-")];
  // Then each word alone, except Awwwards' style categories ("mobile" means
  // sites that work well on phones, not phone shops).
  // Then each topic alone, phrases kept whole ("real estate", never "real"),
  // and only ones known to be topics: "project" alone is Awwwards' category
  // for any project at all (an oyster charity for "project management").
  const named = topicList(query).filter((topic) => !AWWWARDS_STYLE.has(topic));
  if (words.length > 1) slugs.push(...named.filter((topic) => topic.includes(" ") || isKnownTopic(topic)).map((topic) => topic.replace(/\s+/g, "-")));
  // Then a known topic's nearest relatives ("project management" -> productivity, saas).
  for (const topic of named.filter(isKnownTopic)) slugs.push(...relatedTo(topic).slice(0, 2).filter((word) => !AWWWARDS_STYLE.has(word)));
  return [...new Set(slugs)];
}

/** The full address of an Awwwards entry page, from "/sites/<slug>" or a full URL. */
export function awwwardsSiteUrl(value) {
  const text = String(value ?? "").trim();
  const match = /^(?:https?:\/\/(?:www\.)?awwwards\.com)?\/?sites\/([a-z0-9-]+)\/?$/i.exec(text);
  return match ? `${AWWWARDS_BASE}/sites/${match[1]}` : "";
}

/** Whether a URL is an Awwwards entry page (https://www.awwwards.com/sites/…). */
export function isAwwwardsSiteUrl(value) {
  return Boolean(awwwardsSiteUrl(value));
}

/** The site the Awwwards entry links out to, if it is a normal public address. */
function liveSiteUrl(value) {
  try {
    const url = new URL(String(value ?? "").trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    if (/(^|\.)awwwards\.com$/i.test(url.hostname)) return "";
    return url.href;
  } catch {
    return "";
  }
}

function cardSlug(card) {
  const slug = String(card?.slug ?? "").trim().toLowerCase();
  if (/^[a-z0-9-]+$/.test(slug)) return slug;
  const match = /\/sites\/([a-z0-9-]+)/i.exec(String(card?.page ?? card?.href ?? ""));
  return match ? match[1].toLowerCase() : "";
}

/**
 * Keeps real Awwwards entries about the topic, each once, with a live site or
 * a preview picture: [{ url, liveUrl, page, title, image, source }].
 */
export function pickAwwwardsSites(cards, { query = "", max = 12 } = {}) {
  const seen = new Set();
  const out = [];
  for (const card of cards ?? []) {
    const slug = cardSlug(card);
    if (!slug || seen.has(slug)) continue;
    const liveUrl = liveSiteUrl(card.liveUrl ?? card.live ?? card.liveSite);
    const image = awwwardsPreview(card.image);
    const title = String(card.title ?? "").replace(/\s+/g, " ").trim();
    if (!liveUrl && !image) continue;
    const tags = Array.isArray(card.tags) ? card.tags.join(" ") : "";
    if (!isAboutTopic(title, query) && !isAboutTopic(tags, query)) continue;
    seen.add(slug);
    const page = `${AWWWARDS_BASE}/sites/${slug}`;
    out.push({
      url: liveUrl || page,
      liveUrl,
      page,
      title: title.slice(0, 160),
      image,
      source: "awwwards",
    });
  }
  return out.slice(0, max);
}

// Runs in the page: one card per Awwwards entry, reading its preview picture
// (2x srcset), its title, tags and the link out to the live site.
const READ_CARDS = () => {
  const out = [];
  const seen = new Set();
  const add = (li, link) => {
    let path = link.getAttribute("href") || "";
    try {
      path = new URL(path, location.href).pathname;
    } catch {}
    const match = /^\/sites\/([a-z0-9-]+)\/?$/i.exec(path);
    if (!match || seen.has(match[1])) return;
    seen.add(match[1]);
    let model = {};
    try {
      model = JSON.parse(li?.getAttribute("data-collectable-model-value") || "{}");
    } catch {}
    const img = li?.querySelector("img.figure-rollover__file, img[data-srcset], img[srcset]");
    const candidates = (img?.getAttribute("data-srcset") || img?.getAttribute("srcset") || "")
      .split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean);
    const image = candidates.at(-1) || img?.getAttribute("data-src") || img?.getAttribute("src") || "";
    const live = li?.querySelector('a.figure-rollover__bt[href^="http"]')?.getAttribute("href") || "";
    const title = String(model.title || img?.getAttribute("alt") || link.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    out.push({
      slug: match[1],
      page: `${location.origin}/sites/${match[1]}`,
      title,
      image,
      liveUrl: live,
      tags: Array.isArray(model.tags) ? model.tags : [],
    });
  };
  for (const li of document.querySelectorAll("li[data-collectable-model-value], li.js-collectable")) {
    const link = li.querySelector('a.figure-rollover__link[href*="/sites/"], a[href*="/sites/"]');
    if (link) add(li, link);
  }
  for (const link of document.querySelectorAll('a[href*="/sites/"]')) {
    const path = link.getAttribute("href") || "";
    const match = /\/sites\/([a-z0-9-]+)/i.exec(path);
    if (match && !seen.has(match[1])) add(link.closest("li") || link, link);
  }
  return out;
};

// Runs on an entry page: its title, the live site it links to and an og:image preview.
const READ_SITE = () => {
  const meta = (name) => document.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute("content") || "";
  const title = (document.querySelector("h1")?.textContent || meta("og:title") || document.title || "")
    .replace(/\s+-\s+Awwwards.*$/i, "").replace(/\s+/g, " ").trim();
  const blocked = /(^|\.)(awwwards\.com|twitter\.com|facebook\.com|linkedin\.com|pinterest\.com|instagram\.com|youtube\.com|google\.com|streamlinehq\.com)$/i;
  const external = [...document.querySelectorAll('a[href^="http"]')]
    .map((a) => ({ href: a.href, text: (a.innerText || a.getAttribute("aria-label") || "").trim() }))
    .filter((a) => {
      try {
        return !blocked.test(new URL(a.href).hostname);
      } catch {
        return false;
      }
    });
  const preferred = external.find((a) => /visit|launch|live site/i.test(a.text)) ?? external[0];
  const liveUrl = preferred?.href || "";
  const preview = meta("og:image") || meta("twitter:image") || [...document.querySelectorAll("img")]
    .map((img) => img.getAttribute("data-src") || img.currentSrc || img.src || "")
    .find((src) => /^https:\/\/assets\.awwwards\.com\/awards\//.test(src)) || "";
  return { title, liveUrl, image: preview };
};

// Says plainly who is asking; Awwwards serves its pages to it.
export const AWWWARDS_USER_AGENT = "Visual2Code-student-project/1.0 (final year project; low volume)";

/** Fetches one Awwwards page's HTML: { status, html }. */
export async function fetchAwwwardsPage(url, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, {
    headers: { "user-agent": AWWWARDS_USER_AGENT, accept: "text/html" },
    redirect: "follow",
    signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
  });
  return { status: response.status, html: response.ok ? await response.text() : "" };
}

/** Runs `reader` on fetched HTML in a browser page that can't load anything. */
async function readHtml(html, reader, executablePath) {
  const { browser, context, page } = await newDribbblePage(executablePath);
  try {
    await page.route("**/*", (route) => route.abort());
    await page.setContent(html, { waitUntil: "domcontentloaded", timeout: SEARCH_TIMEOUT_MS });
    return await page.evaluate(reader);
  } finally {
    await closeDribbblePage({ browser, context });
  }
}

async function readCards(url, executablePath, fetchImpl) {
  try {
    const { html } = await fetchAwwwardsPage(url, { fetchImpl });
    return html ? await readHtml(html, READ_CARDS, executablePath) : [];
  } catch (error) {
    if (error?.name === "TimeoutError" || error?.name === "AbortError") return [];
    throw error;
  }
}

/** Searches Awwwards topic pages. An empty list (not an error) when nothing is found or the page can't be read. */
export async function searchAwwwards(query, { executablePath, max = 12, fetchImpl } = {}) {
  const slugs = awwwardsSlugs(query);
  if (!slugs.length) return [];
  const browserPath = executablePath ?? requireBrowser();
  for (const slug of slugs) {
    const cards = await readCards(`${AWWWARDS_BASE}/websites/${slug}/`, browserPath, fetchImpl);
    if (!cards.length) continue;
    // Every site must be about the topic, even on a near category's page:
    // Awwwards' "productivity" page is full of studios called "productions".
    const picked = pickAwwwardsSites(cards, { query, max });
    if (picked.length) return picked;
  }
  return [];
}

/** Opens one Awwwards entry page and reads its title, live site and preview picture. */
export async function awwwardsSiteInfo(url, { executablePath, fetchImpl } = {}) {
  const pageUrl = awwwardsSiteUrl(url);
  if (!pageUrl) throw httpError(400, "That isn't an Awwwards site link (https://www.awwwards.com/sites/…).");
  let fetched;
  try {
    fetched = await fetchAwwwardsPage(pageUrl, { fetchImpl });
  } catch {
    throw httpError(502, "Awwwards didn't answer. Try again in a moment.");
  }
  if (fetched.status === 404) throw httpError(404, "That Awwwards site couldn't be found. Pick another.");
  if (fetched.status >= 400) throw httpError(502, `Awwwards answered with an error (${fetched.status}).`);
  const info = await readHtml(fetched.html, READ_SITE, executablePath ?? requireBrowser());
  return {
    title: String(info?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
    liveUrl: liveSiteUrl(info?.liveUrl),
    image: awwwardsPreview(info?.image),
  };
}
