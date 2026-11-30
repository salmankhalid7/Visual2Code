import test from "node:test";
import assert from "node:assert/strict";
import { STACKS, projectStackInfo, stackChoices, stackOfProject, stackPending } from "../src/stacks/index.js";
import { HTML_FILE_RULES, checkHtmlProject, htmlSeoFiles } from "../src/stacks/html.js";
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
  assert.deepEqual(Object.keys(scaffold).sort(), [".gitignore", "package.json", "vite.config.js"]);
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
  assert.deepEqual(Object.keys(result.files).sort(), [".gitignore", "index.html", "package.json", "src/main.js", "src/style.css", "vite.config.js"]);
  assert.equal(result.pipeline.repairs, 0);
  const preview = await STACKS.html.previewPage(result.files);
  assert.match(preview, /tailwindcss\/browser/);
  assert.doesNotMatch(preview, /src="\/src\/main.js"/, "scripts are inlined");
  assert.match(preview, /Hello!/);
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
  assert.deepEqual(await chooseStack({ provider: failing, prompt: "x" }), { stack: STACKS.html, reason: "fallback" });
});

test("projects: stack info and choices", () => {
  assert.equal(stackOfProject({ framework: "VANILLA" }).id, "html");
  assert.equal(stackOfProject({ framework: "VUE" }).id, "react", "an unavailable stack falls back to React");
  assert.deepEqual(projectStackInfo({ framework: "REACT", settings: { stack: { mode: "auto", chosenBy: null } } }), { stack: "auto", stackChosenBy: null });
  assert.deepEqual(projectStackInfo({ framework: "VANILLA", settings: { stack: { mode: "auto", chosenBy: "ai" } } }), { stack: "html", stackChosenBy: "ai" });
  assert.deepEqual(projectStackInfo({ framework: "REACT", settings: {} }), { stack: "react", stackChosenBy: "user" }, "older projects");
  assert.equal(stackPending({ settings: { stack: { mode: "auto" } } }), true);
  assert.deepEqual(stackChoices().map((c) => [c.id, c.available]), [["auto", true], ["react", true], ["html", true], ["vue", false], ["angular", false]]);
});
