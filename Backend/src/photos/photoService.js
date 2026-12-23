import { prisma } from "../prisma.js";
import { badRequest, notFound } from "../lib/httpError.js";
import { Permission } from "../auth/permissions.js";
import { findAccessibleProject, MAX_ASSETS_PER_PROJECT, saveManualVersion, toPublicAsset } from "../projects/projectService.js";
import { copyPhotoToProject, mustCopy, PhotoCopyError } from "./photoCopies.js";
import { loadVersionFiles } from "../projects/versionStore.js";
import { splitSourceFiles } from "../generation/parseFiles.js";
import { stackOfProject } from "../stacks/index.js";
import { orientationOf, photoProvider, reportPhotoUse, searchPhotos, sizedUrl } from "./photoSearch.js";
import { searchWords } from "../dribbble/relatedWords.js";

/**
 * Real photos instead of placeholders. The AI writes placeholder images that
 * say what belongs there (https://placehold.co/600x400?text=Team+photo);
 * this finds them in a version's code and swaps them for matching stock
 * photos, all at once or one by one, as a new version.
 */

const PLACEHOLDER_HOSTS = new Set(["placehold.co", "via.placeholder.com", "placeholder.com", "placehold.it", "dummyimage.com", "picsum.photos", "fakeimg.pl"]);
const PHOTO_HOSTS = new Set(["images.pexels.com", "images.unsplash.com", "live.staticflickr.com", "upload.wikimedia.org"]);
const URL_TOKEN = /https?:\/\/[^\s"'`)<>\\]+/g;
const END = "(?=[\\s\"'`)<>\\\\]|$)";
const TEXT_FILE = /\.(jsx?|tsx?|mjs|html?|css|scss|vue|svelte|astro|md|mdx|json)$/i;
const MAX_FILL = 40;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function placeholderInfo(url) {
  const parsed = new URL(url);
  const numbers = parsed.pathname.split("/").map((part) => part.match(/^(\d{2,4})(?:x(\d{2,4}))?(?:\.\w+)?$/)).filter(Boolean);
  let width = null;
  let height = null;
  if (parsed.hostname === "picsum.photos") {
    const plain = numbers.map((m) => Number(m[1]));
    [width, height] = plain.length >= 2 ? plain.slice(-2) : [plain[0] ?? null, plain[0] ?? null];
  } else if (numbers[0]) {
    width = Number(numbers[0][1]);
    height = Number(numbers[0][2] ?? numbers[0][1]);
  }
  let text = parsed.searchParams.get("text") ?? "";
  text = text.replace(/\\n|\n/g, " ").replace(/\s+/g, " ").trim();
  return { width, height, text: /^\d+\s*[x×]\s*\d+$/i.test(text) ? "" : text };
}

/** Words near an image that say what it shows: its alt text, or a name/title next to it. */
function nearbyWords(content, index) {
  const tagStart = content.lastIndexOf("<", index);
  const tagEnd = content.indexOf(">", index);
  const tag = tagStart >= 0 && index - tagStart < 600 && tagEnd > index ? content.slice(tagStart, tagEnd) : "";
  const attribute = /\balt\s*=\s*["'`]([^"'`{}]{3,100})["'`]/.exec(tag);
  if (attribute) return attribute[1].trim();
  const around = content.slice(Math.max(0, index - 250), index + 250);
  // A data item's name next to its image: { name: "Croissant", image: "…" } (not another tag's alt).
  const field = /\b(?:title|name|label|caption|alt)\s*:\s*["'`]([^"'`{}\n]{3,80})["'`]/.exec(around);
  return field ? field[1].trim() : "";
}

/**
 * The images in a set of source files, placeholders first:
 * [{ url, placeholder, query, width, height, count, files }].
 */
export function findImages(files) {
  const found = new Map();
  for (const [path, content] of Object.entries(files)) {
    if (!TEXT_FILE.test(path) || typeof content !== "string") continue;
    for (const match of content.matchAll(URL_TOKEN)) {
      const url = match[0].replace(/[.,;]+$/, "");
      if (url.includes("${")) continue;
      let host;
      try {
        host = new URL(url).hostname;
      } catch {
        continue;
      }
      const placeholder = PLACEHOLDER_HOSTS.has(host);
      const photo = PHOTO_HOSTS.has(host) || /\.(jpe?g|png|webp|avif|gif)(\?|$)/i.test(new URL(url).pathname + (url.includes("?") ? "?" : ""));
      if (!placeholder && !photo) continue;
      const entry = found.get(url);
      if (entry) {
        entry.count += 1;
        if (!entry.files.includes(path)) entry.files.push(path);
        if (!entry.query) entry.query = nearbyWords(content, match.index);
        continue;
      }
      const info = placeholder ? placeholderInfo(url) : { width: null, height: null, text: "" };
      found.set(url, {
        url,
        placeholder,
        query: info.text || nearbyWords(content, match.index),
        width: info.width,
        height: info.height,
        count: 1,
        files: [path],
      });
    }
  }
  return [...found.values()].sort((a, b) => Number(b.placeholder) - Number(a.placeholder));
}

/** Swaps one address for another everywhere it appears (whole addresses only). */
export function replaceInFiles(files, from, to) {
  const pattern = new RegExp(escapeRegExp(from) + END, "g");
  const next = {};
  let count = 0;
  for (const [path, content] of Object.entries(files)) {
    if (typeof content !== "string" || !TEXT_FILE.test(path)) {
      next[path] = content;
      continue;
    }
    next[path] = content.replace(pattern, () => {
      count += 1;
      return to;
    });
  }
  return { files: next, count };
}

async function sourceOf(project, versionId) {
  const all = await loadVersionFiles(project.id, versionId);
  if (!all) throw notFound("Version not found");
  return splitSourceFiles(all, stackOfProject(project).rules).source;
}

async function latestVersionId(projectId) {
  const latest = await prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" }, select: { id: true } });
  if (!latest) throw badRequest("This project has no site yet.");
  return latest.id;
}

function publicPhoto(photo, width, height) {
  return {
    id: photo.id,
    source: photo.source,
    url: sizedUrl(photo, width, height),
    thumb: photo.thumb,
    width: photo.width,
    height: photo.height,
    alt: photo.alt,
    credit: photo.credit,
    ...(photo.download ? { download: photo.download } : {}),
  };
}

async function saveCredits(projectId, credits) {
  if (!credits.length) return;
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { settings: true } });
  const settings = project?.settings ?? {};
  const merged = { ...(settings.photos?.credits ?? {}) };
  for (const { url, credit } of credits) merged[url] = credit;
  const entries = Object.entries(merged).slice(-300);
  await prisma.project.update({
    where: { id: projectId },
    data: { settings: { ...settings, photos: { ...(settings.photos ?? {}), credits: Object.fromEntries(entries) } } },
  });
}

/** The images in a version (default: the newest), with credits for photos added here. */
export async function listImages(access, projectId, versionId) {
  const project = await findAccessibleProject(access, projectId);
  const id = versionId && versionId !== "latest" ? versionId : await latestVersionId(projectId);
  const credits = project.settings?.photos?.credits ?? {};
  return {
    provider: photoProvider(),
    images: findImages(await sourceOf(project, id)).map((image) => ({ ...image, credit: credits[image.url] ?? null })),
  };
}

export async function searchProjectPhotos(access, projectId, query) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const q = typeof query?.q === "string" ? query.q.trim().slice(0, 100) : "";
  if (!q) throw badRequest("Type what the photo should show.");
  const width = Number(query.width) || 1600;
  const height = Number(query.height) || 1000;
  const page = Math.min(10, Math.max(1, Number(query.page) || 1));
  const photos = await searchPhotos(q, { orientation: orientationOf(width, height), page, perPage: 18 });
  return { provider: photoProvider(), photos: photos.map((photo) => publicPhoto(photo, width, height)) };
}

const cleanText = (value, max) => (typeof value === "string" ? value.replace(/[\u0000-\u001f]/g, "").trim().slice(0, max) : "");

function cleanCredit(credit) {
  return credit && typeof credit === "object"
    ? { name: cleanText(credit.name, 100), link: /^https:\/\//.test(credit.link ?? "") ? cleanText(credit.link, 500) : "", license: cleanText(credit.license, 60) }
    : null;
}

/**
 * A photo picked in the visual editor: the edit itself is unsaved code, so
 * this only credits the photographer (shown with the site's images) and
 * tells Unsplash it was used, as its rules ask. { url, credit?, download? }.
 */
export async function recordPhotoUse(access, projectId, body) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  let url = typeof body?.url === "string" ? body.url.trim() : "";
  if (!/^https:\/\/[^\s"'`<>\\]{4,1500}$/.test(url)) throw badRequest("Pick a photo to use.");
  const original = url;
  url = await copiedIfNeeded(access, projectId, url, body);
  const credit = cleanCredit(body.credit);
  if (credit?.name) await saveCredits(projectId, [{ url, credit }]);
  if (typeof body.download === "string" && body.download.startsWith("https://api.unsplash.com/")) reportPhotoUse({ source: "unsplash", download: body.download });
  // A copied photo (Pixabay): the page should use the project's copy, which is now one of its files.
  const asset = url !== original ? await prisma.asset.findFirst({ where: { projectId, fileName: url.replace(/^\/assets\//, "") } }) : null;
  return { url, credited: Boolean(credit?.name), ...(asset ? { asset: toPublicAsset(asset) } : {}) };
}

/** A photo that mustn't be linked to (Pixabay) becomes the project's own copy: its /assets/ address. */
async function copiedIfNeeded(access, projectId, url, body) {
  if (!mustCopy(url)) return url;
  try {
    const id = typeof body?.id === "string" ? body.id.slice(0, 100) : null;
    const name = cleanText(body?.alt, 100) || "photo";
    return (await copyPhotoToProject({ projectId, userId: access.user?.id ?? null, photo: { id, url, alt: name, credit: cleanCredit(body?.credit) }, name, maxAssets: MAX_ASSETS_PER_PROJECT })).url;
  } catch (error) {
    if (error instanceof PhotoCopyError) throw badRequest(`${error.message} Try another photo.`);
    throw error;
  }
}

/** Puts one chosen photo in place of an image: { versionId, from, to, credit?, download? }. */
export async function replaceImage(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const from = typeof body?.from === "string" ? body.from : "";
  let to = typeof body?.to === "string" ? body.to.trim() : "";
  if (!/^https:\/\/[^\s"'`<>\\]{4,1500}$/.test(to) || to.includes("${")) throw badRequest("Pick a photo to use.");
  to = await copiedIfNeeded(access, projectId, to, body);
  const versionId = typeof body?.versionId === "string" ? body.versionId : await latestVersionId(projectId);
  const source = await sourceOf(project, versionId);
  const { files, count } = replaceInFiles(source, from, to);
  if (!from || count === 0) throw badRequest("That image isn't in this version any more.");
  const version = await saveManualVersion(access, projectId, { baseVersionId: versionId, files }, { label: "Changed a photo" });
  const credit = cleanCredit(body.credit);
  if (credit?.name) await saveCredits(projectId, [{ url: to, credit }]);
  if (typeof body.download === "string" && body.download.startsWith("https://api.unsplash.com/")) reportPhotoUse({ source: "unsplash", download: body.download });
  return { version, replaced: count };
}

/**
 * Swaps the placeholder images in a set of files for matching stock photos:
 * { files, replaced, credits: [{ url, credit }], skipped }. Searches run a
 * few at a time; with `deadline` (a time in ms), placeholders not reached
 * by then stay as they are. A failed search never throws.
 */
// Words of a photo search that don't say what's in the photo.
// Things in almost any photo of a place or a meal (stems: see stem()).
const PROPS = new Set(["bottle", "bottles", "jar", "jars", "box", "bag", "pump", "set", "tube", "can", "pot", "bowl", "plate", "glass", "glasses", "cup", "mug", "table", "tray", "board", "dish", "setting", "room", "copper", "clay", "brass", "wood", "wooden", "long", "hand", "pull", "pulled", "serving", "served", "interior", "light", "dark", "detail", "macro", "background", "texture"]);
// Brands that show up in stock photo tags (their logo is on the product).
const BRANDS = new Set(["nivea", "dove", "loreal", "oreal", "garnier", "olay", "neutrogena", "clinique", "lancome", "chanel", "dior", "gucci", "prada", "lv", "vuitton", "rolex", "omega", "casio", "apple", "iphone", "ipad", "macbook", "samsung", "nike", "adidas", "puma", "starbucks", "cocacola", "coca", "pepsi", "mcdonalds", "kfc", "nescafe", "nespresso", "heineken", "ikea", "amazon", "google", "facebook", "instagram", "tesla", "bmw", "mercedes", "audi", "lego", "barbie", "disney", "redbull", "lipton", "nutella", "colgate", "gillette", "johnson", "vaseline"]);
// Main subjects that are never right unless asked for (food on a non-food search, holidays).
const OFF_TOPIC = new Set(["cookie", "cookies", "food", "fruit", "fruits", "snack", "dessert", "cake", "cakes", "bread", "meal", "breakfast", "lunch", "dinner", "nuts", "nut", "walnuts", "candy", "chocolate", "pumpkin", "halloween", "christmas", "easter", "xmas", "santa", "jack"]);
const FOOD_WORDS = /^(food|cook|cooking|chef|kitchen|restaurant|cafe|bakery|menu|dish|dishes|meal|dinner|lunch|breakfast|dessert|cake|bread|coffee|tea|fruit|snack|kulfi|biryani|kebab|pizza|burger)/;
const foodSearch = (words) => [...words].some((word) => FOOD_WORDS.test(word) && word !== "kitchen");
const WOODS = /\b(walnut|oak|teak|maple|cherry|mahogany|ebony|pine|cedar|rosewood|sheesham|ash|beech|birch|acacia)\b/i;
const WOOD_CONTEXT = new Set(["inter", "furnit", "architect", "home", "deco", "carpen", "joine"]);
let propStems = null; // PROPS as stem() makes them, on first use
const NOT_SUBJECT = new Set(["the", "and", "with", "for", "from", "our", "your", "its", "their", "into", "onto", "over", "under", "near", "next", "beside", "photo", "image", "picture", "shot", "close", "view", "fresh", "big", "small", "very", "hot", "cold", "new", "best", "top", "flat", "front", "back", "side", "full", "being", "while", "some"]);

/** The words of a photo search that name what's in it ("cooks at the flat-top" -> ["cooks"]). */
export function subjectWords(query) {
  return String(query ?? "").toLowerCase().split(/[^a-z]+/).filter((word) => word.length > 2 && !NOT_SUBJECT.has(word));
}

const stem = (word) => word.replace(/(ies|es|s|ing|ed)$/, "").slice(0, Math.max(4, word.length - 3));

/**
 * The photos whose description (Pixabay's tags, Unsplash's alt text) names
 * what the search is about, best match first. Stock sites match loosely: one
 * shared word is not enough ("boutique salon interior" found a barber shop,
 * "gold dress watch" a woman in a dress), so a photo needs two of a longer
 * search's words (one of a short one), and every `must` word (the site's
 * subject, e.g. "watch"). Photos without a description are kept, last.
 */
export function relevantPhotos(query, photos, { must = [] } = {}) {
  const wantedRaw = new Set(String(query ?? "").toLowerCase().split(/[^a-z]+/));
  const wanted = [...new Set(subjectWords(query).map(stem))];
  if (!wanted.length) return photos;
  const needed = must.map((word) => stem(word.toLowerCase()));
  // "Karak chai" is tagged "chai, tea": a short search needs only one word.
  const min = wanted.length >= 3 ? 2 : 1;
  const has = (words, want) => words.some((word) => word.startsWith(want) || want.startsWith(stem(word)));
  // (Bits under 3 letters, like the "s" of "hairdresser's", match nothing.)
  const wordsIn = (text) => String(text ?? "").toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3);
  const scored = photos.map((photo) => {
    const words = wordsIn(photo.alt);
    if (!words.length) return { photo, score: needed.length ? 0 : 0.5, ok: !needed.length };
    // A photo's first tags say what it shows; later ones are loose extras (a
    // portrait of a woman tagged "watch" 18th). The site's subject must be up front.
    const main = wordsIn(String(photo.alt).split(",").slice(0, 6).join(" "));
    const score = wanted.filter((want) => has(words, want)).length + needed.filter((want) => has(main, want)).length;
    // A stock photo of someone else's product (a Nivea tin for "night balm"):
    // never, unless the search names that brand.
    // (Pixabay's address names the photo too: "…/ipad-tablet-technology-…".)
    const named = [...words, ...wordsIn(String(photo.credit?.link ?? "").replace(/^https?:\/\/[^/]+/, ""))];
    if (named.some((word) => BRANDS.has(word) && !wantedRaw.has(word))) return { photo, score: 0, ok: false };
    // Food or a holiday as the photo's main subject, when the search isn't
    // about that ("carved walnut detail" found walnut cookies and a jack-o'-lantern).
    const lead = main.slice(0, 5);
    if (lead.some((word) => OFF_TOPIC.has(word) && !wantedRaw.has(word)) && !foodSearch(wantedRaw)) return { photo, score: 0, ok: false };
    const upFront = wanted.some((want) => has(main, want));
    // Dishes, tables and glasses are in every food photo: "kulfi glasses" found
    // beer glasses, "nihari in copper bowl" a fruit bowl. Those words alone don't count.
    propStems ??= new Set([...PROPS].map(stem));
    const things = wanted.filter((want) => !propStems.has(want));
    const real = things.filter((want) => has(words, want)).length;
    const enough = things.length ? real >= Math.min(min, things.length) : true;
    return { photo, score, ok: upFront && enough && score - needed.length >= min && needed.every((want) => has(main, want)) };
  });
  return scored.filter((item) => item.ok).sort((a, b) => b.score - a.score).map((item) => item.photo);
}

/**
 * The site's subject: a word in half or more of its photo searches ("watch" on a
 * watch brand's site), or null. Photos for that site must show it.
 */
export function siteSubject(queries) {
  const distinct = [...new Set(queries.filter(Boolean).map((q) => q.toLowerCase()))];
  if (distinct.length < 2) return null;
  const counts = new Map();
  for (const query of distinct) {
    for (const word of new Set(subjectWords(query))) {
      const key = stem(word);
      // A prop ("hand", "table") is never what a site is about.
      propStems ??= new Set([...PROPS].map(stem));
      if (propStems.has(key)) continue;
      const entry = counts.get(key) ?? { word, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
  }
  const best = [...counts.values()].sort((a, b) => b.count - a.count)[0];
  // In at least half the searches: "watch" in 5 of 7 on a watch brand's site.
  return best && best.count >= 2 && best.count >= distinct.length * 0.5 ? best.word : null;
}

/**
 * What a site's photos should be about: its topic's words and related ones
 * ("fine dining restaurant" -> restaurant, dining, food, cafe, menu, chef,
 * kitchen, dinner, cuisine…), as stems; null without a topic.
 */
export function topicContext(topic) {
  if (!topic) return null;
  const words = searchWords(topic, { max: 16 }).flatMap((word) => word.split(" ")).filter((word) => word.length > 2 && !CONTEXT_GENERAL.has(word));
  return words.length ? [...new Set(words.map(stem))] : null;
}
const CONTEXT_GENERAL = new Set(["fine", "best", "new", "good", "top", "great", "local", "modern", "premium", "luxury", "brand", "website", "site"]);
const inContext = (photo, context) => {
  const words = String(photo.alt ?? "").toLowerCase().split(/[^a-z]+/).filter((word) => word.length >= 3);
  return !words.length || context.some((want) => words.some((word) => word.startsWith(want) || want.startsWith(stem(word))));
};

/**
 * A search, then simpler ones until some photos fit. With a site subject,
 * every try keeps it ("boutique salon interior" on a watch site searches
 * "watch boutique salon interior", then "watch boutique", then "watch"):
 * a plain watch photo beats a barber shop.
 */
async function searchRelevant(search, rawQuery, options, subject = null, context = null) {
  // On an interior or furniture site, "walnut" is the wood, not the nut.
  const woody = context?.some((want) => WOOD_CONTEXT.has(want)) && WOODS.test(rawQuery) && !/\bwood/i.test(rawQuery);
  const query = woody ? rawQuery.replace(WOODS, (word) => `${word} wood`) : rawQuery;
  const words = subjectWords(query);
  const about = subject && !words.some((word) => stem(word) === stem(subject)) ? `${subject} ${query}` : query;
  const must = subject ? [subject] : [];
  const others = [...new Set(words)].filter((word) => !subject || stem(word) !== stem(subject)).sort((a, b) => b.length - a.length);
  const tries = subject
    ? [about, ...others.slice(0, 2).map((word) => `${subject} ${word}`), subject]
    : [query, others.slice(0, 2).join(" ")];
  for (const attempt of [...new Set(tries.filter(Boolean))]) {
    let found = relevantPhotos(attempt, await search(attempt, options).catch(() => []), { must });
    // On a restaurant's site every photo must look like food or dining
    // ("captain serving dinner" found a sailboat's captain).
    if (context?.length) found = found.filter((photo) => inContext(photo, context));
    if (found.length) return found;
  }
  return [];
}

export async function fillPlaceholderFiles(files, { search = searchPhotos, deadline = Infinity, copy = null, topic = null } = {}) {
  const placeholders = findImages(files).filter((image) => image.placeholder).slice(0, MAX_FILL);
  const used = new Set();
  const credits = [];
  const skipped = [];
  const picks = new Array(placeholders.length);
  // Openverse is slow and limits callers without a key: fewer at a time.
  const atOnce = photoProvider() === "openverse" ? 3 : 6;
  // (Each search asks every library with a key at the same time.)
  // The topic's words ("skincare": skin, beauty, cosmetics, serum…).
  const context = topicContext(topic);
  // A word in most searches is the subject only if it is what the site is
  // about ("watch" on a watch brand's site), not a material it keeps naming
  // ("walnut" on an interior studio's site: Pixabay's walnuts are nuts).
  let subject = siteSubject(placeholders.map((image) => image.query));
  if (subject && context && !context.some((want) => stem(subject).startsWith(want) || want.startsWith(stem(subject)))) subject = null;
  for (let i = 0; i < placeholders.length; i += atOnce) {
    if (Date.now() >= deadline) break;
    const batch = placeholders.slice(i, i + atOnce);
    const results = await Promise.all(batch.map((image) => (image.query
      ? searchRelevant(search, image.query, { orientation: orientationOf(image.width, image.height) }, subject, context).catch(() => [])
      : [])));
    results.forEach((photos, j) => { picks[i + j] = photos; });
  }
  // Spots nothing specific was found for ("nihari in copper bowl"): a photo
  // of what the site is about ("fine dining restaurant") rather than an empty box.
  let general = null;
  const taken = new Set(picks.flatMap((photos, index) => (photos?.[0] ? [photos[0].id] : [])));
  if (topic && Date.now() < deadline && placeholders.some((image, index) => image.query && !picks[index]?.length)) {
    general = await searchRelevant(search, topic, {}, subject).catch(() => []);
    general = general.filter((photo) => !taken.has(photo.id));
  }
  let replaced = 0;
  let next = files;
  for (const [index, image] of placeholders.entries()) {
    // Each placeholder gets a photo not used for another one.
    const photo = picks[index]?.find((candidate) => !used.has(candidate.id)) ?? (image.query ? general?.find((candidate) => !used.has(candidate.id)) : null);
    if (!photo) {
      skipped.push({ url: image.url, query: image.query });
      continue;
    }
    used.add(photo.id);
    let to = sizedUrl(photo, image.width, image.height);
    // Photos that mustn't be linked to (Pixabay) are copied into the project first.
    if (photo.copy) {
      if (!copy) {
        skipped.push({ url: image.url, query: image.query });
        continue;
      }
      try {
        to = await copy({ id: photo.id, url: to, alt: photo.alt, credit: photo.credit }, image.query);
      } catch {
        skipped.push({ url: image.url, query: image.query });
        continue;
      }
    }
    next = replaceInFiles(next, image.url, to).files;
    replaced += 1;
    credits.push({ url: to, credit: photo.credit });
    reportPhotoUse(photo);
  }
  return { files: next, replaced, credits, skipped };
}

/** The copier fillPlaceholderFiles needs for a project: (photo, name) -> "/assets/<name>". */
export function projectPhotoCopier(projectId, userId = null) {
  return async (photo, name) => (await copyPhotoToProject({ projectId, userId, photo, name, maxAssets: MAX_ASSETS_PER_PROJECT })).url;
}

/** Records where added photos came from (shown as credits). */
export const savePhotoCredits = (projectId, credits) => saveCredits(projectId, credits);

/** Swaps every placeholder that says what it shows for a matching photo, as one new version. */
export async function fillPlaceholders(access, projectId, body, { search = searchPhotos } = {}) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const versionId = typeof body?.versionId === "string" ? body.versionId : await latestVersionId(projectId);
  const source = await sourceOf(project, versionId);
  if (!findImages(source).some((image) => image.placeholder)) throw badRequest("There are no placeholder images to replace in this version.");
  const { files, replaced, credits, skipped } = await fillPlaceholderFiles(source, { search, copy: projectPhotoCopier(projectId, access.user?.id ?? null) });
  if (!replaced) throw badRequest("Couldn't find matching photos right now. Try again, or pick photos one by one.");
  const version = await saveManualVersion(access, projectId, { baseVersionId: versionId, files }, { label: `Real photos added (${replaced})` });
  await saveCredits(projectId, credits);
  return { version, replaced, skipped };
}
