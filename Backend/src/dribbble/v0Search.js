import { isAboutExact, isAboutRelated, searchWords } from "./relatedWords.js";
import { httpError } from "../lib/httpError.js";

/**
 * v0 (Vercel's AI builder) templates as a design source. The templates page
 * (`v0.app/templates?q=…`) is a Next.js page whose data travels in the React
 * Server Components payload: each template has a title, description,
 * category/tags, a screenshot, sometimes a live `vercel.app` deployment, and
 * a canonical id. The reference is a screenshot of the live deployment when
 * there is one, else its screenshot.
 */

export const V0_BASE = "https://v0.app";
export const V0_TEMPLATES = `${V0_BASE}/templates`;
const REQUEST_TIMEOUT_MS = 15_000;
const TEMPLATE_PATH = /^https?:\/\/(?:www\.)?v0\.(?:app|dev)\/templates\/([A-Za-z0-9]+)\/?$/i;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

/** The template id from a v0 template URL ("https://v0.app/templates/<id>"), or "". */
export function v0TemplateId(value) {
  const match = TEMPLATE_PATH.exec(String(value ?? "").trim());
  return match ? match[1] : "";
}

export function isV0TemplateUrl(value) {
  return Boolean(v0TemplateId(value));
}

/** A v0 screenshot address (Vercel blob storage or v0's own OG image), or "". */
export function v0ImageUrl(url) {
  const value = String(url ?? "").trim();
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return "";
    if (parsed.hostname.endsWith(".public.blob.vercel-storage.com")) return parsed.href;
    if (parsed.hostname === "v0.app" && parsed.pathname.startsWith("/chat/api/og/")) return parsed.href;
  } catch {}
  return "";
}

/** A live deployment's address (a *.vercel.app site), or "". */
export function v0LiveUrl(url) {
  const value = String(url ?? "").trim();
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" && parsed.hostname.endsWith(".vercel.app")) return parsed.href;
  } catch {}
  return "";
}

/**
 * Reads the RSC flight payload out of a v0 page's HTML. Each
 * `self.__next_f.push([1,"…"])` piece is a JSON string literal; concatenating
 * the decoded pieces gives the flight data.
 */
export function nextFlightData(html) {
  const source = String(html ?? "");
  const chunks = [];
  const pattern = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  let match;
  while ((match = pattern.exec(source))) {
    try {
      chunks.push(JSON.parse(match[1]));
    } catch {}
  }
  return chunks.join("");
}

/**
 * Pulls the balanced JSON object starting at `start` (respecting strings and
 * escapes). Returns the object's JSON text, or "" when it is malformed.
 */
export function balancedObject(text, start) {
  if (text[start] !== "{") return "";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return "";
}

/** Every template object found in a v0 page's HTML, deduped by id. */
export function extractV0Templates(html) {
  const data = nextFlightData(html);
  const out = [];
  const seen = new Set();
  let index = 0;
  while ((index = data.indexOf('{"blockId":"', index)) !== -1) {
    const raw = balancedObject(data, index);
    index += raw.length || 12;
    if (!raw) continue;
    let item;
    try {
      item = JSON.parse(raw);
    } catch {
      continue;
    }
    const id = String(item?.templateCanonId ?? "");
    if (!/^[A-Za-z0-9]+$/.test(id) || seen.has(id) || !item?.title) continue;
    seen.add(id);
    out.push(item);
  }
  return out;
}

function templateText(item) {
  const tags = Array.isArray(item?.tags) ? item.tags.join(" ") : "";
  return [item?.title, item?.description, item?.category, tags].filter(Boolean).join(" ");
}

// v0's categories that are websites; apps, dashboards, components and agents are not.
const WEBSITE_CATEGORIES = new Set(["landing-pages", "website-templates", "sites", "portfolio", "portfolios", "blog", "ecommerce"]);
// Titles of tools, not websites ("Restaurant POS", "Coffee shop inventory").
const NOT_A_WEBSITE = /\b(pos|point of sale|inventory|dashboard|admin|management system|crm|erp|tracker|calculator|app|diary|clone|recruitment|hiring|job board|jobs)\b/i;

/** Whether a template is a website (by its category, else by its title and tags). */
export function isV0Website(item) {
  const category = String(item?.category ?? "").toLowerCase();
  const title = String(item?.title ?? "");
  if (category && !WEBSITE_CATEGORIES.has(category)) return false;
  return !NOT_A_WEBSITE.test(title);
}

/**
 * Keeps on-topic website templates with an id, each once: exact-topic ones
 * first, then ones about a related word; within each, ones with a live
 * deployment (screenshotted for real) first.
 */
export function pickV0Templates(items, { query = "", max = 12 } = {}) {
  const seen = new Set();
  const scored = [];
  for (const item of Array.isArray(items) ? items : []) {
    const id = String(item?.templateCanonId ?? "");
    if (!/^[A-Za-z0-9]+$/.test(id) || seen.has(id)) continue;
    const title = String(item?.title ?? "").replace(/\s+/g, " ").trim();
    if (!title || !isV0Website(item)) continue;
    // Title and tags only: descriptions are long and mention all sorts of things.
    const text = [title, Array.isArray(item?.tags) ? item.tags.join(" ") : ""].join(" ");
    const exact = isAboutExact(text, query);
    if (!exact && !isAboutRelated(text, query)) continue;
    const image = v0ImageUrl(item?.imageUrl);
    const liveUrl = v0LiveUrl(item?.vercelDeploymentUrl);
    if (!image && !liveUrl) continue;
    seen.add(id);
    const page = `${V0_TEMPLATES}/${id}`;
    scored.push({ score: (exact ? 2 : 0) + (liveUrl ? 1 : 0), site: { url: page, page, id, title: title.slice(0, 160), image, liveUrl, source: "v0" } });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, max).map(({ site }) => site);
}

async function getHtml(url, { fetchImpl = fetch } = {}) {
  let response;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: "text/html", "user-agent": UA },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return "";
  }
  if (!response?.ok) return "";
  return response.text().catch(() => "");
}

/**
 * Searches v0's templates for the topic. Returns an empty list (not an error)
 * when nothing is found or the page can't be read.
 */
export async function searchV0(query, { max = 12, fetchImpl = fetch } = {}) {
  const words = searchWords(query, { max: 4 });
  if (!words.length) return [];
  // The topic and a few related words, plus v0's landing pages section, at once.
  const pages = await Promise.all([
    ...words.map((word) => getHtml(`${V0_TEMPLATES}?q=${encodeURIComponent(word)}`, { fetchImpl })),
    getHtml(`${V0_TEMPLATES}/landing-pages`, { fetchImpl }),
    getHtml(`${V0_TEMPLATES}/website-templates`, { fetchImpl }),
  ]);
  return pickV0Templates(pages.flatMap((html) => (html ? extractV0Templates(html) : [])), { query, max });
}

/** Reads one v0 template page: title, screenshot and live deployment link. */
export async function v0TemplateInfo(input, { fetchImpl = fetch } = {}) {
  const id = v0TemplateId(input) || (/^[A-Za-z0-9]+$/.test(String(input ?? "").trim()) ? String(input).trim() : "");
  if (!id) throw httpError(400, "That isn't a v0 template link (https://v0.app/templates/…).");
  const page = `${V0_TEMPLATES}/${id}`;
  const html = await getHtml(page, { fetchImpl });
  if (!html) throw httpError(404, "That v0 template couldn't be found. Pick another.");
  const fromData = extractV0Templates(html).find((item) => item.templateCanonId === id) ?? null;
  const titleTag = /<title>([^<]*)<\/title>/i.exec(html)?.[1] ?? "";
  const title = String(fromData?.title ?? "")
    .replace(/\s+/g, " ")
    .trim()
    || titleTag.replace(/\s*-\s*[^-]*Templates\s*-\s*v0 by Vercel.*$/i, "").replace(/\s+/g, " ").trim();
  const ogImage = /<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i.exec(html)?.[1] ?? "";
  const liveUrl =
    v0LiveUrl(fromData?.vercelDeploymentUrl) ||
    v0LiveUrl(/https:\/\/[a-z0-9-]+\.vercel\.app/i.exec(html)?.[0] ?? "");
  return {
    id,
    url: page,
    page,
    title: (title || id).slice(0, 160),
    image: v0ImageUrl(fromData?.imageUrl) || v0ImageUrl(ogImage),
    liveUrl,
  };
}
