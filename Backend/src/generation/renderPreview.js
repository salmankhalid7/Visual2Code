import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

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

/** A self-contained HTML page that runs the project (src/main.jsx). */
export async function buildPreviewPage(files) {
  const resolveLocal = (importer, specifier) => {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
    return [base, `${base}.jsx`, `${base}.js`, `${base}/index.jsx`, `${base}/index.js`].find((p) => Object.hasOwn(files, p)) ?? null;
  };
  const result = await build({
    entryPoints: ["src/main.jsx"],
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
          if (args.kind === "entry-point") return { path: "src/main.jsx", namespace: NAMESPACE };
          if (args.path.startsWith(".")) {
            const resolved = resolveLocal(args.importer, args.path);
            return resolved ? { path: resolved, namespace: NAMESPACE } : { errors: [{ text: `Cannot find ${args.path}` }] };
          }
          // react, react-dom, lucide-react: this server's installed copies.
          const found = await pluginBuild.resolve(args.path, { kind: args.kind, resolveDir: SERVER_ROOT, pluginData: { ownLookup: true } });
          return found.errors.length ? { errors: found.errors } : { path: found.path };
        });
        pluginBuild.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => ({
          contents: files[args.path],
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
${[...fontLinks].map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}" />`).join("\n")}
<script src="${TAILWIND_BROWSER}"></script>
<style type="text/tailwindcss">${css.replace(/<\/style/gi, "<\\/style")}</style>
</head><body><div id="root"></div><script>${script}</script></body></html>`;
}

/**
 * Screenshots a project at the given widths. Returns
 * { shots: [{ label, width, mimeType, base64 }], runtimeErrors: [string] }.
 */
export async function renderProject(files, {
  executablePath,
  widths = [{ label: "desktop", width: 1280 }],
  timeoutMs = 25_000,
} = {}) {
  const html = await buildPreviewPage(files);
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
  try {
    const shots = [];
    const runtimeErrors = new Set();
    for (const { label, width } of widths) {
      const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 1 });
      page.on("pageerror", (error) => runtimeErrors.add(String(error?.message ?? error).slice(0, 300)));
      await page.setContent(html, { waitUntil: "networkidle", timeout: timeoutMs });
      await page.evaluate(() => document.fonts?.ready);
      await page.waitForTimeout(250);
      const height = Math.min(await page.evaluate(() => document.documentElement.scrollHeight), MAX_PAGE_HEIGHT);
      const buffer = await page.screenshot({ type: "jpeg", quality: 70, clip: { x: 0, y: 0, width, height: Math.max(height, 200) } });
      shots.push({ label, width, mimeType: "image/jpeg", base64: buffer.toString("base64") });
      await page.close();
    }
    return { shots, runtimeErrors: [...runtimeErrors] };
  } finally {
    await browser.close();
  }
}
