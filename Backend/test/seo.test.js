import test from "node:test";
import assert from "node:assert/strict";
import { cleanAiSuggestion, defaultSeoSettings, seoSettingsOf, validateSeoSettings } from "../src/seo/seoSettings.js";
import { buildSeoFiles, structuredData } from "../src/seo/seoFiles.js";
import { collectPageFacts, fixInstructions, scoreAudit } from "../src/seo/audit.js";
import { readSeoBlock } from "../src/generation/pipeline.js";
import { findBrowser, isAllowedRequest } from "../src/generation/renderPreview.js";

const project = { name: "Bloom Bakery", settings: null };
const current = defaultSeoSettings(project);
const settings = {
  ...current,
  title: "Bloom Bakery – fresh bread in Leeds",
  description: "Sourdough, pastries and celebration cakes baked every morning in our Leeds bakery. Order online or visit us on Briggate.",
  url: "https://bloom.example",
  businessType: "local_business",
  phone: "+44 113 000 0000",
};

test("SEO settings: defaults, validation and https-only addresses", () => {
  assert.equal(seoSettingsOf(project).title, "Bloom Bakery");
  assert.equal(seoSettingsOf({ ...project, settings: { seo: { title: "Custom" } } }).title, "Custom");

  const saved = validateSeoSettings({ title: "  Fresh   bread ", url: "https://bloom.example/" }, current);
  assert.equal(saved.title, "Fresh bread");
  assert.equal(saved.url, "https://bloom.example");

  assert.throws(() => validateSeoSettings({ url: "http://bloom.example" }, current), /https/);
  assert.throws(() => validateSeoSettings({ url: "javascript:alert(1)" }, current), /https/);
  assert.throws(() => validateSeoSettings({ themeColor: "red" }, current), /Theme colour/);
  assert.throws(() => validateSeoSettings({ businessType: "casino" }, current), /site type/);
  assert.throws(() => validateSeoSettings({ language: "english" }, current), /Language/);
  assert.throws(() => validateSeoSettings({ title: "x".repeat(71) }, current), /at most 70/);
  assert.throws(() => validateSeoSettings({ owner: "me" }, current), /Unknown SEO setting/);
  assert.throws(() => validateSeoSettings({ title: "" }, current), /required/);
});

test("AI suggestions are cleaned, not trusted", () => {
  const cleaned = cleanAiSuggestion({
    title: "T".repeat(100),
    description: "A good bakery.",
    businessType: "spaceship",
    themeColor: "not a colour",
    url: "https://evil.example",
    language: "de",
  }, current);
  assert.equal(cleaned.title.length, 70);
  assert.equal(cleaned.businessType, "website");
  assert.equal(cleaned.themeColor, current.themeColor);
  assert.equal(cleaned.url, "", "the AI may not set the site address");
  assert.equal(cleaned.language, "de");
  assert.equal(cleanAiSuggestion(null, current), null);
  assert.equal(cleanAiSuggestion("text", current), null);
});

test("readSeoBlock reads the AI's JSON block and ignores anything else", () => {
  assert.deepEqual(readSeoBlock('<file path="src/App.jsx">x</file>\n<seo>{"title": "Hi"}</seo>'), { title: "Hi" });
  assert.equal(readSeoBlock("no block"), null);
  assert.equal(readSeoBlock("<seo>not json</seo>"), null);
  assert.equal(readSeoBlock("<seo>[1, 2]</seo>"), null);
});

test("SEO files: head tags, structured data, robots and sitemap", () => {
  const files = buildSeoFiles(settings, { prerendered: "<main><h1>Bloom</h1></main>", socialImagePath: "/og-image.jpg" });
  const html = files["index.html"];
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>Bloom Bakery – fresh bread in Leeds<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/bloom.example\/" \/>/);
  assert.match(html, /<meta property="og:image" content="https:\/\/bloom.example\/og-image.jpg" \/>/);
  assert.match(html, /summary_large_image/);
  assert.match(html, /<div id="root"><!--v2c-page--><main><h1>Bloom<\/h1><\/main><!--\/v2c-page--><\/div>/);
  assert.match(files["public/robots.txt"], /Sitemap: https:\/\/bloom.example\/sitemap.xml/);
  assert.match(files["public/sitemap.xml"], /<loc>https:\/\/bloom.example\/<\/loc>/);
  assert.match(files["public/favicon.svg"], /fill="#111827"/);

  const data = structuredData(settings);
  assert.equal(data["@type"], "LocalBusiness");
  assert.equal(data.telephone, settings.phone);
});

test("SEO files: no sitemap or canonical without a site address", () => {
  const files = buildSeoFiles(current);
  assert.equal(files["public/sitemap.xml"], undefined);
  assert.doesNotMatch(files["index.html"], /canonical/);
  assert.doesNotMatch(files["public/robots.txt"], /Sitemap/);
  assert.match(files["index.html"], /twitter:card" content="summary"/);
});

test("SEO files escape every value, including inside JSON-LD", () => {
  const hostile = { ...current, siteName: '"><script>alert(1)</script>', title: "A & B <b>", description: "</script><script>alert(2)</script>" };
  const html = buildSeoFiles(hostile)["index.html"];
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /<title>A &amp; B &lt;b&gt;<\/title>/);
  assert.match(html, /\\u003c\/script>/);
});

test("the renderer may only reach Tailwind, Google Fonts and placeholders", () => {
  for (const url of ["https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4", "https://fonts.googleapis.com/css2?family=Inter", "https://fonts.gstatic.com/s/inter.woff2", "https://placehold.co/600x400", "data:image/png;base64,AA", "about:blank"]) {
    assert.equal(isAllowedRequest(url), true, url);
  }
  for (const url of ["http://localhost:3000/api/projects", "http://169.254.169.254/latest/meta-data", "https://example.com/", "http://cdn.jsdelivr.net/x", "https://cdn.jsdelivr.net.evil.example/", "file:///etc/passwd", "not a url"]) {
    assert.equal(isAllowedRequest(url), false, url);
  }
});

const goodFacts = {
  version: 1,
  h1Count: 1,
  headingLevels: [1, 2, 3, 2],
  images: [
    { html: '<img src="hero.jpg">', hasAlt: true, hasSize: true, lazy: false, belowFold: false, inlineData: false },
    { html: '<img src="team.jpg">', hasAlt: true, hasSize: true, lazy: true, belowFold: true, inlineData: false },
  ],
  unnamedLinks: [],
  unnamedButtons: [],
  unlabelledInputs: [],
  landmarks: { main: true, header: true, footer: true },
  fontFamilies: 1,
  elementCount: 300,
  textLength: 1200,
  runtimeErrors: [],
};

test("score: a well-built page with full settings scores 100 everywhere", () => {
  const report = scoreAudit(goodFacts, settings);
  assert.deepEqual(report.scores, { seo: 100, accessibility: 100, performance: 100 });
  assert.ok(report.checks.every((check) => check.passed && check.message === null));
  assert.equal(fixInstructions(report), null);
});

test("score: problems lower the right category and say how to fix them", () => {
  const facts = {
    ...goodFacts,
    h1Count: 3,
    headingLevels: [1, 4],
    images: [{ html: '<img src="a.jpg">', hasAlt: false, hasSize: false, lazy: false, belowFold: true, inlineData: false }],
    unnamedButtons: ['<button class="icon">'],
  };
  const report = scoreAudit(facts, { ...settings, description: "", url: "" });
  assert.ok(report.scores.seo < 100 && report.scores.accessibility < 100 && report.scores.performance < 100);

  const failed = Object.fromEntries(report.checks.filter((check) => !check.passed).map((check) => [check.id, check]));
  assert.deepEqual(Object.keys(failed).sort(), ["button-names", "description", "heading-order", "image-alt", "image-size", "lazy-images", "one-h1", "site-address"]);
  assert.equal(failed.description.fix, "settings");
  assert.equal(failed["one-h1"].fix, "code");
  assert.match(failed["one-h1"].message, /3 main headings/);

  const prompt = fixInstructions(report);
  assert.match(prompt, /without changing how it looks/);
  assert.match(prompt, /alt text/);
  assert.doesNotMatch(prompt, /description/i, "settings problems are not sent to the AI");
});

test("collectPageFacts reads the rendered page", { skip: !findBrowser() && "no Chromium installed" }, async () => {
  const facts = await collectPageFacts({
    "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
    "src/App.jsx": `export default function App() {
  return (
    <div>
      <h1>Hello</h1>
      <h3>Skipped a level</h3>
      <img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" />
      <button type="button"></button>
      <input />
    </div>
  );
}
`,
    "src/index.css": '@import "tailwindcss";\n',
  }, { executablePath: findBrowser() });
  assert.equal(facts.h1Count, 1);
  assert.deepEqual(facts.headingLevels, [1, 3]);
  assert.equal(facts.images.length, 1);
  assert.equal(facts.images[0].hasAlt, false);
  assert.equal(facts.unnamedButtons.length, 1);
  assert.equal(facts.unlabelledInputs.length, 1);
  assert.equal(facts.landmarks.main, false);
});
