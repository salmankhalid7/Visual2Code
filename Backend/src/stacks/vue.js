import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import * as compiler from "vue/compiler-sfc";
import { buildSeoFiles, escapeHtml } from "../seo/seoFiles.js";
import { STORAGE_SHIM } from "../generation/renderPreview.js";

/**
 * The Vue stack: Vue 3 single-file components (<script setup>, plain
 * JavaScript), Tailwind CSS and lucide-vue-next icons, built with Vite.
 *
 * Layout of a project:
 *   src/App.vue              the page (required)
 *   src/components/*.vue     its parts
 *   src/*.js                 optional helpers
 *   src/index.css            Tailwind and the site's own CSS (required)
 *   package.json, vite.config.js, index.html, src/main.js   fixed scaffold
 */

const TAILWIND_BROWSER = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5";
const FONT_IMPORT = /@import\s+url\(\s*["']?(https:\/\/[^"')\s]+)["']?\s*\)\s*;?/g;
const SERVER_ROOT = path.dirname(fileURLToPath(new URL("../../package.json", import.meta.url)));
const NAMESPACE = "v2c-vue";
const MAX_ERRORS = 20;
// Packages a generated Vue project has (see the scaffold's package.json).
const PACKAGES = new Set(["vue", "lucide-vue-next", "vue-router"]);
const DEFAULT_ROUTER = `// The site's pages, for vue-router: one { path, component } per page, e.g.
//   import About from "./pages/About.vue";
//   export const routes = [{ path: "/", component: Home }, { path: "/about", component: About }];
// A one-page site has none: App.vue is the page.
export const routes = [];
`;

export const VUE_SCAFFOLD = Object.freeze({
  "package.json": `${JSON.stringify(
    {
      name: "visual2code-vue-app",
      private: true,
      version: "0.1.0",
      type: "module",
      scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
      dependencies: {
        "lucide-vue-next": "^1.0.0",
        vue: "^3.5.46",
        "vue-router": "^5.6.0",
      },
      devDependencies: {
        "@tailwindcss/vite": "^4.3.5",
        "@vitejs/plugin-vue": "^6.0.11",
        tailwindcss: "^4.3.5",
        vite: "^8.4.0",
      },
    },
    null,
    2,
  )}\n`,

  "vite.config.js": `import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [vue(), tailwindcss()],
});
`,

  "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Visual2Code app</title>
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
`,

  "src/main.js": `import { createApp } from "vue";
import { createRouter, createWebHistory } from "vue-router";
import "./index.css";
import App from "./App.vue";
import { routes } from "./router.js";

const app = createApp(App);
// Sites with several pages list them in src/router.js.
if (routes.length) {
  app.use(createRouter({ history: createWebHistory(), routes, scrollBehavior: () => ({ top: 0 }) }));
}
app.mount("#app");
`,

  "src/router.js": DEFAULT_ROUTER,

  "src/index.css": `@import "tailwindcss";
`,

  ".gitignore": `node_modules
dist
`,
});

const PROTECTED = new Set(["package.json", "vite.config.js", "index.html", "src/main.js", ".gitignore"]);
const EXTENSIONS = new Set([".vue", ".js", ".css"]);

export const VUE_FILE_RULES = Object.freeze({
  id: "vue",
  protectedPaths: PROTECTED,
  pathProblem(filePath) {
    if (!filePath.startsWith("src/")) return "path is not allowed";
    if (!EXTENSIONS.has(path.posix.extname(filePath))) return "type is not allowed";
    return null;
  },
  required: Object.freeze(["src/App.vue", "src/index.css", "src/router.js"]),
  appFile: "src/App.vue",
  isSource: (filePath) => filePath.startsWith("src/") && !PROTECTED.has(filePath),
  fixup(files) {
    // Projects made before routing existed get the (empty) page list.
    if (files["src/App.vue"] && typeof files["src/router.js"] !== "string") files["src/router.js"] = DEFAULT_ROUTER;
    if (typeof files["src/index.css"] === "string" && !/@import\s+["']tailwindcss["']/.test(files["src/index.css"])) {
      files["src/index.css"] = `@import "tailwindcss";\n\n${files["src/index.css"]}`;
    }
    return files;
  },
});

export const VUE_PROMPT_PARTS = Object.freeze({
  name: "Vue",
  stack: `- Vue 3 single-file components (.vue) with <script setup> in plain JavaScript (no TypeScript), built with Vite.
- Tailwind CSS v4 utility classes for all styling. src/index.css already contains @import "tailwindcss". Prefer Tailwind classes over <style> blocks.
- Icons: lucide-vue-next is installed. Import icons by name in <script setup>, e.g. import { Menu, ArrowRight, Star } from "lucide-vue-next", and use them as components (<Menu class="size-5" />). Use only icons that exist in lucide-vue-next.
- Routing: vue-router is installed. src/main.js turns it on when src/router.js lists pages.
- No other npm packages are installed, and you cannot add any.`,
  stylesheet: "src/index.css",
  structure: `- Split the page into a few components in src/components/ where it helps readability, one component per .vue file, imported in <script setup>. Use class (not className), v-for with :key, and ref()/computed() only where the page needs state. Do not add stores or features the reference does not need.
- Several pages: only when the user asks for more than one page, or the reference images are labelled as different pages. Then write one component per page in src/pages/ (src/pages/Home.vue, src/pages/About.vue…), list them in src/router.js as export const routes = [{ path: "/", component: Home }, { path: "/about", component: About }] (paths in lowercase with hyphens), and make src/App.vue the shared header and footer around <RouterView />. Link pages with <RouterLink to="/about">, never <a href> for the site's own pages. A one-page site keeps export const routes = [] in src/router.js and has the page in App.vue.`,
  appFile: "src/App.vue",
  output: `- src/App.vue is required: the page's root component. src/router.js must keep exporting routes.
- Paths must be under src/. Allowed extensions: .vue, .js, .css.
- Do not write package.json, vite.config.js, index.html or src/main.js.`,
  keep: ["src/App.vue", "src/index.css", "src/router.js"],
  repairHint: "Use only Vue, vue-router (routing) and lucide-vue-next (icons): no other packages are installed. A missing export from lucide-vue-next means that icon doesn't exist: pick a similar one that does.",
});

const shortId = (filePath) => createHash("sha256").update(filePath).digest("hex").slice(0, 8);

/**
 * Compiles one .vue file to an ES module (template inlined as a render
 * function, scoped styles tagged) plus its CSS. Returns
 * { code, css, lang, errors: [{ file, line, column, message }] }.
 */
export function compileVueFile(filePath, source) {
  const id = shortId(filePath);
  const fail = (error) => ({
    code: "",
    css: "",
    lang: "js",
    errors: [{
      file: filePath,
      line: error?.loc?.start?.line ?? null,
      column: error?.loc?.start?.column ?? null,
      message: String(error?.message ?? error).split("\n")[0],
    }],
  });
  try {
    const { descriptor, errors } = compiler.parse(source, { filename: filePath });
    if (errors.length) return fail(errors[0]);
    if (!descriptor.template && !descriptor.script && !descriptor.scriptSetup) {
      return fail({ message: "The component has no <template> or <script>" });
    }
    const scoped = descriptor.styles.some((style) => style.scoped);
    const scopeId = `data-v-${id}`;
    const lang = descriptor.scriptSetup?.lang ?? descriptor.script?.lang ?? "js";
    let code;
    if (descriptor.script || descriptor.scriptSetup) {
      const script = compiler.compileScript(descriptor, {
        id,
        inlineTemplate: true,
        templateOptions: { scoped, compilerOptions: { scopeId: scoped ? scopeId : undefined } },
      });
      code = compiler.rewriteDefault(script.content, "__sfc__", lang === "ts" ? ["typescript"] : []);
    } else {
      const template = compiler.compileTemplate({
        source: descriptor.template.content,
        filename: filePath,
        id,
        scoped,
        compilerOptions: { scopeId: scoped ? scopeId : undefined },
      });
      if (template.errors.length) return fail(template.errors[0]);
      code = `${template.code}\nconst __sfc__ = { render };`;
    }
    if (scoped) code += `\n__sfc__.__scopeId = ${JSON.stringify(scopeId)};`;
    code += "\nexport default __sfc__;\n";
    let css = "";
    for (const style of descriptor.styles) {
      const compiled = compiler.compileStyle({ source: style.content, filename: filePath, id: scopeId, scoped: style.scoped });
      if (compiled.errors.length) return fail(compiled.errors[0]);
      css += `${compiled.code}\n`;
    }
    return { code, css, lang: lang === "ts" ? "ts" : "js", errors: [] };
  } catch (error) {
    return fail(error);
  }
}

function resolveLocal(files, importer, specifier) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
  return [base, `${base}.vue`, `${base}.js`, `${base}/index.vue`, `${base}/index.js`].find((candidate) => Object.hasOwn(files, candidate)) ?? null;
}

/**
 * Bundles the project from src/main.js in memory. `forBrowser` bundles Vue
 * itself (for the headless browser); otherwise Vue stays external and only
 * lucide-vue-next is bundled, so a made-up icon is reported as a missing
 * export.
 */
const PREVIEW_ENTRY = "v2c-entry.js";

/**
 * The browser preview's entry: like src/main.js, but with an in-memory
 * router history that starts on `route` (the preview's own address means
 * nothing to the site).
 */
function previewEntry(files, route) {
  return `import { createApp } from "vue";
import { createRouter, createMemoryHistory } from "vue-router";
import App from "./src/App.vue";
${typeof files["src/router.js"] === "string" ? 'import { routes } from "./src/router.js";' : "const routes = [];"}

const app = createApp(App);
if (routes.length) {
  const router = createRouter({ history: createMemoryHistory(), routes });
  app.use(router);
  router.push(${JSON.stringify(route)});
  router.isReady().then(() => app.mount("#app"));
} else {
  app.mount("#app");
}
`;
}

function bundle(files, compiled, { forBrowser = false, route = "/" } = {}) {
  const entry = forBrowser ? PREVIEW_ENTRY : "src/main.js";
  return build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: forBrowser ? "iife" : "esm",
    minify: forBrowser,
    logLevel: "silent",
    define: {
      "process.env.NODE_ENV": '"production"',
      __VUE_OPTIONS_API__: "true",
      __VUE_PROD_DEVTOOLS__: "false",
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: "false",
    },
    plugins: [{
      name: "visual2code-vue-files",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /.*/ }, async (args) => {
          if (args.pluginData?.ownLookup || args.namespace === "file") return undefined;
          if (args.kind === "entry-point") return { path: entry, namespace: NAMESPACE };
          if (args.path.startsWith(".")) {
            const resolved = resolveLocal(files, args.importer, args.path);
            return resolved ? { path: resolved, namespace: NAMESPACE } : { errors: [{ text: `Cannot find "${args.path}" imported by ${args.importer}` }] };
          }
          const name = args.path.split("/")[0];
          if (!PACKAGES.has(name)) {
            return { errors: [{ text: `The package "${args.path}" isn't installed. Only Vue, vue-router (routing) and lucide-vue-next (icons) are available: write it without that package.` }] };
          }
          if (name === "vue" && !forBrowser) return { path: args.path, external: true };
          const target = name === "vue" ? "vue/dist/vue.runtime.esm-bundler.js" : args.path;
          const found = await pluginBuild.resolve(target, { kind: args.kind, resolveDir: SERVER_ROOT, pluginData: { ownLookup: true } });
          return found.errors.length ? { errors: found.errors } : { path: found.path };
        });
        pluginBuild.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => {
          if (args.path === PREVIEW_ENTRY) return { contents: previewEntry(files, route), loader: "js", resolveDir: "/" };
          if (args.path.endsWith(".css")) return { contents: "", loader: "empty" };
          if (args.path.endsWith(".vue")) {
            const result = compiled[args.path];
            return { contents: result.code, loader: result.lang, resolveDir: "/" };
          }
          return { contents: files[args.path], loader: "js", resolveDir: "/" };
        });
      },
    }],
  });
}

function compileAll(files) {
  const compiled = {};
  const errors = [];
  for (const [filePath, content] of Object.entries(files)) {
    if (!filePath.endsWith(".vue")) continue;
    compiled[filePath] = compileVueFile(filePath, content);
    errors.push(...compiled[filePath].errors);
  }
  return { compiled, errors };
}

/** The build check for Vue projects (same result shape as checkProject.js). */
export async function checkVueProject(files) {
  const { compiled, errors } = compileAll(files);
  if (!files["src/App.vue"]) errors.push({ file: "src/App.vue", line: null, column: null, message: "src/App.vue is missing" });
  if (errors.length) return { ok: false, errors: errors.slice(0, MAX_ERRORS) };
  try {
    await bundle(files, compiled);
    return { ok: true };
  } catch (error) {
    const problems = (error.errors ?? [{ text: error.message }]).map((e) => ({
      file: e.location?.file?.replace(new RegExp(`^${NAMESPACE}:`), "") ?? null,
      line: e.location?.line ?? null,
      column: e.location?.column ?? null,
      message: e.text,
    }));
    return { ok: false, errors: problems.slice(0, MAX_ERRORS) };
  }
}

/** A self-contained page for the server's headless browser (Vue bundled). */
export async function buildVuePreviewPage(files, { route = "/" } = {}) {
  const { compiled, errors } = compileAll(files);
  if (errors.length) throw new Error(errors.map((e) => `${e.file}: ${e.message}`).join("\n"));
  const result = await bundle(files, compiled, { forBrowser: true, route });
  const fontLinks = new Set();
  let css = "";
  for (const [filePath, content] of Object.entries(files)) {
    if (!filePath.startsWith("src/") || !filePath.endsWith(".css")) continue;
    for (const match of content.matchAll(FONT_IMPORT)) fontLinks.add(match[1]);
    css += `${content.replace(/@import\s+["']tailwindcss["'];?/g, "").replace(FONT_IMPORT, "")}\n`;
  }
  for (const entry of Object.values(compiled)) css += entry.css;
  const script = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
${STORAGE_SHIM}
${[...fontLinks].map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`).join("\n")}
<script src="${TAILWIND_BROWSER}"></script>
<style type="text/tailwindcss">${css.replace(/<\/style/gi, "<\\/style")}</style>
</head><body><div id="app"></div><script>${script}</script></body></html>`;
}

/** The SEO files of an export: like React's, mounted on #app from src/main.js. */
export function vueSeoFiles(files, settings, options) {
  return buildSeoFiles(settings, { ...options, mountId: "app", entry: "/src/main.js" });
}
