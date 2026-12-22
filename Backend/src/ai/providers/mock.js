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

    async generate({ content, system, onText, signal, stackId, purpose }) {
      const imageCount = content.filter((part) => part.type === "image").length;
      // Echo the user's request so edits visibly change the page.
      const request = content.filter((part) => part.type === "text").at(-1)?.text
        .split("\n").slice(1).join(" ").trim().slice(0, 120) ?? "";

      // Design suggestions: a fixed set, so the panel can be tried without keys.
      if (purpose === "design_suggestions") {
        const text = JSON.stringify({
          summary: "A clean start: the message is clear, but the page could do more to turn visitors into customers.",
          suggestions: [
            { title: "Make the main button stand out", why: "The main call to action blends in with the rest of the page, so visitors may miss it.", area: "conversion", impact: "high", prompt: "Make the main call-to-action button in the hero bigger, in a strong accent colour with white text, and add a short line under it saying what happens next." },
            { title: "Add customer reviews", why: "There's nothing yet that shows other people trust this business. Reviews make new visitors more confident.", area: "trust", impact: "high", prompt: "Add a section with three short customer reviews (name, 5 stars, one or two sentences each) after the main content." },
            { title: "More space between sections", why: "Sections sit close together, which makes the page feel busy.", area: "layout", impact: "medium", prompt: "Add more vertical spacing between the page sections (about 96px on computers, 64px on phones)." },
            { title: "Bigger text on phones", why: "Some text is small on a phone screen and hard to read.", area: "mobile", impact: "medium", prompt: "Make body text at least 16px on phones and headings scale down nicely so nothing overflows on small screens." },
          ],
        });
        onText?.(text);
        return { text, model: dark ? "mock-dark" : "mock", truncated: false, usage: { inputTokens: 0, outputTokens: 0 } };
      }
      // Dribbble design extraction (src/dribbble/): a fixed design system, so
      // the pipeline can be tried end to end without a key.
      if (purpose === "dribbble_design_extract") {
        const text = JSON.stringify({
          mood: "warm, artisanal, hand-crafted",
          palette: { background: "#faf6ef", surface: "#ffffff", text: "#2b2016", muted: "#8a7a6a", accent: "#c2703d", accentText: "#ffffff" },
          typography: {
            display: { family: "a warm, slightly rounded serif", usage: "hero headline and section headings", size: "56px, 36px on phones", weight: "600-700" },
            body: { family: "a clean, readable sans", usage: "body text", size: "16-18px", weight: "400-500" },
          },
          spacing: { sections: "generous, about 120px on desktop", density: "airy" },
          layout: ["full-width hero photo with a centred headline", "split section, text beside a photo", "three product cards", "full-width photo band", "footer with hours and contact"],
          buttons: "rounded-full, accent fill, white text, no heavy shadow",
          imagery: "large, warm, natural-light photography",
          notes: "hairline borders and soft shadows; one accent used with restraint",
        });
        onText?.(text);
        return { text, model: dark ? "mock-dark" : "mock", truncated: false, usage: { inputTokens: 0, outputTokens: 0 } };
      }
      // Skills (src/skills/): fixed answers, so the features can be tried without keys.
      if (purpose === "skill_from_website" || purpose === "skill_improve") {
        const text = purpose === "skill_improve"
          ? (content.find((part) => part.type === "text")?.text.match(/<skill>\n([\s\S]*)\n<\/skill>/)?.[1] ?? "").trim()
          : "---\nname: calm-editorial\ndescription: A calm, editorial style with generous white space, serif headings and one warm accent. Use for service businesses that want to feel premium.\n---\n\n## Colours\n- Background #FAF8F5, surfaces #FFFFFF, text #1F2937, muted text #6B7280.\n- One accent, #C2410C, only for buttons and links.\n\n## Typography\n- Headings: Fraunces (Google Font), 600 weight, 56px on computers, 36px on phones, line height 1.1.\n- Body: Inter, 17px, line height 1.7.\n\n## Layout\n- Content 1120px wide, sections 120px apart (72px on phones).\n- Hero: big heading on the left, photo on the right; stacked on phones.\n\n## Components\n- Buttons: 999px corners, 14px 28px padding, accent background, white text, no shadow.\n- Cards: white, 16px corners, a 1px #E5E7EB border, no shadow.\n\n## Writing\n- Short, calm sentences. No exclamation marks.\n";
        onText?.(text);
        return { text, model: dark ? "mock-dark" : "mock", truncated: false, usage: { inputTokens: 0, outputTokens: 0 } };
      }
      if (purpose === "skill_my_taste") {
        const text = "---\nname: my-taste\ndescription: Use on every site: the owner's own design preferences, learned from their edits.\n---\n\n## Spacing and layout\n- Generous white space: sections about 112px apart on computers, 64px on phones.\n\n## Components\n- Buttons and cards have 16px rounded corners.\n- Buttons are dark (#111827) with white text.\n\n## Typography\n- Headings bold (700) and large; body text 18px.\n\n## Things to avoid\n- No gradients behind text.\n";
        onText?.(text);
        return { text, model: dark ? "mock-dark" : "mock", truncated: false, usage: { inputTokens: 0, outputTokens: 0 } };
      }
      if (purpose === "skill_check") {
        const names = [...(content.at(-1)?.text ?? "").matchAll(/<skill name="([^"]+)"/g)].map((m) => m[1]);
        const text = JSON.stringify({
          results: names.map((skill, i) => (i === 0
            ? { skill, verdict: "mostly", summary: "The site follows most of this skill, with a couple of gaps.", problems: [
              { title: "Buttons need more contrast", why: "The skill asks for clear, high-contrast buttons; the main button is pale.", prompt: "Make the main button use a strong accent background with white text, and at least 4.5:1 contrast." },
              { title: "Bigger tap targets on phones", why: "The skill asks for 44px tap targets; some links are smaller on phones.", prompt: "Make every button and link in the navigation at least 44px tall on phones." },
            ] }
            : { skill, verdict: "follows", summary: "The site follows this skill well.", problems: [] })),
        });
        onText?.(text);
        return { text, model: dark ? "mock-dark" : "mock", truncated: false, usage: { inputTokens: 0, outputTokens: 0 } };
      }
      // Planning a build (src/library/buildPlanner.js): picks nothing, so
      // tests never reach the internet for skills or components.
      if (purpose === "plan_build") {
        const text = '{"skills": [], "components": [], "why": "mock"}';
        onText?.(text);
        return { text, model: dark ? "mock-dark" : "mock", truncated: false, usage: { inputTokens: 0, outputTokens: 0 } };
      }
      // Choosing a stack for a beginner: a fixed, cheap answer.
      if (purpose === "choose_stack") {
        const words = request.toLowerCase();
        const stack = /\b(app|dashboard|login|cart|interactive|calculator)\b/.test(words) ? "react" : "html";
        // A site that saves what visitors enter needs a server.
        const backend = /\b(guestbook|comments?|sign-?ups?|bookings?|orders?|database|backend|saves?|stores?)\b/.test(words) ? "backend" : "static";
        const text = `${stack} ${backend}`;
        onText?.(text);
        return { text, model: dark ? "mock-dark" : "mock", truncated: false, usage: { inputTokens: 0, outputTokens: 0 } };
      }
      // The user's uploaded files (pipeline.js adds a note listing them):
      // the first image is shown and the first font used for the heading.
      const files = uploadedFiles(content);
      // "…with an about page", "two pages": a small two-page site.
      const multiPage = /\bpages?\b/i.test(request);
      // A project with a backend (its system prompt describes server/routes.js).
      const fullStack = typeof system === "string" && system.includes("server/routes.js");
      const text = fullStack ? guestbookProject(stackId, { dark })
        : multiPage ? multiPageProject(stackId, { dark, request })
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
 * A small guestbook with a server: the page lists and adds entries through
 * /api/entries, which server/routes.js answers from a SQLite table. In every
 * stack, for trying full-stack projects without an AI key.
 */
function guestbookProject(stackId, { dark }) {
  const body = dark ? "bg-slate-900 text-white" : "bg-slate-50 text-slate-900";
  const SEO = `<seo>{"siteName": "Guestbook", "title": "Guestbook – a sample site with a server", "description": "A guestbook with a server and database, generated without an AI key, so you can try Visual2Code's full-stack projects, preview and exports before connecting an AI.", "businessType": "website", "themeColor": "#0f172a", "language": "en"}</seo>`;
  const server = `<file path="server/schema.sql">
CREATE TABLE IF NOT EXISTS entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO entries (name, message) SELECT 'Visual2Code', 'Welcome to the guestbook!' WHERE NOT EXISTS (SELECT 1 FROM entries);
</file>

<file path="server/routes.js">
export function registerRoutes(app, db) {
  app.get("/api/entries", (req, res) => {
    res.json(db.prepare("SELECT id, name, message, created_at FROM entries ORDER BY id DESC LIMIT 100").all());
  });

  app.post("/api/entries", (req, res) => {
    const { name, message } = req.body ?? {};
    if (typeof name !== "string" || !name.trim() || typeof message !== "string" || !message.trim()) {
      return res.status(400).json({ error: "Name and message are required" });
    }
    const result = db.prepare("INSERT INTO entries (name, message) VALUES (?, ?)").run(name.trim().slice(0, 80), message.trim().slice(0, 500));
    res.status(201).json(db.prepare("SELECT id, name, message, created_at FROM entries WHERE id = ?").get(result.lastInsertRowid));
  });

  app.delete("/api/entries/:id", (req, res) => {
    const result = db.prepare("DELETE FROM entries WHERE id = ?").run(Number(req.params.id));
    if (result.changes === 0) return res.status(404).json({ error: "Entry not found" });
    res.sendStatus(204);
  });
}
</file>`;
  const form = (attrs) => `<form ${attrs.form} class="mt-8 space-y-3">
          <div><label for="name" class="block text-sm font-medium">Name</label><input id="name" name="name" required maxlength="80" ${attrs.name} class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900" /></div>
          <div><label for="message" class="block text-sm font-medium">Message</label><textarea id="message" name="message" required maxlength="500" rows="3" ${attrs.message} class="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-slate-900"></textarea></div>
          <button type="submit" class="rounded-md bg-slate-900 px-4 py-2 text-white ring-1 ring-white/40">Sign the guestbook</button>
        </form>`;
  if (stackId === "html") {
    return `Here is the site.

<file path="index.html">
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Guestbook</title>
    <meta name="description" content="A guestbook with a server and database." />
    <link rel="stylesheet" href="/src/style.css" />
  </head>
  <body class="min-h-screen ${body}">
    <main class="mx-auto max-w-xl px-6 py-16">
      <h1 class="text-4xl font-bold">Guestbook</h1>
      <p class="mt-2 text-slate-500">Leave a message. It is saved by the server.</p>
      ${form({ form: 'id="entry-form"', name: "", message: "" })}
      <p id="status" role="status" class="mt-4 text-sm text-red-600"></p>
      <ul id="entries" class="mt-6 space-y-3"></ul>
    </main>
    <script type="module" src="/src/main.js"></script>
  </body>
</html>
</file>

<file path="src/main.js">
const list = document.getElementById("entries");
const status = document.getElementById("status");

async function load() {
  try {
    const response = await fetch("/api/entries");
    if (!response.ok) throw new Error("Could not load the guestbook");
    const entries = await response.json();
    list.replaceChildren(...entries.map((entry) => {
      const item = document.createElement("li");
      item.className = "rounded-md border border-slate-300 p-3";
      const name = document.createElement("strong");
      name.textContent = entry.name;
      const message = document.createElement("p");
      message.textContent = entry.message;
      item.append(name, message);
      return item;
    }));
  } catch (error) {
    status.textContent = error.message;
  }
}

document.getElementById("entry-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  status.textContent = "";
  const form = event.currentTarget;
  const response = await fetch("/api/entries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: form.name.value, message: form.message.value }),
  });
  if (!response.ok) {
    status.textContent = (await response.json()).error ?? "Could not save";
    return;
  }
  form.reset();
  load();
});

load();
</file>

${server}

${SEO}`;
  }
  if (stackId === "vue") {
    return `Here is the project.

<file path="src/App.vue">
<script setup>
import { onMounted, ref } from "vue";

const entries = ref(null);
const error = ref("");
const name = ref("");
const message = ref("");

async function load() {
  try {
    const response = await fetch("/api/entries");
    if (!response.ok) throw new Error("Could not load the guestbook");
    entries.value = await response.json();
  } catch (e) {
    error.value = e.message;
  }
}

async function submit() {
  error.value = "";
  const response = await fetch("/api/entries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: name.value, message: message.value }),
  });
  if (!response.ok) {
    error.value = (await response.json()).error ?? "Could not save";
    return;
  }
  name.value = "";
  message.value = "";
  load();
}

onMounted(load);
</script>

<template>
  <main class="min-h-screen ${body}">
    <div class="mx-auto max-w-xl px-6 py-16">
      <h1 class="text-4xl font-bold">Guestbook</h1>
      <p class="mt-2 text-slate-500">Leave a message. It is saved by the server.</p>
      ${form({ form: '@submit.prevent="submit"', name: 'v-model="name"', message: 'v-model="message"' })}
      <p v-if="error" role="status" class="mt-4 text-sm text-red-600">{{ error }}</p>
      <ul class="mt-6 space-y-3">
        <li v-for="entry in entries" :key="entry.id" class="rounded-md border border-slate-300 p-3"><strong>{{ entry.name }}</strong><p>{{ entry.message }}</p></li>
      </ul>
    </div>
  </main>
</template>
</file>

${server}

${SEO}`;
  }
  if (stackId === "angular") {
    return `Here is the project.

<file path="src/app.component.ts">
import { Component, signal } from "@angular/core";

type Entry = { id: number; name: string; message: string };

@Component({
  selector: "app-root",
  template: \`
    <main class="min-h-screen ${body}">
      <div class="mx-auto max-w-xl px-6 py-16">
        <h1 class="text-4xl font-bold">Guestbook</h1>
        <p class="mt-2 text-slate-500">Leave a message. It is saved by the server.</p>
        ${form({ form: '(submit)="submit($event)"', name: '[value]="name()" (input)="name.set($any($event.target).value)"', message: '[value]="message()" (input)="message.set($any($event.target).value)"' })}
        @if (error()) {
          <p role="status" class="mt-4 text-sm text-red-600">{{ error() }}</p>
        }
        <ul class="mt-6 space-y-3">
          @for (entry of entries(); track entry.id) {
            <li class="rounded-md border border-slate-300 p-3"><strong>{{ entry.name }}</strong><p>{{ entry.message }}</p></li>
          }
        </ul>
      </div>
    </main>
  \`,
})
export class AppComponent {
  entries = signal<Entry[]>([]);
  error = signal("");
  name = signal("");
  message = signal("");

  constructor() {
    this.load();
  }

  async load() {
    try {
      const response = await fetch("/api/entries");
      if (!response.ok) throw new Error("Could not load the guestbook");
      this.entries.set(await response.json());
    } catch (e) {
      this.error.set((e as Error).message);
    }
  }

  async submit(event: Event) {
    event.preventDefault();
    this.error.set("");
    const response = await fetch("/api/entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: this.name(), message: this.message() }),
    });
    if (!response.ok) {
      this.error.set((await response.json()).error ?? "Could not save");
      return;
    }
    this.name.set("");
    this.message.set("");
    this.load();
  }
}
</file>

${server}

${SEO}`;
  }
  return `Here is the project.

<file path="src/App.jsx">
import { useEffect, useState } from "react";

export default function App() {
  const [entries, setEntries] = useState([]);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");

  async function load() {
    try {
      const response = await fetch("/api/entries");
      if (!response.ok) throw new Error("Could not load the guestbook");
      setEntries(await response.json());
    } catch (e) {
      setError(e.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function submit(event) {
    event.preventDefault();
    setError("");
    const response = await fetch("/api/entries", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, message }),
    });
    if (!response.ok) {
      setError((await response.json()).error ?? "Could not save");
      return;
    }
    setName("");
    setMessage("");
    load();
  }

  return (
    <main className="min-h-screen ${body}">
      <div className="mx-auto max-w-xl px-6 py-16">
        <h1 className="text-4xl font-bold">Guestbook</h1>
        <p className="mt-2 text-slate-500">Leave a message. It is saved by the server.</p>
        ${form({ form: "onSubmit={submit}", name: "value={name} onChange={(e) => setName(e.target.value)}", message: "value={message} onChange={(e) => setMessage(e.target.value)}" }).replace(/class="/g, 'className="').replace(/ for="/g, ' htmlFor="').replace(/maxlength=/g, "maxLength=")}
        {error && <p role="status" className="mt-4 text-sm text-red-600">{error}</p>}
        <ul className="mt-6 space-y-3">
          {entries.map((entry) => (
            <li key={entry.id} className="rounded-md border border-slate-300 p-3"><strong>{entry.name}</strong><p>{entry.message}</p></li>
          ))}
        </ul>
      </div>
    </main>
  );
}
</file>

${server}

${SEO}`;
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
