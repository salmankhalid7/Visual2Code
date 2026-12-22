import { closeDribbblePage, newDribbblePage, requireBrowser } from "./browser.js";
import { isAboutTopic, matchWords } from "./dribbbleSearch.js";

/**
 * Galleries of real, live websites picked by designers (One Page Love and
 * Land-book). Unlike Dribbble and Behance, each entry is a website you can
 * open, so the reference is a screenshot of that live site (taken by
 * websiteCapture, like "From a website"), not a designer's picture.
 *
 * Read at low volume in a normal browser; a gallery that blocks automated
 * visits simply returns nothing.
 */

const SEARCH_TIMEOUT_MS = 30_000;

export const GALLERIES = Object.freeze({
  onepagelove: {
    label: "One Page Love",
    searchUrl: (q) => `https://onepagelove.com/?s=${encodeURIComponent(q)}`,
    // An entry's own page: onepagelove.com/<slug> (not a listing such as /genre/…).
    entry: /^https:\/\/onepagelove\.com\/(?!genre\/|style\/|tag\/|category\/|page\/|platform\/|tech\/|section\/|sections|letters|templates|typefaces|inspiration|about|articles|feature\/|font\/|typeface\/|free-templates|[a-z-]*-templates)[a-z0-9-]+\/?$/i,
    ref: "ref=onepagelove",
  },
  landbook: {
    label: "Land-book",
    searchUrl: (q) => `https://land-book.com/search/websites?q=${encodeURIComponent(q)}`,
    entry: /^https:\/\/land-book\.com\/websites\/\d+-[^#?]+$/i,
    ref: "ref=land-book.com",
  },
});

// Runs in the page: the links in page order, each with its text and the
// text of the card around it (a card holds the entry link and its site link).
const READ_LINKS = () => [...document.querySelectorAll("a[href]")].map((a) => {
  let card = a.parentElement;
  for (let i = 0; i < 4 && card && card.querySelectorAll("a[href]").length < 2; i += 1) card = card.parentElement;
  return {
    href: a.href,
    text: (a.innerText || a.title || a.getAttribute("aria-label") || a.querySelector("img")?.alt || "").replace(/\s+/g, " ").trim(),
    card: (card?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 300),
  };
});

/** The live site's address without the gallery's tracking (?ref=…). */
export function cleanSiteUrl(href) {
  try {
    const url = new URL(href);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    url.searchParams.delete("ref");
    url.hash = "";
    return url.href;
  } catch {
    return "";
  }
}

/**
 * Pairs each gallery entry (its title) with the live site it links to, and
 * keeps the ones about the topic: [{ url, title, page, source }].
 */
export function pickGallerySites(links, source, { query = "", max = 12 } = {}) {
  const gallery = GALLERIES[source];
  const out = [];
  const seen = new Set();
  let entry = null;
  for (const link of links ?? []) {
    const href = String(link.href ?? "");
    if (gallery.entry.test(href)) {
      const title = String(link.text ?? "").replace(/\s+-\s+[\w ]+ design inspiration$/i, "").trim();
      if (title && (!entry || entry.page !== href || !entry.title)) entry = { page: href, title, card: String(link.card ?? "") };
      continue;
    }
    if (!href.includes(gallery.ref) || !entry) continue;
    const url = cleanSiteUrl(href);
    const site = url ? new URL(url).host : "";
    if (!url || seen.has(site)) continue;
    // About the topic by its title, or the words on its card.
    if (!isAboutTopic(entry.title, query) && !isAboutTopic(entry.card, query)) continue;
    seen.add(site);
    out.push({ url, title: entry.title.slice(0, 160), page: entry.page, source });
    entry = null;
  }
  return out.slice(0, max);
}

/** Searches one gallery. An empty list (not an error) when nothing is found or the page can't be read. */
export async function searchGallery(source, query, { executablePath, max = 12 } = {}) {
  const q = matchWords(query).join(" ");
  if (!q) return [];
  const { browser, context, page } = await newDribbblePage(executablePath ?? requireBrowser());
  try {
    const response = await page.goto(GALLERIES[source].searchUrl(q), { waitUntil: "domcontentloaded", timeout: SEARCH_TIMEOUT_MS });
    if (response && response.status() >= 400) return [];
    await page.waitForTimeout(2500);
    return pickGallerySites(await page.evaluate(READ_LINKS), source, { query, max });
  } catch (error) {
    if (error?.name === "TimeoutError") return [];
    throw error;
  } finally {
    await closeDribbblePage({ browser, context });
  }
}
