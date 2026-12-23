import { closeDribbblePage, newDribbblePage, requireBrowser } from "./browser.js";
import { httpError } from "../lib/httpError.js";
import { largeImage, REFERENCE_WIDTH } from "./dribbbleSearch.js";
import { behanceCover } from "./behanceSearch.js";
import { GALLERIES } from "./gallerySearch.js";
import { awwwardsPreview, awwwardsSiteInfo, isAwwwardsSiteUrl } from "./awwwardsSearch.js";
import { webflowSiteInfo } from "./webflowSearch.js";
import { auraImageUrl, auraSiteCode, auraSiteInfo, isAuraAssetUrl } from "./auraSearch.js";
import { isLapaPostUrl, lapaSiteInfo } from "./lapaSearch.js";
import { isLovableTemplateUrl, lovableTemplateInfo } from "./lovableSearch.js";
import { isSlpEntryUrl, slpSiteInfo, slpImageUrl } from "./saasLandingPageSearch.js";
import { isV0TemplateUrl, v0TemplateInfo } from "./v0Search.js";
import { CaptureError, captureWebsite } from "../assets/websiteCapture.js";
import { logger } from "../lib/logger.js";

const log = logger.child({ component: "dribbble-capture" });

/**
 * Reference capture: the shot's own picture, downloaded from Dribbble's CDN
 * at a readable size (not a screenshot of the page, which is mostly
 * Dribbble's header, comments and related shots).
 */

const CAPTURE_TIMEOUT_MS = 30_000;
// How much of a live site to photograph: its first few screens.
const GALLERY_SHOT_HEIGHT = 3600;
const MAX_BYTES = 15 * 1024 * 1024;

const IMAGE_TIMEOUT_MS = 20_000;
const IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

// On a shot page, the design is the largest picture from Dribbble's upload CDN.
const MAIN_IMAGE = () => {
  const imgs = [...document.querySelectorAll('img[srcset*="/userupload/"], img[src*="/userupload/"]')];
  const best = imgs.sort((a, b) => (b.naturalWidth || 0) - (a.naturalWidth || 0))[0];
  if (!best) return null;
  const candidates = (best.getAttribute("srcset") ?? "").split(",").map((part) => part.trim().split(/\s+/)[0]).filter(Boolean);
  return { src: candidates.at(-1) || best.getAttribute("src") || "", alt: best.getAttribute("alt") ?? "" };
};

/** Downloads a shot's picture: { mimeType, base64, bytes }. */
export async function downloadShotImage(imageUrl, { fetchImpl = fetch } = {}) {
  // Dribbble's CDN (at the large size) or a Behance cover.
  const url = largeImage(imageUrl) || behanceCover(imageUrl);
  if (!url) throw httpError(422, "That shot has no picture to use. Pick a different reference.");
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
  } catch {
    throw httpError(502, "The design's picture didn't download. Try again in a moment.");
  }
  if (!response.ok) throw httpError(502, `Dribbble's picture didn't download (${response.status}).`);
  const mimeType = String(response.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!IMAGE_TYPES[mimeType]) throw httpError(422, "That shot isn't a picture (it may be a video). Pick a different reference.");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0 || buffer.length > MAX_BYTES) throw httpError(413, "That shot is too large to read. Pick a smaller reference.");
  return { mimeType, ext: IMAGE_TYPES[mimeType], base64: buffer.toString("base64"), buffer };
}

/** Downloads a design's own picture: { mimeType, ext, base64, buffer }. */
export async function downloadDesignPicture(imageUrl, { fetchImpl = fetch, label = "design" } = {}) {
  const url = String(imageUrl ?? "").trim();
  if (!url) throw httpError(422, `That ${label} has no picture to use. Pick a different reference.`);
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
  } catch {
    throw httpError(502, "The design's picture didn't download. Try again in a moment.");
  }
  if (!response?.ok) throw httpError(502, `The design's picture didn't download (${response?.status ?? "error"}).`);
  const mimeType = String(response.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!IMAGE_TYPES[mimeType]) throw httpError(422, "That design isn't a picture. Pick a different reference.");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0 || buffer.length > MAX_BYTES) throw httpError(413, "That design is too large to read. Pick a smaller reference.");
  return { mimeType, ext: IMAGE_TYPES[mimeType], base64: buffer.toString("base64"), buffer };
}

/**
 * Captures a design whose live site may be photographed, falling back to its
 * own picture when the site is gone or can't be reached. `page` is the stable
 * identifier saved with the reference (for "already used" dedupe).
 */
async function captureLiveOrPicture({ live, image, page, title, html = "" }, { executablePath, fetchImpl } = {}) {
  const cleanTitle = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (live || html) {
    const browserPath = executablePath ?? requireBrowser();
    try {
      const captured = await captureWebsite(live || page, { executablePath: browserPath, withMotion: true, maxShotHeight: GALLERY_SHOT_HEIGHT, ...(html ? { html } : {}) });
      const desktop = captured.shots.find((s) => s.viewport === "desktop");
      if (desktop?.jpeg?.length) {
        const buffer = Buffer.from(desktop.jpeg);
        return {
          url: page,
          title: cleanTitle || String(captured.title ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
          mimeType: "image/jpeg", ext: "jpg", base64: buffer.toString("base64"), buffer,
          width: desktop.width, height: desktop.height, blank: desktop.blank ?? null, text: String(captured.text ?? "").slice(0, 8000), motion: captured.motion ?? null,
        };
      }
    } catch (error) {
      log.warn("A design's live site couldn't be photographed; using its picture", { url: live, error: error?.message });
    }
  }
  const picture = await downloadDesignPicture(image, { fetchImpl });
  return { url: page, title: cleanTitle, ...picture, width: REFERENCE_WIDTH, height: null };
}

/** Downloads an Awwwards preview picture (the fallback when the live site can't be photographed). */
export async function downloadAwwwardsPicture(imageUrl, { fetchImpl = fetch } = {}) {
  const url = awwwardsPreview(imageUrl);
  if (!url) throw httpError(422, "That Awwwards design has no picture to use. Pick a different reference.");
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
  } catch {
    throw httpError(502, "The design's picture didn't download. Try again in a moment.");
  }
  if (!response.ok) throw httpError(502, `Awwwards' picture didn't download (${response.status}).`);
  const mimeType = String(response.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!IMAGE_TYPES[mimeType]) throw httpError(422, "That design isn't a picture. Pick a different reference.");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length === 0 || buffer.length > MAX_BYTES) throw httpError(413, "That design is too large to read. Pick a smaller reference.");
  return { mimeType, ext: IMAGE_TYPES[mimeType], base64: buffer.toString("base64"), buffer };
}

const WEBFLOW_ENTRY = /^https:\/\/webflow\.com\/made-in-webflow\/website\/[a-z0-9-]+\/?$/i;

/** Whether a URL is a Made in Webflow entry page. */
export function isWebflowSiteUrl(value) {
  return WEBFLOW_ENTRY.test(String(value ?? "").trim());
}

/** A Made in Webflow picture on one of Webflow's own hosts (screenshots or site assets), or "". */
export function webflowThumb(url) {
  const value = String(url ?? "").trim();
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return "";
    const host = parsed.hostname.toLowerCase();
    if (host === "screenshots.webflow.com" || host === "webflow.com" || host === "uploads-ssl.webflow.com" || host.endsWith(".website-files.com")) return parsed.href;
  } catch {}
  return "";
}

/** Downloads a Made in Webflow thumbnail (the fallback when the live site can't be photographed). */
export async function downloadWebflowThumb(imageUrl, { fetchImpl = fetch } = {}) {
  return downloadDesignPicture(webflowThumb(imageUrl), { fetchImpl, label: "Made in Webflow design" });
}

/** Captures a Made in Webflow entry: a screenshot of the live site, or its thumbnail when that fails. */
async function captureWebflowSite(shot, { executablePath, fetchImpl } = {}) {
  const pageUrl = String(shot?.page || shot?.url || "").trim().replace(/\/$/, "");
  let title = String(shot?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  let image = webflowThumb(shot?.image);
  let live = String(shot?.liveUrl ?? "").trim();
  // The topic list has no live address; the entry page names the site and its screenshot.
  if (pageUrl && (!live || !image || !title)) {
    try {
      const info = await webflowSiteInfo(pageUrl, { fetchImpl });
      live = live || info.liveUrl;
      image = image || webflowThumb(info.screenshot);
      title = title || info.title;
    } catch (error) {
      if (!image && !live) throw error;
    }
  }
  return captureLiveOrPicture({ live, image, page: pageUrl || String(shot?.url ?? "").trim(), title }, { executablePath, fetchImpl });
}

/** Captures an Awwwards entry: a screenshot of the live site, or its preview picture when that fails. */
async function captureAwwwardsSite(shot, { executablePath, fetchImpl } = {}) {
  const live = String(shot?.liveUrl ?? (isAwwwardsSiteUrl(shot?.url) ? "" : shot?.url) ?? "").trim();
  const pageUrl = String(shot?.page ?? (isAwwwardsSiteUrl(shot?.url) ? shot.url : "") ?? "").trim();
  // The live site's address is the stable identifier, whether the picture is a screenshot or the preview.
  const identifier = live || pageUrl || String(shot?.url ?? "").trim();
  const title = String(shot?.title ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (live) {
    const browserPath = executablePath ?? requireBrowser();
    try {
      const captured = await captureWebsite(live, { executablePath: browserPath, withMotion: true, maxShotHeight: GALLERY_SHOT_HEIGHT });
      const desktop = captured.shots.find((s) => s.viewport === "desktop");
      if (desktop?.jpeg?.length) {
        const buffer = Buffer.from(desktop.jpeg);
        return {
          url: identifier,
          title: title || String(captured.title ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
          mimeType: "image/jpeg", ext: "jpg", base64: buffer.toString("base64"), buffer,
          width: desktop.width, height: desktop.height, blank: desktop.blank ?? null, text: String(captured.text ?? "").slice(0, 8000), motion: captured.motion ?? null,
        };
      }
    } catch (error) {
      log.warn("An Awwwards site couldn't be photographed; using its preview", { url: live, error: error?.message });
    }
  }
  if (!shot?.image) throw httpError(422, "That Awwwards design has no picture to use. Pick a different reference.");
  const picture = await downloadAwwwardsPicture(shot.image, { fetchImpl });
  return { url: identifier, title, ...picture, width: REFERENCE_WIDTH, height: null };
}

/**
 * Captures one shot (from pickReferences, or { url } of a shot page) as
 * { url, title, mimeType, base64, buffer, ext, width, height }. A shot from
 * the search already knows its picture; a bare shot link is opened to find it.
 */
export async function captureReference(shot, { executablePath, fetchImpl } = {}) {
  const url = String(shot?.url ?? "").trim();
  // A live website from a gallery (One Page Love, Land-book): a screenshot
  // of the site itself, the top of the page at desktop width.
  if (GALLERIES[shot?.source]) {
    let captured;
    try {
      captured = await captureWebsite(url, { executablePath: executablePath ?? requireBrowser(), withMotion: true, maxShotHeight: GALLERY_SHOT_HEIGHT });
    } catch (error) {
      throw httpError(502, error instanceof CaptureError ? error.message : "That website couldn't be opened just now.");
    }
    const desktop = captured.shots.find((s) => s.viewport === "desktop");
    if (!desktop?.jpeg?.length) throw httpError(502, "That website couldn't be photographed.");
    const buffer = Buffer.from(desktop.jpeg);
    return {
      url,
      title: String(shot.title || captured.title || "").replace(/\s+/g, " ").trim().slice(0, 160),
      mimeType: "image/jpeg", ext: "jpg", base64: buffer.toString("base64"), buffer,
      width: desktop.width, height: desktop.height, blank: desktop.blank ?? null, text: String(captured.text ?? "").slice(0, 8000), motion: captured.motion ?? null,
    };
  }
  // A Made in Webflow entry: a live site (screenshot), with its thumbnail as fallback.
  if (shot?.source === "webflow" || isWebflowSiteUrl(url)) {
    const page = shot?.source === "webflow" ? String(shot?.page ?? url) : url;
    let info = null;
    if (shot?.source !== "webflow" || !shot?.liveUrl) {
      try {
        info = await webflowSiteInfo(page || url, { fetchImpl });
      } catch (error) {
        if (!shot?.image && !shot?.liveUrl) throw error;
      }
    }
    return captureWebflowSite({
      ...shot,
      page: page || url,
      url: page || url,
      liveUrl: info?.liveUrl ?? shot?.liveUrl ?? "",
      image: info?.screenshot ?? shot?.image ?? "",
      title: info?.title || shot?.title || "",
    }, { executablePath, fetchImpl });
  }
  // An Awwwards entry: a live site (screenshot), with its preview as fallback.
  if (shot?.source === "awwwards") {
    return captureAwwwardsSite(shot, { executablePath, fetchImpl });
  }
  // An Awwwards entry page pasted by the user: read its live link and preview first.
  if (isAwwwardsSiteUrl(url)) {
    const info = await awwwardsSiteInfo(url, { executablePath });
    return captureAwwwardsSite({ url, page: url, ...info, title: info.title || String(shot?.title ?? "") }, { executablePath, fetchImpl });
  }
  // A Behance project: its cover picture, found by the search.
  if (shot?.source === "behance") {
    if (!/^https:\/\/www\.behance\.net\/gallery\/\d+/.test(url) || !shot.image) throw httpError(400, "That isn't a Behance project.");
    const picture = await downloadShotImage(shot.image, { fetchImpl });
    return { url, title: String(shot.title ?? "").replace(/\s+/g, " ").trim().slice(0, 160), ...picture, width: REFERENCE_WIDTH, height: null };
  }
  // Lapa Ninja: a live site (screenshot), with Lapa's own big screenshot as fallback.
  if (shot?.source === "lapa" || isLapaPostUrl(url)) {
    const page = shot?.source === "lapa" ? String(shot?.page ?? url) : url;
    let info = null;
    try {
      info = await lapaSiteInfo(page || url, { fetchImpl, executablePath });
    } catch (error) {
      if (!shot?.image) throw error;
    }
    return captureLiveOrPicture({
      live: info?.liveUrl || shot?.liveUrl || "",
      image: info?.image || shot?.image || "",
      page: page || url,
      title: info?.title || shot?.title || "",
    }, { executablePath, fetchImpl });
  }
  // Aura.build: its large preview screenshot is the reference.
  if (shot?.source === "aura" || isAuraAssetUrl(url)) {
    const page = shot?.source === "aura" ? String(shot?.page ?? url) : url;
    let info = null;
    if (!auraImageUrl(shot?.image)) info = await auraSiteInfo(page || url, { fetchImpl });
    // The whole page from its shared code; the preview picture if that fails.
    const html = await auraSiteCode(page || url, { fetchImpl }).catch(() => "");
    return captureLiveOrPicture({
      live: "",
      html,
      image: auraImageUrl(shot?.image) || info?.image || "",
      page: page || url,
      title: info?.title || shot?.title || "",
    }, { executablePath, fetchImpl });
  }
  // v0: a live vercel.app deployment (screenshot), or its template screenshot.
  if (shot?.source === "v0" || isV0TemplateUrl(url)) {
    const page = shot?.source === "v0" ? String(shot?.page ?? url) : url;
    let info = null;
    if (shot?.source !== "v0" || (!shot?.liveUrl && !shot?.image)) info = await v0TemplateInfo(page || url, { fetchImpl });
    return captureLiveOrPicture({
      live: info?.liveUrl || shot?.liveUrl || "",
      image: info?.image || shot?.image || "",
      page: page || url,
      title: info?.title || shot?.title || "",
    }, { executablePath, fetchImpl });
  }
  // Lovable: its template page names the live lovable.app site; card screenshot as fallback.
  if (shot?.source === "lovable" || isLovableTemplateUrl(url)) {
    const page = shot?.source === "lovable" ? String(shot?.page ?? url) : url;
    let info = null;
    if (shot?.source !== "lovable" || !shot?.liveUrl) {
      try {
        info = await lovableTemplateInfo(page || url, { fetchImpl });
      } catch (error) {
        if (!shot?.image && !shot?.liveUrl) throw error;
      }
    }
    return captureLiveOrPicture({
      live: info?.liveUrl || shot?.liveUrl || "",
      image: info?.image || shot?.image || "",
      page: page || url,
      title: info?.title || shot?.title || "",
    }, { executablePath, fetchImpl });
  }
  // SaaS Landing Page: a live site (screenshot), with the gallery's screenshot as fallback.
  if (shot?.source === "saaslandingpage" || isSlpEntryUrl(url)) {
    const page = shot?.source === "saaslandingpage" ? String(shot?.page ?? url) : url;
    let info = null;
    if (shot?.source !== "saaslandingpage") info = await slpSiteInfo(page || url, { executablePath });
    return captureLiveOrPicture({
      live: info?.liveUrl || shot?.liveUrl || "",
      image: slpImageUrl(info?.image) || slpImageUrl(shot?.image) || "",
      page: page || url,
      title: info?.title || shot?.title || "",
    }, { executablePath, fetchImpl });
  }
  if (!/^https:\/\/(www\.)?dribbble\.com\/shots\/\d+/i.test(url)) {
    throw httpError(400, "That isn't a Dribbble shot link (https://dribbble.com/shots/…).");
  }
  let image = String(shot?.image ?? "");
  let title = String(shot?.title ?? "");
  if (!largeImage(image)) {
    const found = await findShotImage(url, { executablePath });
    image = found.src;
    title = title || found.alt;
  }
  const picture = await downloadShotImage(image, { fetchImpl });
  return {
    url,
    title: title.replace(/\s+/g, " ").trim().slice(0, 160),
    ...picture,
    width: REFERENCE_WIDTH,
    height: null,
  };
}

/** Opens a shot page and finds its picture: { src, alt }. */
async function findShotImage(url, { executablePath } = {}) {
  const browserPath = executablePath ?? requireBrowser();
  const { browser, context, page } = await newDribbblePage(browserPath);
  try {
    let response;
    try {
      response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: CAPTURE_TIMEOUT_MS });
    } catch {
      throw httpError(502, "Dribbble didn't answer. Try again in a moment.");
    }
    if (response && response.status() === 404) throw httpError(404, "That Dribbble shot couldn't be found. Pick another.");
    await page.waitForSelector('img[src*="/userupload/"], img[srcset*="/userupload/"]', { timeout: CAPTURE_TIMEOUT_MS });
    const info = await page.evaluate(MAIN_IMAGE);
    if (!info?.src) throw httpError(422, "The shot couldn't be read (no picture found). Pick a different reference.");
    return info;
  } catch (error) {
    if (error?.status) throw error;
    if (error?.name === "TimeoutError") throw httpError(502, "Dribbble was too slow to load that shot. Try again.");
    throw error;
  } finally {
    await closeDribbblePage({ browser, context });
  }
}
