import test from "node:test";
import assert from "node:assert/strict";
import { designCheck, differenceAreas, verdictFor } from "../src/compare/designCheck.js";
import { designFixPrompt } from "../src/compare/designCheckService.js";
import { findBrowser, launchBrowser } from "../src/generation/renderPreview.js";
import { STACKS } from "../src/stacks/index.js";

const browser = findBrowser();
const page = (banner) => ({
  "src/App.jsx": `export default function App() {\n  return (<div>\n    <header style={{ background: "${banner}", height: 160 }} />\n    <main style={{ height: 700, background: "#ffffff" }}><h1 style={{ margin: 0 }}>Bloom</h1></main>\n  </div>);\n}\n`,
  "src/index.css": "body { margin: 0; }",
});

/** A "screenshot" of the design: the same page with a dark blue header. */
async function referencePicture() {
  const instance = await launchBrowser(browser);
  try {
    const shot = await instance.newPage({ viewport: { width: 1280, height: 860 } });
    await shot.setContent('<body style="margin:0"><div style="background:#1e3a8a;height:160px"></div><div style="height:700px;background:#fff"><h1 style="margin:0">Bloom</h1></div></body>');
    return (await shot.screenshot({ type: "png" })).toString("base64");
  } finally {
    await instance.close();
  }
}

test("a page like its design scores high; a different header scores lower, and the difference is found at the top", { skip: !browser && "no Chromium" }, async () => {
  const reference = { mimeType: "image/png", label: "desktop", base64: await referencePicture() };
  const same = await designCheck(page("#1e3a8a"), reference, { executablePath: browser, stack: STACKS.react });
  const different = await designCheck(page("#f97316"), reference, { executablePath: browser, stack: STACKS.react });
  assert.ok(same.score >= 90, `same: ${same.score}`);
  assert.ok(different.score < same.score - 5, `different: ${different.score} vs ${same.score}`);
  assert.equal(same.width, 1280);
  assert.ok(Math.abs(same.aspect - 860 / 1280) < 0.01);
  assert.equal(same.rendered.subarray(0, 2).toString("hex"), "ffd8", "a JPEG of the page");

  const hot = different.cells.filter((c) => c.diff >= 0.14);
  assert.ok(hot.length > 0 && hot.every((c) => c.y < 0.25), JSON.stringify(hot.slice(0, 3)));
  const areas = differenceAreas(different.cells);
  assert.ok(areas.length > 0 && areas.every((a) => a.startsWith("the very top of the page") || a.startsWith("the upper part")), areas.join(" | "));
  assert.deepEqual(differenceAreas(same.cells), []);
});

test("scores get words, and the fix prompt names the areas", () => {
  assert.match(verdictFor(95), /Very close/);
  assert.match(verdictFor(40), /Quite different/);
  const prompt = designFixPrompt(62, ["the very top of the page (header), on the left"]);
  assert.match(prompt, /matches about 62%/);
  assert.match(prompt, /header\), on the left/);
});
