import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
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
export async function captureWebsite(input, { executablePath, timeoutMs = 30_000, resolve = defaultResolve, allowHost = () => false, browserArgs } = {}) {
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
        await page.evaluate(async (max) => {
          const step = window.innerHeight;
          for (let y = 0; y < Math.min(document.documentElement.scrollHeight, max); y += step) {
            window.scrollTo(0, y);
            await new Promise((r) => setTimeout(r, 100));
          }
          window.scrollTo(0, 0);
        }, MAX_CAPTURE_HEIGHT).catch(() => {});
        await page.waitForLoadState("networkidle", { timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(300);

        const fullHeight = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0)).catch(() => size.height);
        const height = Math.max(size.height, Math.min(fullHeight, MAX_CAPTURE_HEIGHT));
        const jpeg = await page.screenshot({ type: "jpeg", quality: 75, fullPage: true, clip: { x: 0, y: 0, width: size.width, height }, animations: "disabled" });
        const shot = { viewport, width: size.width, height, cut: fullHeight > MAX_CAPTURE_HEIGHT, jpeg };
        if (viewport !== "desktop") return { shot };
        const read = await page.evaluate(() => ({ title: document.title || "", text: document.body?.innerText ?? "" })).catch(() => ({ title: "", text: "" }));
        const text = read.text.replace(/[ \t]+/g, " ").replace(/\n\s*\n\s*\n+/g, "\n\n").trim();
        return {
          shot,
          info: { finalUrl: page.url(), title: read.title.trim().slice(0, 200), text: text.slice(0, MAX_PAGE_TEXT), textTruncated: text.length > MAX_PAGE_TEXT },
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

/** The note that gives the AI a captured page's words, to use as they are. */
export function websiteTextNote(pages) {
  const withText = pages.filter((page) => page.text);
  if (withText.length === 0) return null;
  return withText.map((page) => `Text from the website ${page.url}${page.title ? ` ("${page.title}")` : ""}, whose screenshots are among the reference images. Use this text word for word for the page's content where it fits${page.textTruncated ? " (it was cut short)" : ""}:\n\n${page.text}`).join("\n\n");
}
