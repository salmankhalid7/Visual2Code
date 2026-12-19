// The Theme panel's engine, on real snippets. Run: npm test
import test from "node:test";
import assert from "node:assert/strict";
import { applyTheme, detectAccent, readTheme, scaleFor, stripTheme, EMPTY_THEME } from "./siteTheme.ts";

const CSS = '@import url("https://fonts.googleapis.com/css2?family=Roboto&display=swap");\n@import "tailwindcss";\n\n@theme { --font-sans: "Roboto", sans-serif; }\n';
const react = {
  "src/index.css": CSS,
  "src/App.jsx": 'export default () => <main><a className="bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg">Go</a><p className="text-indigo-600 text-gray-700">Hi</p></main>;\n',
};

test("finds the site's main colour: a Tailwind colour, or a hex in the code", () => {
  assert.deepEqual(detectAccent(react), { kind: "family", name: "indigo", sample: "#4f46e5" });
  const hexSite = { "src/style.css": '@import "tailwindcss";', "index.html": '<a class="bg-[#E4572E] text-white">A</a><b class="text-[#E4572E]">B</b><i class="bg-[#f5f5f5] text-[#111111]">grey</i> <p class="text-blue-600">x</p>' };
  assert.deepEqual(detectAccent(hexSite), { kind: "hex", value: "#e4572e" });
  assert.equal(detectAccent({ "src/index.css": "", "src/App.jsx": '<p className="text-gray-900">plain</p>' }), null);
});

test("a theme is one block at the end and a font line at the top, read back and removed cleanly", () => {
  const source = detectAccent(react);
  const theme = { ...EMPTY_THEME, accent: "#16a34a", heading: "Playfair Display", body: "Lato", corners: "extra", spacing: "airy", text: "larger", shadows: "none" };
  const changed = applyTheme(react, theme, source);
  assert.deepEqual(Object.keys(changed), ["src/index.css"], "only the stylesheet changes");
  const css = changed["src/index.css"];
  assert.match(css.split("\n")[0], /^@import url\("https:\/\/fonts\.googleapis\.com\/css2\?family=Playfair\+Display:wght@400;500;600;700&family=Lato:.*"\); \/\* site-theme:fonts \*\/$/);
  assert.ok(css.indexOf('@import "tailwindcss"') < css.indexOf("site-theme:start"), "after the site's own @theme, so it wins");
  assert.match(css, /--color-indigo-600: oklch\(/);
  assert.match(css, /--font-heading: "Playfair Display", ui-serif/);
  assert.match(css, /--radius-lg: 1\.125rem;/);
  assert.match(css, /--spacing: 0\.29rem;/);
  assert.match(css, /--text-base: 1\.08rem;/);
  assert.match(css, /--shadow-md: 0 0 #0000;/);
  assert.match(css, /h1, h2, h3, h4, h5, h6 \{ font-family: var\(--font-heading\); \}/);
  assert.deepEqual(readTheme(css), theme);

  // Changing it replaces the block (never two); "keep everything" removes it.
  const again = applyTheme({ ...react, ...changed }, { ...theme, corners: "square" }, source)["src/index.css"];
  assert.equal(again.split("site-theme:start").length, 2);
  assert.equal(again.split("site-theme:fonts").length, 2);
  assert.match(again, /--radius-lg: 0rem;/);
  assert.equal(stripTheme(again), CSS);
  assert.deepEqual(applyTheme({ ...react, "src/index.css": again }, EMPTY_THEME, source), { "src/index.css": CSS });
  assert.deepEqual(applyTheme(react, EMPTY_THEME, source), {}, "nothing to change");
});

test("a hex colour in the code is swapped in every file, and can go back", () => {
  const site = { "src/style.css": '@import "tailwindcss";\n', "index.html": '<a class="bg-[#E4572E]">A</a>', "about.html": '<b class="text-[#e4572e]">B</b>' };
  const source = detectAccent(site);
  const first = applyTheme(site, { ...EMPTY_THEME, accent: "#2563eb" }, source);
  assert.equal(first["index.html"], '<a class="bg-[#2563eb]">A</a>');
  assert.equal(first["about.html"], '<b class="text-[#2563eb]">B</b>');
  const saved = { ...site, ...first };
  assert.equal(readTheme(saved["src/style.css"]).from, "#e4572e");
  // Later (the code now says #2563eb), choose another colour, then go back.
  const later = detectAccent(saved);
  const second = applyTheme(saved, { ...EMPTY_THEME, accent: "#16a34a" }, later);
  assert.equal(second["index.html"], '<a class="bg-[#16a34a]">A</a>');
  const back = applyTheme({ ...saved, ...second }, EMPTY_THEME, detectAccent({ ...saved, ...second }));
  assert.equal(back["index.html"], '<a class="bg-[#e4572e]">A</a>');
  assert.equal(back["src/style.css"], '@import "tailwindcss";\n');
});

test("a colour scale keeps the chosen colour's hue, light to dark", () => {
  const scale = scaleFor("#16a34a");
  const light = (s) => Number(/oklch\(([\d.]+)/.exec(s)[1]);
  const hue = (s) => Number(/ ([\d.]+)\)$/.exec(s)[1]);
  const shades = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950];
  for (let i = 1; i < shades.length; i++) assert.ok(light(scale[shades[i]]) < light(scale[shades[i - 1]]), `${shades[i]} darker than ${shades[i - 1]}`);
  assert.ok(new Set(shades.map((s) => hue(scale[s]))).size === 1);
  assert.ok(Math.abs(hue(scale[600]) - 149.2) < 3, "green stays green");
});
