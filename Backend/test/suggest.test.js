import test from "node:test";
import assert from "node:assert/strict";
import { parseSuggestions, SUGGEST_SYSTEM } from "../src/suggest/suggestService.js";

test("the AI's suggestions are read even with text around them, and tidied", () => {
  const answer = `Sure! Here you go:
{"summary": "Nice  start.", "suggestions": [
  {"title": "Bigger button", "why": "Hard to see.", "area": "conversion", "impact": "high", "prompt": "Make the hero button bigger."},
  {"title": "No prompt"},
  {"title": "Odd area", "why": "x", "area": "magic", "impact": "huge", "prompt": "Do a thing."}
]}
Hope this helps.`;
  const result = parseSuggestions(answer);
  assert.equal(result.summary, "Nice start.");
  assert.equal(result.suggestions.length, 2, "one without a change request is dropped");
  assert.deepEqual(result.suggestions[1], { title: "Odd area", why: "x", area: "layout", impact: "medium", prompt: "Do a thing." });
  assert.equal(parseSuggestions("no json here"), null);
  assert.equal(parseSuggestions('{"suggestions": []}'), null);
  assert.equal(parseSuggestions("{broken"), null);
});

test("the instructions ask for specific, one-change requests as JSON", () => {
  assert.match(SUGGEST_SYSTEM, /JSON only/);
  assert.match(SUGGEST_SYSTEM, /one change only/);
  assert.match(SUGGEST_SYSTEM, /no generic advice/);
});
