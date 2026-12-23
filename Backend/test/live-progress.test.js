import test from "node:test";
import assert from "node:assert/strict";
import { createLiveTracker } from "../src/generation/liveTracker.js";
import { createOpenAICompatibleProvider } from "../src/ai/providers/openaiCompatible.js";
import { createMockProvider } from "../src/ai/providers/mock.js";
import { GenerationCancelledError } from "../src/ai/errors.js";
import { runGeneration } from "../src/generation/pipeline.js";

test("the live view shows files as they are started and finished", () => {
  const live = createLiveTracker();
  live.addText('Sure.\n<file path="src/App.jsx">\nexport default');
  assert.deepEqual(live.snapshot().files, [{ path: "src/App.jsx", done: false }]);
  live.addText(' function App() {}\n</file>\n<file path="./src/components/Nav.jsx">\nexp');
  assert.deepEqual(live.snapshot().files, [{ path: "src/App.jsx", done: true }, { path: "src/components/Nav.jsx", done: false }]);
  live.setStage("continuing");
  live.beginCall();
  live.addText('<file path="src/components/Footer.jsx">');
  const snapshot = live.takeIfChanged();
  assert.equal(snapshot.stage, "continuing");
  assert.deepEqual(snapshot.files.map((f) => `${f.path}:${f.done}`), ["src/App.jsx:true", "src/components/Footer.jsx:false"], "finished files stay; cut-off ones are redone");
  assert.equal(live.takeIfChanged(), null, "nothing new since");
});

/** A Response whose body streams the given SSE lines. */
function sse(lines) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}
const chunk = (data) => `data: ${JSON.stringify(data)}\n\n`;

test("streamed answers arrive piece by piece, with usage", async () => {
  let sent;
  const provider = createOpenAICompatibleProvider({
    name: "openai", baseUrl: "https://example.test", apiKey: "k", model: "gpt-6-luna", supportsVision: true,
    maxOutputTokens: 100, timeoutMs: 5000, streamUsage: true,
    fetchImpl: async (url, init) => {
      sent = JSON.parse(init.body);
      return sse([
        chunk({ model: "gpt-6-luna-2026", choices: [{ delta: { content: "<file path=" } }] }),
        chunk({ choices: [{ delta: { content: '"src/App.jsx">x' } }] }) + ": keep-alive\n",
        chunk({ choices: [{ delta: { content: "</file>" }, finish_reason: "stop" }] }),
        chunk({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 7 } }),
        "data: [DONE]\n\n",
      ]);
    },
  });
  const pieces = [];
  const result = await provider.generate({ system: "s", content: [{ type: "text", text: "t" }], onText: (p) => pieces.push(p) });
  assert.equal(sent.stream, true);
  assert.deepEqual(sent.stream_options, { include_usage: true });
  assert.deepEqual(pieces, ["<file path=", '"src/App.jsx">x', "</file>"]);
  assert.equal(result.text, '<file path="src/App.jsx">x</file>');
  assert.equal(result.model, "gpt-6-luna-2026");
  assert.equal(result.truncated, false);
  assert.deepEqual(result.usage, { inputTokens: 12, outputTokens: 7 });
});

test("a streamed answer cut off at the limit is reported as truncated", async () => {
  const provider = createOpenAICompatibleProvider({
    name: "gemini", baseUrl: "https://example.test", apiKey: "k", model: "m", supportsVision: true, maxOutputTokens: 100, timeoutMs: 5000,
    fetchImpl: async (url, init) => {
      assert.equal(JSON.parse(init.body).stream_options, undefined, "not asked of servers that may reject it");
      return sse([chunk({ choices: [{ delta: { content: "partial" }, finish_reason: "length" }] }), "data: [DONE]\n\n"]);
    },
  });
  const result = await provider.generate({ system: "s", content: [{ type: "text", text: "t" }], onText: () => {} });
  assert.equal(result.truncated, true);
});

test("Cancel stops the AI call", async () => {
  const controller = new AbortController();
  const provider = createOpenAICompatibleProvider({
    name: "openai", baseUrl: "https://example.test", apiKey: "k", model: "m", supportsVision: true, maxOutputTokens: 100, timeoutMs: 5000, retries: 2,
    fetchImpl: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    }),
  });
  const pending = provider.generate({ system: "s", content: [{ type: "text", text: "t" }], onText: () => {}, signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(pending, GenerationCancelledError);
});

test("the pipeline feeds the live view and stops on Cancel", async () => {
  const live = createLiveTracker();
  const result = await runGeneration({ provider: createMockProvider(), base: null, images: [], prompt: "x", live });
  const snapshot = live.snapshot();
  assert.equal(snapshot.stage, "checking");
  assert.deepEqual(snapshot.files.map((f) => f.path).sort(), ["src/App.jsx", "src/components/Hero.jsx"]);
  assert.ok(snapshot.files.every((f) => f.done));
  assert.ok(result.files["src/App.jsx"]);

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    runGeneration({ provider: createMockProvider(), base: null, images: [], prompt: "x", live: createLiveTracker(), signal: controller.signal }),
    GenerationCancelledError,
  );
});

test("the snapshot carries the newest code being typed, for the build screen", () => {
  const live = createLiveTracker();
  assert.equal(live.snapshot().tail, undefined, "nothing written yet");
  live.addText('<file path="index.html">\n<!doctype html>\n<html><body><h1>Spice Route</h1>');
  let snap = live.snapshot();
  assert.equal(snap.tailPath, "index.html");
  assert.match(snap.tail, /<h1>Spice Route<\/h1>$/);
  assert.doesNotMatch(snap.tail, /<file/);
  live.addText("x".repeat(5000));
  snap = live.snapshot();
  assert.ok(snap.tail.length <= 1400, "only the newest part is sent");
  live.addText("</body></html>\n</file>\n");
  snap = live.snapshot();
  assert.equal(snap.tailPath, null, "between files");
  assert.doesNotMatch(snap.tail, /<\/?file/);
});

test("a page being written is shown one finished section at a time, with a section list", async () => {
  const { pageSections, showableSections } = await import("../src/generation/liveTracker.js");
  const start = '<!doctype html><html><head><style>body{margin:0}</style></head><body>';
  const nav = '<header class="top"><nav><a href="#menu">Menu</a></nav></header>';
  const hero = '<section id="hero-banner"><h1>Spice Route</h1><p>Charcoal grill</p></section>';
  const half = '<section><h2>Our <em>menu</em></h2><div class="cards"><div>Karahi';
  const page = start + nav + hero + half;
  const { sections } = pageSections(page);
  assert.deepEqual(sections, [{ name: "Top bar", done: true }, { name: "Hero Banner", done: true }, { name: "Our menu", done: false }]);
  const shown = showableSections(page);
  assert.ok(shown.endsWith("</section>"), "cut after the last finished section");
  assert.doesNotMatch(shown, /Karahi/, "the half-written section isn't shown");
  assert.equal(showableSections(start + '<header><nav>'), "", "nothing finished yet");
  // A page without section tags falls back to the last complete tag.
  assert.match(showableSections(start + "<div><h1>Hi</h1><p>par"), /<p>$/);

  const live = createLiveTracker();
  live.addText(`<file path="index.html">\n${page}`);
  assert.equal(live.snapshot().sections.length, 3);
  live.addText("</div></div></section><footer>Lahore</footer></body></html>\n</file>\n");
  const done = live.snapshot().sections;
  assert.deepEqual(done.map((s) => s.done), [true, true, true, true], "all finished once the page is");
});
