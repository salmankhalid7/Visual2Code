import assert from "node:assert/strict";
import test from "node:test";
import { validateGenerationRequest } from "../src/jobs/generationValidation.js";
import { buildEditContent, buildGenerationContent, buildVisualCheckContent, FEEL_NOTE, systemPromptFor } from "../src/generation/prompt.js";
import { DEFAULT_STACK } from "../src/stacks/index.js";

const ID = "11111111-1111-4111-8111-111111111111";
const image = { label: "desktop", mimeType: "image/png", base64: "AAAA" };
const texts = (content) => content.filter((part) => part.type === "text").map((part) => part.text).join("\n");

test("pictures can be only for the feel", () => {
  assert.equal(validateGenerationRequest({ assetIds: [ID], prompt: "A bakery", referenceUse: "feel" }).input.referenceUse, "feel");
  assert.equal(validateGenerationRequest({ assetIds: [ID], referenceUse: "copy" }).input.referenceUse, undefined);
  assert.equal(validateGenerationRequest({ prompt: "A bakery", referenceUse: "feel" }).input.referenceUse, undefined);
  assert.equal(validateGenerationRequest({ assetIds: [ID], referenceUse: "feel" }).input.referenceUse, "feel", "nothing typed is fine: the AI names its own business");
  assert.throws(() => validateGenerationRequest({ assetIds: [ID], prompt: "x", referenceUse: "steal" }), /copy" or "feel/);
});

test("Borrow keeps the look (colours, fonts, layout) and changes only text, images and logo", () => {
  const feel = texts(buildGenerationContent({ images: [image], instructions: "Wickfield Bakehouse", feel: true }));
  assert.match(feel, /Design image 1 \(desktop\) \(build on this design/);
  assert.ok(feel.includes(FEEL_NOTE));
  assert.match(FEEL_NOTE, /Keep everything about how it looks the same/);
  for (const part of [/its colours \(backgrounds/, /its fonts \(the same typefaces/, /Change only the content/, /inline SVG mark/, /Never keep the words or brand name/, /Never turn it into the generic AI-made look/]) assert.match(FEEL_NOTE, part);
  assert.doesNotMatch(FEEL_NOTE, /new palette|different font|swap two/);
  const copy = texts(buildGenerationContent({ images: [image], instructions: "x" }));
  assert.match(copy, /Reference image 1/);
  assert.ok(!copy.includes(FEEL_NOTE));
  const edit = texts(buildEditContent({ files: { "src/App.jsx": "x" }, images: [image], instructions: "warmer", feel: true }));
  assert.ok(edit.includes(FEEL_NOTE));
});

test("in Borrow, the side-by-side check compares the design, not the text and images", () => {
  const shot = { label: "desktop", width: 1280, mimeType: "image/png", base64: "AAAA" };
  const feel = texts(buildVisualCheckContent({ files: { "src/App.jsx": "x" }, references: [image], renders: [shot], feel: true }));
  assert.match(feel, /type sizes and weights/);
  assert.match(feel, /Only the text, images and logo are meant to be different/);
  assert.match(feel, /generic look/);
  const copy = texts(buildVisualCheckContent({ files: { "src/App.jsx": "x" }, references: [image], renders: [shot] }));
  assert.match(copy, /Compare the screenshots of your code with the reference images/);
});

test("the design defaults carry the five things: photos, one font pairing, space, one motion moment", () => {
  const system = systemPromptFor(DEFAULT_STACK.prompt);
  assert.match(system, /one font pairing/);
  assert.match(system, /Space: let it breathe/);
  assert.match(system, /One motion moment/);
  assert.match(system, /prefers-reduced-motion/);
  assert.match(system, /never tiny thumbnails/);
});

test("Borrow writes in the request's language and never takes places from the design", async () => {
  const { FEEL_NOTE } = await import("../src/generation/prompt.js");
  assert.match(FEEL_NOTE, /language of the instructions \(English if they don't say\)/);
  assert.match(FEEL_NOTE, /never the places or details shown in the images/);
});
