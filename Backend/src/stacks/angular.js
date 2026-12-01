import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { STORAGE_SHIM } from "../generation/renderPreview.js";
import { buildSeoFiles, spaPageFiles } from "../seo/seoFiles.js";

/**
 * The Angular stack: standalone components with signals, written in
 * TypeScript, built with Vite through @analogjs/vite-plugin-angular (so
 * exports behave like the other stacks: `vite build` into dist/).
 *
 * Previews compile the project with esbuild and let Angular's own JIT
 * compiler build the templates in the browser (@angular/compiler is
 * bundled in), so no Angular build step is needed to show a page. Routing
 * in a preview uses the in-memory location below, because the preview's own
 * address means nothing to the site.
 */

const TAILWIND_BROWSER = "https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5";
const FONT_IMPORT = /@import\s+url\(\s*["']?(https:\/\/[^"')\s]+)["']?\s*\)\s*;?/g;
const SERVER_ROOT = path.dirname(fileURLToPath(new URL("../../package.json", import.meta.url)));
const NAMESPACE = "v2c-ng";
const MAX_ERRORS = 20;

const ANGULAR_VERSION = "^22.3.0";
// Angular 22 needs TypeScript 6; the export's build fails on anything else.
const TYPESCRIPT_VERSION = "^6.0.3";
const PACKAGE_PREFIXES = ["@angular/", "rxjs"];

const DEFAULT_ROUTES = `import type { Routes } from "@angular/router";

// The site's pages, for the router: one { path, component } per page, e.g.
//   { path: "", component: HomeComponent },
//   { path: "about", component: AboutComponent },
// A one-page site keeps this empty and has the page in src/app.component.ts.
export const routes: Routes = [];
`;

// esbuild only strips types; Angular's decorators must still run, in their
// original ("legacy") form, which is what Angular's JIT compiler expects.
const TSCONFIG_RAW = {
  compilerOptions: {
    target: "ES2022",
    experimentalDecorators: true,
    // With true, class fields are defined rather than assigned, which
    // breaks Angular's field initialisers.
    useDefineForClassFields: false,
  },
};

export const ANGULAR_SCAFFOLD = Object.freeze({
  "package.json": `{
  "name": "visual2code-app",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview"
  },
  "dependencies": {
    "@angular/common": "${ANGULAR_VERSION}",
    "@angular/core": "${ANGULAR_VERSION}",
    "@angular/platform-browser": "${ANGULAR_VERSION}",
    "@angular/router": "${ANGULAR_VERSION}",
    "rxjs": "^7.8.2"
  },
  "devDependencies": {
    "@analogjs/vite-plugin-angular": "^3.0.1",
    "@angular/build": "${ANGULAR_VERSION}",
    "@angular/compiler": "${ANGULAR_VERSION}",
    "@tailwindcss/vite": "^4.3.5",
    "tailwindcss": "^4.3.5",
    "typescript": "${TYPESCRIPT_VERSION}",
    "vite": "^8.4.0"
  }
}
`,
  "vite.config.ts": `import { defineConfig } from "vite";
import angular from "@analogjs/vite-plugin-angular";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [angular(), tailwindcss()],
});
`,
  "tsconfig.json": `{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "bundler",
    "strict": true,
    "skipLibCheck": true,
    "experimentalDecorators": true,
    "useDefineForClassFields": false,
    "types": []
  },
  "include": ["src"]
}
`,
  "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Visual2Code app</title>
  </head>
  <body>
    <app-root></app-root>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`,
  "src/main.ts": `import { provideZonelessChangeDetection } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { provideRouter } from "@angular/router";
import { AppComponent } from "./app.component";
import { routes } from "./routes";
import "./index.css";

bootstrapApplication(AppComponent, {
  providers: [provideZonelessChangeDetection(), ...(routes.length ? [provideRouter(routes)] : [])],
});
`,
  "src/routes.ts": DEFAULT_ROUTES,
  "src/index.css": `@import "tailwindcss";
`,
  ".gitignore": `node_modules
dist
`,
});

const PROTECTED = new Set(["package.json", "vite.config.ts", "tsconfig.json", "index.html", "src/main.ts", ".gitignore"]);
const EXTENSIONS = new Set([".ts", ".css"]);

export const ANGULAR_FILE_RULES = Object.freeze({
  id: "angular",
  protectedPaths: PROTECTED,
  pathProblem(filePath) {
    if (!filePath.startsWith("src/")) return "path is not allowed";
    if (!EXTENSIONS.has(path.posix.extname(filePath))) return "type is not allowed";
    return null;
  },
  required: Object.freeze(["src/app.component.ts", "src/index.css", "src/routes.ts"]),
  appFile: "src/app.component.ts",
  isSource: (filePath) => filePath.startsWith("src/") && !PROTECTED.has(filePath),
  fixup(files) {
    if (files["src/app.component.ts"] && typeof files["src/routes.ts"] !== "string") files["src/routes.ts"] = DEFAULT_ROUTES;
    if (typeof files["src/index.css"] === "string" && !/@import\s+["']tailwindcss["']/.test(files["src/index.css"])) {
      files["src/index.css"] = `@import "tailwindcss";\n\n${files["src/index.css"]}`;
    }
    return files;
  },
});

export const ANGULAR_PROMPT_PARTS = Object.freeze({
  name: "Angular",
  stack: `- Angular 22 standalone components in TypeScript (.ts), built with Vite.
- Every component is standalone: @Component({ selector: "app-thing", imports: [...], template: \`…\` }) with the template written inline as a backtick string in the decorator. Do not use NgModules, and do not use templateUrl or styleUrls (no separate .html or component .css files).
- State uses signals: signal(), computed(), and set()/update() to change them. The app runs zoneless, so plain fields changed in an event handler will NOT update the page: anything that changes must be a signal.
- Control flow uses the built-in blocks @if, @for (with track) and @switch, never *ngIf or *ngFor.
- Tailwind CSS v4 utility classes for all styling. src/index.css already contains @import "tailwindcss".
- Icons: write small inline <svg> elements (24x24, fill="none", stroke="currentColor", stroke-width="2", stroke-linecap="round"), in the style of Lucide. No icon package is installed.
- Routing: @angular/router is installed. src/main.ts turns it on when src/routes.ts lists pages.
- No other npm packages are installed, and you cannot add any.`,
  stylesheet: "src/index.css",
  structure: `- Split the page into a few components in src/components/ where it helps readability, one component per file (src/components/hero.component.ts, exporting HeroComponent), and list them in the parent's imports: [HeroComponent]. Use class="…" for Tailwind, [class] or [attr.…] only for values worked out in code, and (click) for events. Do not add services or features the reference does not need.
- Several pages: only when the user asks for more than one page, or the reference images are labelled as different pages. Then write one component per page in src/pages/ (src/pages/home.component.ts exporting HomeComponent, src/pages/about.component.ts exporting AboutComponent…), list them in src/routes.ts as export const routes: Routes = [{ path: "", component: HomeComponent }, { path: "about", component: AboutComponent }] (the home page is "" and other paths have NO leading slash, in lowercase with hyphens), and make src/app.component.ts the shared header and footer around <router-outlet />, with imports: [RouterOutlet, RouterLink]. Link pages with <a routerLink="/about">, never href for the site's own pages. A one-page site keeps export const routes: Routes = [] in src/routes.ts and has the page in src/app.component.ts.`,
  appFile: "src/app.component.ts",
  output: `- src/app.component.ts is required: it must export a class AppComponent whose selector is "app-root". src/routes.ts must keep exporting routes.
- Paths must be under src/. Allowed extensions: .ts, .css.
- Do not write package.json, vite.config.ts, tsconfig.json, index.html or src/main.ts.`,
  keep: ["src/app.component.ts", "src/index.css", "src/routes.ts"],
  repairHint: "Use only Angular and its router: no other packages are installed. Keep every component standalone with an inline template, use signals for anything that changes, and @if/@for instead of *ngIf/*ngFor.",
});

function resolveLocal(files, importer, specifier) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
  return [base, `${base}.ts`, `${base}/index.ts`].find((candidate) => Object.hasOwn(files, candidate)) ?? null;
}

const PREVIEW_ENTRY = "v2c-entry.ts";

/**
 * The preview's entry: like src/main.ts, but the router is told where it is
 * instead of reading the address bar (the preview has none to speak of).
 */
function previewEntry(files, route) {
  const hasRoutes = typeof files["src/routes.ts"] === "string";
  return `import "@angular/compiler";
import { LocationStrategy } from "@angular/common";
import { provideZonelessChangeDetection } from "@angular/core";
import { bootstrapApplication } from "@angular/platform-browser";
import { provideRouter } from "@angular/router";
import { AppComponent } from "./src/app.component";
${hasRoutes ? 'import { routes } from "./src/routes";' : "const routes = [];"}

// The address this preview shows, with no history and no address bar.
// It deliberately does NOT extend LocationStrategy: an Angular class that
// is provided in the root injector passes its own factory on to subclasses,
// so extending it would quietly give us Angular's usual strategy, which
// reads an address bar the preview hasn't got.
class MemoryLocationStrategy {
  constructor() { this.current = ${JSON.stringify(route)}; }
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

bootstrapApplication(AppComponent, {
  providers: [
    provideZonelessChangeDetection(),
    ...(routes.length ? [provideRouter(routes), { provide: LocationStrategy, useFactory: () => new MemoryLocationStrategy() }] : []),
  ],
}).catch((error) => {
  document.body.innerHTML = '<pre style="color:#991b1b;padding:16px;white-space:pre-wrap"></pre>';
  document.body.firstChild.textContent = String(error && error.message ? error.message : error);
  throw error;
});
`;
}

/**
 * Bundles the project in memory. `forBrowser` bundles Angular itself (for
 * the headless browser, JIT compiler included); otherwise Angular stays
 * external, which is much faster and is all the build check needs.
 */
function bundle(files, { forBrowser = false, route = "/" } = {}) {
  const entry = forBrowser ? PREVIEW_ENTRY : "src/main.ts";
  return build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: forBrowser ? "iife" : "esm",
    minify: forBrowser,
    logLevel: "silent",
    tsconfigRaw: TSCONFIG_RAW,
    define: { "process.env.NODE_ENV": '"production"', ngDevMode: "false", ngJitMode: "true" },
    plugins: [{
      name: "visual2code-angular-files",
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /.*/ }, async (args) => {
          if (args.pluginData?.ownLookup || args.namespace === "file") return undefined;
          if (args.kind === "entry-point") return { path: entry, namespace: NAMESPACE };
          if (args.path.startsWith(".")) {
            const resolved = resolveLocal(files, args.importer, args.path);
            return resolved ? { path: resolved, namespace: NAMESPACE } : { errors: [{ text: `Cannot find "${args.path}" imported by ${args.importer}` }] };
          }
          if (!PACKAGE_PREFIXES.some((prefix) => args.path === prefix || args.path.startsWith(prefix))) {
            return { errors: [{ text: `The package "${args.path}" isn't installed. Only Angular and its router are available: write it without that package.` }] };
          }
          if (!forBrowser) return { path: args.path, external: true };
          const found = await pluginBuild.resolve(args.path, { kind: args.kind, resolveDir: SERVER_ROOT, pluginData: { ownLookup: true } });
          return found.errors.length ? { errors: found.errors } : { path: found.path };
        });
        pluginBuild.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => {
          if (args.path === PREVIEW_ENTRY) return { contents: previewEntry(files, route), loader: "ts", resolveDir: "/" };
          if (args.path.endsWith(".css")) return { contents: "", loader: "empty" };
          return { contents: files[args.path], loader: "ts", resolveDir: "/" };
        });
      },
    }],
  });
}

function problemsOf(error) {
  return (error.errors ?? [{ text: error.message }]).map((e) => ({
    file: e.location?.file?.replace(new RegExp(`^${NAMESPACE}:`), "") ?? null,
    line: e.location?.line ?? null,
    column: e.location?.column ?? null,
    message: e.text,
  }));
}

// The mistakes an AI most often makes in Angular, which esbuild can't see
// because they are inside the template string or only wrong at runtime.
const TEMPLATE_PROBLEMS = [
  { pattern: /\*ngIf[\s=]/, message: 'Use the @if block instead of *ngIf, e.g. @if (open()) { … } @else { … }.' },
  { pattern: /\*ngFor[\s=]/, message: 'Use the @for block instead of *ngFor, e.g. @for (item of items(); track item.id) { … }.' },
  { pattern: /\btemplateUrl\s*:/, message: "Write the template inline in the decorator (template: `…`): separate .html files aren't part of this project." },
  { pattern: /\bstyleUrls?\s*:/, message: "Style with Tailwind classes in the template: separate stylesheet files aren't part of this project." },
  { pattern: /@NgModule\b/, message: "Use standalone components, not NgModules." },
  { pattern: /@Input\s*\(/, message: "Use a signal input instead of @Input(): name = input<string>() (imported from @angular/core)." },
  { pattern: /@Output\s*\(/, message: "Use output() instead of @Output(): saved = output<string>() (imported from @angular/core)." },
  { pattern: /@(ViewChild|ContentChild|HostBinding|HostListener)\s*\(/, message: "Use the signal-based API instead of that decorator: viewChild(), contentChild(), or host: { … } in the @Component decorator." },
];

/** The build check for Angular projects (same result shape as checkProject.js). */
export async function checkAngularProject(files) {
  const errors = [];
  if (!files["src/app.component.ts"]) {
    errors.push({ file: "src/app.component.ts", line: null, column: null, message: "src/app.component.ts is missing" });
  } else if (!/\bclass\s+AppComponent\b/.test(files["src/app.component.ts"])) {
    errors.push({ file: "src/app.component.ts", line: null, column: null, message: "src/app.component.ts must export a class called AppComponent" });
  }
  for (const [filePath, content] of Object.entries(files)) {
    if (!filePath.endsWith(".ts") || PROTECTED.has(filePath)) continue;
    for (const { pattern, message } of TEMPLATE_PROBLEMS) {
      const index = content.search(pattern);
      if (index >= 0) errors.push({ file: filePath, line: content.slice(0, index).split("\n").length, column: null, message });
    }
  }
  if (errors.length) return { ok: false, errors: errors.slice(0, MAX_ERRORS) };
  try {
    await bundle(files);
    return { ok: true };
  } catch (error) {
    return { ok: false, errors: problemsOf(error).slice(0, MAX_ERRORS) };
  }
}

/** A self-contained page for the server's headless browser (Angular bundled). */
export async function buildAngularPreviewPage(files, { route = "/" } = {}) {
  let result;
  try {
    result = await bundle(files, { forBrowser: true, route });
  } catch (error) {
    throw new Error(problemsOf(error).map((e) => `${e.file ?? "project"}: ${e.message}`).join("\n"));
  }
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
${[...fontLinks].map((href) => `<link rel="stylesheet" href="${escapeHtml(href)}" />`).join("\n")}
<script src="${TAILWIND_BROWSER}"></script>
<style type="text/tailwindcss">${css.replace(/<\/style/gi, "<\\/style")}</style>
</head><body><app-root></app-root><script>${script}</script></body></html>`;
}

function escapeHtml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** The SEO files of an export: the page lives inside <app-root>. */
export function angularSeoFiles(files, settings, options) {
  return {
    ...buildSeoFiles(settings, { ...options, mountTag: "app-root", entry: "/src/main.ts" }),
    ...spaPageFiles(settings, options.pages ?? [], { packageJson: files["package.json"] }),
  };
}
