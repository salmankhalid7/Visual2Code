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

/**
 * "Find designs": Dribbble, Behance, Awwwards, Made in Webflow, Aura, Lapa
 * Ninja, v0, Lovable, SaaS Landing Page, One Page Love and Land-book searched
 * together (most are galleries of real live websites). The picks vary from
 * build to build (a random few from the best matches of each site, mixed) and
 * skip designs this person already used, so two sites of the same kind don't
 * start from the same design.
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

function shuffled(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Mixes the sites' results: from each, a random order of its best POOL not
 * yet used (used ones only when nothing new is left), then one from each
 * site in turn. Returns up to `max`.
 */
export function mixDesigns(lists, { max = 4, used = new Set(), random = Math.random } = {}) {
  const fresh = lists.map((list) => list.filter((design) => !used.has(design.url)));
  const chosen = (fresh.some((list) => list.length) ? fresh : lists).map((list) => shuffled(list.slice(0, POOL), random));
  const order = shuffled(chosen.map((_, index) => index), random);
  const out = [];
  for (let round = 0; out.length < max && chosen.some((list) => list.length > round); round += 1) {
    for (const index of order) if (chosen[index][round] && out.length < max) out.push(chosen[index][round]);
  }
  return out;
}

/** The designs to use for a search, from all the sites. Throws only if every search failed outright. */
export async function searchDesigns(query, { max = 4, used = new Set(), executablePath, random = Math.random, search = {} } = {}) {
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
  return mixDesigns(results.map((result) => (result.status === "fulfilled" ? result.value : [])), { max, used, random });
}
