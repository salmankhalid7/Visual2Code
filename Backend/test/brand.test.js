import test from "node:test";
import assert from "node:assert/strict";
import { contrast, dominantColors, paletteFrom, rgbOf, suggestFonts } from "../src/brand/palette.js";
import { brandPromptText, readBrand } from "../src/brand/brandService.js";

const pixels = (parts) => {
  const out = [];
  for (const [hex, n, alpha = 255] of parts) {
    const [r, g, b] = rgbOf(hex);
    for (let i = 0; i < n; i++) out.push(r, g, b, alpha);
  }
  return out;
};

test("a logo's main colours, ignoring transparent pixels and merging close shades", () => {
  const colors = dominantColors(pixels([["#e63946", 300], ["#e83a48", 50], ["#1d3557", 100], ["#000000", 900, 0]]));
  assert.equal(colors.length, 2);
  assert.equal(colors[0].share > 0.75, true);
  assert.ok(contrast(colors[0].hex, "#e63946") < 1.1, "red first");
  assert.ok(contrast(colors[1].hex, "#1d3557") < 1.1);
  assert.deepEqual(dominantColors(pixels([["#ffffff", 10, 0]])), []);
});

test("a palette from the logo: brand colours kept, readable buttons, neutral logos get a sensible palette", () => {
  const red = paletteFrom([{ hex: "#ffffff", share: 0.6 }, { hex: "#e63946", share: 0.3 }, { hex: "#1d3557", share: 0.1 }]);
  assert.equal(red.primary, "#e63946", "the logo's colour as it is");
  assert.equal(red.secondary, "#1d3557");
  assert.ok(contrast(red.button, red.onButton) >= 4.5, "button text is readable");
  assert.equal(red.onButton, "#ffffff");
  const yellow = paletteFrom([{ hex: "#ffd166", share: 1 }]);
  assert.equal(yellow.button, "#ffd166");
  assert.equal(yellow.onButton, "#111111", "dark text on a light brand colour");
  const black = paletteFrom([{ hex: "#ffffff", share: 0.5 }, { hex: "#000000", share: 0.5 }]);
  assert.equal(black.primary, "#000000");
  assert.ok(contrast(black.text, black.background) >= 7);
  assert.equal(suggestFonts([{ hex: "#000000", share: 1 }]).id, "minimal");
  for (const p of [red, yellow, black]) for (const v of Object.values(p)) assert.match(v, /^#[0-9a-f]{6}$/);
});

test("a saved kit is checked, and the AI is told to use it everywhere", () => {
  const colors = { primary: "#E63946", secondary: "#1d3557", accent: "#f59e0b", text: "#251819", background: "#ffffff", surface: "#f8f2f2", button: "#e31e2d", onButton: "#ffffff" };
  const kit = readBrand({ colors, fonts: { id: "friendly" } });
  assert.equal(kit.colors.primary, "#e63946");
  assert.deepEqual(kit.fonts, { id: "friendly", heading: "Nunito", body: "Nunito Sans" });
  assert.throws(() => readBrand({ colors: { ...colors, accent: "red" }, fonts: { id: "modern" } }), /accent/);
  assert.throws(() => readBrand({ colors, fonts: { id: "nope", heading: "<script>" } }), /fonts/);
  const note = brandPromptText({ ...kit, logo: { url: "/assets/logo.png" } });
  assert.match(note, /buttons #e31e2d with #ffffff text/);
  assert.match(note, /headings "Nunito", body text "Nunito Sans"/);
  assert.match(note, /\/assets\/logo\.png — in the header/);
  assert.equal(brandPromptText(null), null);
});
