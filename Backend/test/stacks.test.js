import test from "node:test";
import assert from "node:assert/strict";
import { STACKS, projectStackInfo, stackChoices, stackOfProject, stackPending } from "../src/stacks/index.js";
import { HTML_FILE_RULES, checkHtmlProject, htmlSeoFiles } from "../src/stacks/html.js";
import { VUE_FILE_RULES, checkVueProject, compileVueFile } from "../src/stacks/vue.js";
import { chooseStack, parseStackChoice } from "../src/stacks/choose.js";
import { GeneratedOutputError, applyModelEdit, normaliseGeneratedPath, splitSourceFiles, validateSourceFiles } from "../src/generation/parseFiles.js";
import { runGeneration } from "../src/generation/pipeline.js";
import { createMockProvider } from "../src/ai/providers/mock.js";
import { editSystemPromptFor, systemPromptFor } from "../src/generation/prompt.js";
import { defaultSeoSettings } from "../src/seo/seoSettings.js";

const page = (body, head = '<title>T</title>\n<link rel="stylesheet" href="/src/style.css" />') =>
  `<!doctype html>\n<html lang="en">\n<head>\n${head}\n</head>\n<body>${body}</body>\n</html>\n`;

test("HTML stack: pages at the top level, scripts and styles in src/", () => {
  for (const ok of ["index.html", "about.html", "src/main.js", "src/lib/menu.js", "src/style.css"]) {
    assert.equal(normaliseGeneratedPath(ok, HTML_FILE_RULES), ok);
  }
  for (const bad of ["pages/about.html", "src/App.jsx", "package.json.html.exe", "../index.html", "src/x.ts", "public/a.js"]) {
    assert.throws(() => normaliseGeneratedPath(bad, HTML_FILE_RULES), GeneratedOutputError, bad);
  }
  // React's rules refuse what HTML allows, and the other way round.
  assert.throws(() => normaliseGeneratedPath("index.html"), GeneratedOutputError);
});

test("HTML stack: required files, the stylesheet link and Tailwind import are kept", () => {
  assert.throws(() => validateSourceFiles({ "src/style.css": "" }, { complete: true, rules: HTML_FILE_RULES }), /index.html/);
  const fixed = validateSourceFiles({ "index.html": page("<h1>Hi</h1>", ""), "src/style.css": "body{}" }, { complete: true, rules: HTML_FILE_RULES });
  assert.match(fixed["index.html"], /<link rel="stylesheet" href="\/src\/style.css" \/>\s*<\/head>/);
  assert.match(fixed["src/style.css"], /^@import "tailwindcss";/);
  assert.throws(() => validateSourceFiles({ "vite.config.js": "x", "index.html": page("") }, { rules: HTML_FILE_RULES }), /cannot be changed/);

  const { source, scaffold } = splitSourceFiles({ ...STACKS.html.scaffold, "index.html": page("") }, HTML_FILE_RULES);
  assert.deepEqual(Object.keys(source).sort(), ["index.html", "src/style.css"]);
  assert.deepEqual(Object.keys(scaffold).sort(), [".gitignore", "package.json", "src/motion.js", "vite.config.js"]);
  assert.throws(() => validateSourceFiles({ "src/motion.js": "x", "index.html": page("") }, { rules: HTML_FILE_RULES }), /cannot be changed/, "the animation file is fixed");
  const edit = applyModelEdit(source, '<file path="about.html">' + page("<h1>About</h1>") + "</file>", HTML_FILE_RULES);
  assert.deepEqual(edit.changed, ["about.html"]);
});

test("HTML check: missing files, broken scripts and packages are reported", async () => {
  const files = {
    ...STACKS.html.scaffold,
    "index.html": page('<a href="about.html">About</a><a href="https://x.example">x</a><a href="#top">top</a><script type="module" src="/src/main.js"></script>'),
    "about.html": page("<h1>About</h1>"),
    "src/main.js": 'import { open } from "./menu.js";\nopen();\n',
    "src/menu.js": "export function open() {}\n",
  };
  assert.deepEqual(await checkHtmlProject(files), { ok: true });

  const broken = await checkHtmlProject({
    ...files,
    "index.html": files["index.html"].replace("about.html", "contact.html"),
    "src/main.js": 'import confetti from "canvas-confetti";\nconst = 1;\n',
  });
  assert.equal(broken.ok, false);
  const messages = broken.errors.map((e) => e.message).join("\n");
  assert.match(messages, /Links to contact.html, which doesn't exist/);
  assert.ok(broken.errors.some((e) => e.file === "src/main.js"), messages);

  const noIndex = await checkHtmlProject({ ...STACKS.html.scaffold, "about.html": page("") });
  assert.match(noIndex.errors[0].message, /index.html is missing/);
});

test("HTML export: every page gets the SEO tags; its own title is kept on other pages", () => {
  const settings = { ...defaultSeoSettings({ name: "Bloom" }), title: "Bloom Bakery", description: "Fresh bread.", url: "https://bloom.example" };
  const out = htmlSeoFiles({
    "index.html": page("<h1>Home</h1>", '<title>Old</title><meta name="description" content="old" /><link rel="stylesheet" href="/src/style.css" />'),
    "about.html": page("<h1>About</h1>", "<title>About us</title>").replace('lang="en"', 'lang="xx"'),
    "src/style.css": "",
  }, settings, { socialImagePath: "/og-image.jpg" });
  assert.match(out["index.html"], /<title>Bloom Bakery<\/title>/);
  assert.doesNotMatch(out["index.html"], /<title>Old<\/title>|content="old"/);
  assert.match(out["index.html"], /href="\/src\/style.css"/, "the page's own links stay");
  assert.match(out["index.html"], /<link rel="canonical" href="https:\/\/bloom.example\/" \/>/);
  assert.match(out["about.html"], /<title>About us<\/title>/);
  assert.match(out["about.html"], /<link rel="canonical" href="https:\/\/bloom.example\/about.html" \/>/);
  assert.match(out["about.html"], /<html lang="en">/);
  assert.match(out["public/sitemap.xml"], /bloom.example\/about.html/);
  assert.ok(out["public/robots.txt"] && out["public/favicon.svg"]);
});

test("prompts: each stack gets its own instructions on the shared rules", () => {
  const html = systemPromptFor(STACKS.html.prompt);
  assert.match(html, /HTML, CSS and JavaScript code/);
  assert.match(html, /<file path="index.html">/);
  assert.match(html, /Exactly one <h1>/, "shared SEO rules");
  assert.doesNotMatch(html, /lucide-react/);
  assert.match(editSystemPromptFor(STACKS.html.prompt), /Never delete index.html or src\/style.css/);
  assert.match(systemPromptFor(STACKS.react.prompt), /lucide-react/);
});

test("a whole HTML generation with the demo AI", async () => {
  const result = await runGeneration({ provider: createMockProvider(), stack: STACKS.html, base: null, images: [], prompt: "a bakery" });
  assert.deepEqual(Object.keys(result.files).sort(), [".gitignore", "index.html", "package.json", "src/main.js", "src/motion.js", "src/style.css", "vite.config.js"]);
  assert.match(result.files["index.html"], /<script type="module" src="\/src\/motion\.js"><\/script>\s*<\/body>/, "every page loads the animation file");
  assert.equal(result.pipeline.repairs, 0);
  const preview = await STACKS.html.previewPage(result.files);
  assert.match(preview, /tailwindcss\/browser/);
  assert.doesNotMatch(preview, /src="\/src\/main.js"/, "scripts are inlined");
  assert.match(preview, /Hello!/);
  assert.match(preview, /\[data-reveal\]/, "the preview runs the animations too");
});

test("beginner mode: the AI's answer picks the stack; unclear answers fall back to HTML", async () => {
  assert.equal(parseStackChoice("react"), "react");
  assert.equal(parseStackChoice("I'd go with HTML."), "html");
  assert.equal(parseStackChoice("vue"), null);

  const calls = [];
  const onCall = async (call) => calls.push(call.purpose);
  assert.equal((await chooseStack({ provider: createMockProvider(), prompt: "a dashboard with a login", onCall })).stack.id, "react");
  assert.equal((await chooseStack({ provider: createMockProvider(), prompt: "a bakery landing page", onCall })).stack.id, "html");
  assert.deepEqual(calls, ["choose_stack", "choose_stack"], "the choice is billed like any call");

  const failing = { name: "x", async generate() { throw new Error("down"); } };
  assert.deepEqual(await chooseStack({ provider: failing, prompt: "x" }), { stack: STACKS.html, backend: false, reason: "fallback" });
});

test("projects: stack info and choices", () => {
  assert.equal(stackOfProject({ framework: "VANILLA" }).id, "html");
  assert.equal(stackOfProject({ framework: "VUE" }).id, "vue");
  assert.equal(stackOfProject({ framework: "ANGULAR" }).id, "angular");
  assert.equal(stackOfProject({ framework: "NOPE" }).id, "react", "an unavailable stack falls back to React");
  const noBackend = { backend: "none", backendChosenBy: "user" };
  assert.deepEqual(projectStackInfo({ framework: "REACT", settings: { stack: { mode: "auto", chosenBy: null } } }), { stack: "auto", stackChosenBy: null, ...noBackend });
  assert.deepEqual(projectStackInfo({ framework: "VANILLA", settings: { stack: { mode: "auto", chosenBy: "ai" } } }), { stack: "html", stackChosenBy: "ai", ...noBackend });
  assert.deepEqual(projectStackInfo({ framework: "REACT", settings: {} }), { stack: "react", stackChosenBy: "user", ...noBackend }, "older projects");
  assert.equal(stackPending({ settings: { stack: { mode: "auto" } } }), true);
  assert.deepEqual(stackChoices().map((c) => [c.id, c.available]), [["auto", true], ["react", true], ["html", true], ["vue", true], ["angular", true]]);
});

const VUE_APP = `<script setup>
import { ref } from "vue";
import { Menu } from "lucide-vue-next";
import Card from "./components/Card.vue";
const open = ref(false);
</script>

<template>
  <main><h1>Hi</h1><button type="button" aria-label="Menu" @click="open = !open"><Menu class="size-5" /></button><Card title="A" /></main>
</template>
`;
const VUE_CARD = `<script setup>
defineProps({ title: String });
</script>

<template><article class="card"><h2>{{ title }}</h2></article></template>

<style scoped>
.card { padding: 1rem; }
</style>
`;

test("Vue stack: .vue/.js/.css under src/; App.vue and index.css required; main.js fixed", () => {
  for (const ok of ["src/App.vue", "src/components/Card.vue", "src/lib/format.js", "src/index.css"]) {
    assert.equal(normaliseGeneratedPath(ok, VUE_FILE_RULES), ok);
  }
  for (const bad of ["App.vue", "src/App.jsx", "src/x.ts", "index.html"]) {
    assert.throws(() => normaliseGeneratedPath(bad, VUE_FILE_RULES), GeneratedOutputError, bad);
  }
  assert.throws(() => validateSourceFiles({ "src/main.js": "x", "src/App.vue": VUE_APP }, { rules: VUE_FILE_RULES }), /cannot be changed/);
  assert.throws(() => validateSourceFiles({ "src/index.css": "" }, { complete: true, rules: VUE_FILE_RULES }), /src\/App.vue/);
  const { source } = splitSourceFiles(STACKS.vue.scaffold, VUE_FILE_RULES);
  assert.deepEqual(Object.keys(source).sort(), ["src/index.css", "src/router.js"]);
});

test("Vue compile: templates become render functions; scoped styles are tagged", () => {
  const card = compileVueFile("src/components/Card.vue", VUE_CARD);
  assert.deepEqual(card.errors, []);
  assert.match(card.code, /export default __sfc__/);
  assert.match(card.code, /__scopeId = "data-v-[0-9a-f]{8}"/);
  assert.match(card.css, /\.card\[data-v-[0-9a-f]{8}\]/);
  const broken = compileVueFile("src/App.vue", "<template><div v-if=\"\">x</div></template>");
  assert.match(broken.errors[0].message, /v-if/);
  assert.equal(broken.errors[0].line, 1);
});

test("Vue check: builds; reports missing components, made-up icons and packages", async () => {
  const files = { ...STACKS.vue.scaffold, "src/App.vue": VUE_APP, "src/components/Card.vue": VUE_CARD };
  assert.deepEqual(await checkVueProject(files), { ok: true });

  const missing = await checkVueProject({ ...files, "src/components/Card.vue": undefined });
  assert.equal(missing.ok, false);
  const icon = await checkVueProject({ ...files, "src/App.vue": VUE_APP.replace("{ Menu }", "{ Menu, NotARealIcon }") });
  assert.match(icon.errors[0].message, /NotARealIcon/);
  const pkg = await checkVueProject({ ...files, "src/App.vue": VUE_APP.replace('import { ref } from "vue";', 'import { ref } from "vue";\nimport axios from "axios";') });
  assert.match(pkg.errors[0].message, /isn't installed/);
});

test("a whole Vue generation with the demo AI, preview and SEO page", async () => {
  const result = await runGeneration({ provider: createMockProvider(), stack: STACKS.vue, base: null, images: [], prompt: "a bakery" });
  assert.ok(result.files["src/App.vue"] && result.files["src/components/Hero.vue"]);
  assert.equal(result.pipeline.repairs, 0);
  const preview = await STACKS.vue.previewPage(result.files);
  assert.match(preview, /<div id="app"><\/div>/);
  const seo = STACKS.vue.seoFiles(result.files, defaultSeoSettings({ name: "x" }), { prerendered: "<h1>x</h1>" });
  assert.match(seo["index.html"], /<div id="app"><!--v2c-page--><h1>x<\/h1><!--\/v2c-page--><\/div>/);
  assert.match(seo["index.html"], /src="\/src\/main.js"/);
});

test("Angular stack: .ts/.css under src/; app.component.ts and routes.ts required; main.ts fixed", () => {
  for (const ok of ["src/app.component.ts", "src/pages/home.component.ts", "src/index.css"]) {
    assert.equal(normaliseGeneratedPath(ok, STACKS.angular.rules), ok);
  }
  for (const bad of ["src/app.component.jsx", "app.component.ts", "src/main.ts.exe", "index.html"]) {
    assert.throws(() => normaliseGeneratedPath(bad, STACKS.angular.rules), GeneratedOutputError, bad);
  }
  assert.ok(STACKS.angular.rules.protectedPaths.has("src/main.ts"));
  assert.ok(STACKS.angular.rules.protectedPaths.has("tsconfig.json"));
  // Projects made before routing get the (empty) page list back.
  const fixed = validateSourceFiles({ "src/app.component.ts": "export class AppComponent {}", "src/index.css": "" }, { complete: true, rules: STACKS.angular.rules });
  assert.match(fixed["src/routes.ts"], /export const routes: Routes = \[\];/);
  assert.match(fixed["src/index.css"], /@import "tailwindcss";/);
});

test("Angular check: catches old-style Angular and packages that aren't installed", async () => {
  const project = (appComponent) => ({ ...STACKS.angular.scaffold, "src/app.component.ts": appComponent });
  const good = `import { Component, signal } from "@angular/core";

@Component({ selector: "app-root", template: \`<h1>{{ name() }}</h1>\` })
export class AppComponent {
  name = signal("Bloom");
}
`;
  assert.deepEqual(await STACKS.angular.check(project(good)), { ok: true });

  const messages = async (source) => (await STACKS.angular.check(project(source))).errors.map((e) => e.message).join("\n");
  assert.match(await messages(good.replace("{{ name() }}", '<p *ngIf="x">y</p>')), /@if block instead of \*ngIf/);
  assert.match(await messages(good.replace("<h1>", '<p *ngFor="let a of b">')), /@for block instead of \*ngFor/);
  assert.match(await messages(good.replace("name = signal", "@Input() name = signal")), /signal input instead of @Input/);
  assert.match(await messages(good.replace('template: `<h1>{{ name() }}</h1>`', 'templateUrl: "./app.html"')), /Write the template inline/);
  // An import TypeScript keeps, i.e. one that is actually used: an unused
  // import is dropped before the bundler ever sees it, in the export too.
  assert.match(await messages(`import { Chart } from "chart.js";\n${good}\nexport const chart = new Chart();`), /isn't installed/);
  assert.match(await messages('import { Component } from "@angular/core";\nexport class Other {}'), /must export a class called AppComponent/);
});

test("a whole Angular generation with the demo AI, preview and SEO page", async () => {
  const result = await runGeneration({ provider: createMockProvider(), stack: STACKS.angular, base: null, images: [], prompt: "a bakery" });
  assert.equal(result.pipeline.repairs, 0);
  assert.ok(result.files["src/app.component.ts"].includes("signal("), "the demo page uses signals");
  const preview = await STACKS.angular.previewPage(result.files);
  assert.match(preview, /<app-root><\/app-root>/);
  // The page lives inside <app-root>, not a <div id="root">.
  const seo = STACKS.angular.seoFiles(result.files, defaultSeoSettings({ name: "x" }), { prerendered: "<h1>x</h1>" });
  assert.match(seo["index.html"], /<app-root><!--v2c-page--><h1>x<\/h1><!--\/v2c-page--><\/app-root>/);
  assert.match(seo["index.html"], /src="\/src\/main.ts"/);
});
