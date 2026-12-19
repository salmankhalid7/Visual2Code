import path from "node:path";
import { transform } from "esbuild";
import { SITE_PACKAGE_NAMES, packageOf } from "../generation/sitePackages.js";
import { checkProject } from "../generation/checkProject.js";
import { logger } from "../lib/logger.js";

/**
 * Real components from open-source libraries, put into a React site when
 * the AI picks them: Kokonut UI, SmoothUI and Bklit UI (all MIT). Each one
 * publishes a shadcn-style registry: an index of its components and, for each
 * one, a JSON file with the component's code, the npm packages it needs and
 * the other registry items it builds on.
 *
 * Installing a component: fetch its item and everything it builds on, turn
 * the TypeScript into plain JavaScript (.jsx/.js, what the React stack uses),
 * point "@/…" imports at the right files, and keep it all under
 * src/library/<library>/. Only components whose packages a site has
 * (sitePackages.js) are offered. Nothing here ever fails a build: a component
 * that can't be installed is left out and the AI builds without it.
 */

const log = logger.child({ component: "component-library" });

export const LIBRARIES = Object.freeze({
  kokonutui: { id: "kokonutui", title: "Kokonut UI", base: "https://kokonutui.com/r/", scope: "@kokonutui", license: "MIT", url: "https://kokonutui.com" },
  smoothui: { id: "smoothui", title: "SmoothUI", base: "https://smoothui.dev/r/", scope: "@smoothui", license: "MIT", url: "https://smoothui.dev" },
  bklit: { id: "bklit", title: "Bklit UI", base: "https://bklit.com/r/", scope: "@bklit", license: "MIT", url: "https://bklit.com" },
});

// shadcn's own basic parts (button, input…) that components build on, in the
// Base UI version, whose packages sites have. Never offered on its own.
const SHADCN = { id: "shadcn", title: "shadcn/ui", base: "https://ui.shadcn.com/r/styles/base-nova/", scope: "@shadcn", license: "MIT" };
const SOURCES = [...Object.values(LIBRARIES), SHADCN];

export const LIBRARY_DIR = "src/library";
const OFFERED_TYPES = new Set(["registry:component", "registry:ui", "registry:block"]);
// Not for websites: chat-app parts, React Native, demos and tooling.
const SKIP_NAME = /^(ai-|agent-|native-|cli$|data$|shared$|tokens$|utils$)|-example$|-demo$/;
const TIMEOUT_MS = 15_000;
const MAX_JSON_BYTES = 6_000_000;
const INDEX_TTL_MS = 12 * 60 * 60 * 1000;
const ITEM_TTL_MS = 60 * 60 * 1000;
const MAX_FILES_PER_INSTALL = 150;
const MAX_INSTALL_CHARS = 700_000;

const cache = new Map();

let fetchImpl = (...args) => fetch(...args);
/** For tests: replaces fetch. */
export function setLibraryFetch(fn) {
  fetchImpl = fn ?? ((...args) => fetch(...args));
  cache.clear();
}

async function getJson(url, ttl) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const response = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": "Visual2Code" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const text = await response.text();
  if (text.length > MAX_JSON_BYTES) throw new Error(`${url} is too big`);
  const value = JSON.parse(text);
  cache.set(url, { at: Date.now(), value });
  return value;
}

/** "motion@^12" → "motion"; "@base-ui/react@1" → "@base-ui/react". */
const depName = (dep) => packageOf(dep.startsWith("@") ? `@${dep.slice(1).split("@")[0]}` : dep.split("@")[0]);
// "cn" is shadcn's placeholder for its class-name helper (src/library/utils.js).
const allowedDeps = (deps = []) => deps.every((dep) => SITE_PACKAGE_NAMES.includes(depName(dep)) || /^@types\//.test(dep) || ["react", "react-dom", "cn"].includes(dep));

/**
 * Every component on offer: [{ id: "kokonutui/shape-hero", library, name,
 * title, description }]. A library that can't be reached is left out.
 */
export async function componentMenu() {
  const lists = await Promise.all(Object.values(LIBRARIES).map(async (library) => {
    try {
      const index = await getJson(`${library.base}registry.json`, INDEX_TTL_MS);
      return (index.items ?? [])
        .filter((item) => OFFERED_TYPES.has(item.type) && !SKIP_NAME.test(item.name) && allowedDeps(item.dependencies))
        .map((item) => ({
          id: `${library.id}/${item.name}`,
          library: library.id,
          name: item.name,
          title: item.title || item.name,
          description: String(item.description ?? "").replace(/\s+/g, " ").trim().slice(0, 140),
        }));
    } catch (error) {
      log.warn("Component library unavailable", { library: library.id, error: error?.message });
      return [];
    }
  }));
  return lists.flat();
}

/** Where a registry dependency may be, in order (none: a site gets it another way). */
function dependencyUrls(dep, library) {
  if (/^https:\/\//.test(dep)) {
    const host = new URL(dep).hostname;
    return SOURCES.some((lib) => new URL(lib.base).hostname === host) ? [dep] : [];
  }
  const scoped = /^(@[a-z0-9-]+)\/(.+)$/.exec(dep);
  if (scoped) {
    const lib = SOURCES.find((entry) => entry.scope === scoped[1]);
    return lib ? [`${lib.base}${scoped[2]}.json`] : [];
  }
  if (dep === "utils" || !/^[a-z0-9-]+$/.test(dep)) return []; // utils: src/library/utils.js, written below
  // A bare name: the library's own part, else one of shadcn's basics (button, input…).
  return library === SHADCN ? [`${SHADCN.base}${dep}.json`] : [`${library.base}${dep}.json`, `${SHADCN.base}${dep}.json`];
}

/** Where a registry file goes in the site (without the src/library/<lib>/ prefix), as JavaScript. */
function localPath(file, item) {
  let target = String(file.target || file.path || "").replace(/^\/+/, "").replace(/^src\//, "");
  // shadcn's own files: registry/<style>/ui/button.tsx → components/ui/button.tsx
  const shadcnUi = /^registry\/[^/]+\/(ui|lib|hooks)\/(.+)$/.exec(target);
  if (shadcnUi) target = `${shadcnUi[1] === "ui" ? "components/ui" : shadcnUi[1]}/${shadcnUi[2]}`;
  if (!target.includes("/")) target = `components/${item.name}/${target}`;
  return target.replace(/\.tsx$/, ".jsx").replace(/\.ts$/, ".js").replace(/\.mts$/, ".js");
}

const IMPORT = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])([^"']+)\2/g;
// Real import statements only (not words in JSX text), for the package check.
const IMPORT_STATEMENT = /(?:^|\n)\s*(?:import|export)\b[^;"']*?\bfrom\s*["']([^"']+)["']|(?:^|\n)\s*import\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

// Next.js parts some components use, as plain React stand-ins.
const NEXT_SHIMS = {
  "next/image": { file: `${LIBRARY_DIR}/next/image.jsx`, code: `/** Stand-in for Next.js's Image: a plain, lazily loaded <img>. */
export default function Image({ src, alt = "", width, height, fill, priority, quality, placeholder, blurDataURL, loader, unoptimized, style, ...rest }) {
  const url = typeof src === "object" && src ? src.src : src;
  const fillStyle = fill ? { position: "absolute", inset: 0, width: "100%", height: "100%", ...style } : style;
  return <img src={url} alt={alt} width={fill ? undefined : width} height={fill ? undefined : height} loading={priority ? "eager" : "lazy"} decoding="async" style={fillStyle} {...rest} />;
}
` },
  "next/link": { file: `${LIBRARY_DIR}/next/link.jsx`, code: `/** Stand-in for Next.js's Link: a plain <a>. */
export default function Link({ href, prefetch, replace, scroll, shallow, legacyBehavior, passHref, children, ...rest }) {
  const url = typeof href === "object" && href ? href.pathname ?? "#" : href;
  return <a href={url} {...rest}>{children}</a>;
}
` },
};

/** Rewrites "@/x/y" and "./a.tsx" imports of one installed file. */
function rewriteImports(code, filePath, resolveAlias) {
  return code.replace(IMPORT, (whole, lead, quote, original) => {
    let spec = original;
    let target = spec;
    if (spec === "cn") spec = "@/lib/utils";
    if (NEXT_SHIMS[spec]) spec = `@/${NEXT_SHIMS[spec].file.slice(4)}`;
    if (spec.startsWith("@/")) {
      const resolved = resolveAlias(spec.slice(2));
      if (!resolved) return whole;
      target = path.posix.relative(path.posix.dirname(filePath), resolved);
      if (!target.startsWith(".")) target = `./${target}`;
    }
    if (target.startsWith(".")) target = target.replace(/\.(tsx|ts|jsx|js)$/, "");
    return `${lead}${quote}${target}${quote}`;
  });
}

async function toJavaScript(code, filePath) {
  if (!/\.(jsx|js)$/.test(filePath)) return code;
  const result = await transform(code, {
    loader: filePath.endsWith(".jsx") ? "tsx" : "ts",
    jsx: "preserve",
    format: "esm",
    target: "es2022",
    legalComments: "inline",
  });
  return result.code;
}

const UTILS = `import { clsx } from "clsx";
import { twMerge } from "tailwind-merge";

/** Joins class names, letting later Tailwind classes win (shadcn's cn). */
export function cn(...inputs) {
  return twMerge(clsx(inputs));
}
`;

// shadcn's colour tokens, which the components' classes (bg-background,
// text-muted-foreground…) use. Plain neutrals: the site's own colours stay its own.
export const THEME_TOKENS = `/* Component library colours (shadcn tokens) */
:root {
  --radius: 0.625rem;
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.145 0 0);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.145 0 0);
  --primary: oklch(0.205 0 0);
  --primary-foreground: oklch(0.985 0 0);
  --secondary: oklch(0.97 0 0);
  --secondary-foreground: oklch(0.205 0 0);
  --muted: oklch(0.97 0 0);
  --muted-foreground: oklch(0.556 0 0);
  --accent: oklch(0.97 0 0);
  --accent-foreground: oklch(0.205 0 0);
  --destructive: oklch(0.577 0.245 27.325);
  --border: oklch(0.922 0 0);
  --input: oklch(0.922 0 0);
  --ring: oklch(0.708 0 0);
  --chart-1: oklch(0.646 0.222 41.116);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.398 0.07 227.392);
  --chart-4: oklch(0.828 0.189 84.429);
  --chart-5: oklch(0.769 0.188 70.08);
}

@theme inline {
  --radius-sm: calc(var(--radius) - 4px);
  --radius-md: calc(var(--radius) - 2px);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) + 4px);
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-destructive: var(--destructive);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
  --color-chart-1: var(--chart-1);
  --color-chart-2: var(--chart-2);
  --color-chart-3: var(--chart-3);
  --color-chart-4: var(--chart-4);
  --color-chart-5: var(--chart-5);
}`;

const CSS_START = "/* v2c-library:start */";
const CSS_END = "/* v2c-library:end */";

/** A registry item's css object ({ "@keyframes x": { … } }) as CSS text. */
function cssText(rules, indent = "") {
  return Object.entries(rules ?? {}).map(([selector, body]) => {
    if (body && typeof body === "object") return `${indent}${selector} {\n${cssText(body, `${indent}  `)}\n${indent}}`;
    return `${indent}${selector}: ${body};`;
  }).join("\n");
}

function cssVarsText(cssVars) {
  const block = (selector, vars) => (vars && Object.keys(vars).length
    ? `${selector} {\n${Object.entries(vars).map(([name, value]) => `  --${name}: ${value};`).join("\n")}\n}`
    : "");
  return [block("@theme inline", cssVars?.theme), block(":root", cssVars?.light), block(".dark", cssVars?.dark)].filter(Boolean).join("\n");
}

/** src/index.css with the library block (tokens + components' own CSS) replaced by `extra`. */
export function withLibraryCss(css, extra) {
  const current = typeof css === "string" ? css : '@import "tailwindcss";\n';
  const start = current.indexOf(CSS_START);
  const end = current.indexOf(CSS_END);
  const kept = start >= 0 && end > start ? `${current.slice(0, start)}${current.slice(end + CSS_END.length)}`.replace(/\n{3,}/g, "\n\n") : current;
  return `${kept.trimEnd()}\n\n${CSS_START}\n${extra.trim()}\n${CSS_END}\n`;
}

/**
 * `after` with the library block of `before`'s src/index.css put back when
 * the AI rewrote that file without it (and the site still has library files).
 */
export function keepLibraryCss(before, after) {
  const old = before?.["src/index.css"];
  const css = after?.["src/index.css"];
  if (typeof old !== "string" || typeof css !== "string" || css.includes(CSS_START)) return after;
  const start = old.indexOf(CSS_START);
  const end = old.indexOf(CSS_END);
  if (start < 0 || end < start) return after;
  if (!Object.keys(after).some((filePath) => filePath.startsWith(`${LIBRARY_DIR}/`))) return after;
  return { ...after, "src/index.css": withLibraryCss(css, old.slice(start + CSS_START.length, end)) };
}

/**
 * Installs components into `files` (a React site's files, not changed).
 * `ids`: ["kokonutui/shape-hero", …]. Returns { files (only the new and
 * changed ones), installed: [{ id, title, library, importPath, source }],
 * failed: [{ id, reason }] }.
 */
export async function installComponents(ids, files = {}) {
  const out = {};
  const installed = [];
  const failed = [];
  const css = [];
  let chars = 0;

  for (const id of [...new Set(ids)]) {
    const [libraryId, name] = String(id).split("/");
    const library = LIBRARIES[libraryId];
    if (!library || !name) {
      failed.push({ id, reason: "unknown component" });
      continue;
    }
    try {
      // The item and everything it builds on, depth-first, each once.
      const items = [];
      const seen = new Set();
      const visit = async (urls, owner) => {
        const list = typeof urls === "string" ? [urls] : urls;
        if (list.some((url) => seen.has(url))) return;
        let item = null;
        let url = null;
        let lastError = null;
        for (const candidate of list) {
          try {
            item = await getJson(candidate, ITEM_TTL_MS);
            url = candidate;
            break;
          } catch (error) {
            lastError = error;
          }
        }
        if (!item) throw lastError ?? new Error("not found");
        seen.add(url);
        if (seen.size > 80) throw new Error("builds on too many parts");
        owner = SOURCES.find((lib) => url.startsWith(lib.base)) ?? owner;
        if (!allowedDeps(item.dependencies)) throw new Error(`needs a package sites don't have (${item.dependencies.filter((d) => !allowedDeps([d])).join(", ")})`);
        for (const dep of item.registryDependencies ?? []) {
          const next = dependencyUrls(dep, owner);
          if (next.length) await visit(next, owner);
        }
        items.push({ item, library: owner });
      };
      await visit(`${library.base}${name}.json`, library);

      // Where each "@/…" path lives once installed.
      const placed = [];
      for (const { item, library: lib } of items) {
        for (const file of item.files ?? []) {
          if (typeof file.content !== "string" || !file.content.trim()) continue;
          const local = localPath(file, item);
          placed.push({ file, item, lib, local, target: `${LIBRARY_DIR}/${lib.id}/${local}` });
        }
      }
      if (placed.length > MAX_FILES_PER_INSTALL) throw new Error("too many files");
      const byAlias = new Map();
      for (const entry of placed) byAlias.set(`${entry.lib.id}:${entry.local.replace(/\.(jsx|js)$/, "")}`, entry.target);
      const resolveAliasFor = (lib) => (spec) => {
        const bare = spec.replace(/\.(tsx|ts|jsx|js)$/, "");
        if (bare === "lib/utils") return `${LIBRARY_DIR}/utils.js`;
        if (bare.startsWith("library/")) return `src/${bare}.jsx`;
        for (const candidate of [bare, `${bare}/index`]) {
          if (byAlias.has(`${lib.id}:${candidate}`)) return byAlias.get(`${lib.id}:${candidate}`);
          for (const other of SOURCES) if (byAlias.has(`${other.id}:${candidate}`)) return byAlias.get(`${other.id}:${candidate}`);
        }
        return `src/${bare}`;
      };

      const written = {};
      for (const entry of placed) {
        const js = await toJavaScript(entry.file.content, entry.target);
        written[entry.target] = rewriteImports(js, entry.target, resolveAliasFor(entry.lib));
        chars += written[entry.target].length;
      }
      if (chars > MAX_INSTALL_CHARS) throw new Error("too big");
      // Packages imported directly by the code must be ones a site has, too.
      const shims = {};
      for (const [filePath, code] of Object.entries(written)) {
        for (const [spec, shim] of Object.entries(NEXT_SHIMS)) {
          if (new RegExp(`["'][^"']*/${spec}["']`).test(code)) shims[shim.file] = shim.code;
        }
        for (const match of code.matchAll(IMPORT_STATEMENT)) {
          const spec = match[1] ?? match[2] ?? match[3];
          if (spec.startsWith(".") || spec === "react" || spec.startsWith("react/") || spec.startsWith("react-dom")) continue;
          if (!SITE_PACKAGE_NAMES.includes(packageOf(spec))) throw new Error(`${filePath} imports "${spec}", which sites don't have`);
        }
      }
      Object.assign(written, shims);
      // It must build on its own before a site gets it.
      const main0 = placed.find((entry) => entry.item.name === name && /\.jsx$/.test(entry.target)) ?? placed.find((entry) => entry.item.name === name);
      if (!main0) throw new Error("has no code");
      const trial = await checkProject({
        ...files,
        ...out,
        ...written,
        [`${LIBRARY_DIR}/utils.js`]: UTILS,
        "src/App.jsx": `import * as Part from "${importFromApp(main0.target)}";\nexport default function App() { return <pre>{Object.keys(Part).length}</pre>; }\n`,
      });
      if (!trial.ok) throw new Error(`doesn't build here: ${trial.errors[0]?.message ?? "unknown error"}`);
      Object.assign(out, written);
      for (const { item } of items) {
        if (item.cssVars) css.push(cssVarsText(item.cssVars));
        if (item.css && Object.keys(item.css).length) css.push(cssText(item.css));
      }
      const main = placed.find((entry) => entry.item.name === name && /\.jsx$/.test(entry.target)) ?? placed.find((entry) => entry.item.name === name);
      if (!main) throw new Error("has no code");
      installed.push({
        id: `${library.id}/${name}`,
        library: library.id,
        title: items.at(-1).item.title || name,
        path: main.target,
        source: written[main.target],
      });
    } catch (error) {
      failed.push({ id, reason: String(error?.message ?? error).slice(0, 200) });
    }
  }

  if (installed.length) {
    out[`${LIBRARY_DIR}/utils.js`] = UTILS;
    out["src/index.css"] = withLibraryCss(files["src/index.css"], [THEME_TOKENS, ...css].join("\n\n"));
  }
  if (failed.length) log.info("Some components weren't installed", { failed });
  return { files: out, installed, failed };
}

/** A file's exports, e.g. ["default (ShapeHero)", "PricingSimple"]. */
export function exportsOf(code) {
  const names = [];
  for (const match of code.matchAll(/export\s+(default\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/g)) {
    names.push(match[1] ? `default (${match[2]})` : match[2]);
  }
  for (const match of code.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of match[1].split(",").map((p) => p.trim()).filter(Boolean)) {
      const [local, exported = local] = part.split(/\s+as\s+/).map((p) => p.trim());
      names.push(exported === "default" ? (local.endsWith("_default") ? "default" : `default (${local})`) : exported);
    }
  }
  if (/export\s+default\s+(?!function|class|async)/.test(code) && !names.some((n) => n.startsWith("default"))) names.push("default");
  return [...new Set(names)];
}

/** The import path of an installed component from src/App.jsx. */
export const importFromApp = (filePath) => `./${path.posix.relative("src", filePath).replace(/\.(jsx|js)$/, "")}`;

/** What the AI is told about the installed components (null when none). */
export function installedComponentsNote(installed, { withSource = true } = {}) {
  if (!installed?.length) return null;
  const parts = installed.map((component) => {
    const head = `<component id="${component.id}" title="${component.title}" import="${importFromApp(component.path)}" exports="${exportsOf(component.source).join(", ")}" file="${component.path}">`;
    if (!withSource) return `${head}</component>`;
    const source = component.source.length > 9000 ? `${component.source.slice(0, 9000)}\n/* … rest of the file left out … */` : component.source;
    return `${head}\n${source}\n</component>`;
  });
  return `Ready-made components were installed for this site from open-source libraries (${[...new Set(installed.map((c) => LIBRARIES[c.library]?.title))].join(", ")}). Use each one where it fits the design: import it from its file (the import path shown is from src/App.jsx; adjust it for files in other folders) and use its exports and props as its code shows. They are already in the project: don't copy them into other files.
Every visible word, link, price, image and colour must be this site's, never the library's sample content ("Browse components", "Read the docs", "15€", "Perfect for individuals"…). Pass real content through the component's props. Where its sample text, links, prices or colours are written inside the component and no prop changes them, write that component file again with this site's content and colours, keeping how it works and looks otherwise. Apart from that, leave files under ${LIBRARY_DIR}/ as they are.

${parts.join("\n\n")}`;
}
