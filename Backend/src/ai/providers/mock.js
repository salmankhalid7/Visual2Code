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

    async generate({ content, onText, signal, stackId, purpose }) {
      const imageCount = content.filter((part) => part.type === "image").length;
      // Echo the user's request so edits visibly change the page.
      const request = content.filter((part) => part.type === "text").at(-1)?.text
        .split("\n").slice(1).join(" ").trim().slice(0, 120) ?? "";

      // Choosing a stack for a beginner: a fixed, cheap answer.
      if (purpose === "choose_stack") {
        const words = request.toLowerCase();
        const text = /\b(app|dashboard|login|cart|interactive|calculator)\b/.test(words) ? "react" : "html";
        onText?.(text);
        return { text, model: dark ? "mock-dark" : "mock", truncated: false, usage: { inputTokens: 0, outputTokens: 0 } };
      }
      const text = stackId === "html" ? htmlProject({ dark, imageCount, request })
        : stackId === "vue" ? vueProject({ dark, imageCount, request })
          : `Here is the project.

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

/** The demo page as a plain HTML site (HTML stack). */
function htmlProject({ dark, imageCount, request }) {
  const safe = request.replace(/[<>&"]/g, "") || "none";
  return `Here is the site.

<file path="index.html">
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Mock Studio</title>
    <meta name="description" content="A sample page generated without an AI key." />
    <link rel="stylesheet" href="/src/style.css" />
  </head>
  <body class="min-h-screen ${dark ? "bg-slate-900 text-white" : "bg-slate-50 text-slate-900"}">
    <main class="mx-auto max-w-3xl px-6 py-24 text-center">
      <h1 class="text-4xl font-bold tracking-tight sm:text-5xl">Mock generation</h1>
      <p class="mt-4 text-lg text-slate-600">Built from ${imageCount} reference image${imageCount === 1 ? "" : "s"} as plain HTML. Set AI_PROVIDER to use a real model.</p>
      <p class="mt-6 text-sm text-slate-500">Last request: ${safe}</p>
      <button type="button" id="greet" class="mt-8 rounded-md bg-slate-900 px-4 py-2 text-white">Say hello</button>
    </main>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
</file>

<file path="src/main.js">
document.getElementById("greet")?.addEventListener("click", (event) => {
  event.currentTarget.textContent = "Hello!";
});
</file>

<seo>{"siteName": "Mock Studio", "title": "Mock Studio – sample page from Visual2Code", "description": "A sample page generated without an AI key, so you can try Visual2Code's editor, preview, versions and SEO settings before connecting an AI.", "businessType": "website", "themeColor": "#0f172a", "language": "en"}</seo>`;
}

/** The demo page as a Vue project (Vue stack). */
function vueProject({ dark, imageCount, request }) {
  const safe = JSON.stringify(request || "none");
  return `Here is the project.

<file path="src/App.vue">
<script setup>
import Hero from "./components/Hero.vue";
</script>

<template>
  <main class="min-h-screen ${dark ? "bg-slate-900 text-white" : "bg-slate-50 text-slate-900"}">
    <Hero />
  </main>
</template>
</file>

<file path="src/components/Hero.vue">
<script setup>
import { ref } from "vue";
import { Sparkles } from "lucide-vue-next";

const greeted = ref(false);
const request = ${safe};
</script>

<template>
  <section class="mx-auto max-w-3xl px-6 py-24 text-center">
    <Sparkles class="mx-auto size-8" aria-hidden="true" />
    <h1 class="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">Mock generation</h1>
    <p class="mt-4 text-lg text-slate-600">Built from ${imageCount} reference image${imageCount === 1 ? "" : "s"} with Vue. Set AI_PROVIDER to use a real model.</p>
    <p class="mt-6 text-sm text-slate-500">Last request: {{ request }}</p>
    <button type="button" id="greet" class="mt-8 rounded-md bg-slate-900 px-4 py-2 text-white" @click="greeted = true">
      {{ greeted ? "Hello!" : "Say hello" }}
    </button>
  </section>
</template>
</file>

<seo>{"siteName": "Mock Studio", "title": "Mock Studio – sample page from Visual2Code", "description": "A sample page generated without an AI key, so you can try Visual2Code's editor, preview, versions and SEO settings before connecting an AI.", "businessType": "website", "themeColor": "#0f172a", "language": "en"}</seo>`;
}
