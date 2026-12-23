import path from "node:path";
import { build } from "esbuild";
import { escapeHtml, seoHeadTags, seoSiteFiles } from "../seo/seoFiles.js";
import { STORAGE_SHIM } from "../generation/renderPreview.js";
import { MOTION_JS, MOTION_PATH } from "../generation/motionKit.js";

/**
 * The HTML stack: plain HTML pages, Tailwind CSS and a little vanilla
 * JavaScript, built with Vite. The simplest stack, for brochure sites and
 * landing pages: no framework, the content is right there in the HTML (good
 * for search engines without pre-rendering).
 *
 * Layout of a project:
 *   index.html          the page (more *.html pages at the top level later)
 *   src/style.css       Tailwind and the site's own CSS
 *   src/*.js            optional ES modules for menus, tabs, forms…
 *   package.json, vite.config.js, .gitignore   fixed scaffold
 */

const TAILWIND_BROWSER = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5";
const FONT_IMPORT = /@import\s+url\(\s*["']?(https:\/\/[^"')\s]+)["']?\s*\)\s*;?/g;
const PAGE = /^[a-z0-9][a-z0-9-]*\.html$/i;
const SOURCE_EXTENSIONS = new Set([".js", ".css"]);
const MAX_ERRORS = 20;
const NAMESPACE = "v2c-html";

export const HTML_SCAFFOLD = Object.freeze({
  "package.json": `${JSON.stringify(
    {
      name: "visual2code-site",
      private: true,
      version: "0.1.0",
      type: "module",
      scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
      devDependencies: {
        "@tailwindcss/vite": "^4.3.5",
        tailwindcss: "^4.3.5",
        vite: "^8.4.0",
      },
    },
    null,
    2,
  )}\n`,

  // Every top-level .html file is a page of the site.
  "vite.config.js": `import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

const root = fileURLToPath(new URL(".", import.meta.url));
const pages = Object.fromEntries(
  readdirSync(root)
    .filter((file) => file.endsWith(".html"))
    .map((file) => [file.replace(/\\.html$/, ""), resolve(root, file)]),
);

export default defineConfig({
  plugins: [tailwindcss()],
  build: { rollupOptions: { input: pages } },
});
`,

  "src/style.css": `@import "tailwindcss";
`,

  // Animations from data attributes (src/generation/motionKit.js), on every page.
  [MOTION_PATH]: MOTION_JS,

  ".gitignore": `node_modules
dist
`,
});

const PROTECTED = new Set(["package.json", "vite.config.js", ".gitignore", MOTION_PATH]);
const MOTION_SCRIPT = /<script\b[^>]*src=["']\/?src\/motion\.js["'][^>]*>/i;
const STYLESHEET_LINK = /<link\b[^>]*href=["']\/?src\/style\.css["'][^>]*>/i;

export const isPage = (filePath) => PAGE.test(filePath);
export const pagesOf = (files) => Object.keys(files).filter(isPage).sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)));

export const HTML_FILE_RULES = Object.freeze({
  id: "html",
  protectedPaths: PROTECTED,
  pathProblem(filePath) {
    if (PAGE.test(filePath)) return null;
    if (!filePath.startsWith("src/")) return "path is not allowed";
    if (!SOURCE_EXTENSIONS.has(path.posix.extname(filePath))) return "type is not allowed";
    return null;
  },
  required: Object.freeze(["index.html", "src/style.css"]),
  appFile: "index.html",
  isSource: (filePath) => PAGE.test(filePath) || (filePath.startsWith("src/") && !PROTECTED.has(filePath)),
  fixup(files) {
    // The main page under another name ("home.html", "pages/index.html"): it becomes index.html.
    if (typeof files["index.html"] !== "string") {
      const pages = Object.keys(files).filter(isPage);
      const main = pages.find((page) => /(^|\/)(index|home|main|landing)\.html?$/i.test(page)) ?? (pages.length === 1 ? pages[0] : null);
      if (main) {
        files["index.html"] = files[main];
        delete files[main];
      }
    }
    // A missing stylesheet: the empty one every project starts with.
    if (typeof files["index.html"] === "string" && typeof files["src/style.css"] !== "string") files["src/style.css"] = '@import "tailwindcss";\n';
    if (files["src/style.css"] && !/@import\s+["']tailwindcss["']/.test(files["src/style.css"])) {
      files["src/style.css"] = `@import "tailwindcss";\n\n${files["src/style.css"]}`;
    }
    // Every page needs the stylesheet, or Tailwind's classes do nothing.
    for (const page of Object.keys(files).filter(isPage)) {
      if (!STYLESHEET_LINK.test(files[page]) && /<\/head>/i.test(files[page])) {
        files[page] = files[page].replace(/<\/head>/i, `  <link rel="stylesheet" href="/src/style.css" />\n  </head>`);
      }
      // ...and the animation file, or its data-reveal elements stay as they are.
      if (!MOTION_SCRIPT.test(files[page]) && /<\/body>/i.test(files[page])) {
        files[page] = files[page].replace(/<\/body>(?![\s\S]*<\/body>)/i, `  <script type="module" src="/src/motion.js"></script>\n  </body>`);
      }
    }
    return files;
  },
});

export const HTML_PROMPT_PARTS = Object.freeze({
  name: "HTML, CSS and JavaScript",
  stack: `- Plain HTML pages with Tailwind CSS v4 utility classes for all styling, built with Vite. src/style.css already contains @import "tailwindcss".
- Vanilla JavaScript (ES modules) only where the page needs behaviour: a mobile menu, tabs, an accordion, form feedback. No frameworks, no npm packages: you cannot add any.
- Icons: write them as small inline <svg> elements (for example from the Lucide icon set), sized with Tailwind classes (class="size-5"), with aria-hidden="true" when decorative.`,
  stylesheet: "src/style.css",
  structure: `- index.html is the page. Its content is written in the HTML itself: do not build the page with JavaScript.
- In <head>, link the stylesheet with <link rel="stylesheet" href="/src/style.css" />. If the page needs JavaScript, load it before </body> with <script type="module" src="/src/main.js"></script> and put the code in src/main.js (split into a few modules in src/ if it grows). Use class, not className.`,
  appFile: "index.html",
  output: `- index.html is required: a complete document with <!doctype html>, <html lang="…">, a <head> (charset, viewport, <title>, meta description) and a <body>.
- Allowed paths: index.html at the top level; scripts and styles under src/ (.js, .css).
- Do not write package.json or vite.config.js.`,
  keep: ["index.html", "src/style.css"],
  repairHint: "Use only plain JavaScript in src/ (ES modules, no packages) and make sure every file a page links to exists.",
});

/** "src/main.js" for "/src/main.js", "./src/main.js" or "src/main.js" from a page. */
function localTarget(fromPage, reference) {
  if (/^(?:[a-z]+:|\/\/|#)/i.test(reference)) return null; // https:, mailto:, data:, //cdn, #anchor
  const clean = reference.split(/[?#]/)[0];
  if (!clean) return null;
  const resolved = clean.startsWith("/")
    ? path.posix.normalize(clean.slice(1))
    : path.posix.normalize(path.posix.join(path.posix.dirname(fromPage), clean));
  return resolved.startsWith("..") ? null : resolved;
}

const SCRIPT_TAG = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi;
const LINK_ATTR = /<(?:a|link)\b[^>]*\bhref=["']([^"']+)["']/gi;

/** The local files a page links to (stylesheets, scripts and other pages). */
function references(files, page) {
  const html = files[page];
  const refs = [];
  for (const [, ref] of html.matchAll(SCRIPT_TAG)) refs.push(ref);
  for (const [, ref] of html.matchAll(LINK_ATTR)) refs.push(ref);
  return refs
    .map((ref) => ({ ref, target: localTarget(page, ref) }))
    // Only what the project itself must contain: pages, scripts, styles.
    .filter(({ target }) => target && /\.(html|js|css)$/.test(target));
}

function lineOf(text, index) {
  return text.slice(0, index).split("\n").length;
}

/** Bundles one script of the project in memory (no network, no packages). */
function bundleScript(files, entry, { minify = false, format = "esm" } = {}) {
  return build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format,
    minify,
    logLevel: "silent",
    plugins: [{
      name: "visual2code-html-files",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /.*/ }, (args) => {
          if (args.kind === "entry-point") return { path: entry, namespace: NAMESPACE };
          if (!args.path.startsWith(".") && !args.path.startsWith("/")) {
            return { errors: [{ text: `The package "${args.path}" isn't available: this site uses plain JavaScript without packages.` }] };
          }
          const base = args.path.startsWith("/")
            ? path.posix.normalize(args.path.slice(1))
            : path.posix.normalize(path.posix.join(path.posix.dirname(args.importer), args.path));
          const found = [base, `${base}.js`, `${base}/index.js`].find((candidate) => Object.hasOwn(files, candidate));
          if (found?.endsWith(".css")) return { path: found, namespace: NAMESPACE, pluginData: { css: true } };
          return found ? { path: found, namespace: NAMESPACE } : { errors: [{ text: `Cannot find "${args.path}" imported by ${args.importer}` }] };
        });
        pluginBuild.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => ({
          contents: args.path.endsWith(".css") ? "" : files[args.path],
          loader: "js",
          resolveDir: "/",
        }));
      },
    }],
  });
}

/**
 * Checks an HTML project before it's saved: every page is a document, every
 * local file a page links to exists, and every script compiles. Same result
 * shape as checkProject.js.
 */
export async function checkHtmlProject(files) {
  const problems = [];
  const pages = pagesOf(files);
  if (!pages.includes("index.html")) {
    problems.push({ file: "index.html", line: null, column: null, message: "index.html is missing" });
  }
  for (const page of pages) {
    const html = files[page];
    if (!/<body[\s>]/i.test(html)) problems.push({ file: page, line: null, column: null, message: "The page has no <body>" });
    for (const { ref, target } of references(files, page)) {
      if (!Object.hasOwn(files, target)) {
        problems.push({ file: page, line: lineOf(html, html.indexOf(ref)), column: null, message: `Links to ${ref}, which doesn't exist` });
      }
    }
  }
  for (const script of Object.keys(files).filter((filePath) => filePath.startsWith("src/") && filePath.endsWith(".js"))) {
    try {
      await bundleScript(files, script);
    } catch (error) {
      for (const e of error.errors ?? [{ text: error.message }]) {
        problems.push({
          file: e.location?.file?.replace(/^v2c-html:/, "") ?? script,
          line: e.location?.line ?? null,
          column: e.location?.column ?? null,
          message: e.text,
        });
      }
    }
  }
  // The same broken import is reported once per script that reaches it.
  const unique = [...new Map(problems.map((p) => [`${p.file}:${p.line}:${p.message}`, p])).values()];
  return unique.length === 0 ? { ok: true } : { ok: false, errors: unique.slice(0, MAX_ERRORS) };
}

/**
 * One page as a self-contained document for the server's headless browser:
 * the project's CSS through Tailwind's browser build, its scripts bundled
 * and inlined. (The workspace builds the same in the browser, lib/preview.ts.)
 */
export async function buildHtmlPreviewPage(files, { page = "index.html" } = {}) {
  let html = files[page] ?? "<!doctype html><html><body></body></html>";
  const fontLinks = new Set();
  let css = "";
  for (const [filePath, content] of Object.entries(files)) {
    if (!filePath.startsWith("src/") || !filePath.endsWith(".css")) continue;
    for (const match of content.matchAll(FONT_IMPORT)) fontLinks.add(match[1]);
    css += `${content.replace(/@import\s+["']tailwindcss["'];?/g, "").replace(FONT_IMPORT, "")}\n`;
  }

  // Local scripts are bundled and inlined; local stylesheets come from `css`.
  const scripts = [];
  for (const match of html.matchAll(SCRIPT_TAG)) {
    const target = localTarget(page, match[1]);
    if (!target || !Object.hasOwn(files, target)) continue;
    try {
      const result = await bundleScript(files, target, { minify: true, format: "iife" });
      scripts.push({ tag: match[0], code: result.outputFiles[0].text });
    } catch {
      scripts.push({ tag: match[0], code: "" });
    }
  }
  for (const { tag, code } of scripts) {
    html = html.replace(tag, () => `<script>${code.replace(/<\/script/gi, "<\\/script")}</script>`);
  }
  html = html.replace(/<link\b[^>]*href=["'](?:\.?\/)?src\/[^"']+\.css["'][^>]*>/gi, "");

  const head = [
    STORAGE_SHIM,
    ...[...fontLinks].map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`),
    `<script src="${TAILWIND_BROWSER}"></script>`,
    `<style type="text/tailwindcss">${css.replace(/<\/style/gi, "<\\/style")}</style>`,
  ].join("\n");
  return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, () => `${head}\n</head>`) : `${head}\n${html}`;
}

// Tags the SEO settings own: replaced in every exported page.
const OWNED_HEAD_TAGS = [
  /<title\b[^>]*>[\s\S]*?<\/title>\s*/gi,
  /<meta\b[^>]*\b(?:name|property)=["'](?:description|robots|theme-color|og:[^"']*|twitter:[^"']*)["'][^>]*>\s*/gi,
  /<link\b[^>]*\brel=["'](?:canonical|icon)["'][^>]*>\s*/gi,
  /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>\s*/gi,
];

/**
 * The SEO files of an exported HTML site: each page gets the search and
 * sharing tags from the project's SEO settings (its own <title> is kept as
 * the page title on pages other than the home page), plus robots.txt, a
 * sitemap of all pages and the favicon.
 */
export function htmlSeoFiles(files, settings, { socialImagePath = "" } = {}) {
  const pages = pagesOf(files);
  const out = {};
  for (const page of pages) {
    let html = files[page];
    const ownTitle = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim();
    for (const tag of OWNED_HEAD_TAGS) html = html.replace(tag, "");
    const pagePath = page === "index.html" ? "/" : `/${page}`;
    const tags = seoHeadTags(settings, { socialImagePath, pagePath, ...(page !== "index.html" && ownTitle ? { title: ownTitle } : {}) });
    html = html.replace(/<\/head>/i, () => `    ${tags.join("\n    ")}\n  </head>`);
    html = /<html\b[^>]*\blang=/i.test(html)
      ? html.replace(/(<html\b[^>]*\blang=)["'][^"']*["']/i, `$1"${escapeHtml(settings.language)}"`)
      : html.replace(/<html\b/i, `<html lang="${escapeHtml(settings.language)}"`);
    out[page] = html;
  }
  return { ...out, ...seoSiteFiles(settings, pages.map((page) => (page === "index.html" ? "/" : `/${page}`))) };
}
