import { transform } from "sucrase";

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
// Icons available to generated code (same version as the scaffold's package.json).
const LUCIDE_VERSION = "1.84.0";
const TAILWIND_BROWSER = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5";

export type PreviewBuild = { html: string; errors: string[] };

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

export function buildPreviewHtml(files: Record<string, string>): PreviewBuild {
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

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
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
const report = (message) => {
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
    const [React, ReactDOMClient, JsxRuntime, LucideReact] = await Promise.all([
      import("https://esm.sh/react@${REACT_VERSION}"),
      // Pin react-dom's own React import to the same copy, or hooks in the
      // generated code fail with "Invalid hook call".
      import("https://esm.sh/react-dom@${REACT_VERSION}/client?deps=react@${REACT_VERSION}"),
      import("https://esm.sh/react@${REACT_VERSION}/jsx-runtime"),
      import("https://esm.sh/lucide-react@${LUCIDE_VERSION}?deps=react@${REACT_VERSION}"),
    ]);
    const sources = ${embedJson(modules)};
    const external = {
      react: React,
      "react-dom/client": ReactDOMClient,
      "react/jsx-runtime": JsxRuntime,
      "react/jsx-dev-runtime": JsxRuntime,
      "lucide-react": LucideReact,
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
      throw new Error('Cannot find "' + spec + '" imported by ' + from);
    };
    const load = (path) => {
      if (cache[path]) return cache[path].exports;
      const module = { exports: {} };
      cache[path] = module;
      const require = (spec) => {
        const target = resolve(path, spec);
        if (target.external) return target.external;
        if (target.css) return {};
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

    const App = load("src/App.jsx").default;
    if (typeof App !== "function") throw new Error("src/App.jsx must default-export a component");
    ReactDOMClient.createRoot(document.getElementById("root")).render(
      React.createElement(ErrorBoundary, null, React.createElement(App)),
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
export function buildHtmlPreview(files: Record<string, string>, page = "index.html"): PreviewBuild {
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
    if (path && !(path in files)) errors.push(`${page} loads ${reference}, which doesn't exist`);
    return tag;
  });
  html = html.replace(LOCAL_STYLESHEET, "");

  const head = `<script src="${TAILWIND_BROWSER}"></script>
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

/** The preview document for a project of `stack` (and, for HTML, which page). */
export function buildStackPreview(files: Record<string, string>, stack: string, page?: string): PreviewBuild {
  return stack === "html" ? buildHtmlPreview(files, page) : buildPreviewHtml(files);
}

/**
 * Like buildStackPreview, for every stack: Vue's compiler is large, so it
 * loads (once) only when a Vue project is previewed.
 */
export async function buildStackPreviewAsync(files: Record<string, string>, stack: string, page?: string): Promise<PreviewBuild> {
  if (stack === "vue") {
    const { buildVuePreview } = await import("./vuePreview");
    return buildVuePreview(files);
  }
  return buildStackPreview(files, stack, page);
}
