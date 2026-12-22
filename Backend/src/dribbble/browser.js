import { findBrowser, launchBrowser } from "../generation/renderPreview.js";
import { serviceUnavailable } from "../lib/httpError.js";

/**
 * Shared Playwright helpers for the Dribbble steps (search + capture). A real
 * browser is required: it fetches dribbble.com, which the server never
 * scrapes with a plain HTTP client.
 */

/** The Chromium to use, or a 503 explaining how to provide one. */
export function requireBrowser(configuredPath = process.env.CHROMIUM_PATH) {
  const executablePath = findBrowser(configuredPath);
  if (!executablePath) {
    throw serviceUnavailable("Dribbble references need Chromium. Install it with `npx playwright install chromium-headless-shell`, or set CHROMIUM_PATH.");
  }
  return executablePath;
}

/**
 * Opens a desktop-sized page on dribbble.com. Returns the browser, its
 * context and the page, so the caller can close them (context is the caller's
 * to close; browser always in a finally).
 */
export async function newDribbblePage(executablePath, args) {
  const browser = await launchBrowser(executablePath, args);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 1,
    // Dribbble renders its own UI for a real browser; a common desktop UA
    // avoids being served a minimal or bot page.
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  });
  const page = await context.newPage();
  return { browser, context, page };
}

export async function closeDribbblePage({ browser, context }) {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
}
