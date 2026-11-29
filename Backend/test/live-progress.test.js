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
