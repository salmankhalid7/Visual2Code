import { isAboutExact, isAboutRelated, searchWords } from "./relatedWords.js";
import { httpError } from "../lib/httpError.js";

/**
 * Lovable's template gallery as a design source. `/templates` is a
 * server-rendered page of ~227 cards (title, description, category, a
 * screenshot and a link to the template's page); each template's page
 * names the live `*.lovable.app` site it runs at. Search filters the
 * gallery locally by topic, then the reference is a screenshot of the live
 * site (falling back to the card's screenshot).
 */

export const LOVABLE_BASE = "https://lovable.dev";
export const LOVABLE_TEMPLATES = `${LOVABLE_BASE}/templates`;
const REQUEST_TIMEOUT_MS = 15_000;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const TEMPLATE_PATH = /^https?:\/\/(?:www\.)?lovable\.dev(\/templates\/[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+)\/?$/i;
const CARD_HREF = /^\/templates\/[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+$/;

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'", "&#39;": "'", "&nbsp;": " " };

function decodeText(value) {
  return String(value ?? "").replace(/&(?:amp|lt|gt|quot|#x27|#39|nbsp);/g, (entity) => ENTITIES[entity] ?? entity).replace(/\s+/g, " ").trim();
}

/** The template path from a Lovable template URL ("/templates/websites/services/<slug>"), or "". */
export function lovableTemplatePath(value) {
  const match = TEMPLATE_PATH.exec(String(value ?? "").trim());
  return match ? match[1].toLowerCase() : "";
}

export function isLovableTemplateUrl(value) {
  return Boolean(lovableTemplatePath(value));
}

/**
 * A screenshot address for a Lovable template: unwraps Lovable's image CDN
 * prefix to the picture it serves, and accepts only Lovable's own picture
 * hosts.
 */
export function lovableImageUrl(url) {
  const value = String(url ?? "").trim();
  if (!value) return "";
  const inner = /^https:\/\/lovable\.dev\/cdn-cgi\/image\/[^/]+\/(https:\/\/.+)$/i.exec(value)?.[1] ?? value;
  try {
    const parsed = new URL(inner);
    if (parsed.protocol !== "https:") return "";
    const host = parsed.hostname.toLowerCase();
    if (host === "storage.googleapis.com" && (parsed.pathname.startsWith("/lovable-assets/") || parsed.pathname.startsWith("/gpt-engineer-file-uploads/"))) return parsed.href;
    if (host === "assets.lovable.dev" || host === "cdn.lovable.dev") return parsed.href;
  } catch {}
  return "";
}

/** Reads the template cards out of Lovable's templates page HTML. */
export function parseLovableCards(html) {
  const blocks = String(html ?? "").split('data-testid="template-card"').slice(1);
  const out = [];
  const seen = new Set();
  for (const block of blocks) {
    const href = /href="(\/templates\/[^"]+)"/.exec(block)?.[1] ?? "";
    if (!CARD_HREF.test(href) || seen.has(href)) continue;
    const h3Match = /<h3[^>]*>([^<]+)<\/h3>/.exec(block);
    if (!h3Match) continue;
    const title = decodeText(h3Match[1]);
    if (!title) continue;
    const beforeTitle = block.slice(0, h3Match.index);
    const category = decodeText(/<p[^>]*>([^<]+)<\/p>/.exec(beforeTitle)?.[1] ?? "");
    const afterTitle = block.slice(h3Match.index + h3Match[0].length);
    const description = decodeText(/<p[^>]*>([^<]+)<\/p>/.exec(afterTitle)?.[1] ?? "");
    const image = lovableImageUrl(/<img[^>]+src="([^"]+)"/.exec(block)?.[1] ?? "");
    const slug = href.split("/").filter(Boolean).pop() ?? "";
    seen.add(href);
    out.push({ url: `${LOVABLE_BASE}${href}`, page: `${LOVABLE_BASE}${href}`, path: href, slug, title, description, category, image, source: "lovable" });
  }
  return out;
}

/**
 * Keeps on-topic website templates, each once: the topic itself first, then
 * related words ("restaurant" also finds the food truck site). Websites
 * only: the gallery mixes in app templates, and a "bakery website" wants a
 * website.
 */
export function pickLovableTemplates(cards, { query = "", max = 12 } = {}) {
  const scored = [];
  const seen = new Set();
  for (const card of Array.isArray(cards) ? cards : []) {
    if (!card?.url || seen.has(card.url)) continue;
    const text = [card.title, card.description, card.category, String(card.slug ?? "").replace(/-/g, " ")].join(" ");
    const exact = isAboutExact(text, query);
    if (!exact && !isAboutRelated(text, query)) continue;
    // Websites only: app templates (quiz builders, trackers) aren't a site to build from.
    const website = card.path?.startsWith("/templates/websites/") || /^website$|^landing-page$/i.test(card.category ?? "");
    if (!website) continue;
    seen.add(card.url);
    scored.push({ card, score: exact ? 2 : 0 });
  }
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map(({ card }) => ({
      url: card.url,
      page: card.page,
      slug: card.slug,
      title: card.title.slice(0, 160),
      image: card.image,
      category: card.category,
      source: "lovable",
    }));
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
 * Searches Lovable's template gallery for the topic (the gallery is small
 * enough to filter locally). Returns an empty list (not an error) when
 * nothing is found or the page can't be read.
 */
export async function searchLovable(query, { max = 12, fetchImpl = fetch } = {}) {
  if (!searchWords(query).length) return [];
  const html = await getHtml(LOVABLE_TEMPLATES, { fetchImpl });
  if (!html) return [];
  return pickLovableTemplates(parseLovableCards(html), { query, max });
}

/** Reads one Lovable template page: its live site and clean title. */
export async function lovableTemplateInfo(input, { fetchImpl = fetch } = {}) {
  const path = lovableTemplatePath(input);
  if (!path) throw httpError(400, "That isn't a Lovable template link (https://lovable.dev/templates/…).");
  const page = `${LOVABLE_BASE}${path}`;
  const html = await getHtml(page, { fetchImpl });
  if (!html) throw httpError(404, "That Lovable template couldn't be found. Pick another.");
  const liveUrl =
    /<link[^>]+rel="(?:dns-prefetch|preconnect)"[^>]+href="(https:\/\/[a-z0-9-]+\.lovable\.app)"/i.exec(html)?.[1] ??
    /https:\/\/[a-z0-9-]+\.lovable\.app/i.exec(html)?.[0] ??
    "";
  const title = /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.replace(/\s*\|\s*Lovable.*$/i, "") ?? "";
  const ogImage = /<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i.exec(html)?.[1] ?? "";
  const slug = path.split("/").filter(Boolean).pop() ?? "";
  return {
    slug,
    url: page,
    page,
    title: (decodeText(title) || slug.replace(/-/g, " ")).slice(0, 160),
    image: lovableImageUrl(ogImage),
    liveUrl,
  };
}
