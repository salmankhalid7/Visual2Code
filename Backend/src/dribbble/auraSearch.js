import { isAboutTopic, matchWords, topicWords } from "./dribbbleSearch.js";
import { httpError } from "../lib/httpError.js";

/**
 * Aura.build (an AI landing-page builder whose community shares public
 * designs) as a design source. Aura's gallery is backed by its public
 * Supabase table (`shared_code`), read with the same public anon key the
 * Aura site ships in its browser code. Each public design has a large
 * preview screenshot (`preview-images/<slug>.*`), which is the reference.
 */

export const AURA_BASE = "https://aura.build";
export const AURA_REST = "https://hoirqrkdgbmvpwutwuwj.supabase.co/rest/v1";
// The public client key embedded in aura.build's own browser bundle.
const AURA_ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImhvaXJxcmtkZ2JtdnB3dXR3dXdqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NDM2Nzc2NTAsImV4cCI6MjA1OTI1MzY1MH0._UsCSHsTELn7m54tOhX3ySm67WEhcyHAPbuxEQZsl3c";
const REQUEST_TIMEOUT_MS = 15_000;
const ASSET_PATH = /^https?:\/\/(?:www\.)?aura\.build\/(?:asset|assets)\/([A-Za-z0-9_-]+)\/?$/;
const PREVIEW_HOSTS = new Set(["hoirqrkdgbmvpwutwuwj.supabase.co", "hoirqrkdgbmvpwutwuwj-all.supabase.co"]);

/** The asset slug from an Aura page URL ("https://aura.build/asset/<slug>"), or "". */
export function auraAssetSlug(value) {
  const match = ASSET_PATH.exec(String(value ?? "").trim());
  return match ? match[1] : "";
}

export function isAuraAssetUrl(value) {
  return Boolean(auraAssetSlug(value));
}

/**
 * A preview screenshot address, normalised off the "-all" storage alias so it
 * downloads from the main host, or "" for anything else.
 */
export function auraImageUrl(url) {
  const value = String(url ?? "").trim();
  if (!value) return "";
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return "";
    if (!PREVIEW_HOSTS.has(parsed.hostname)) return "";
    if (!parsed.pathname.startsWith("/storage/v1/object/public/preview-images/")) return "";
    const host = parsed.hostname.replace(/-all\.supabase\.co$/i, ".supabase.co");
    return `${parsed.protocol}//${host}${parsed.pathname}${parsed.search}`;
  } catch {
    return "";
  }
}

/** What topic/tags text an Aura row carries, for the topic check. */
function rowText(row) {
  const tags = Array.isArray(row?.tags) ? row.tags.join(" ") : "";
  return [row?.title, row?.description, tags, row?.category].filter(Boolean).join(" ");
}

/**
 * Keeps public, on-topic Aura designs that have a picture, each once:
 * [{ url, page, slug, title, image, source }].
 */
export function pickAuraSites(rows, { query = "", max = 12 } = {}) {
  const seen = new Set();
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const slug = String(row?.slug ?? "").trim();
    if (!/^[A-Za-z0-9_-]+$/.test(slug) || seen.has(slug)) continue;
    if (row?.private === true) continue;
    const image = auraImageUrl(row?.image_url);
    if (!image) continue;
    const title = String(row?.title ?? "").replace(/\s+/g, " ").trim();
    if (!isAboutTopic(rowText(row), query)) continue;
    seen.add(slug);
    const page = `${AURA_BASE}/asset/${slug}`;
    out.push({ url: page, page, slug, title: (title || slug).slice(0, 160), image, source: "aura" });
  }
  return out.slice(0, max);
}

function headers() {
  return { apikey: AURA_ANON, Authorization: `Bearer ${AURA_ANON}`, Accept: "application/json" };
}

async function rest(path, { fetchImpl = fetch } = {}) {
  let response;
  try {
    response = await fetchImpl(`${AURA_REST}/${path}`, { headers: headers(), signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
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

const SELECT = "id,slug,title,description,image_url,category,tags,views,private";

/**
 * Searches Aura's public designs by keyword (title/description), then falls
 * back to its popular works filtered by tag/topic when keywords find nothing.
 * Returns an empty list (not an error) when there is nothing to show.
 */
export async function searchAura(query, { max = 12, fetchImpl = fetch } = {}) {
  const words = matchWords(query).length ? matchWords(query) : topicWords(query);
  if (!words.length) return [];
  const safe = encodeURIComponent(words.join(" ").replace(/[\\%_]/g, "\\$&").replace(/[(),]/g, " "));
  const filter = `and=(or(private.is.null,private.eq.false),or(title.ilike.*${safe}*,description.ilike.*${safe}*))`;
  const rows = await rest(`shared_code?select=${SELECT}&${filter}&order=views.desc&limit=30`, { fetchImpl });
  const picked = pickAuraSites(rows, { query, max });
  if (picked.length) return picked;
  // Popular public designs, filtered locally: catches tag-only matches.
  const popular = await rest(`shared_code?select=${SELECT}&or=(private.is.null,private.eq.false)&order=views.desc&limit=120`, { fetchImpl });
  return pickAuraSites(popular, { query, max });
}

/**
 * The design's full page code, when its author shares it (most public Aura
 * designs do): rendered, it gives the whole page, not just the small preview
 * picture (which shows only the top, inside a mockup frame). "" when not shared.
 */
export async function auraSiteCode(input, { fetchImpl = fetch } = {}) {
  const raw = String(input ?? "").trim();
  const slug = auraAssetSlug(raw) || (/^[A-Za-z0-9_-]+$/.test(raw) ? raw : "");
  if (!slug) return "";
  const rows = await rest(`shared_code?select=code,language,share_source_code,private&slug=eq.${encodeURIComponent(slug)}&limit=1`, { fetchImpl });
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row || row.private === true || row.share_source_code === false) return "";
  if (row.language && row.language !== "html") return "";
  const code = String(row.code ?? "");
  return /<(html|body)\b/i.test(code) && code.length < 2_000_000 ? code : "";
}

/** Reads one Aura design from the public table. */
export async function auraSiteInfo(input, { fetchImpl = fetch } = {}) {
  const raw = String(input ?? "").trim();
  const slug = auraAssetSlug(raw) || (/^[A-Za-z0-9_-]+$/.test(raw) ? raw : "");
  if (!slug) throw httpError(400, "That isn't an Aura design link (https://aura.build/asset/…).");
  const rows = await rest(`shared_code?select=${SELECT}&slug=eq.${encodeURIComponent(slug)}&limit=1`, { fetchImpl });
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row || row.private === true) throw httpError(404, "That Aura design couldn't be found. Pick another.");
  const page = `${AURA_BASE}/asset/${slug}`;
  return {
    slug,
    url: page,
    page,
    title: String(row.title ?? "").replace(/\s+/g, " ").trim().slice(0, 160) || slug,
    image: auraImageUrl(row.image_url),
    liveUrl: "",
  };
}
