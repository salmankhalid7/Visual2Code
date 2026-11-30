import { sleep } from "../../lib/async.js";
import { GenerationCancelledError } from "../errors.js";

/**
 * Offline provider: returns a small fixed React project in the same
 * <file> format real models are asked for. Used for local development
 * without an API key and for tests.
 */
export function createMockProvider({ delayMs = 0, model = "mock" } = {}) {
  // "mock-dark" is the same page in dark colours, so AI comparisons can be
  // tried without keys.
  const dark = model === "mock-dark";
  return {
    name: "mock",
    model: dark ? "mock-dark" : "mock",
    supportsVision: true,

    async generate({ content, onText, signal }) {
      const imageCount = content.filter((part) => part.type === "image").length;
      // Echo the user's request so edits visibly change the page.
      const request = content.filter((part) => part.type === "text").at(-1)?.text
        .split("\n").slice(1).join(" ").trim().slice(0, 120) ?? "";

      const text = `Here is the project.

<file path="src/App.jsx">
import Hero from "./components/Hero.jsx";

export default function App() {
  return (
    <main className="min-h-screen ${dark ? "bg-slate-900 text-white" : "bg-slate-50 text-slate-900"}">
      <Hero />
    </main>
  );
}
</file>

<file path="src/components/Hero.jsx">
export default function Hero() {
  return (
    <section className="mx-auto max-w-3xl px-6 py-24 text-center">
      <h1 className="text-4xl font-bold tracking-tight sm:text-5xl">Mock generation</h1>
      <p className="mt-4 text-lg text-slate-600">
        Built from ${imageCount} reference image${imageCount === 1 ? "" : "s"}. Set AI_PROVIDER to use a real model.
      </p>
      <p className="mt-6 text-sm text-slate-500">Last request: {${JSON.stringify(request || "none")}}</p>
    </section>
  );
}
</file>

<seo>{"siteName": "Mock Studio", "title": "Mock Studio – sample page from Visual2Code", "description": "A sample page generated without an AI key, so you can try Visual2Code's editor, preview, versions and SEO settings before connecting an AI.", "businessType": "website", "themeColor": "#0f172a", "language": "en"}</seo>`;

      // Stream it in pieces like a real model, so live progress and Cancel
      // can be tried without a key.
      const pieces = 8;
      const size = Math.ceil(text.length / pieces);
      for (let index = 0; index < pieces; index += 1) {
        if (signal?.aborted) throw new GenerationCancelledError();
        if (delayMs > 0) await sleep(delayMs / pieces);
        onText?.(text.slice(index * size, (index + 1) * size));
      }
      if (signal?.aborted) throw new GenerationCancelledError();

      return { text, model: dark ? "mock-dark" : "mock", truncated: false, usage: { inputTokens: 0, outputTokens: 0 } };
    },
  };
}
