import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { finishMotion, markMotion, sampleMotion, summarizeMotion } from "./motionReader.js";
import { launchBrowser } from "../generation/renderPreview.js";

/**
 * "Start from a website's address": opens a public web page in a locked-down
 * headless Chromium and takes full-page screenshots at desktop and phone
 * widths, plus the page's title and visible text, so the AI can rebuild it
 * like it would from uploaded screenshots.
 *
 * The address comes from a user, so the server must not become a way into
 * private networks: only http(s) on the usual ports, no credentials in the
 * address, and the host, and every request the page makes, must resolve to
 * public addresses only (no localhost, private ranges, link-local/cloud
 * metadata, multicast or reserved). Requests that fail the check are
 * aborted; the page's own scripts can't reach anything private either.
 */

export class CaptureError extends Error {}

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};
// Screenshots are cut at this height (CSS pixels): long pages are mostly
// more of the same, and AIs shrink taller pictures anyway.
export const MAX_CAPTURE_HEIGHT = 6000;
export const MAX_PAGE_TEXT = 20_000;

const BLOCKED = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) BLOCKED.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [
  ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["100::", 64], ["2001::", 23],
  ["2001:db8::", 32], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
]) BLOCKED.addSubnet(net, prefix, "ipv6");

/** Whether an IP address is on the public internet. */
export function isPublicAddress(address) {
  const family = isIP(address);
  if (!family) return false;
  // IPv4 written as IPv6 (::ffff:10.0.0.1 or ::ffff:a00:1): check the IPv4 part.
  // (Kept out of the block list: Node matches IPv4 addresses against mapped ranges.)
  const dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (dotted) return isPublicAddress(dotted[1]);
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (hex) {
    const [high, low] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
    return isPublicAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return !BLOCKED.check(address, family === 4 ? "ipv4" : "ipv6");
}

const BLOCKED_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|invalid|test|example|onion)$/i;

/**
 * Checks and tidies the address a user typed ("example.com" becomes
 * "https://example.com/"). Throws CaptureError with a reason they can act on.
 */
export function normalizeWebsiteUrl(input) {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) throw new CaptureError("Type the address of a website, like example.com.");
  if (raw.length > 2000) throw new CaptureError("That address is too long.");
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new CaptureError("That doesn't look like a website address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new CaptureError("Only website addresses (http or https) can be used.");
  if (url.username || url.password) throw new CaptureError("Addresses with a user name or password can't be used.");
  if (url.port && url.port !== "80" && url.port !== "443") throw new CaptureError("Only websites on the usual ports can be used.");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host.includes(".") && !isIP(host)) throw new CaptureError("That doesn't look like a public website address.");
  if (BLOCKED_NAMES.test(host)) throw new CaptureError("Only public websites can be used.");
  if (isIP(host) && !isPublicAddress(host)) throw new CaptureError("Only public websites can be used.");
  url.hash = "";
  return url.toString();
}

/** Resolves a host and says whether every address it has is public. Cached per capture. */
function hostChecker(resolve) {
  const cache = new Map();
  return (host) => {
    const name = host.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!cache.has(name)) {
      cache.set(name, (async () => {
        if (BLOCKED_NAMES.test(name)) return false;
        if (isIP(name)) return isPublicAddress(name);
        try {
          const addresses = await resolve(name);
          return addresses.length > 0 && addresses.every((entry) => isPublicAddress(entry.address));
        } catch {
          return false;
        }
      })());
    }
    return cache.get(name);
  };
}

const defaultResolve = (host) => lookup(host, { all: true, verbatim: true });

/**
 * Captures `url` at desktop and phone widths. Returns
 *   { url, finalUrl, title, text, textTruncated,
 *     shots: [{ viewport: "desktop"|"mobile", width, height, cut, jpeg }] }
 * `resolve`, `allowHost` and `browserArgs` are for tests: they replace DNS
 * lookups, let a local test server through, and map a name to it.
 */
// Buttons that close a popup or banner without signing up or buying.
const CLOSE_WORDS = /^(?:x|×|✕|✖|close|close dialog|dismiss|no,? thanks?\b.*|no thank you|not now|maybe later|skip|continue (?:to site|shopping|browsing)|got it|ok|okay|accept(?: all)?(?: cookies)?|allow(?: all)?(?: cookies)?|agree|i agree|reject(?: all)?|decline|only necessary|necessary only)$/i;

/** In the page: closes popups and cookie banners, and shows sections still waiting to be scrolled in. */
function tidyInPage(closeWords) {
  const close = new RegExp(closeWords.source, closeWords.flags);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const label = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || "").replace(/\s+/g, " ").trim();
  const covering = (el) => {
    const style = getComputedStyle(el);
    if (!["fixed", "sticky"].includes(style.position) || style.display === "none" || style.visibility === "hidden") return false;
    const r = el.getBoundingClientRect();
    return r.width * r.height > vw * vh * 0.18 || (r.width > vw * 0.6 && r.height > 90 && r.top > vh * 0.4);
  };
  // 1. Their own close / "no thanks" / cookie buttons, inside a popup or banner.
  const layers = [...document.querySelectorAll("body *")].filter((el) => {
    if (el.matches("[role=dialog],[aria-modal=true],dialog[open]")) return true;
    return covering(el);
  });
  for (const layer of layers) {
    const button = [...layer.querySelectorAll("button,a,[role=button],[aria-label]")].find((el) => close.test(label(el)));
    try { button?.click(); } catch {}
  }
  // 2. Anything still covering the page on top of it: removed (a header bar
  // along the top stays, and so does a fixed background behind the page).
  const POPUP = /modal|popup|pop-up|overlay|dialog|cookie|consent|gdpr|newsletter|klaviyo|privy|lightbox|backdrop|banner/i;
  const onTop = (el) => {
    const z = Number.parseInt(getComputedStyle(el).zIndex, 10);
    return (Number.isFinite(z) && z >= 5) || POPUP.test(`${el.id} ${el.className}`) || el.matches("[role=dialog],[aria-modal=true],dialog");
  };
  for (const el of [...document.querySelectorAll("body *")]) {
    if (!el.isConnected || !covering(el) || !onTop(el)) continue;
    const r = el.getBoundingClientRect();
    const topBar = r.top <= 2 && r.height < vh * 0.25;
    if (!topBar) el.remove();
  }
  for (const root of [document.documentElement, document.body]) {
    if (!root) continue;
    root.style.setProperty("overflow", "visible", "important");
    root.classList.remove("modal-open", "no-scroll", "overflow-hidden", "noscroll");
  }
  // 3. Pinned sections (the text stays put while you scroll a long blank
  // runway): the runway is squeezed out, so the picture shows the section once.
  document.querySelectorAll(".pin-spacer").forEach((el) => {
    el.style.setProperty("padding", "0", "important");
    el.style.setProperty("height", "auto", "important");
  });
  for (const el of document.querySelectorAll("body *")) {
    const style = getComputedStyle(el);
    if (style.position !== "sticky" && !(style.position === "fixed" && el.closest(".pin-spacer"))) continue;
    const parent = el.parentElement;
    if (!parent || parent === document.body) continue;
    if (parent.getBoundingClientRect().height < vh * 1.6) continue;
    const rect = el.getBoundingClientRect();
    if (rect.top < 2 && rect.height < vh * 0.25) continue; // a sticky header
    el.style.setProperty("position", "relative", "important");
    el.style.setProperty("top", "auto", "important");
    parent.style.setProperty("height", "auto", "important");
    parent.style.setProperty("min-height", "0", "important");
  }
  // 4. Sections still invisible because they wait for a scroll animation.
  document.querySelectorAll("[data-aos]").forEach((el) => el.classList.add("aos-animate"));
  // Hidden on purpose until clicked (menus, search boxes, carts, error
  // messages): these stay hidden, or they'd cover the page (Koba's search
  // dropdown and mobile menu did). Only content in the page's flow is shown.
  const PANEL = /(menu|nav|drawer|dropdown|search|popup|pop-up|modal|dialog|overlay|cart|basket|mega|submenu|tooltip|toast|error|alert|offcanvas|off-canvas|sidebar|lightbox|cookie|consent|newsletter|login|account)/i;
  const isPanel = (el) => {
    for (let node = el, depth = 0; node && node !== document.body && depth < 10; node = node.parentElement, depth += 1) {
      if (node.getAttribute("aria-hidden") === "true" || /^(dialog|menu|listbox|alertdialog|tooltip)$/.test(node.getAttribute("role") ?? "")) return true;
      if (node.tagName === "NAV" || node.tagName === "DIALOG") return true;
      if (PANEL.test(`${typeof node.className === "string" ? node.className : ""} ${node.id}`)) return true;
    }
    return false;
  };
  for (const el of document.querySelectorAll("body *")) {
    const style = getComputedStyle(el);
    if (style.position === "fixed" || style.position === "absolute") continue;
    const hidden = Number(style.opacity) < 0.05 || style.visibility === "hidden";
    if (!hidden) continue;
    if (isPanel(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 24 || r.height < 12) continue;
    if (!el.textContent?.trim() && !el.querySelector("img,svg,video,picture,canvas")) continue;
    el.style.setProperty("opacity", "1", "important");
    el.style.setProperty("visibility", "visible", "important");
    el.style.setProperty("transform", "none", "important");
    el.style.setProperty("clip-path", "none", "important");
  }
}

/**
 * The share (0–1) of a screenshot's 150px strips that are one flat colour:
 * read from the picture itself, in a blank page of the same browser.
 */
async function blankShare(context, jpeg) {
  const sheet = await context.newPage();
  try {
    await sheet.setContent("<html><body></body></html>");
    return await sheet.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const width = 360;
      const height = Math.round((img.height * width) / img.width);
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);
      const band = Math.max(8, Math.round((150 * width) / img.width));
      let flat = 0;
      let total = 0;
      for (let y = 0; y + band <= height; y += band) {
        const { data } = ctx.getImageData(0, y, width, band);
        let sum = 0;
        let sumSq = 0;
        let n = 0;
        for (let i = 0; i < data.length; i += 16) {
          const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
          sum += l;
          sumSq += l * l;
          n += 1;
        }
        const sd = Math.sqrt(Math.max(0, sumSq / n - (sum / n) ** 2));
        total += 1;
        if (sd < 2.5) flat += 1;
      }
      return total ? flat / total : 0;
    }, `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`);
  } finally {
    await sheet.close().catch(() => {});
  }
}

/**
 * Screens of a one-screen site, wheel-scrolled one at a time, joined top to
 * bottom: { jpeg, height, cut }, or null when scrolling shows nothing new.
 */
async function screenByScreen(page, context, size, limit) {
  const most = Math.max(2, Math.floor(limit / size.height));
  const frames = [];
  const until = Date.now() + 25_000; // never slows a build by more than this
  // The intro / loading animation first: give it time to finish.
  await page.mouse.move(size.width / 2, size.height / 2).catch(() => {});
  await page.waitForTimeout(2000);
  let cut = false;
  for (let i = 0; i < most + 1 && Date.now() < until; i += 1) {
    const frame = await page.screenshot({ type: "jpeg", quality: 75, timeout: 15_000 }).catch(() => null);
    if (!frame) break;
    const last = frames.at(-1);
    // The same picture again: the end of the site.
    if (last && Math.abs(last.length - frame.length) / last.length < 0.004) break;
    if (frames.length === most) {
      cut = true;
      break;
    }
    frames.push(frame);
    for (let step = 0; step < 4; step += 1) {
      await page.mouse.wheel(0, size.height / 4).catch(() => {});
      await page.waitForTimeout(120);
    }
    await page.keyboard.press("PageDown").catch(() => {});
    await page.waitForTimeout(1300);
  }
  if (frames.length < 2) return null;
  // Joined in a blank page of the same browser (pictures as data: addresses).
  const sheet = await context.newPage();
  try {
    await sheet.setViewportSize({ width: size.width, height: size.height });
    await sheet.setContent(`<html><body style="margin:0;background:#fff">${frames.map((f) => `<img style="display:block;width:${size.width}px;height:${size.height}px" src="data:image/jpeg;base64,${f.toString("base64")}">`).join("")}</body></html>`);
    await sheet.waitForLoadState("load").catch(() => {});
    const height = frames.length * size.height;
    const jpeg = await sheet.screenshot({ type: "jpeg", quality: 75, fullPage: true, clip: { x: 0, y: 0, width: size.width, height }, timeout: 15_000 });
    return { jpeg, height, cut };
  } finally {
    await sheet.close().catch(() => {});
  }
}

/** Runs in the page: animated canvases (WebGL backgrounds) and 3D embeds become still pictures. */
function freezeCanvases() {
  for (const canvas of document.querySelectorAll("canvas")) {
    let still = "";
    try {
      still = canvas.toDataURL("image/jpeg", 0.8);
    } catch {
      still = "";
    }
    const box = canvas.getBoundingClientRect();
    const img = document.createElement("img");
    if (still && still.length > 2000) img.src = still;
    else if (lightTextOver(canvas)) img.style.background = "#0a0a0a";
    img.style.cssText = `${canvas.style.cssText};width:${box.width}px;height:${box.height}px;object-fit:cover;`;
    img.className = canvas.className;
    canvas.replaceWith(img);
  }
  // Unicorn Studio / Spline embeds keep animating: stop them. Their picture
  // can't be kept, so light text that sat on them gets a dark backdrop.
  for (const el of document.querySelectorAll("iframe[src*='spline'], spline-viewer, [data-us-project]")) {
    const dark = lightTextOver(el);
    el.style.visibility = "hidden";
    if (dark && el.parentElement) el.parentElement.style.background = "#0a0a0a";
  }
  window.requestAnimationFrame = () => 0;

  // Whether the headings over this background are light (so it was dark).
  function lightTextOver(el) {
    const host = el.closest("section, main, header, [class*='hero']") ?? el.parentElement;
    const heading = host?.querySelector("h1, h2, p");
    if (!heading) return false;
    const [r, g, b] = (getComputedStyle(heading).color.match(/\d+(\.\d+)?/g) ?? []).map(Number);
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.6;
  }
}

/** Closes popups and cookie banners and shows hidden sections, before a screenshot. Never fails. */
export async function tidyForScreenshot(page) {
  await page.keyboard.press("Escape").catch(() => {});
  await page.evaluate(tidyInPage, { source: CLOSE_WORDS.source, flags: CLOSE_WORDS.flags }).catch(() => {});
  await page.waitForTimeout(400).catch(() => {});
  // A popup that closed with an animation, or a second one that followed.
  await page.evaluate(tidyInPage, { source: CLOSE_WORDS.source, flags: CLOSE_WORDS.flags }).catch(() => {});
  await page.waitForTimeout(200).catch(() => {});
}

export async function captureWebsite(input, { executablePath, timeoutMs = 30_000, resolve = defaultResolve, allowHost = () => false, browserArgs, withStyles = false, withMotion = false, maxShotHeight = MAX_CAPTURE_HEIGHT, html = null } = {}) {
  const url = normalizeWebsiteUrl(input);
  const isPublicHost = hostChecker(resolve);
  const allowed = async (target) => {
    let parsed;
    try {
      parsed = new URL(target);
    } catch {
      return false;
    }
    if (parsed.protocol === "data:" || parsed.protocol === "blob:" || parsed.href === "about:blank") return true;
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (allowHost(parsed.host)) return true;
    if (parsed.port && parsed.port !== "80" && parsed.port !== "443") return false;
    return isPublicHost(parsed.hostname);
  };
  if (!(await allowed(url))) throw new CaptureError("That website can't be reached, or isn't a public website.");

  const browser = await launchBrowser(executablePath, browserArgs);
  try {
    // Desktop and phone at the same time: a heavy site takes long enough once.
    const captured = await Promise.all(Object.entries(VIEWPORTS).map(async ([viewport, size]) => {
      const context = await browser.newContext({
        viewport: size,
        deviceScaleFactor: 1,
        isMobile: viewport === "mobile",
        hasTouch: viewport === "mobile",
        serviceWorkers: "block",
        acceptDownloads: false,
        userAgent: viewport === "mobile"
          ? "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1 Visual2Code"
          : "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 Visual2Code",
      });
      try {
        // Every request (the page, a redirect, an image, a script's fetch) is checked.
        await context.route("**/*", async (route) => ((await allowed(route.request().url())) ? route.continue() : route.abort("blockedbyclient")));
        // A design shared as code (Aura): its page is shown at its own address,
        // so its pictures and fonts load as they do on the site.
        if (html) await context.route(url, (route) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
        // WebGL keeps its last drawn picture, so a 3D background can be frozen as it looked.
        await context.addInitScript(() => {
          const original = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function getContext(type, options) {
            if (/webgl/i.test(String(type))) return original.call(this, type, { ...(options ?? {}), preserveDrawingBuffer: true });
            return original.call(this, type, options);
          };
        }).catch(() => {});
        const page = await context.newPage();
        page.setDefaultTimeout(timeoutMs);
        let response;
        try {
          response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        } catch (error) {
          if (/ERR_BLOCKED_BY_CLIENT/.test(error?.message ?? "")) throw new CaptureError("That website can't be reached, or isn't a public website.");
          if (/Timeout/i.test(error?.message ?? "")) throw new CaptureError("The website took too long to load. Try again, or upload screenshots instead.");
          throw new CaptureError("The website couldn't be opened. Check the address, or upload screenshots instead.");
        }
        if (!response) throw new CaptureError("The website couldn't be opened. Check the address.");
        if (response.status() >= 400) throw new CaptureError(`The website answered with an error (${response.status()}). Check the address.`);
        // Let images and late content arrive (but not forever), and scroll
        // down once so lazy images load.
        await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => {});
        await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
        // A "Now loading" / "47%" intro screen: wait (up to 10s) for the real site.
        for (let waited = 0; waited < 10_000; waited += 1000) {
          const loading = await page.evaluate(() => {
            const text = (document.body?.innerText ?? "").trim();
            return text.length < 2000 && /\b(now\s+)?loading\b|^\s*\d{1,3}\s*%\s*$/im.test(text.slice(0, 300));
          }).catch(() => false);
          if (!loading) break;
          await page.waitForTimeout(1000);
        }
        // The site's animations (motionReader.js): how things look before
        // they're scrolled to, then at every step of the scroll below.
        const readMotion = withMotion && viewport === "desktop";
        if (readMotion) {
          await page.evaluate(markMotion).catch(() => {});
          await page.evaluate(`window.__v2cSample = ${sampleMotion.toString()}`).catch(() => {});
        }
        // Slowly, like a person: sections that fade or slide in on scroll
        // only appear once they've been scrolled to.
        await page.evaluate(async (max) => {
          const step = Math.round(window.innerHeight * 0.6);
          for (let y = 0; y < Math.min(document.documentElement.scrollHeight, max); y += step) {
            window.scrollTo(0, y);
            await new Promise((r) => setTimeout(r, 220));
            try { window.__v2cSample?.(); } catch { /* the reading is optional */ }
          }
          window.scrollTo(0, Math.min(document.documentElement.scrollHeight, max));
          await new Promise((r) => setTimeout(r, 400));
          window.scrollTo(0, 0);
        }, MAX_CAPTURE_HEIGHT).catch(() => {});
        await page.waitForLoadState("networkidle", { timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(500);
        // Read before tidying: tidying shows hidden sections, which would hide the reveals.
        const motion = readMotion ? summarizeMotion(await page.evaluate(finishMotion).catch(() => null)) : null;
        // Popups, cookie banners and still-hidden sections would hide the design.
        await tidyForScreenshot(page);

        const fullHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)).catch(() => size.height);
        // Taller pictures cost more for the AI (and some refuse them): callers that only need the look ask for less.
        const limit = Math.min(maxShotHeight, MAX_CAPTURE_HEIGHT);
        const height = Math.max(size.height, Math.min(fullHeight, limit));
        const take = (timeout) => page.screenshot({ type: "jpeg", quality: 75, fullPage: true, clip: { x: 0, y: 0, width: size.width, height }, animations: "disabled", timeout });
        let jpeg;
        try {
          jpeg = await take(Math.min(timeoutMs, 20_000));
        } catch (error) {
          if (!/Timeout/i.test(error?.message ?? "")) throw error;
          // A 3D/WebGL background that never stops drawing can stall the
          // screenshot: freeze it (canvases become still pictures) and retry.
          await page.evaluate(freezeCanvases).catch(() => {});
          await page.waitForTimeout(300);
          jpeg = await take(20_000);
        }
        let shot = { viewport, width: size.width, height, cut: fullHeight > limit, jpeg };
        // A site that is only one screen tall moves its content with the
        // mouse wheel (3D / scroll-animated "experience" sites): go through it
        // screen by screen like a person, and join the screens into one picture.
        if (viewport === "desktop" && fullHeight <= size.height * 1.15) {
          const joined = await screenByScreen(page, context, size, limit).catch(() => null);
          if (joined) shot = { viewport, width: size.width, height: joined.height, cut: joined.cut, jpeg: joined.jpeg };
        }
        if (viewport !== "desktop") return { shot };
        // How much of the picture is empty (a page whose content never appeared).
        shot.blank = await blankShare(context, shot.jpeg).catch(() => null);
        const read = await page.evaluate(() => ({ title: document.title || "", text: document.body?.innerText ?? "" })).catch(() => ({ title: "", text: "" }));
        const text = read.text.replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
        const styles = withStyles ? await page.evaluate(readPageStyles).catch(() => null) : undefined;
        return {
          shot,
          info: {
            finalUrl: page.url(),
            title: read.title.trim().slice(0, 200),
            text: text.slice(0, MAX_PAGE_TEXT),
            textTruncated: text.length > MAX_PAGE_TEXT,
            ...(styles ? { styles } : {}),
            ...(motion ? { motion } : {}),
          },
        };
      } finally {
        await context.close().catch(() => {});
      }
    }));
    const info = captured.find((c) => c.info)?.info;
    const shots = captured.map((c) => c.shot);
    return { url, ...info, shots };
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * Runs in the page: the design facts a screenshot can't give exactly
 * (fonts, sizes, colours, corners, shadows, widths), most used first.
 */
/* c8 ignore start */
function readPageStyles() {
  const top = (map, n) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([value, count]) => ({ value, count }));
  const add = (map, key, weight = 1) => key && map.set(key, (map.get(key) ?? 0) + weight);
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const pick = (selector, max = 400) => [...document.querySelectorAll(selector)].filter(visible).slice(0, max);
  const font = (cs) => cs.fontFamily.split(",")[0].replace(/["']/g, "").trim();
  const describe = (el) => { const cs = getComputedStyle(el); return { font: font(cs), size: cs.fontSize, weight: cs.fontWeight, lineHeight: cs.lineHeight, letterSpacing: cs.letterSpacing, transform: cs.textTransform, color: cs.color }; };
  const headings = {};
  for (const tag of ["h1", "h2", "h3"]) { const el = pick(tag, 1)[0]; if (el) headings[tag] = describe(el); }
  const body = pick("p", 1)[0];
  const textColors = new Map(); const backgrounds = new Map(); const fonts = new Map();
  for (const el of pick("body, body *", 1500)) {
    const cs = getComputedStyle(el);
    const area = Math.min(el.getBoundingClientRect().width * el.getBoundingClientRect().height, 2_000_000);
    if (cs.backgroundColor && !/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor)) add(backgrounds, cs.backgroundColor, area / 1000);
    if (el.childNodes.length && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) { add(textColors, cs.color); add(fonts, font(cs)); }
  }
  const buttons = pick("button, a[class*='btn'], a[class*='button'], [role='button'], input[type='submit']", 12).map((el) => {
    const cs = getComputedStyle(el);
    return { text: (el.innerText || el.value || "").trim().slice(0, 30), background: cs.backgroundColor, color: cs.color, radius: cs.borderRadius, padding: cs.padding, border: cs.border, shadow: cs.boxShadow === "none" ? null : cs.boxShadow, weight: cs.fontWeight, transform: cs.textTransform };
  });
  const radii = new Map(); const shadows = new Map();
  for (const el of pick("div, section, article, img, a, button, input", 1200)) {
    const cs = getComputedStyle(el);
    if (cs.borderRadius && cs.borderRadius !== "0px") add(radii, cs.borderRadius);
    if (cs.boxShadow && cs.boxShadow !== "none") add(shadows, cs.boxShadow);
  }
  const widest = pick("main, section, header, footer, div", 600).map((el) => el.getBoundingClientRect().width).filter((w) => w < window.innerWidth - 40).sort((a, b) => b - a)[0];
  const sections = pick("section, main > div", 30).map((el) => getComputedStyle(el).paddingTop).filter((v) => v !== "0px");
  return {
    headings,
    body: body ? describe(body) : null,
    fonts: top(fonts, 5),
    textColors: top(textColors, 8),
    backgrounds: top(backgrounds, 8),
    buttons: buttons.slice(0, 6),
    radii: top(radii, 5),
    shadows: top(shadows, 3),
    contentWidth: widest ? Math.round(widest) : null,
    sectionPadding: [...new Set(sections)].slice(0, 5),
  };
}
/* c8 ignore stop */

/** The note that gives the AI a captured page's words, to use as they are. */
export function websiteTextNote(pages) {
  const withText = pages.filter((page) => page.text);
  if (withText.length === 0) return null;
  return withText.map((page) => `Text from the website ${page.url}${page.title ? ` ("${page.title}")` : ""}, whose screenshots are among the reference images. Use this text word for word for the page's content where it fits${page.textTruncated ? " (it was cut short)" : ""}:\n\n${page.text}`).join("\n\n");
}
