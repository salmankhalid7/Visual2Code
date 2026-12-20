import { transform } from "sucrase";
import { LINK_GUARD, STORAGE_SHIM, type PreviewBuild } from "./preview";

/**
 * In-browser preview of an Angular project. Each .ts file is compiled here
 * with Sucrase and run by the same tiny module loader as the other
 * previews; Angular's own JIT compiler (loaded with the rest of Angular
 * from esm.sh) builds the templates in the page, so no Angular build step
 * is needed. Mirrors Backend/src/stacks/angular.js.
 */

const ANGULAR_VERSION = "22.3.0";
const RXJS_VERSION = "7.8.2";
const TAILWIND_BROWSER = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5";
const FONT_IMPORT = /@import\s+url\(\s*["']?(https:\/\/[^"')\s]+)["']?\s*\)\s*;?/g;

function embedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const escapeStyle = (css: string) => css.replace(/<\/style/gi, "<\\/style");

/**
 * Walks TypeScript source, skipping over strings, template literals,
 * comments and regular expressions, and calls `at` for every other
 * character. Returns the index just past the end.
 */
function scan(source: string, from: number, at: (index: number, char: string) => number | void): number {
  let i = from;
  let previous = "";
  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      i = end < 0 ? source.length : end;
      continue;
    }
    if (char === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      i += 1;
      while (i < source.length && source[i] !== char) i += source[i] === "\\" ? 2 : 1;
      i += 1;
      previous = char;
      continue;
    }
    if (char === "`") {
      i += 1;
      let depth = 0;
      while (i < source.length) {
        if (source[i] === "\\") { i += 2; continue; }
        if (source[i] === "$" && source[i + 1] === "{") { depth += 1; i += 2; continue; }
        if (depth > 0 && source[i] === "}") { depth -= 1; i += 1; continue; }
        if (depth === 0 && source[i] === "`") break;
        i += 1;
      }
      i += 1;
      previous = "`";
      continue;
    }
    // A "/" here starts a regular expression only where a value may begin.
    if (char === "/" && /[(,=:[!&|?{};+\-*%~^]/.test(previous)) {
      i += 1;
      let inClass = false;
      while (i < source.length) {
        if (source[i] === "\\") { i += 2; continue; }
        if (source[i] === "[") inClass = true;
        else if (source[i] === "]") inClass = false;
        else if (source[i] === "/" && !inClass) break;
        else if (source[i] === "\n") break;
        i += 1;
      }
      i += 1;
      previous = "/";
      continue;
    }
    const jump = at(i, char);
    if (typeof jump === "number") { i = jump; continue; }
    if (!/\s/.test(char)) previous = char;
    i += 1;
  }
  return i;
}

/** The index just past the `(…)` that starts at `open`, or -1. */
function endOfParens(source: string, open: number): number {
  let depth = 0;
  let end = -1;
  scan(source, open, (index, char) => {
    if (char === "(") depth += 1;
    else if (char === ")") {
      depth -= 1;
      if (depth === 0) { end = index + 1; return source.length; }
    }
  });
  return end;
}

const AFTER_DECORATORS = /^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;

/**
 * Rewrites Angular's class decorators into plain calls:
 *
 *   @Component({ … }) export class Hero {}
 *   -> export class Hero {}  …and, at the end of the file, Component({ … })(Hero);
 *
 * Sucrase leaves decorator syntax untouched, and native decorators don't
 * behave the way Angular's do, so the decorators would never run. Calling
 * them at the end of the module is the behaviour Angular expects, and the
 * module's own classes all exist by then. Decorators on fields or methods
 * are left alone: the build check tells the AI to use signal inputs
 * instead, so they never reach a preview.
 */
export function rewriteClassDecorators(source: string): string {
  const pieces: string[] = [];
  const calls: string[] = [];
  let copied = 0;

  scan(source, 0, (index, char) => {
    if (char !== "@") return;
    const identifier = /^@([A-Za-z_$][\w$.]*)\s*\(/.exec(source.slice(index, index + 200));
    if (!identifier) return;
    // Collect this decorator and any that follow it.
    const decorators: string[] = [];
    let at = index;
    while (at < source.length) {
      const match = /^@([A-Za-z_$][\w$.]*)\s*\(/.exec(source.slice(at, at + 200));
      if (!match) break;
      const open = at + match[0].length - 1;
      const close = endOfParens(source, open);
      if (close < 0) break;
      decorators.push(source.slice(at + 1, close));
      at = close;
      while (at < source.length && /\s/.test(source[at])) at += 1;
    }
    const target = AFTER_DECORATORS.exec(source.slice(at));
    if (decorators.length === 0 || !target) return;
    pieces.push(source.slice(copied, index));
    copied = at;
    // Applied bottom-up, as TypeScript's own decorators are.
    for (const decorator of [...decorators].reverse()) calls.push(`(0, ${decorator})(${target[1]});`);
    return at;
  });

  if (calls.length === 0) return source;
  pieces.push(source.slice(copied));
  return `${pieces.join("")}\n${calls.join("\n")}\n`;
}

/** Builds the preview page for an Angular project at `route`. */
export function buildAngularPreview(files: Record<string, string>, route = "/"): PreviewBuild {
  const modules: Record<string, string> = {};
  const errors: string[] = [];
  const fontLinks = new Set<string>();
  let css = "";

  for (const [path, content] of Object.entries(files)) {
    if (!path.startsWith("src/")) continue;
    if (path.endsWith(".css")) {
      for (const match of content.matchAll(FONT_IMPORT)) fontLinks.add(match[1]);
      css += `${content.replace(/@import\s+["']tailwindcss["'];?/g, "").replace(FONT_IMPORT, "")}\n`;
      continue;
    }
    if (!path.endsWith(".ts")) continue;
    try {
      modules[path] = transform(rewriteClassDecorators(content), {
        transforms: ["typescript", "imports"],
        preserveDynamicImport: true,
        filePath: path,
      }).code;
    } catch (error) {
      errors.push(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  const hasRoutes = typeof files["src/routes.ts"] === "string";
  const packages = ["@angular/core", "@angular/common", "@angular/compiler", "@angular/platform-browser", "@angular/router", "rxjs", "rxjs/operators"];
  const importMap = {
    imports: Object.fromEntries([
      ...["core", "common", "compiler", "platform-browser", "router"].flatMap((name) => [
        [`@angular/${name}`, `https://esm.sh/@angular/${name}@${ANGULAR_VERSION}`],
        [`@angular/${name}/`, `https://esm.sh/@angular/${name}@${ANGULAR_VERSION}/`],
      ]),
      ["rxjs", `https://esm.sh/rxjs@${RXJS_VERSION}`],
      ["rxjs/", `https://esm.sh/rxjs@${RXJS_VERSION}/`],
    ]),
  };

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
${STORAGE_SHIM}
${LINK_GUARD}
<script type="importmap">${embedJson(importMap)}</script>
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
<app-root></app-root>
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
    // @angular/compiler first: it is what lets Angular build the templates
    // in the page, with no build step.
    await import("@angular/compiler");
    const names = ${embedJson(packages)};
    const loaded = await Promise.all(names.map((name) => import(/* webpackIgnore: true */ name)));
    const external = Object.fromEntries(names.map((name, index) => [name, loaded[index]]));
    const core = external["@angular/core"];
    const common = external["@angular/common"];
    const platform = external["@angular/platform-browser"];
    const router = external["@angular/router"];

    const sources = ${embedJson(modules)};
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
      for (const candidate of [base, base + ".ts", base + "/index.ts"]) {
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

    const AppComponent = load("src/app.component.ts").AppComponent;
    if (typeof AppComponent !== "function") throw new Error("src/app.component.ts must export a class called AppComponent");
    const routes = ${hasRoutes ? 'load("src/routes.ts").routes || []' : "[]"};

    // The address this preview shows. Not a subclass of Angular's
    // LocationStrategy: Angular passes that class's own factory down to
    // subclasses, which would quietly bring back the strategy that reads an
    // address bar the preview hasn't got.
    class MemoryLocationStrategy {
      constructor() { this.current = ${embedJson(route)}; }
      path() { return this.current; }
      prepareExternalUrl(internal) { return internal; }
      getState() { return null; }
      pushState(state, title, url) { this.current = url; }
      replaceState(state, title, url) { this.current = url; }
      forward() {}
      back() {}
      historyGo() {}
      getBaseHref() { return "/"; }
      onPopState() {}
    }

    await platform.bootstrapApplication(AppComponent, {
      providers: [
        core.provideZonelessChangeDetection(),
        ...(routes.length
          ? [router.provideRouter(routes), { provide: common.LocationStrategy, useFactory: () => new MemoryLocationStrategy() }]
          : []),
      ],
    });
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
