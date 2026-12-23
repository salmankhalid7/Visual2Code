import { searchReferences } from "./dribbbleSearch.js";
import { searchBehance } from "./behanceSearch.js";
import { searchGallery } from "./gallerySearch.js";
import { searchAwwwards } from "./awwwardsSearch.js";
import { searchWebflow } from "./webflowSearch.js";
import { searchAura } from "./auraSearch.js";
import { searchLapa } from "./lapaSearch.js";
import { searchLovable } from "./lovableSearch.js";
import { searchSaasLandingPage } from "./saasLandingPageSearch.js";
import { searchV0 } from "./v0Search.js";
import { isAboutExact } from "./relatedWords.js";

/**
 * "Find designs": Dribbble, Behance, Awwwards, Made in Webflow, Aura, Lapa
 * Ninja, v0, Lovable, SaaS Landing Page, One Page Love and Land-book searched
 * together (most are galleries of real live websites). The best design wins:
 * award-winning and curated live sites before concepts and AI templates (see
 * designScore), with a little variety, and designs this person already used
 * are skipped, so two sites of the same kind don't start from the same design.
 */

export const DESIGN_SOURCES = Object.freeze([
  "dribbble", "behance", "awwwards", "webflow", "aura", "lapa", "v0", "lovable", "saaslandingpage", "onepagelove", "landbook",
]);
export const SOURCE_LABEL = Object.freeze({
  dribbble: "Dribbble",
  behance: "Behance",
  awwwards: "Awwwards",
  webflow: "Made in Webflow",
  aura: "Aura",
  lapa: "Lapa Ninja",
  v0: "v0",
  lovable: "Lovable",
  saaslandingpage: "SaaS Landing Page",
  onepagelove: "One Page Love",
  landbook: "Land-book",
});
// How far down each site's best matches a pick may come from.
const POOL = 6;

/**
 * How premium a site's designs are, 0-10. Awwwards is judged by a jury; the
 * curated galleries (Land-book, Lapa, Aura, One Page Love, Made in Webflow)
 * and SaaS Landing Page show real, polished live websites; Dribbble and
 * Behance are concepts (often mock-ups on devices or many screens on one
 * board); v0 and Lovable are templates made with AI, the plainest.
 */
export const SOURCE_QUALITY = Object.freeze({
  awwwards: 10,
  landbook: 8,
  lapa: 8,
  aura: 8,
  saaslandingpage: 7,
  onepagelove: 7,
  webflow: 7,
  dribbble: 6,
  behance: 5,
  lovable: 4,
  v0: 3,
});
// Titles of designs that are hard to build a website from: app screens, kits, dashboards, mock-ups.
const NOT_A_PAGE = /\b(mobile app|app design|ios|android|dashboard|admin|ui kit|kit|wireframes?|mock-?ups?|icons?|logo|branding|brand identity|illustrations?|case study|presentation|sign ?up|log ?in|onboarding|crm|pos)\b/i;

/**
 * How good a design is to build from: the site's quality, whether its title
 * is about the topic itself (not just a related word), how high the site
 * ranked it, and not an app screen or mock-up.
 */
// Software companies' sites: right for a software business, wrong for a restaurant
// ("Restaurant management software" isn't a restaurant's website).
const SOFTWARE = /\b(software|saas|platform|management|crm|pos|api|ai-driven|automation|analytics|tool|tools)\b/i;
// Sites that search by topic category (Awwwards, Made in Webflow): every result
// is about the topic, even when its name ("Baan Tepa") doesn't say so.
const BY_CATEGORY = new Set(["awwwards", "webflow"]);

// Themes sold on marketplaces: generic stock layouts, not a real brand's site.
const STOCK_THEME = /\b(wordpress|shopify|wix|elementor|squarespace|themeforest|theme|themes|psd)\b/i;
// Kinds of business that are clearly another business when the search wasn't
// about them: "car dealership" shouldn't pick a car-accident law firm or a car wash.
const BUSINESS_KINDS = [
  ["law", "lawyer", "lawyers", "attorney", "attorneys", "legal", "injury", "accident"],
  ["dental", "dentist", "clinic", "hospital", "medical"],
  ["school", "university", "academy", "college", "course", "courses"],
  ["restaurant", "cafe", "café", "coffee", "bakery", "bistro", "bar"],
  ["hotel", "resort", "hostel"],
  ["wash"],
  ["magazine", "report", "news", "journal"],
  ["game", "games", "arcade", "gaming"],
  ["festival", "conference", "summit", "awards"],
  ["museum", "exhibition"],
  ["architecture", "architect", "architects", "bim"],
];
const wordsOf = (text) => new Set(String(text ?? "").toLowerCase().split(/[^a-z0-9é]+/).filter(Boolean));

/** Whether the title names a kind of business the search wasn't about. */
export function otherBusiness(title, query) {
  const inTitle = wordsOf(title);
  const inQuery = wordsOf(query);
  return BUSINESS_KINDS.some((kind) => kind.some((word) => inTitle.has(word)) && !kind.some((word) => inQuery.has(word)));
}

export function designScore(design, { query = "", rank = 0 } = {}) {
  const title = String(design?.title ?? "");
  let score = SOURCE_QUALITY[design?.source] ?? 5;
  if (query && isAboutExact(title, query)) score += 3;
  else if (query && BY_CATEGORY.has(design?.source)) score += 1.5;
  if (NOT_A_PAGE.test(title)) score -= 4;
  if (query && SOFTWARE.test(title) && !SOFTWARE.test(query)) score -= 5;
  if (STOCK_THEME.test(title)) score -= 4;
  if (query && otherBusiness(title, query)) score -= 5;
  return score - Math.min(rank, POOL) * 0.4;
}

/**
 * Orders the sites' results best first: each site's best POOL not yet used
 * (used ones only when nothing new is left), scored by designScore. A little
 * chance (a few points) keeps two similar sites from always getting the very
 * same design, without letting a plain template beat an award winner.
 * Returns up to `max`.
 */
export function mixDesigns(lists, { max = 4, used = new Set(), random = Math.random, query = "" } = {}) {
  const fresh = lists.map((list) => list.filter((design) => !used.has(design.url)));
  const pools = (fresh.some((list) => list.length) ? fresh : lists).map((list) => list.slice(0, POOL));
  const seen = new Set();
  const scored = [];
  // "Webflow course for Ukrainians" and "Webflow courses for Ukrainians" are one site.
  const titleKey = (title) => String(title ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean).map((w) => w.replace(/s$/, "")).join(" ");
  for (const pool of pools) {
    pool.forEach((design, rank) => {
      const key = titleKey(design?.title);
      if (!design?.url || seen.has(design.url) || (key && seen.has(key))) return;
      seen.add(design.url);
      if (key) seen.add(key);
      scored.push({ design, score: designScore(design, { query, rank }) + random() * 2.5 });
    });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, max).map(({ design }) => design);
}

/** The designs to use for a search, from all the sites. Throws only if every search failed outright. */
export async function searchDesigns(query, { max = 4, used = new Set(), executablePath, random = Math.random, search = {}, onSource } = {}) {
  const dribbble = search.dribbble ?? ((q) => searchReferences(q, { max: 12, executablePath }));
  const behance = search.behance ?? ((q) => searchBehance(q, { max: 12, executablePath }));
  const awwwards = search.awwwards ?? ((q) => searchAwwwards(q, { max: 12, executablePath }));
  const webflow = search.webflow ?? ((q) => searchWebflow(q, { max: 12 }));
  const aura = search.aura ?? ((q) => searchAura(q, { max: 12 }));
  const lapa = search.lapa ?? ((q) => searchLapa(q, { max: 12, executablePath }));
  const v0 = search.v0 ?? ((q) => searchV0(q, { max: 12 }));
  const lovable = search.lovable ?? ((q) => searchLovable(q, { max: 12 }));
  const saaslandingpage = search.saaslandingpage ?? ((q) => searchSaasLandingPage(q, { max: 12, executablePath }));
  const onepagelove = search.onepagelove ?? ((q) => searchGallery("onepagelove", q, { max: 12, executablePath }));
  const landbook = search.landbook ?? ((q) => searchGallery("landbook", q, { max: 12, executablePath }));
  const results = await Promise.allSettled([
    dribbble(query), behance(query), awwwards(query), webflow(query), aura(query), lapa(query), v0(query), lovable(query),
    saaslandingpage(query), onepagelove(query), landbook(query),
  ]);
  if (results.every((result) => result.status === "rejected")) throw results[0].reason;
  // (Checks and tests can see what each source found.)
  if (onSource) ["dribbble", "behance", "awwwards", "webflow", "aura", "lapa", "v0", "lovable", "saaslandingpage", "onepagelove", "landbook"].forEach((name, i) => onSource(name, results[i].status === "fulfilled" ? results[i].value : []));
  return mixDesigns(results.map((result) => (result.status === "fulfilled" ? result.value : [])), { max, used, random, query });
}
