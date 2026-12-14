import test from "node:test";
import assert from "node:assert/strict";
import { readTranslation, translationLanguages, translationPrompt } from "../src/projects/translate.js";

test("the request is checked", () => {
  assert.throws(() => readTranslation({}), /Pick a language/);
  assert.throws(() => readTranslation({ languages: ["xx"] }), /Pick a language/);
  assert.throws(() => readTranslation({ mode: "replace", languages: ["ur", "ar"] }), /one language/);
  assert.throws(() => readTranslation({ languages: ["ur", "ar", "hi", "bn", "es", "fr", "de"] }), /up to 6/);
  const r = readTranslation({ languages: ["ur", "ur", "en", 5], from: "en" });
  assert.equal(r.mode, "add");
  assert.deepEqual(r.languages.map((l) => l.code), ["ur"], "no duplicates, not the site's own language");
  assert.equal(translationLanguages().find((l) => l.code === "ar").rtl, true);
});

test("adding languages: one translations file, a switcher, right-to-left and fonts where needed", () => {
  const prompt = translationPrompt(readTranslation({ languages: ["ur", "es"], from: "en" }));
  assert.match(prompt, /keep its current language \(English\) as the main one and add Urdu \(ur, written right to left\), Spanish \(es\)/);
  assert.match(prompt, /language switcher/);
  assert.match(prompt, /English, اردو, Español/);
  assert.match(prompt, /localStorage/);
  assert.match(prompt, /dir="rtl"/);
  assert.match(prompt, /Noto Nastaliq Urdu for Urdu/);
  assert.match(prompt, /keep the field names sent to the server/);
  const plain = translationPrompt(readTranslation({ languages: ["de"] }));
  assert.doesNotMatch(plain, /rtl|Google Fonts/);
});

test("translating the whole site: text replaced, html lang set", () => {
  const prompt = translationPrompt(readTranslation({ mode: "replace", languages: ["ar"] }));
  assert.match(prompt, /Translate this whole website into Arabic/);
  assert.match(prompt, /<html lang="ar" dir="rtl">/);
  assert.doesNotMatch(prompt, /switcher \(/);
});
