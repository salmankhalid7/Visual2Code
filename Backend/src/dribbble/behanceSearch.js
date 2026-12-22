import { closeDribbblePage, newDribbblePage, requireBrowser } from "./browser.js";
import { deriveQuery, isAboutTopic } from "./dribbbleSearch.js";

/**
 * Behance (Adobe's designers' portfolios), the second place "Find designs"
 * looks. One search page per search, read in a real browser like Dribbble;
 * each project's cover picture (the designer's chosen preview, usually the
 * home page) is the reference.
 */

const BASE = "https://www.behance.net";
const SEARCH_TIMEOUT_MS = 30_000;
const PROJECT_PATH = /^\/gallery\/\d+\//;

/** A cover picture's address as a PNG/JPEG at the largest size Behance serves for covers. */
export function behanceCover(url) {
  const text = String(url ?? "").split(/\s/)[0];
  if (!/^https:\/\/mir-s3-cdn-cf\.behance\.net\/projects\//.test(text)) return "";
  return text.replace(/\/projects\/[^/]+\//, "/projects/max_808/");
}

// Runs in the page: each cover picture with its project link and title. The
// link sits next to the picture, so look up a few levels for the card's one
// project link.
const READ_PROJECTS = () => {
  const out = [];
  for (const img of document.querySelectorAll('img[src*="/projects/"], img[srcset*="/projects/"]')) {
    let el = img;
    let href = null;
    for (let i = 0; i < 8 && el && !href; i += 1) {
      el = el.parentElement;
      const links = el ? [...new Set([...el.querySelectorAll('a[href*="/gallery/"]')].map((a) => new URL(a.getAttribute("href"), location.href).pathname))] : [];
      if (links.length > 1) break; // reached the list: not one card any more
      href = links[0] ?? null;
    }
    if (!href) continue;
    const srcset = img.getAttribute("srcset") || "";
    out.push({ path: href, title: img.alt || "", image: srcset ? srcset.split(",").pop().trim() : img.currentSrc || img.src });
  }
  return out;
};

/** Keeps real projects about the topic, each once, with a usable cover: [{ url, title, image, source }]. */
export function pickProjects(cards, { query = "", max = 12 } = {}) {
  const seen = new Set();
  const out = [];
  for (const card of cards ?? []) {
    const path = String(card.path ?? "");
    const image = behanceCover(card.image);
    const title = String(card.title ?? "").replace(/\s+/g, " ").trim();
    if (!PROJECT_PATH.test(path) || !image || seen.has(path)) continue;
    if (!isAboutTopic(title, query)) continue;
    seen.add(path);
    out.push({ url: `${BASE}${path.replace(/\/$/, "")}`, title: title.slice(0, 160), image, width: 4, height: 3, source: "behance" });
  }
  return out.slice(0, max);
}

/** Searches Behance's projects. An empty list (not an error) when nothing is found or the page can't be read. */
export async function searchBehance(query, { executablePath, max = 12 } = {}) {
  const q = deriveQuery(query);
  if (!q) return [];
  const { browser, context, page } = await newDribbblePage(executablePath ?? requireBrowser());
  try {
    await page.goto(`${BASE}/search/projects/${encodeURIComponent(q)}`, { waitUntil: "domcontentloaded", timeout: SEARCH_TIMEOUT_MS });
    await page.waitForSelector('a[href*="/gallery/"]', { timeout: SEARCH_TIMEOUT_MS });
    await page.waitForTimeout(1500);
    return pickProjects(await page.evaluate(READ_PROJECTS), { query, max });
  } catch (error) {
    if (error?.name === "TimeoutError") return [];
    throw error;
  } finally {
    await closeDribbblePage({ browser, context });
  }
}
