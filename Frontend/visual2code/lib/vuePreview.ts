import { transform } from "sucrase";
import { LINK_GUARD, STORAGE_SHIM, type PreviewBuild } from "./preview";

/**
 * In-browser preview of a Vue project. Each .vue file is compiled here
 * (template inlined as a render function, scoped styles tagged) with Vue's
 * own compiler, loaded only when a Vue project is opened (it's large). The
 * page then runs the modules with Vue and lucide-vue-next from esm.sh, in
 * the same sandboxed iframe as the other previews. Mirrors
 * Backend/src/stacks/vue.js.
 */

const VUE_VERSION = "3.5.46";
const LUCIDE_VUE_VERSION = "1.0.0";
const VUE_ROUTER_VERSION = "5.6.0";
const TAILWIND_BROWSER = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5";
const FONT_IMPORT = /@import\s+url\(\s*["']?(https:\/\/[^"')\s]+)["']?\s*\)\s*;?/g;

type Compiler = typeof import("@vue/compiler-sfc");
let compilerPromise: Promise<Compiler> | null = null;
// The browser build: the package's default entry is Node's, which pulls in
// optional server-side template engines.
const loadCompiler = () => (compilerPromise ??= import("@vue/compiler-sfc/dist/compiler-sfc.esm-browser.js") as Promise<Compiler>);

function embedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** A short stable id per file, for scoped styles. */
function shortId(path: string): string {
  let hash = 5381;
  for (let i = 0; i < path.length; i += 1) hash = ((hash * 33) ^ path.charCodeAt(i)) >>> 0;
  return hash.toString(16).padStart(8, "0").slice(0, 8);
}

type Compiled = { code: string; css: string; lang: "js" | "ts" };

function compileVueFile(compiler: Compiler, path: string, source: string): Compiled {
  const id = shortId(path);
  const { descriptor, errors } = compiler.parse(source, { filename: path });
  if (errors.length) throw errors[0];
  const scoped = descriptor.styles.some((style) => style.scoped);
  const scopeId = `data-v-${id}`;
  const lang = (descriptor.scriptSetup?.lang ?? descriptor.script?.lang) === "ts" ? "ts" : "js";
  let code: string;
  if (descriptor.script || descriptor.scriptSetup) {
    const script = compiler.compileScript(descriptor, {
      id,
      inlineTemplate: true,
      templateOptions: { scoped, compilerOptions: { scopeId: scoped ? scopeId : undefined } },
    });
    code = compiler.rewriteDefault(script.content, "__sfc__", lang === "ts" ? ["typescript"] : []);
  } else if (descriptor.template) {
    const template = compiler.compileTemplate({
      source: descriptor.template.content,
      filename: path,
      id,
      scoped,
      compilerOptions: { scopeId: scoped ? scopeId : undefined },
    });
    if (template.errors.length) throw template.errors[0];
    code = `${template.code}\nconst __sfc__ = { render };`;
  } else {
    throw new Error("The component has no <template> or <script>");
  }
  if (scoped) code += `\n__sfc__.__scopeId = ${JSON.stringify(scopeId)};`;
  code += "\nexport default __sfc__;\n";
  let css = "";
  for (const style of descriptor.styles) {
    const compiled = compiler.compileStyle({ source: style.content, filename: path, id: scopeId, scoped: style.scoped });
    if (compiled.errors.length) throw compiled.errors[0];
    css += `${compiled.code}\n`;
  }
  return { code, css, lang };
}

const message = (error: unknown) => {
  const e = error as { message?: string; loc?: { start?: { line?: number } } };
  return `${e?.loc?.start?.line ? `line ${e.loc.start.line}: ` : ""}${e?.message ?? String(error)}`;
};

export async function buildVuePreview(files: Record<string, string>, route = "/"): Promise<PreviewBuild> {
  // Sites with several pages list them in src/router.js; the preview runs
  // them with an in-memory history that starts on `route`.
  const usesRouter = /\bpath\s*:/.test(files["src/router.js"] ?? "") || Object.values(files).some((content) => /from\s+["']vue-router["']/.test(content));
  const compiler = await loadCompiler();
  const modules: Record<string, string> = {};
  const errors: string[] = [];
  let css = "";
  const fontLinks = new Set<string>();

  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith("src/") || path === "src/main.js") continue;
    if (path.endsWith(".css")) {
      for (const match of content.matchAll(FONT_IMPORT)) fontLinks.add(match[1]);
      css += `${content.replace(/@import\s+["']tailwindcss["'];?/g, "").replace(FONT_IMPORT, "")}\n`;
      continue;
    }
    try {
      if (path.endsWith(".vue")) {
        const compiled = compileVueFile(compiler, path, content);
        css += compiled.css;
        modules[path] = transform(compiled.code, { transforms: compiled.lang === "ts" ? ["imports", "typescript"] : ["imports"], production: true, filePath: path }).code;
      } else if (path.endsWith(".js")) {
        modules[path] = transform(content, { transforms: ["imports"], production: true, filePath: path }).code;
      }
    } catch (error) {
      errors.push(`${path}: ${message(error)}`);
    }
  }

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${STORAGE_SHIM}
${LINK_GUARD}
<script src="${TAILWIND_BROWSER}"></script>
${[...fontLinks].map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}" />`).join("\n")}
<style type="text/tailwindcss">${css.replace(/<\/style/gi, "<\\/style")}</style>
<style>
  #v2c-error { position: fixed; inset: auto 0 0 0; max-height: 50%; overflow: auto; margin: 0;
    padding: 12px 16px; background: #fef2f2; color: #991b1b; border-top: 1px solid #fecaca;
    font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; z-index: 2147483647; }
</style>
</head>
<body>
<div id="app"></div>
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
    const [Vue, LucideVue, VueRouter] = await Promise.all([
      import("https://esm.sh/vue@${VUE_VERSION}"),
      import("https://esm.sh/lucide-vue-next@${LUCIDE_VUE_VERSION}?deps=vue@${VUE_VERSION}"),
      ${usesRouter ? `import("https://esm.sh/vue-router@${VUE_ROUTER_VERSION}?deps=vue@${VUE_VERSION}")` : "null"},
    ]);
    const sources = ${embedJson(modules)};
    const external = { vue: Vue, "lucide-vue-next": LucideVue, ...(VueRouter ? { "vue-router": VueRouter } : {}) };
    const cache = {};
    const dirname = (p) => p.slice(0, p.lastIndexOf("/"));
    const join = (base, rel) => {
      const parts = base.split("/");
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
        if (spec in external) return external[spec];
        if (!spec.startsWith(".")) throw new Error('Package "' + spec + '" is not available in the preview (imported by ' + path + ")");
        const base = join(dirname(path), spec);
        if (base.endsWith(".css")) return {};
        for (const candidate of [base, base + ".vue", base + ".js", base + "/index.vue", base + "/index.js"]) {
          if (candidate in sources) return load(candidate);
        }
        throw new Error('Cannot find "' + spec + '" imported by ' + path);
      };
      new Function("require", "module", "exports", sources[path] + "\\n//# sourceURL=" + path)(require, module, module.exports);
      return module.exports;
    };

    const App = load("src/App.vue").default;
    const app = Vue.createApp(App);
    app.config.errorHandler = (error) => report(error?.stack || String(error));
    const routes = sources["src/router.js"] ? load("src/router.js").routes || [] : [];
    if (VueRouter && routes.length) {
      const router = VueRouter.createRouter({ history: VueRouter.createMemoryHistory(), routes });
      app.use(router);
      router.push(${embedJson(route)});
      await router.isReady();
    }
    app.mount("#app");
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
