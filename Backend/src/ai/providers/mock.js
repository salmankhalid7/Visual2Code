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
      // The user's uploaded files (pipeline.js adds a note listing them):
      // the first image is shown and the first font used for the heading.
      const files = uploadedFiles(content);
      // "…with an about page", "two pages": a small two-page site.
      const multiPage = /\bpages?\b/i.test(request);
      const text = multiPage ? multiPageProject(stackId, { dark, request })
        : stackId === "html" ? htmlProject({ dark, imageCount, request, files })
        : stackId === "vue" ? vueProject({ dark, imageCount, request, files })
        : stackId === "angular" ? angularProject({ dark, imageCount, request, files })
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
${files.image ? `      <img src="${files.image.url}" alt="${files.image.alt}"${files.image.size} className="mx-auto mb-8 max-h-40 w-auto" />\n` : ""}      <h1 className="text-4xl font-bold tracking-tight sm:text-5xl"${files.font ? ` style={{ fontFamily: '"${files.font}", sans-serif' }}` : ""}>Mock generation</h1>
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

/**
 * The first image and font from the note about the user's files
 * (siteAssets.js assetsPromptText), so the demo page visibly uses them.
 */
function uploadedFiles(content) {
  const note = content.find((part) => part.type === "text" && part.text.startsWith("The user uploaded these files"))?.text ?? "";
  const image = /^- (\/assets\/[a-z0-9._-]+)(?: \((\d+)×(\d+)\))?(?: – (.*))?$/m.exec(note.split("\nImages:\n")[1] ?? "");
  const font = /font-family: "([^"]+)"/.exec(note.split("\nFonts")[1] ?? "");
  return {
    image: image ? { url: image[1], alt: (image[4] ?? "Uploaded image").replace(/["<>&{}]/g, ""), size: image[2] ? ` width="${image[2]}" height="${image[3]}"` : "" } : null,
    font: font ? font[1].replace(/['"<>&{}\\]/g, "") : null,
  };
}

/** The demo page as a plain HTML site (HTML stack). */
function htmlProject({ dark, imageCount, request, files = {} }) {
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
${files.image ? `      <img src="${files.image.url}" alt="${files.image.alt}"${files.image.size} class="mx-auto mb-8 max-h-40 w-auto" />\n` : ""}      <h1 class="text-4xl font-bold tracking-tight sm:text-5xl"${files.font ? ` style="font-family: '${files.font}', sans-serif"` : ""}>Mock generation</h1>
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

/** The demo page as an Angular project (Angular stack). */
function angularProject({ dark, imageCount, request, files = {} }) {
  const safe = JSON.stringify(request || "none");
  return `Here is the project.

<file path="src/app.component.ts">
import { Component, signal } from "@angular/core";

@Component({
  selector: "app-root",
  template: \`
    <main class="min-h-screen ${dark ? "bg-slate-900 text-white" : "bg-slate-50 text-slate-900"}">
      <section class="mx-auto max-w-3xl px-6 py-24 text-center">
${files.image ? `        <img src="${files.image.url}" alt="${files.image.alt}"${files.image.size} class="mx-auto mb-8 max-h-40 w-auto" />\n` : ""}        <svg class="mx-auto size-8" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="m12 3 1.9 5.8L20 11l-6.1 2.2L12 19l-1.9-5.8L4 11l6.1-2.2Z" /></svg>
        <h1 class="mt-4 text-4xl font-bold tracking-tight sm:text-5xl"${files.font ? ` style="font-family: '${files.font}', sans-serif"` : ""}>Mock generation</h1>
        <p class="mt-4 text-lg text-slate-600">Built from ${imageCount} reference image${imageCount === 1 ? "" : "s"} with Angular. Set AI_PROVIDER to use a real model.</p>
        <p class="mt-6 text-sm text-slate-500">Last request: {{ request }}</p>
        <button type="button" id="greet" class="mt-8 rounded-md bg-slate-900 px-4 py-2 text-white" (click)="greet()">{{ greeted() ? "Hello!" : "Say hello" }}</button>
      </section>
    </main>
  \`,
})
export class AppComponent {
  request = ${safe};
  greeted = signal(false);
  greet() { this.greeted.set(true); }
}
</file>

<seo>{"siteName": "Mock Studio", "title": "Mock Studio – sample page from Visual2Code", "description": "A sample page generated without an AI key, so you can try Visual2Code's editor, preview, versions and SEO settings before connecting an AI.", "businessType": "website", "themeColor": "#0f172a", "language": "en"}</seo>`;
}

/** The demo page as a Vue project (Vue stack). */
function vueProject({ dark, imageCount, request, files = {} }) {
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
${files.image ? `    <img src="${files.image.url}" alt="${files.image.alt}"${files.image.size} class="mx-auto mb-8 max-h-40 w-auto" />\n` : ""}    <Sparkles class="mx-auto size-8" aria-hidden="true" />
    <h1 class="mt-4 text-4xl font-bold tracking-tight sm:text-5xl"${files.font ? ` style="font-family: '${files.font}', sans-serif"` : ""}>Mock generation</h1>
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

const SEO_PAGES = `<seo>{"siteName": "Mock Studio", "title": "Mock Studio – sample site from Visual2Code", "description": "A two-page sample site generated without an AI key, so you can try Visual2Code's pages, preview, versions and SEO settings before connecting an AI.", "businessType": "website", "themeColor": "#0f172a", "language": "en", "pages": [{"path": "/about", "title": "About Mock Studio", "description": "Who makes Mock Studio's sample pages, and why they exist: to try Visual2Code without an AI key."}]}</seo>`;

/** A two-page demo site (Home, About) in the given stack. */
function multiPageProject(stackId, { dark }) {
  const body = dark ? "bg-slate-900 text-white" : "bg-slate-50 text-slate-900";
  if (stackId === "html") {
    const page = (title, heading, text) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title}</title>
    <link rel="stylesheet" href="/src/style.css" />
  </head>
  <body class="min-h-screen ${body}">
    <header class="flex gap-4 p-6"><nav aria-label="Main" class="flex gap-4"><a href="index.html">Home</a><a href="about.html">About</a></nav></header>
    <main class="mx-auto max-w-3xl px-6 py-16"><h1 class="text-4xl font-bold">${heading}</h1><p class="mt-4">${text}</p></main>
  </body>
</html>`;
    return `Here is the site.

<file path="index.html">
${page("Mock Studio", "Mock generation", "The home page of a two-page sample site.")}
</file>

<file path="about.html">
${page("About Mock Studio", "About us", "The about page of the sample site.")}
</file>

${SEO_PAGES}`;
  }
  if (stackId === "angular") {
    const page = (name, heading, text) => `<file path="src/pages/${name.toLowerCase()}.component.ts">
import { Component } from "@angular/core";

@Component({
  selector: "app-${name.toLowerCase()}",
  template: \`<h1 class="text-4xl font-bold">${heading}</h1><p class="mt-4">${text}</p>\`,
})
export class ${name}Component {}
</file>`;
    return `Here is the site.

<file path="src/routes.ts">
import type { Routes } from "@angular/router";
import { HomeComponent } from "./pages/home.component";
import { AboutComponent } from "./pages/about.component";

export const routes: Routes = [
  { path: "", component: HomeComponent },
  { path: "about", component: AboutComponent },
];
</file>

<file path="src/app.component.ts">
import { Component } from "@angular/core";
import { RouterLink, RouterOutlet } from "@angular/router";

@Component({
  selector: "app-root",
  imports: [RouterLink, RouterOutlet],
  template: \`
    <div class="min-h-screen ${body}">
      <header class="p-6"><nav aria-label="Main" class="flex gap-4"><a routerLink="/">Home</a><a routerLink="/about">About</a></nav></header>
      <main class="mx-auto max-w-3xl px-6 py-16"><router-outlet /></main>
    </div>
  \`,
})
export class AppComponent {}
</file>

${page("Home", "Mock generation", "The home page of a two-page sample site.")}

${page("About", "About us", "The about page of the sample site.")}

${SEO_PAGES}`;
  }
  if (stackId === "vue") {
    return `Here is the site.

<file path="src/router.js">
import Home from "./pages/Home.vue";
import About from "./pages/About.vue";

export const routes = [
  { path: "/", component: Home },
  { path: "/about", component: About },
];
</file>

<file path="src/App.vue">
<template>
  <div class="min-h-screen ${body}">
    <header class="p-6"><nav aria-label="Main" class="flex gap-4"><RouterLink to="/">Home</RouterLink><RouterLink to="/about">About</RouterLink></nav></header>
    <main class="mx-auto max-w-3xl px-6 py-16"><RouterView /></main>
  </div>
</template>
</file>

<file path="src/pages/Home.vue">
<template><h1 class="text-4xl font-bold">Mock generation</h1><p class="mt-4">The home page of a two-page sample site.</p></template>
</file>

<file path="src/pages/About.vue">
<template><h1 class="text-4xl font-bold">About us</h1><p class="mt-4">The about page of the sample site.</p></template>
</file>

${SEO_PAGES}`;
  }
  return `Here is the site.

<file path="src/App.jsx">
import { Link, Route, Routes } from "react-router";
import Home from "./pages/Home.jsx";
import About from "./pages/About.jsx";

export default function App() {
  return (
    <div className="min-h-screen ${body}">
      <header className="p-6">
        <nav aria-label="Main" className="flex gap-4"><Link to="/">Home</Link><Link to="/about">About</Link></nav>
      </header>
      <main className="mx-auto max-w-3xl px-6 py-16">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/about" element={<About />} />
        </Routes>
      </main>
    </div>
  );
}
</file>

<file path="src/pages/Home.jsx">
export default function Home() {
  return (
    <>
      <title>Mock Studio</title>
      <h1 className="text-4xl font-bold">Mock generation</h1>
      <p className="mt-4">The home page of a two-page sample site.</p>
    </>
  );
}
</file>

<file path="src/pages/About.jsx">
export default function About() {
  return (
    <>
      <title>About Mock Studio</title>
      <h1 className="text-4xl font-bold">About us</h1>
      <p className="mt-4">The about page of the sample site.</p>
    </>
  );
}
</file>

${SEO_PAGES}`;
}
