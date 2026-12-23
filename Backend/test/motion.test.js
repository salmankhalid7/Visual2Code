import test from "node:test";
import assert from "node:assert/strict";
import { findBrowser, launchBrowser } from "../src/generation/renderPreview.js";
import { MOTION_JS, MOTION_KIT_NOTE, motionNote } from "../src/generation/motionKit.js";
import { motionFacts, summarizeMotion } from "../src/assets/motionReader.js";
import { runGeneration } from "../src/generation/pipeline.js";
import { STACKS } from "../src/stacks/index.js";

test("a site's animation reading becomes plain facts for the AI", () => {
  const raw = {
    marked: 300,
    reveals: Array.from({ length: 12 }, (_, i) => ({ tag: i < 3 ? "IMG" : "DIV", fade: true, dx: 0, dy: 40, scale: 1, rotate: 0, blur: false, clip: false, duration: "0.8s", easing: "cubic-bezier(0.16, 1, 0.3, 1)", delay: i % 2 ? "0.1s" : null })),
    animations: [{ kind: "CSSAnimation", name: "marquee", iterations: "infinite" }],
    marquee: 1, floating: 0, parallax: 2, split: 3, sticky: 1,
    hover: { imageZoom: 2, lift: 1, colour: 4, underline: 0, total: 7 },
    libraries: ["GSAP", "Lenis smooth scroll"], smooth: true, cursor: true,
  };
  const motion = summarizeMotion(raw);
  assert.equal(motion.reveal.kind, "up");
  assert.equal(motion.reveal.distance, 40);
  assert.equal(motion.reveal.duration, 800);
  assert.equal(motion.reveal.staggered, true);
  const facts = motionFacts(motion).join("\n");
  assert.match(facts, /12 elements fade in while rising 40px over about 0\.8s/);
  assert.match(facts, /one after another/);
  assert.match(facts, /split into words/);
  assert.match(facts, /marquee/);
  assert.match(facts, /parallax, 2 images/);
  assert.match(facts, /images zoom in/);
  assert.match(facts, /custom cursor/);
  assert.match(facts, /GSAP, Lenis/);
  assert.equal(summarizeMotion({ reveals: [], animations: [], hover: { total: 0 }, libraries: [] }), null, "a still site: nothing to say");
  assert.match(motionNote([{ url: "https://x.com/", facts: ["A"] }]), /How the design reference moves[\s\S]*- A/);
  assert.equal(motionNote([{ url: "x", facts: [] }]), null);
});

test("new sites are told about the animation kit and the design's motion; edits are not", async () => {
  const asked = [];
  const provider = {
    name: "fake",
    model: "fake-1",
    async generate(request) {
      asked.push(request.content.map((part) => part.text ?? "").join("\n"));
      return { text: '<file path="index.html">\n<!doctype html><html><head><title>A</title></head><body><h1 data-reveal="fade-up">Hi</h1></body></html>\n</file>', truncated: false, model: "fake-1", usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const motion = summarizeMotion({ marked: 10, reveals: Array.from({ length: 4 }, () => ({ tag: "DIV", fade: true, dx: 0, dy: 30, scale: 1, rotate: 0 })), animations: [], hover: { total: 0 }, libraries: [] });
  const result = await runGeneration({ provider, stack: STACKS.html, base: null, images: [], prompt: "a bakery", documents: [{ kind: "motion", url: "https://ref.com/", motion }] });
  assert.match(asked[0], /ready-made animation file/);
  assert.match(asked[0], /How the design reference moves[\s\S]*rising 30px/);
  assert.match(result.files["index.html"], /src="\/src\/motion\.js"/);
  assert.ok(MOTION_KIT_NOTE.includes("data-split"));

  asked.length = 0;
  const base = { source: { "index.html": result.files["index.html"], "src/style.css": result.files["src/style.css"] } };
  await runGeneration({ provider, stack: STACKS.html, base, images: [], prompt: "make the heading red" });
  assert.doesNotMatch(asked[0], /ready-made animation file/, "a small edit doesn't get the animation brief");
});

test("the animation kit works in a real browser: reveals, words, marquee, counter", { skip: !findBrowser() && "no Chromium installed" }, async () => {
  const browser = await launchBrowser(findBrowser());
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.setContent(`<!doctype html><html><body style="margin:0">
      <h1 data-split="words" id="title">Charcoal and saffron until midnight</h1>
      <div style="height:1500px"></div>
      <section data-stagger="0.1"><div data-reveal="fade-up" id="a">A</div><div data-reveal="fade-up" id="b">B</div></section>
      <p><span data-count="1200" data-suffix="+" id="n">0</span></p>
      <div data-marquee="200" id="m" style="width:300px"><span style="padding:0 40px">One</span><span style="padding:0 40px">Two</span><span style="padding:0 40px">Three</span></div>
      <script>window.__motionKitAnimate = true; /* like a real visitor's browser; automated ones get the still page (tested below) */</script>
      <script type="module">${MOTION_JS}</script></body></html>`);
    await page.waitForTimeout(300);
    const before = await page.evaluate(() => ({
      a: getComputedStyle(document.getElementById("a")).opacity,
      words: document.querySelectorAll("#title .motion-word").length,
      label: document.getElementById("title").getAttribute("aria-label"),
      delayB: document.getElementById("b").style.getPropertyValue("--motion-delay"),
    }));
    assert.equal(before.a, "0", "hidden until scrolled to");
    assert.equal(before.words, 5, "the headline is split into its 5 words");
    assert.equal(before.label, "Charcoal and saffron until midnight", "screen readers still get the whole headline");
    assert.equal(before.delayB, "0.100s", "the second card waits a little");
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(2000);
    const after = await page.evaluate(() => ({
      a: getComputedStyle(document.getElementById("a")).opacity,
      n: document.getElementById("n").textContent,
      track: document.querySelectorAll("#m .motion-track > span").length,
      moving: getComputedStyle(document.querySelector("#m .motion-track")).animationName,
    }));
    assert.equal(after.a, "1", "shown once scrolled to");
    assert.equal(after.n, "1,200+");
    assert.equal(after.track, 6, "the marquee's items are doubled so it loops without a gap");
    assert.equal(after.moving, "motion-marquee");
  } finally {
    await browser.close();
  }
});

test("screenshots of a built site show everything (no hidden sections in Visual2Code's own checks)", { skip: !findBrowser() && "no Chromium installed" }, async () => {
  const browser = await launchBrowser(findBrowser());
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    await page.setContent(`<!doctype html><html><body><div style="height:1500px"></div><div data-reveal="fade-up" id="a">A</div><h2 data-split="words" id="t">Two words</h2><script type="module">${MOTION_JS}</script></body></html>`);
    await page.waitForTimeout(300);
    const shown = await page.evaluate(() => ({ a: getComputedStyle(document.getElementById("a")).opacity, words: document.querySelectorAll("#t .motion-word").length }));
    assert.deepEqual(shown, { a: "1", words: 0 });
  } finally {
    await browser.close();
  }
});
