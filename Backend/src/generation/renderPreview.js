import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { addFontsToPage, assetUrl } from "../assets/siteAssets.js";

/**
 * Renders a generated project in a headless browser and screenshots it, so
 * the AI can compare its result with the reference (pipeline.js, visual
 * check). React and lucide-react are bundled from this server's copies;
 * Tailwind's browser build and Google Fonts load from their CDNs, as in the
 * workspace preview.
 */

const TAILWIND_BROWSER = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5";
const SERVER_ROOT = path.dirname(fileURLToPath(new URL("../../package.json", import.meta.url)));
const FONT_IMPORT = /@import\s+url\(\s*["']?(https:\/\/[^"')\s]+)["']?\s*\)\s*;?/g;
const MAX_PAGE_HEIGHT = 2800;
const NAMESPACE = "v2c";

/**
 * A Chromium to use: CHROMIUM_PATH, else one installed by Playwright
 * (`npx playwright install chromium-headless-shell`), else null.
 */
export function findBrowser(configuredPath = process.env.CHROMIUM_PATH) {
  if (configuredPath) return existsSync(configuredPath) ? configuredPath : null;
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return null;
  const candidates = [
    ["chromium_headless_shell-", "chrome-headless-shell-linux64/chrome-headless-shell"],
    ["chromium-", "chrome-linux64/chrome"],
  ];
  for (const [prefix, binary] of candidates) {
    const dirs = readdirSync(cache).filter((dir) => dir.startsWith(prefix)).sort().reverse();
    for (const dir of dirs) {
      const executable = path.join(cache, dir, binary);
      if (existsSync(executable)) return executable;
    }
  }
  return null;
}

function escapeAttribute(value) {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

const PREVIEW_ENTRY = "v2c-entry.jsx";

/**
 * Pages rendered from setContent have no storage: the browser refuses
 * localStorage and sessionStorage. Pages that use them (a remembered theme,
 * say) would crash, so they get in-memory stand-ins. Goes first in <head>;
 * the workspace preview has the same (lib/preview.ts).
 */
export const STORAGE_SHIM = `<script>(() => { try { window.localStorage.length; return; } catch {} const memory = () => { const items = new Map(); return { getItem: (k) => (items.has(String(k)) ? items.get(String(k)) : null), setItem: (k, v) => { items.set(String(k), String(v)); }, removeItem: (k) => { items.delete(String(k)); }, clear: () => items.clear(), key: (i) => [...items.keys()][i] ?? null, get length() { return items.size; } }; }; for (const name of ["localStorage", "sessionStorage"]) { try { Object.defineProperty(window, name, { value: memory(), configurable: true }); } catch {} } })();</script>`;

/**
 * A self-contained HTML page that runs the project at `route`. Instead of
 * src/main.jsx (whose BrowserRouter would read the preview's own address),
 * the app runs inside a MemoryRouter that starts on `route`.
 */
export async function buildPreviewPage(files, { route = "/" } = {}) {
  const entrySource = `import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import App from "./src/App.jsx";

createRoot(document.getElementById("root")).render(
  <MemoryRouter initialEntries={${JSON.stringify([route])}}><App /></MemoryRouter>,
);
`;
  const resolveLocal = (importer, specifier) => {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
    return [base, `${base}.jsx`, `${base}.js`, `${base}/index.jsx`, `${base}/index.js`].find((p) => Object.hasOwn(files, p)) ?? null;
  };
  const result = await build({
    entryPoints: [PREVIEW_ENTRY],
    bundle: true,
    write: false,
    format: "iife",
    jsx: "automatic",
    minify: true,
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{
      name: "visual2code-files",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /.*/ }, async (args) => {
          if (args.pluginData?.ownLookup || args.namespace === "file") return undefined;
          if (args.kind === "entry-point") return { path: PREVIEW_ENTRY, namespace: NAMESPACE };
          if (args.path.startsWith(".")) {
            const resolved = resolveLocal(args.importer, args.path);
            return resolved ? { path: resolved, namespace: NAMESPACE } : { errors: [{ text: `Cannot find ${args.path}` }] };
          }
          // react, react-dom, lucide-react: this server's installed copies.
          const found = await pluginBuild.resolve(args.path, { kind: args.kind, resolveDir: SERVER_ROOT, pluginData: { ownLookup: true } });
          return found.errors.length ? { errors: found.errors } : { path: found.path };
        });
        pluginBuild.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => ({
          contents: args.path === PREVIEW_ENTRY ? entrySource : files[args.path],
          loader: args.path.endsWith(".css") ? "empty" : "jsx",
          resolveDir: "/",
        }));
      },
    }],
  });

  const fontLinks = new Set();
  let css = "";
  for (const [filePath, content] of Object.entries(files)) {
    if (!filePath.startsWith("src/") || !filePath.endsWith(".css")) continue;
    for (const match of content.matchAll(FONT_IMPORT)) fontLinks.add(match[1]);
    css += `${content.replace(/@import\s+["']tailwindcss["'];?/g, "").replace(FONT_IMPORT, "")}\n`;
  }

  const script = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
${STORAGE_SHIM}
${[...fontLinks].map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}" />`).join("\n")}
<script src="${TAILWIND_BROWSER}"></script>
<style type="text/tailwindcss">${css.replace(/<\/style/gi, "<\\/style")}</style>
</head><body><div id="root"></div><script>${script}</script></body></html>`;
}

// The only hosts a generated page may reach while rendered on the server:
// Tailwind's browser build, Google Fonts and the image placeholder service.
// Everything else (this API, localhost, private networks, cloud metadata
// addresses, any other site) is blocked, so AI-written code can't use the
// server to make requests.
// Plus the stock photo services that "Real photos" (src/photos/) puts in sites.
const ALLOWED_HOSTS = new Set(["cdn.jsdelivr.net", "fonts.googleapis.com", "fonts.gstatic.com", "placehold.co", "images.pexels.com", "images.unsplash.com", "live.staticflickr.com", "upload.wikimedia.org"]);

export function isAllowedRequest(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "data:" || parsed.protocol === "blob:" || parsed.href === "about:blank") return true;
    return parsed.protocol === "https:" && ALLOWED_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

/**
 * Launches Chromium with its sandbox on. If that fails (e.g. some
 * containers), rendering is refused unless RENDERER_ALLOW_NO_SANDBOX=true
 * says the environment is isolated some other way.
 */
export async function launchBrowser(executablePath, args) {
  const { chromium } = await import("playwright-core");
  try {
    return await chromium.launch({ executablePath, headless: true, chromiumSandbox: true, ...(args ? { args } : {}) });
  } catch (error) {
    if (process.env.RENDERER_ALLOW_NO_SANDBOX !== "true") {
      throw new Error(`Chromium couldn't start with its sandbox (${String(error.message).split("\n")[0]}); set RENDERER_ALLOW_NO_SANDBOX=true only in an isolated container`);
    }
    return chromium.launch({ executablePath, headless: true, chromiumSandbox: false, ...(args ? { args } : {}) });
  }
}

// With site files, the page is served from this made-up address (it never
// reaches the network: every request to it is answered here), so the
// code's /assets/<name> addresses load the project's files.
export const PREVIEW_ORIGIN = "https://preview.visual2code.invalid";

/**
 * Opens the project in a locked-down page and runs `fn(page, { width })` for
 * each width. Collects uncaught page errors. `assets`: the project's site
 * files ({ fileName, mimeType, kind, label, details, buffer }), served at
 * /assets/<fileName>, with its fonts loaded.
 */
export async function withRenderedProject(files, { executablePath, widths, timeoutMs = 25_000, html, assets = [] }, fn) {
  const servable = assets.filter((asset) => asset.fileName && Buffer.isBuffer(asset.buffer));
  const assetsByPath = new Map(servable.map((asset) => [assetUrl(asset.fileName), asset]));
  const page_html = addFontsToPage(html ?? (await buildPreviewPage(files)), servable, { inline: true });
  const browser = await launchBrowser(executablePath);
  const runtimeErrors = new Set();
  const blocked = new Set();
  try {
    const results = [];
    for (const { label, width, height = 900 } of widths) {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: "block" });
      await context.route("**/*", (route) => {
        const url = route.request().url();
        if (assetsByPath.size > 0 && url.startsWith(`${PREVIEW_ORIGIN}/`)) {
          const pathname = decodeURIComponent(new URL(url).pathname);
          if (pathname === "/") return route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: page_html });
          const asset = assetsByPath.get(pathname);
          return asset
            ? route.fulfill({ status: 200, contentType: asset.mimeType, body: asset.buffer })
            : route.fulfill({ status: 404, contentType: "text/plain", body: "Not found" });
        }
        if (isAllowedRequest(url)) return route.continue();
        blocked.add(new URL(url).host || url.slice(0, 60));
        return route.abort("blockedbyclient");
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => runtimeErrors.add(String(error?.message ?? error).slice(0, 300)));
      if (assetsByPath.size > 0) await page.goto(`${PREVIEW_ORIGIN}/`, { waitUntil: "networkidle", timeout: timeoutMs });
      else await page.setContent(page_html, { waitUntil: "networkidle", timeout: timeoutMs });
      await page.evaluate(() => document.fonts?.ready);
      await page.waitForTimeout(250);
      results.push(await fn(page, { label, width }));
      await context.close();
    }
    return { results, runtimeErrors: [...runtimeErrors], blockedHosts: [...blocked] };
  } finally {
    await browser.close();
  }
}

/**
 * Screenshots a project at the given widths. Returns
 * { shots: [{ label, width, mimeType, base64 }], runtimeErrors: [string] }.
 */
export async function renderProject(files, {
  executablePath,
  widths = [{ label: "desktop", width: 1280 }],
  timeoutMs = 25_000,
  // The page to render, for stacks other than React (stack.previewPage).
  html,
  // The project's site files (withRenderedProject).
  assets,
} = {}) {
  const { results, runtimeErrors } = await withRenderedProject(files, { executablePath, widths, timeoutMs, html, assets }, async (page, { label, width }) => {
    const height = Math.min(await page.evaluate(() => document.documentElement.scrollHeight), MAX_PAGE_HEIGHT);
    const buffer = await page.screenshot({ type: "jpeg", quality: 70, clip: { x: 0, y: 0, width, height: Math.max(height, 200) } });
    return { label, width, mimeType: "image/jpeg", base64: buffer.toString("base64") };
  });
  return { shots: results, runtimeErrors };
}
