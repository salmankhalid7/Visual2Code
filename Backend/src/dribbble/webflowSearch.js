import { matchWords, topicWords } from "./dribbbleSearch.js";
import { httpError } from "../lib/httpError.js";

/**
 * Made in Webflow (webflow.com/made-in-webflow): real sites and templates
 * built on Webflow, grouped by topic (/made-in-webflow/restaurant,
 * /fitness, /real-estate…). Each entry is a live site, so the reference is a
 * screenshot of it; Webflow's own screenshot of the site is the fallback when
 * the site has moved.
 *
 * The pages (allowed by Webflow's robots.txt) are fetched with a plain
 * request that says plainly who is asking, and read without a browser: the
 * topic page lists its entries in a JSON-LD block, and an entry page holds
 * the site's details. A page that can't be read returns nothing, so the rest
 * of "Find designs" still works.
 */

export const WEBFLOW_BASE = "https://webflow.com/made-in-webflow";
const TIMEOUT_MS = 25_000;
export const WEBFLOW_USER_AGENT = "Visual2Code-student-project/1.0 (final year project; low volume)";

// Made in Webflow's own topics.
const TOPICS = new Set([
  "3d", "agency", "animation", "app", "architecture", "b2b", "blog", "design", "ecommerce", "education", "event",
  "fashion", "finance", "fintech", "fitness", "health", "illustration", "landing-page", "marketing", "mobile-app",
  "music", "nonprofit", "personal", "photography", "portfolio", "real-estate", "restaurant", "saas", "startup",
  "technology", "travel", "wedding",
]);

// Everyday words for those topics.
const SYNONYMS = {
  cafe: "restaurant", coffee: "restaurant", bakery: "restaurant", pizza: "restaurant", burger: "restaurant", food: "restaurant",
  bar: "restaurant", pub: "restaurant", diner: "restaurant", bistro: "restaurant", kitchen: "restaurant", catering: "restaurant", hotel: "travel",
  gym: "fitness", yoga: "fitness", sport: "fitness", sports: "fitness", training: "fitness", trainer: "fitness",
  dental: "health", dentist: "health", clinic: "health", doctor: "health", medical: "health", hospital: "health", pharmacy: "health",
  spa: "health", salon: "fashion", beauty: "fashion", clothing: "fashion", clothes: "fashion", boutique: "fashion", jewellery: "fashion", jewelry: "fashion",
  school: "education", academy: "education", university: "education", college: "education", course: "education", courses: "education", tutor: "education",
  property: "real-estate", estate: "real-estate", realty: "real-estate", realtor: "real-estate", homes: "real-estate", apartment: "real-estate", apartments: "real-estate",
  store: "ecommerce", shop: "ecommerce", phone: "ecommerce", phones: "ecommerce", electronics: "ecommerce",
  bank: "finance", accounting: "finance", accountant: "finance", insurance: "finance", crypto: "fintech",
  charity: "nonprofit", ngo: "nonprofit", foundation: "nonprofit", band: "music", musician: "music", dj: "music",
  photographer: "photography", studio: "agency", marketing: "marketing", software: "saas", tech: "technology",
  travel: "travel", tour: "travel", tours: "travel", tourism: "travel", wedding: "wedding", weddings: "wedding", events: "event", conference: "event",
  architect: "architecture", interior: "architecture", construction: "architecture", builder: "architecture",
};

/** Made in Webflow topic pages for a request, best first ("coffee shop website" -> ["restaurant", "ecommerce"]). */
export function webflowTopics(query) {
  const words = [...matchWords(query), ...topicWords(query)];
  const out = [];
  const joined = matchWords(query).join("-");
  if (TOPICS.has(joined)) out.push(joined);
  for (const word of words) {
    const topic = TOPICS.has(word) ? word : SYNONYMS[word];
    if (topic && !out.includes(topic)) out.push(topic);
  }
  return out.slice(0, 2);
}

/** Fetches one Made in Webflow page's HTML ("" when it can't be read). */
export async function fetchWebflowPage(url, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(url, {
    headers: { "user-agent": WEBFLOW_USER_AGENT, accept: "text/html" },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return response.ok ? await response.text() : "";
}

const ENTRY = /^https:\/\/webflow\.com\/made-in-webflow\/website\/[a-z0-9-]+$/i;

/** The entries a topic page lists (its JSON-LD ItemList): [{ page, title, image }]. */
export function readTopicPage(html) {
  const out = [];
  const add = (list) => {
    for (const item of list.itemListElement ?? []) {
      const page = String(item?.url ?? "").replace(/\/$/, "");
      if (!ENTRY.test(page)) continue;
      out.push({ page, title: String(item.name ?? "").replace(/\s+/g, " ").trim(), image: String(item.image ?? "") });
    }
  };
  for (const [, json] of String(html ?? "").matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let data;
    try {
      data = JSON.parse(json);
    } catch {
      continue;
    }
    for (const entry of Array.isArray(data) ? data : [data]) {
      for (const node of [entry, ...(Array.isArray(entry?.["@graph"]) ? entry["@graph"] : [])]) {
        if (Array.isArray(node?.itemListElement)) add(node);
        if (Array.isArray(node?.mainEntity?.itemListElement)) add(node.mainEntity);
      }
    }
  }
  return out;
}

// Templates and kits named after Webflow itself, not one business's site.
const NOT_A_SITE = /\b(cloneable|clone|template|kit|submission|showcase|starter|wireframe|ui kit|style ?guide|client-first|relume)\b/i;

/** Keeps distinct, real-looking sites: [{ url, page, title, image, source }]. */
export function pickWebflowSites(entries, { max = 12 } = {}) {
  const seen = new Set();
  const sites = [];
  const templates = [];
  for (const entry of entries ?? []) {
    if (!entry?.page || seen.has(entry.page) || !entry.title) continue;
    seen.add(entry.page);
    const site = { url: entry.page, page: entry.page, title: entry.title.slice(0, 160), image: entry.image, source: "webflow" };
    (NOT_A_SITE.test(entry.title) ? templates : sites).push(site);
  }
  // Real business sites first; templates only to fill up.
  return [...sites, ...templates].slice(0, max);
}

/** Searches Made in Webflow's topic pages. An empty list (not an error) when nothing can be read. */
export async function searchWebflow(query, { max = 12, fetchImpl } = {}) {
  for (const topic of webflowTopics(query)) {
    let html = "";
    try {
      html = await fetchWebflowPage(`${WEBFLOW_BASE}/${topic}`, { fetchImpl });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError" || error instanceof TypeError) continue;
      throw error;
    }
    const picked = pickWebflowSites(readTopicPage(html), { max });
    if (picked.length) return picked;
  }
  return [];
}

const field = (html, name) => {
  const match = new RegExp(`"${name}":"((?:[^"\\\\]|\\\\.)*)"`).exec(html);
  if (!match) return "";
  try {
    return JSON.parse(`"${match[1]}"`);
  } catch {
    return match[1];
  }
};

/**
 * Reads an entry page: { title, liveUrl, screenshot }. The live site is its
 * webflow.io address; the screenshot is Webflow's picture of the site.
 */
export function readEntryPage(html) {
  const text = String(html ?? "");
  const profile = text.indexOf('"siteProfile"');
  const part = profile >= 0 ? text.slice(profile) : text;
  const shortName = field(part, "shortName");
  const shown = /https:\/\/([a-z0-9-]+)\.webflow\.io/i.exec(text)?.[1];
  const name = /^[a-z0-9-]+$/i.test(shortName) ? shortName : shown;
  const screenshot = field(part, "thumbImg");
  return {
    title: field(part, "title").replace(/\s+/g, " ").trim().slice(0, 160),
    liveUrl: name ? `https://${name.toLowerCase()}.webflow.io/` : "",
    screenshot: /^https:\/\//.test(screenshot) ? screenshot : "",
  };
}

/** Opens one entry page and reads its details. */
export async function webflowSiteInfo(page, { fetchImpl } = {}) {
  if (!ENTRY.test(String(page ?? "").replace(/\/$/, ""))) throw httpError(400, "That isn't a Made in Webflow site link.");
  let html;
  try {
    html = await fetchWebflowPage(page, { fetchImpl });
  } catch {
    throw httpError(502, "Webflow didn't answer. Try again in a moment.");
  }
  if (!html) throw httpError(502, "That Webflow site couldn't be read.");
  return readEntryPage(html);
}
