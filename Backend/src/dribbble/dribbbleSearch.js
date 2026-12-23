import { closeDribbblePage, newDribbblePage, requireBrowser } from "./browser.js";
import { httpError } from "../lib/httpError.js";

/**
 * Reference search (step 2): search dribbble.com for the user's niche, read
 * the shot cards, and pick the strongest *website* references. Pure ranking
 * (pickReferences) is separate so it can be tested without a browser.
 *
 * Dribbble has no keyless API, so the results page is read with a headless
 * browser. The selectors are defensive: Dribbble changes its markup often,
 * so the page context returns whatever it can find and the ranker makes do.
 */

const BASE = "https://dribbble.com";
const SHOT_PATH = /^\/shots\/\d+/;
// Shot pictures live on Dribbble's CDN; "?resize=1600x" asks it for a size
// big enough for the AI to read the design (search shows 400px thumbnails).
const CDN_IMAGE = /^https:\/\/cdn\.dribbble\.com\/userupload\//;
export const REFERENCE_WIDTH = 1600;

/** A shot picture's address at a readable size, or "" for anything else. */
export function largeImage(url) {
  const value = String(url ?? "").trim();
  if (!CDN_IMAGE.test(value)) return "";
  return `${value.split("?")[0]}?resize=${REFERENCE_WIDTH}x&vertical=center`;
}
const SEARCH_TIMEOUT_MS = 30_000;
const MAX_SHOTS = 40;

// Words in a shot's title that suggest it is a website (not a logo, icon,
// illustration or app-only mock), so we prefer the right kind of reference.
const WEB_WORDS = /\b(web|website|web ?design|landing|home ?page|homepage|site|e-?commerce|store ?front|ui|ux|interface|dashboard|app design|saas|portfolio|agency)\b/i;

// The user's prompt becomes a search query: drop a leading article/possessive
// and any trailing punctuation, keep the rest ("a bakery website" -> "bakery website").
// Words of a request that aren't its topic ("make a school website please").
const FILLER = new Set(["make", "build", "create", "want", "need", "please", "plz", "pls", "can", "could", "would", "you", "like", "give", "get", "nice", "good", "great", "beautiful", "cool", "simple", "new", "some", "kind", "sort", "type", "our", "your", "mine", "just", "really", "very", "something", "one", "website", "web", "site", "websites", "sites", "landing", "page", "pages", "design", "designs", "homepage", "for", "and", "with", "the", "about", "that", "this", "which", "who", "are", "have"]);

// Describing words that aren't the topic ("a specialty coffee shop" is about coffee).
const ADJECTIVES = new Set(["specialty", "speciality", "premium", "luxury", "luxurious", "modern", "artisan", "artisanal", "boutique", "professional", "busy", "local", "best", "fresh", "organic", "family", "traditional", "authentic", "elegant", "minimal", "minimalist", "bold", "creative", "small", "big", "top", "leading", "trusted", "affordable", "cheap", "friendly", "cozy", "cosy", "classic", "independent", "award", "winning", "certified", "online", "pakistani", "indian", "italian", "american", "british", "global", "international", "name", "named", "called"]);

/**
 * The part of a request that says what the business is: without its name
 * ("Brewly, a coffee shop…" → "a coffee shop…"), where it is ("in Lahore")
 * or the rest of the description (other sentences, "Pages: …").
 */
export function topicClause(prompt) {
  let text = String(prompt ?? "").replace(/\s+/g, " ").trim();
  // "Brewly, a …" / "FitTrack Pro – an …" / "Spice Route: the …" / "Brewly is a …"
  text = text.replace(/^[^,.:;!?]{1,40}?\s*(?:,|:|\s[-–—]\s)\s*(?=(?:a|an|the|our|my)\s)/i, "");
  text = text.replace(/^(?:[A-Z0-9][\w'&.]*\s+){0,3}[A-Z0-9][\w'&.]*\s+(?:is|are)\s+(?=(?:a|an|the)\s)/, "");
  // "Orbit Cloud: web hosting …"
  text = text.replace(/^(?:[A-Z0-9][\w'&.]*\s+){0,2}[A-Z0-9][\w'&.]*\s*:\s+/, "");
  // "… called Brewly" / "named Brewly"
  text = text.replace(/\s(?:called|named)\s+(?:[A-Z0-9][\w'&.]*\s*){1,3}/g, " ");
  // The first sentence only.
  text = text.split(/(?<=[a-z0-9)])[.!?]\s|\n/i)[0];
  // Not where it is, nor who it serves when the business was named before that.
  text = text.replace(/\s(?:in|at|near|from|based in|located in)\s.*$/i, "");
  const before = (word) => text.split(new RegExp(`\\s${word}\\s`, "i"))[0];
  for (const word of ["for", "with", "that", "which", "who", "where"]) {
    if (topicWords(before(word)).some((w) => !ADJECTIVES.has(w))) text = before(word);
  }
  return text.trim();
}

export function deriveQuery(prompt) {
  // The topic words, then "website": Dribbble's search matches any word, so
  // "make ... please" brought back unrelated designs. The business's name,
  // town and describing words are left out (they find nothing, or the wrong thing).
  const clause = topicWords(topicClause(prompt)).filter((word) => !ADJECTIVES.has(word));
  if (clause.length) return `${clause.slice(0, 3).join(" ")} website`;
  const topics = topicWords(prompt);
  if (topics.length) return `${topics.slice(0, 4).join(" ")} website`;
  return String(prompt ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(a|an|the|my|our|your)\s+/i, "")
    .replace(/[.!?,;:]+\s*$/, "")
    .slice(0, 80)
    .trim();
}

// Whether a shot looks like a website reference: a landscape (wide) image is
// the strongest signal, a web-y title another.
function webScore(shot) {
  let score = 0;
  if (shot.title && WEB_WORDS.test(shot.title)) score += 3;
  if (shot.width && shot.height && shot.width > shot.height) score += 2;
  if (shot.title) score += 1;
  return score;
}

/**
 * Ranks the shots returned by the search: dedupe by image, prefer web-looking
 * ones, then keep the search engine's order (earlier = more relevant). Returns
 * up to `max` shots as { url, title, image, width, height, web }.
 */
// Words that say "a website", not what it's about.
const GENERIC = new Set(["website", "web", "site", "landing", "page", "design", "ui", "ux", "homepage", "home", "for", "and", "with", "the", "a", "an", "of", "modern", "best"]);

/** The words of a search that say what the site is about ("bakery website" -> ["bakery"]). */
export function topicWords(query) {
  return String(query ?? "").toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2 && !GENERIC.has(word) && !FILLER.has(word));
}

/** Whether a design's title is about what was searched for (Behance uses this too). */
export function isAboutTopic(title, query) {
  return aboutTopic({ title }, matchWords(query));
}

// Two words that only mean the topic together: "project management" is not
// any project (an oyster charity) and "interior design" is not any design.
export const TOPIC_PHRASES = [
  ["real", "estate"], ["coffee", "shop"], ["ice", "cream"], ["car", "wash"], ["project", "management"], ["time", "tracking"],
  ["web", "hosting"], ["food", "delivery"], ["interior", "design"], ["personal", "training"], ["digital", "marketing"],
  ["event", "planning"], ["social", "media"], ["fitness", "coaching"],
];

/** Topic words with known phrases kept whole (["project management", "tool"]). */
function withPhrases(words) {
  let out = [...words];
  for (const [a, b] of TOPIC_PHRASES) {
    const i = out.indexOf(a);
    if (i >= 0 && out[i + 1] === b) out = [...out.slice(0, i), `${a} ${b}`, ...out.slice(i + 2)];
  }
  return out;
}

// Words that say what kind of place it is, not what it sells: "phone store"
// must match phones, not any store (a rug store, a supplement store).
const KIND = new Set(["store", "stores", "shop", "shops", "online", "ecommerce", "commerce", "business", "company", "brand", "agency", "services", "service", "official", "local", "small", "app", "platform", "tool", "tools", "software", "solution", "solutions", "system", "systems", "studio", "studios", "firm", "firms", "group", "house", "co"]);

/** The words a design's title must match: the topic without the kind of place, unless that is all there is. */
export function matchWords(query) {
  const topics = topicWords(query);
  const specific = topics.filter((word) => !KIND.has(word));
  return specific.length ? specific : topics;
}

// Whether a shot is about the topic searched for: a title word starting the
// same way ("bakery" matches "bakery" and "bakeries").
function aboutTopic(shot, topics) {
  if (!topics.length) return true;
  // "Phone version of a shoe store" is a shoe store shown on a phone.
  const words = String(shot.title ?? "").toLowerCase().replace(/\b(phone|mobile|tablet|desktop)\s+(version|view|screens?|layout|app)\b/g, " ").split(/[^a-z0-9]+/);
  const has = (topic) => words.some((word) => word.startsWith(topic.slice(0, Math.max(4, topic.length - 2))));
  // A phrase needs all its words ("project management", not just "project").
  return withPhrases(topics).some((topic) => topic.split(" ").every(has));
}

export function pickReferences(shots, { max = 3, query = "" } = {}) {
  const topics = matchWords(query);
  const seen = new Set();
  const ranked = [];
  for (const shot of shots ?? []) {
    const image = String(shot.image ?? "").trim();
    const url = String(shot.url ?? "").trim();
    // Only real shots ("/shots/26254052-…"), not menu links like "/shots/popular".
    if (!url || !SHOT_PATH.test(url)) continue;
    if (image && seen.has(image)) continue;
    if (image) seen.add(image);
    ranked.push({ ...shot, url, image, title: String(shot.title ?? "").trim(), web: webScore(shot) });
  }
  // Designs about the topic first (a bakery search shouldn't pick a football
  // site). Off-topic designs are never used.
  return ranked.filter((shot) => aboutTopic(shot, topics))
    .sort((a, b) => b.web - a.web)
    .slice(0, max)
    .map(({ url, title, image, width, height, web }) => ({
      url: url.startsWith("http") ? url : `${BASE}${url}`,
      title: title.replace(/^View\s+/i, ""),
      image: largeImage(image),
      width: width ?? null,
      height: height ?? null,
      web,
      source: "dribbble",
    }));
}

// Runs in the page and returns every shot card it can find as plain data.
// A card's link is an overlay; its picture is a sibling in the same card.
const READ_SHOTS = () => {
  const shots = [];
  const seen = new Set();
  for (const link of document.querySelectorAll('a[href^="/shots/"]')) {
    const id = (link.getAttribute("href") ?? "").split("?")[0];
    if (!/^\/shots\/\d+/.test(id) || seen.has(id)) continue;
    seen.add(id);
    const card = link.closest("li") ?? link.parentElement?.parentElement ?? link;
    const img = card.querySelector('img[srcset*="/userupload/"], img[src*="/userupload/"]');
    let image = "";
    if (img) {
      const candidates = (img.getAttribute("srcset") ?? "").split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean);
      image = candidates.at(-1) || img.getAttribute("src") || "";
    }
    const label = link.querySelector(".accessibility-text")?.textContent ?? "";
    const title = (img?.getAttribute("alt") || label || "").replace(/\s+/g, " ").trim();
    // Search thumbnails are 4:3 crops; a shot is a picture of a design, not a phone mock, when it's wide.
    shots.push({ url: id, title, image, width: 4, height: 3 });
  }
  return shots;
};

/**
 * Searches dribbble.com and returns the strongest references. Returns an
 * empty list (not an error) when nothing is found or the site can't be read.
 */
export async function searchDribbble(query, { executablePath } = {}) {
  const q = deriveQuery(query);
  if (!q) return [];
  const browserPath = executablePath ?? requireBrowser();
  const url = `${BASE}/search/${encodeURIComponent(q)}`;
  const { browser, context, page } = await newDribbblePage(browserPath);
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: SEARCH_TIMEOUT_MS });
    await page.waitForSelector('a[href^="/shots/"]', { timeout: SEARCH_TIMEOUT_MS });
    // Let lazy-loaded thumbnails appear before reading the cards.
    await page.waitForTimeout(1200);
    const shots = await page.evaluate(READ_SHOTS);
    // Dribbble lazy-loads images; recover missing dimensions from the img src.
    return shots.slice(0, MAX_SHOTS);
  } catch (error) {
    if (error?.name === "TimeoutError") return [];
    // A missing browser or other setup problem still surfaces to the caller.
    throw error;
  } finally {
    await closeDribbblePage({ browser, context });
  }
}

/**
 * The full search result: `searchDribbble` then `pickReferences`, so the
 * service gets a ready-to-capture list.
 */
export async function searchReferences(query, { max = 3, executablePath } = {}) {
  const shots = await searchDribbble(query, { executablePath });
  const picked = pickReferences(shots, { max, query });
  // Nothing about the topic: one more try with simpler words ("school web design").
  const topics = topicWords(query);
  if (picked.length || !topics.length) return picked;
  const retry = await searchDribbble(`${topics.join(" ")} web design`, { executablePath });
  return pickReferences(retry, { max, query });
}

/** The niche query to search, derived from the user's website prompt. */
export function referenceQuery(prompt) {
  const q = deriveQuery(prompt);
  if (!q) throw httpError(400, "Describe the website you want, so I can find a design reference.");
  return q;
}
