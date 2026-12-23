import { transform } from "sucrase";
import { withPreviewApi } from "./previewApi";

/**
 * Builds a self-contained HTML document that runs a generated React +
 * Tailwind project in the browser, without a dev server.
 *
 * Each src/ file is compiled from JSX/ES modules to CommonJS with Sucrase
 * and loaded by a tiny module loader inside the page. React comes from
 * esm.sh and Tailwind from its browser build, so the preview needs an
 * internet connection. The page runs in an iframe sandboxed without
 * allow-same-origin: generated code cannot touch the app or its session.
 */

const REACT_VERSION = "19.3.1";
const REACT_ROUTER_VERSION = "8.5.3";
// Icons available to generated code (same version as the scaffold's package.json).
const LUCIDE_VERSION = "1.84.0";
const TAILWIND_BROWSER = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5";
// Other packages a generated site may use (Backend src/generation/sitePackages.js),
// loaded from esm.sh only when the site imports them.
const SITE_PACKAGES: Record<string, string> = {
  motion: "15.0.3",
  clsx: "2.1.1",
  "tailwind-merge": "3.7.3",
  "class-variance-authority": "0.7.1",
  "@base-ui/react": "1.10.0",
  "@number-flow/react": "0.6.2",
  "d3-array": "3.2.5",
  "d3-scale": "4.0.3",
  "d3-shape": "3.2.1",
};

/** The package of a bare import ("motion/react" → "motion"). */
function packageOf(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** esm.sh addresses of the site packages the compiled modules import. */
export function packageImports(modules: Record<string, string>): Record<string, string> {
  const urls: Record<string, string> = {};
  for (const code of Object.values(modules)) {
    for (const match of code.matchAll(/require\(\s*["']([^"'.\/][^"']*)["']\s*\)/g)) {
      const specifier = match[1];
      const name = packageOf(specifier);
      // react-dom itself (createPortal, flushSync); react-dom/client is loaded below anyway.
      const version = name === "react-dom" && specifier !== "react-dom/client" ? REACT_VERSION : SITE_PACKAGES[name];
      if (!version) continue;
      // react-dom with the same query as react-dom/client below, so both share one copy.
      const deps = name === "react-dom" ? `react@${REACT_VERSION}` : `react@${REACT_VERSION},react-dom@${REACT_VERSION}`;
      urls[specifier] = `https://esm.sh/${name}@${version}${specifier.slice(name.length)}?deps=${deps}`;
    }
  }
  return urls;
}

export type PreviewBuild = { html: string; errors: string[] };

/**
 * The preview runs in a sandboxed iframe, where the browser refuses
 * localStorage and sessionStorage. Pages (and libraries such as Vue's
 * router) that use them would crash, so they get in-memory stand-ins.
 * Goes first in <head>.
 */
export const STORAGE_SHIM = `<script>
(() => {
  try { window.localStorage.length; return; } catch {}
  const memory = () => {
    const items = new Map();
    return {
      getItem: (key) => (items.has(String(key)) ? items.get(String(key)) : null),
      setItem: (key, value) => { items.set(String(key), String(value)); },
      removeItem: (key) => { items.delete(String(key)); },
      clear: () => items.clear(),
      key: (index) => [...items.keys()][index] ?? null,
      get length() { return items.size; },
    };
  };
  for (const name of ["localStorage", "sessionStorage"]) {
    try { Object.defineProperty(window, name, { value: memory(), configurable: true }); } catch {}
  }
})();
</script>`;

/**
 * Keeps clicks inside the preview. The preview is an in-memory page
 * (srcdoc), so the browser reads a link like "#reviews" or "/about" against
 * the workspace's own address: following it would load the whole app into
 * the frame, which can't run there and shows a blank page. Runs last (on
 * window, after the page's and the router's own handlers), only for clicks
 * nobody handled:
 *   - "#section" links scroll to that part of the page;
 *   - links to other websites open in a new tab;
 *   - other local links (pages the preview can't show) do nothing;
 *   - forms posting to a local address don't leave the page.
 * mailto:, tel: and similar links work as usual. Goes in <head>.
 */
export const LINK_GUARD = `<script>
(() => {
  // A page's own "scroll to this part" (buttons, menus) scrolls only the
  // preview, never the workspace around it.
  Element.prototype.scrollIntoView = function (options) {
    const box = this.getBoundingClientRect();
    const block = options === false ? "end" : (options && typeof options === "object" && options.block) || "start";
    let top = box.top;
    if (block === "end") top = box.bottom - window.innerHeight;
    else if (block === "center") top = box.top - (window.innerHeight - box.height) / 2;
    else if (block === "nearest") {
      if (box.top >= 0 && box.bottom <= window.innerHeight) return;
      top = box.top < 0 ? box.top : box.bottom - window.innerHeight;
    }
    const smooth = options && typeof options === "object" && options.behavior === "smooth";
    window.scrollTo({ top: top + window.scrollY, behavior: smooth ? "smooth" : "auto" });
  };
  const scrollToHash = (hash) => {
    let id = hash.slice(1);
    try { id = decodeURIComponent(id); } catch {}
    if (!id || id === "top") { window.scrollTo({ top: 0 }); return; }
    const target = document.getElementById(id) || document.getElementsByName(id)[0];
    // Scroll only this page: scrollIntoView would also scroll the workspace
    // around the preview and push its toolbar out of sight.
    if (target) window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY });
  };
  const lower = (text) => String(text || "").trim().toLowerCase();
  const isWeb = (href) => href.startsWith("http://") || href.startsWith("https://") || href.startsWith("//");
  const keepAsIs = ["mailto:", "tel:", "sms:", "javascript:", "data:", "blob:"];
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target && event.target.closest ? event.target.closest("a[href]") : null;
    if (!link) return;
    const href = (link.getAttribute("href") || "").trim();
    if (keepAsIs.some((scheme) => lower(href).startsWith(scheme))) return;
    event.preventDefault();
    if (isWeb(lower(href))) {
      try { window.open(href, "_blank", "noopener"); } catch {}
      return;
    }
    const hashAt = href.indexOf("#");
    if (hashAt >= 0) scrollToHash(href.slice(hashAt));
    else if (["", "/", "./", "index.html", "./index.html"].includes(lower(href))) window.scrollTo({ top: 0 });
  });
  window.addEventListener("submit", (event) => {
    if (event.defaultPrevented) return;
    const action = event.target && event.target.getAttribute ? lower(event.target.getAttribute("action")) : "";
    if (!action.startsWith("http://") && !action.startsWith("https://")) event.preventDefault();
  });
})();
</script>`;

/** Makes a value safe to embed inside an inline <script>. */
function embedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

// @import url("https://fonts.googleapis.com/...") lines, https only.
const FONT_IMPORT = /@import\s+url\(\s*["']?(https:\/\/[^"')\s]+)["']?\s*\)\s*;?/g;

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function escapeStyle(css: string): string {
  return css.replace(/<\/style/gi, "<\\/style");
}

/** live: a build still being written: missing files show as "being written" boxes and errors stay quiet. */
export type PreviewOptions = { live?: boolean };

export function buildPreviewHtml(files: Record<string, string>, route = "/", { live = false }: PreviewOptions = {}): PreviewBuild {
  // Sites with several pages run inside a MemoryRouter that starts on
  // `route` (main.jsx's BrowserRouter would read the preview's own address).
  const usesRouter = Object.entries(files).some(([path, content]) => path.startsWith("src/") && /from\s+["']react-router["']/.test(content));
  const modules: Record<string, string> = {};
  const errors: string[] = [];
  let css = "";
  const fontLinks = new Set<string>();

  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith("src/")) continue;
    if (path.endsWith(".css")) {
      // The browser build of Tailwind includes it already.
      // Google Fonts (and other) @import url(...) lines become <link> tags,
      // since @import must come first and the Tailwind build rewrites the CSS.
      for (const match of content.matchAll(FONT_IMPORT)) fontLinks.add(match[1]);
      css += `${content.replace(/@import\s+["']tailwindcss["'];?/g, "").replace(FONT_IMPORT, "")}\n`;
      continue;
    }
    if (!/\.(jsx?|tsx?)$/.test(path)) continue;
    try {
      modules[path] = transform(content, {
        transforms: ["jsx", "imports"],
        jsxRuntime: "automatic",
        production: true,
        filePath: path,
      }).code;
    } catch (error) {
      errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const packages = packageImports(modules);

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${STORAGE_SHIM}
${LINK_GUARD}
<script src="${TAILWIND_BROWSER}"></script>
${[...fontLinks].map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}" />`).join("\n")}
<style type="text/tailwindcss">${escapeStyle(css)}</style>
<style>
  #v2c-error { position: fixed; inset: auto 0 0 0; max-height: 50%; overflow: auto; margin: 0;
    padding: 12px 16px; background: #fef2f2; color: #991b1b; border-top: 1px solid #fecaca;
    font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; z-index: 2147483647; }
</style>
</head>
<body>
<div id="root"></div>
<script type="module">
const LIVE = ${live ? "true" : "false"};
const report = (message) => {
  // While the AI is still writing, a missing piece isn't an error yet.
  if (LIVE) { console.warn(message); return; }
  let box = document.getElementById("v2c-error");
  if (!box) { box = document.createElement("pre"); box.id = "v2c-error"; document.body.appendChild(box); }
  box.textContent = message;
  parent.postMessage({ source: "v2c-preview", type: "error", message: String(message) }, "*");
};
window.addEventListener("error", (e) => report(e.error?.stack || e.message));
window.addEventListener("unhandledrejection", (e) => report(e.reason?.stack || String(e.reason)));

const compileErrors = ${embedJson(errors)};
if (compileErrors.length) {
  report("Could not compile:\\n\\n" + compileErrors.join("\\n\\n"));
} else {
  try {
    const [React, ReactDOMClient, JsxRuntime, LucideReact, ReactRouter] = await Promise.all([
      import("https://esm.sh/react@${REACT_VERSION}"),
      // Pin react-dom's own React import to the same copy, or hooks in the
      // generated code fail with "Invalid hook call".
      import("https://esm.sh/react-dom@${REACT_VERSION}/client?deps=react@${REACT_VERSION}"),
      import("https://esm.sh/react@${REACT_VERSION}/jsx-runtime"),
      import("https://esm.sh/lucide-react@${LUCIDE_VERSION}?deps=react@${REACT_VERSION}"),
      ${usesRouter ? `import("https://esm.sh/react-router@${REACT_ROUTER_VERSION}?deps=react@${REACT_VERSION},react-dom@${REACT_VERSION}")` : "null"},
    ]);
    const sources = ${embedJson(modules)};
    const packageUrls = ${embedJson(packages)};
    const packageModules = Object.fromEntries(await Promise.all(
      // __esModule: default imports (clsx) get the module's default export, not the namespace.
      Object.entries(packageUrls).map(async ([spec, url]) => [spec, { ...(await import(url)), __esModule: true }]),
    ));
    const external = {
      ...packageModules,
      react: React,
      "react-dom/client": ReactDOMClient,
      "react/jsx-runtime": JsxRuntime,
      "react/jsx-dev-runtime": JsxRuntime,
      "lucide-react": LucideReact,
      ...(ReactRouter ? { "react-router": ReactRouter } : {}),
    };
    const cache = {};

    const dirname = (p) => p.slice(0, p.lastIndexOf("/"));
    const join = (base, rel) => {
      const parts = base.split("/");
      for (const seg of rel.split("/")) {
        if (seg === "..") parts.pop(); else if (seg !== "." && seg !== "") parts.push(seg);
      }
      return parts.join("/");
    };
    const resolve = (from, spec) => {
      if (spec in external) return { external: external[spec] };
      if (!spec.startsWith(".")) throw new Error('Package "' + spec + '" is not available in the preview (imported by ' + from + ")");
      const base = join(dirname(from), spec);
      if (base.endsWith(".css")) return { css: true };
      for (const candidate of [base, base + ".jsx", base + ".js", base + "/index.jsx", base + "/index.js"]) {
        if (candidate in sources) return { path: candidate };
      }
      if (LIVE) return { pending: spec };
      throw new Error('Cannot find "' + spec + '" imported by ' + from);
    };
    // A file the AI hasn't written yet (live builds only): every export is a "being written" box.
    const Pending = () => React.createElement("div", { style: { margin: "12px", padding: "28px 16px", border: "2px dashed #c4b5fd", borderRadius: "14px", background: "#faf5ff", color: "#7c3aed", font: "500 13px/1.4 system-ui, sans-serif", textAlign: "center" } }, "✦ The AI is writing this part…");
    const pendingModule = new Proxy({ __esModule: true, default: Pending }, { get: (target, key) => (key in target ? target[key] : Pending) });
    const load = (path) => {
      if (cache[path]) return cache[path].exports;
      const module = { exports: {} };
      cache[path] = module;
      const require = (spec) => {
        const target = resolve(path, spec);
        if (target.external) return target.external;
        if (target.css) return {};
        if (target.pending) return pendingModule;
        return load(target.path);
      };
      new Function("require", "module", "exports", sources[path] + "\\n//# sourceURL=" + path)(require, module, module.exports);
      return module.exports;
    };

    class ErrorBoundary extends React.Component {
      constructor(props) { super(props); this.state = { error: null }; }
      static getDerivedStateFromError(error) { return { error }; }
      componentDidCatch(error) { report(error?.stack || String(error)); }
      render() { return this.state.error ? null : this.props.children; }
    }

    const App = LIVE && !("src/App.jsx" in sources) ? Pending : load("src/App.jsx").default;
    if (typeof App !== "function") throw new Error("src/App.jsx must default-export a component");
    const app = ReactRouter
      ? React.createElement(ReactRouter.MemoryRouter, { initialEntries: [${embedJson(route)}] }, React.createElement(App))
      : React.createElement(App);
    ReactDOMClient.createRoot(document.getElementById("root")).render(
      React.createElement(ErrorBoundary, null, app),
    );
    parent.postMessage({ source: "v2c-preview", type: "ready" }, "*");
  } catch (error) {
    report(error?.stack || String(error));
  }
}
</script>
</body>
</html>`;

  return { html, errors };
}

// ---------------------------------------------------------------------------
// HTML stack: plain pages, Tailwind and a little vanilla JavaScript.

const SCRIPT_TAG = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>\s*<\/script>/gi;
const LOCAL_STYLESHEET = /<link\b[^>]*href=["'](?:\.?\/)?src\/[^"']+\.css["'][^>]*>/gi;

/** "src/main.js" for "/src/main.js" or "./src/main.js"; null for other sites. */
function localPath(reference: string): string | null {
  if (/^(?:[a-z]+:|\/\/|#)/i.test(reference)) return null;
  const clean = reference.split(/[?#]/)[0].replace(/^\.?\//, "");
  return clean || null;
}

/** The project's pages, home page first. */
export function htmlPages(files: Record<string, string>): string[] {
  return Object.keys(files)
    .filter((path) => /^[a-z0-9][a-z0-9-]*\.html$/i.test(path))
    .sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)));
}

/**
 * One page of an HTML project as a self-contained document: the CSS goes
 * through Tailwind's browser build, the page's scripts run from a tiny
 * module loader, and clicks on links to the project's other pages are sent
 * to the workspace (which opens that page) instead of leaving the preview.
 */
export function buildHtmlPreview(files: Record<string, string>, page = "index.html", { live = false }: PreviewOptions = {}): PreviewBuild {
  const modules: Record<string, string> = {};
  const errors: string[] = [];
  let css = "";
  const fontLinks = new Set<string>();

  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith("src/")) continue;
    if (path.endsWith(".css")) {
      for (const match of content.matchAll(FONT_IMPORT)) fontLinks.add(match[1]);
      css += `${content.replace(/@import\s+["']tailwindcss["'];?/g, "").replace(FONT_IMPORT, "")}\n`;
    } else if (path.endsWith(".js")) {
      try {
        modules[path] = transform(content, { transforms: ["imports"], production: true, filePath: path }).code;
      } catch (error) {
        errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  const entries: string[] = [];
  let html = files[page] ?? `<!doctype html><html><body><p>${escapeAttribute(page)} doesn't exist.</p></body></html>`;
  html = html.replace(SCRIPT_TAG, (tag: string, reference: string) => {
    const path = localPath(reference);
    if (path && path in modules) {
      entries.push(path);
      return "";
    }
    // While the AI is writing, the script may just not be written yet: show the page without it.
    if (path && !(path in files)) {
      if (live) return "";
      errors.push(`${page} loads ${reference}, which doesn't exist`);
    }
    return tag;
  });
  html = html.replace(LOCAL_STYLESHEET, "");

  const head = `${STORAGE_SHIM}
${LINK_GUARD}
<script src="${TAILWIND_BROWSER}"></script>
${[...fontLinks].map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}" />`).join("\n")}
<style type="text/tailwindcss">${escapeStyle(css)}</style>
<style>
  #v2c-error { position: fixed; inset: auto 0 0 0; max-height: 50%; overflow: auto; margin: 0;
    padding: 12px 16px; background: #fef2f2; color: #991b1b; border-top: 1px solid #fecaca;
    font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; z-index: 2147483647; }
</style>`;

  const runner = `<script>
(() => {
  const report = (message) => {
    let box = document.getElementById("v2c-error");
    if (!box) { box = document.createElement("pre"); box.id = "v2c-error"; document.body.appendChild(box); }
    box.textContent = message;
    parent.postMessage({ source: "v2c-preview", type: "error", message: String(message) }, "*");
  };
  window.addEventListener("error", (e) => report(e.error?.stack || e.message));
  window.addEventListener("unhandledrejection", (e) => report(e.reason?.stack || String(e.reason)));
  // Drawn: the workspace swaps this page in (Tailwind styles it just after load).
  window.addEventListener("load", () => requestAnimationFrame(() => setTimeout(() => parent.postMessage({ source: "v2c-preview", type: "ready" }, "*"), 60)));

  // Links to the project's other pages open them in the workspace preview.
  const pages = ${embedJson(htmlPages(files))};
  document.addEventListener("click", (event) => {
    const link = event.target.closest && event.target.closest("a[href]");
    if (!link) return;
    const href = link.getAttribute("href") || "";
    if (/^(?:[a-z]+:|\\/\\/)/i.test(href) || href.startsWith("#")) return;
    const target = href.split(/[?#]/)[0].replace(/^\\.?\\//, "") || "index.html";
    if (pages.includes(target)) {
      event.preventDefault();
      parent.postMessage({ source: "v2c-preview", type: "navigate", page: target }, "*");
    }
  });

  const compileErrors = ${embedJson(errors)};
  if (compileErrors.length) { report("Could not load:\\n\\n" + compileErrors.join("\\n\\n")); return; }
  const sources = ${embedJson(modules)};
  const cache = {};
  const dirname = (p) => p.slice(0, p.lastIndexOf("/"));
  const join = (base, rel) => {
    const parts = rel.startsWith("/") ? [] : base.split("/");
    for (const seg of rel.split("/")) {
      if (seg === "..") parts.pop(); else if (seg !== "." && seg !== "") parts.push(seg);
    }
    return parts.join("/");
  };
  const load = (path) => {
    if (cache[path]) return cache[path].exports;
    const module = { exports: {} };
    cache[path] = module;
    const require = (spec) => {
      if (!spec.startsWith(".") && !spec.startsWith("/")) throw new Error('Package "' + spec + '" is not available (imported by ' + path + ")");
      const base = join(dirname(path), spec);
      if (base.endsWith(".css")) return {};
      for (const candidate of [base, base + ".js", base + "/index.js"]) if (candidate in sources) return load(candidate);
      throw new Error('Cannot find "' + spec + '" imported by ' + path);
    };
    new Function("require", "module", "exports", sources[path] + "\\n//# sourceURL=" + path)(require, module, module.exports);
    return module.exports;
  };
  try {
    for (const entry of ${embedJson(entries)}) load(entry);
    parent.postMessage({ source: "v2c-preview", type: "ready" }, "*");
  } catch (error) {
    report(error?.stack || String(error));
  }
})();
</script>`;

  html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, () => `${head}\n</head>`) : `${head}\n${html}`;
  html = /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, () => `${runner}\n</body>`) : `${html}\n${runner}`;
  return { html, errors };
}

const PLAIN_PATH = /^\/[a-z0-9\-/._~]*$/i;

function tidyRoutes(paths: string[]): string[] {
  const unique = new Set(["/"]);
  for (const raw of paths) {
    const path = raw.startsWith("/") ? raw : `/${raw}`;
    const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
    if (PLAIN_PATH.test(clean)) unique.add(clean);
  }
  return [...unique];
}

/**
 * The site's pages as addresses ("/", "/about"), read from its code like
 * Backend/src/stacks/routes.js: React's <Route path>, Vue's src/router.js,
 * HTML's *.html files ("/about.html").
 */
/**
 * The code with its comments blanked out, so an example route in a comment
 * (the scaffold's own) is never shown as a real page. Mirrors
 * Backend/src/stacks/routes.js.
 */
function withoutComments(source: string): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (quote) {
      if (char === "\\") { out += source.slice(i, i + 2); i += 2; continue; }
      if (char === quote) quote = null;
      out += char;
      i += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") { quote = char; out += char; i += 1; continue; }
    if (char === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2);
      i = close < 0 ? source.length : close + 2;
      continue;
    }
    out += char;
    i += 1;
  }
  return out;
}

export function previewRoutes(files: Record<string, string>, stack: string): string[] {
  if (stack === "html") return ["/", ...htmlPages(files).filter((page) => page !== "index.html").map((page) => `/${page}`)];
  if (stack === "vue" || stack === "angular") {
    // Angular writes its paths without a leading slash ("", "about").
    const file = stack === "vue" ? "src/router.js" : "src/routes.ts";
    return tidyRoutes([...withoutComments(files[file] ?? "").matchAll(/\bpath\s*:\s*["'`]([^"'`]*)["'`]/g)].map((m) => m[1]));
  }
  const paths: string[] = [];
  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith("src/") || !/\.(jsx|js)$/.test(path)) continue;
    for (const [tag] of withoutComments(content).matchAll(/<Route\b[^>]*>/g)) {
      const match = /\bpath\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["'`]([^"'`]*)["'`]\s*\})/.exec(tag);
      if (match) paths.push(match[1] ?? match[2] ?? match[3]);
    }
  }
  return tidyRoutes(paths);
}

/** "/our-team" -> "Our team"; "/" -> "Home". */
export function routeLabel(route: string): string {
  if (route === "/") return "Home";
  const last = (route.split("/").filter(Boolean).pop() ?? "").replace(/\.html$/, "").replace(/[-_]+/g, " ").trim();
  return last.charAt(0).toUpperCase() + last.slice(1);
}

/** The preview document for a project of `stack`, showing the page at `route`. */
export function buildStackPreview(files: Record<string, string>, stack: string, route = "/", options: PreviewOptions = {}): PreviewBuild {
  if (stack === "html") return buildHtmlPreview(files, route === "/" ? "index.html" : route.replace(/^\//, ""), options);
  return buildPreviewHtml(files, route, options);
}

/**
 * Like buildStackPreview, for every stack: Vue's compiler is large, so it
 * loads (once) only when a Vue project is previewed.
 */
/** A stack not known yet ("auto" before the AI's pick reaches the page): guessed from the files. */
export function guessStack(files: Record<string, string>, stack: string): string {
  if (stack !== "auto") return stack;
  const paths = Object.keys(files);
  if (paths.some((p) => p.endsWith(".vue"))) return "vue";
  if (paths.some((p) => /\.component\.ts$/.test(p))) return "angular";
  if (paths.some((p) => /\.(jsx|tsx)$/.test(p))) return "react";
  return paths.some((p) => /\.html?$/.test(p)) ? "html" : "react";
}

export async function buildStackPreviewAsync(files: Record<string, string>, stack: string, route = "/", options: PreviewOptions = {}): Promise<PreviewBuild> {
  const build = await buildStackPreviewWithoutServer(files, guessStack(files, stack), route, options);
  // A project with a server (server/routes.js) gets its API inside the page.
  return { ...build, html: withPreviewApi(build.html, files) };
}

async function buildStackPreviewWithoutServer(files: Record<string, string>, stack: string, route: string, options: PreviewOptions): Promise<PreviewBuild> {
  if (stack === "vue") {
    const { buildVuePreview } = await import("./vuePreview");
    return buildVuePreview(files, route);
  }
  if (stack === "angular") {
    const { buildAngularPreview } = await import("./angularPreview");
    return buildAngularPreview(files, route);
  }
  return buildStackPreview(files, stack, route, options);
}
