import test from "node:test";
import assert from "node:assert/strict";
import { UnrecoverableError } from "bullmq";
import { runGeneration } from "../src/generation/pipeline.js";
import { checkProject } from "../src/generation/checkProject.js";
import { GeneratedOutputError } from "../src/generation/parseFiles.js";
import { REACT_SCAFFOLD } from "../src/generation/scaffold.js";

/** A stand-in AI that gives scripted answers in order and records the requests. */
function scripted(...answers) {
  const requests = [];
  return {
    requests,
    provider: {
      name: "fake",
      model: "fake-1",
      async generate(request) {
        requests.push(request);
        const next = answers.shift();
        if (!next) throw new Error("unexpected extra call");
        return { text: next.text, truncated: Boolean(next.truncated), model: "fake-1", usage: { inputTokens: 10, outputTokens: 5 } };
      },
    },
  };
}
const file = (path, body) => `<file path="${path}">\n${body}\n</file>`;
const APP = file("src/App.jsx", 'import Hero from "./components/Hero.jsx";\nexport default function App() { return <Hero />; }');
const HERO = file("src/components/Hero.jsx", "export default function Hero() { return <h1>Hi</h1>; }");
const lastText = (request) => request.content.at(-1).text;

test("the code check accepts a working project and explains broken ones", async () => {
  const good = { ...REACT_SCAFFOLD, "src/App.jsx": "export default function App() { return <p>ok</p>; }\n" };
  assert.deepEqual(await checkProject(good), { ok: true });
  const bad = await checkProject({
    ...REACT_SCAFFOLD,
    "src/App.jsx": 'import Nav from "./Nav";\nimport { motion } from "framer-motion";\nexport default function App() { return <Nav />; }\n',
  });
  assert.equal(bad.ok, false);
  assert.match(bad.errors.map((e) => e.message).join("\n"), /Cannot find "\.\/Nav"[\s\S]*"framer-motion" isn't installed/);
  const noDefault = await checkProject({ ...REACT_SCAFFOLD, "src/App.jsx": "export function App() { return null; }\n" });
  assert.match(noDefault.errors[0].message, /No matching export|default-export/);
});

test("a clean answer is saved after one call", async () => {
  const ai = scripted({ text: `${APP}\n${HERO}` });
  const stages = [];
  const result = await runGeneration({ provider: ai.provider, base: null, images: [], prompt: "a hero", onStage: (s) => stages.push(s) });
  assert.deepEqual(stages, ["generating", "checking"]);
  assert.deepEqual(result.changes.changedFiles, ["src/App.jsx", "src/components/Hero.jsx"]);
  assert.ok(result.files["src/main.jsx"] && result.files["package.json"], "scaffold included");
  assert.deepEqual(result.pipeline, { calls: 1, continuations: 0, repairs: 0, fixedProblems: [], visualCheck: "off", polish: "clean", redesign: false });
  assert.deepEqual(result.usage, { inputTokens: 10, outputTokens: 5 });
});

test("code that doesn't build is shown to the AI with the errors, then fixed", async () => {
  const ai = scripted({ text: APP }, { text: HERO });
  const stages = [];
  const result = await runGeneration({ provider: ai.provider, base: null, images: [], prompt: "x", onStage: (s) => stages.push(s) });
  assert.deepEqual(stages, ["generating", "checking", "repairing", "checking"]);
  assert.match(lastText(ai.requests[1]), /doesn't build[\s\S]*Cannot find "\.\/components\/Hero\.jsx"/);
  assert.ok(result.files["src/components/Hero.jsx"]);
  assert.equal(result.pipeline.repairs, 1);
  assert.equal(result.pipeline.calls, 2);
});

test("if the repair doesn't work either, the job fails (and is retried)", async () => {
  const ai = scripted({ text: APP }, { text: file("src/components/Other.jsx", "export default () => null;") });
  await assert.rejects(
    runGeneration({ provider: ai.provider, base: null, images: [], prompt: "x" }),
    (error) => error instanceof GeneratedOutputError && !(error instanceof UnrecoverableError) && /couldn't fix/.test(error.message),
  );
});

test("a cut-off answer keeps its complete files and asks for the rest", async () => {
  const cut = `${APP}\n<file path="src/components/Hero.jsx">\nexport default function Hero() { return <h1>Hi`;
  const ai = scripted({ text: cut, truncated: true }, { text: HERO });
  const stages = [];
  const result = await runGeneration({ provider: ai.provider, base: null, images: [{ mimeType: "image/png", base64: "AA==" }], prompt: "my page", onStage: (s) => stages.push(s) });
  assert.deepEqual(stages, ["generating", "continuing", "checking"]);
  const follow = lastText(ai.requests[1]);
  assert.match(follow, /cut off[\s\S]*src\/App\.jsx[\s\S]*my page/);
  assert.ok(ai.requests[1].content.some((part) => part.type === "image"), "the screenshots go with it");
  assert.match(ai.requests[1].content[0].text, /<file path="src\/App\.jsx">/, "complete files are shown back");
  assert.equal(result.files["src/components/Hero.jsx"], "export default function Hero() { return <h1>Hi</h1>; }\n");
  assert.equal(result.pipeline.continuations, 1);
});

test("an answer cut off too many times stops with plain advice, without retrying", async () => {
  const ai = scripted({ text: APP, truncated: true }, { text: "", truncated: true }, { text: "", truncated: true });
  await assert.rejects(
    runGeneration({ provider: ai.provider, base: null, images: [], prompt: "huge", maxContinuations: 2 }),
    (error) => error instanceof UnrecoverableError && /too big to finish even in parts/.test(error.message),
  );
  assert.equal(ai.requests.length, 3, "first answer + 2 continuations");
});

test("a big file cut off again and again is carried on part by part, not restarted", async () => {
  const first = `${APP}
<file path="src/components/Hero.jsx">
export default function Hero() {
  return (
    <section>
      <h1>Fresh bread`;
  // The second part repeats a little at the seam and is cut off again.
  const second = `<continue path="src/components/Hero.jsx">
      <h1>Fresh bread every morning</h1>
      <p>Baked at 5am`;
  const third = `<continue path="src/components/Hero.jsx">
 in Lahore.</p>
    </section>
  );
}
</continue>`;
  const ai = scripted({ text: first, truncated: true }, { text: second, truncated: true }, { text: third });
  const stages = [];
  const result = await runGeneration({ provider: ai.provider, base: null, images: [], prompt: "bakery", onStage: (s) => stages.push(s) });
  assert.deepEqual(stages, ["generating", "continuing", "continuing", "checking"]);
  assert.match(lastText(ai.requests[1]), /middle of writing src\/components\/Hero\.jsx[\s\S]*<h1>Fresh bread[\s\S]*<continue path="src\/components\/Hero\.jsx">/);
  assert.equal(
    result.files["src/components/Hero.jsx"],
    "export default function Hero() {\n  return (\n    <section>\n      <h1>Fresh bread every morning</h1>\n      <p>Baked at 5am in Lahore.</p>\n    </section>\n  );\n}\n",
  );
  assert.equal(result.pipeline.continuations, 2);
});

test("a part written without the <continue> tag still carries on the file", async () => {
  const first = `${APP}\n<file path="src/components/Hero.jsx">\nexport default function Hero() {\n  return <h1>Fresh bread`;
  const ai = scripted({ text: first, truncated: true }, { text: "```jsx\n every morning</h1>;\n}\n```" });
  const result = await runGeneration({ provider: ai.provider, base: null, images: [], prompt: "bakery" });
  assert.match(result.files["src/components/Hero.jsx"], /<h1>Fresh bread every morning<\/h1>;\n}/);
});

test("a part that adds nothing stops the build instead of looping", async () => {
  const first = `${APP}\n<file path="src/components/Hero.jsx">\nexport default function Hero() {`;
  const ai = scripted({ text: first, truncated: true }, { text: '<continue path="src/components/Hero.jsx">', truncated: true });
  await assert.rejects(
    runGeneration({ provider: ai.provider, base: null, images: [], prompt: "x" }),
    (error) => error instanceof UnrecoverableError && /stopped making progress/.test(error.message),
  );
});

test("edits report what changed and what was deleted", async () => {
  const base = {
    source: {
      "src/App.jsx": 'import Hero from "./components/Hero.jsx";\nexport default function App() { return <Hero />; }\n',
      "src/components/Hero.jsx": "export default function Hero() { return <h1>Old</h1>; }\n",
      "src/components/Unused.jsx": "export default () => null;\n",
      "src/index.css": '@import "tailwindcss";\n',
    },
    scaffold: { "src/main.jsx": REACT_SCAFFOLD["src/main.jsx"], "package.json": REACT_SCAFFOLD["package.json"] },
  };
  const ai = scripted({ text: `${file("src/components/Hero.jsx", "export default function Hero() { return <h1>New</h1>; }")}\n<delete path="src/components/Unused.jsx"/>` });
  const result = await runGeneration({ provider: ai.provider, base, images: [], prompt: "new title" });
  assert.deepEqual(result.changes, { changedFiles: ["src/components/Hero.jsx"], deletedFiles: ["src/components/Unused.jsx"] });
  assert.match(lastText(ai.requests[0]), /Change request from the user:\nnew title/);
});

import { createOpenAICompatibleProvider } from "../src/ai/providers/openaiCompatible.js";
import { explainProviderError } from "../src/ai/providerErrors.js";

function fakeApi(...responses) {
  const calls = [];
  return {
    calls,
    fetchImpl: async () => {
      calls.push(Date.now());
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return new Response(JSON.stringify(next.body ?? {}), { status: next.status, headers: next.headers ?? {} });
    },
  };
}
const OK = { status: 200, body: { model: "m", choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: {} } };
const client = (api, sleeps) => createOpenAICompatibleProvider({
  name: "gemini", baseUrl: "https://example.test", apiKey: "k", model: "gemini-4-hydrogen", supportsVision: true,
  maxOutputTokens: 100, timeoutMs: 5_000, fetchImpl: api.fetchImpl, sleep: async (ms) => sleeps.push(ms),
});
const generate = (provider) => provider.generate({ system: "s", content: [{ type: "text", text: "t" }] });

test("a busy provider is retried, honouring Retry-After", async () => {
  const sleeps = [];
  const api = fakeApi({ status: 429, headers: { "retry-after": "2" } }, { status: 503 }, OK);
  const result = await generate(client(api, sleeps));
  assert.equal(result.text, "ok");
  assert.equal(api.calls.length, 3);
  assert.deepEqual(sleeps, [2000, 3000], "Retry-After first, then backoff");
});

test("network blips are retried; giving up says so in plain words", async () => {
  const sleeps = [];
  const blip = () => Object.assign(new TypeError("fetch failed"), {});
  const api = fakeApi(blip(), blip(), blip());
  await assert.rejects(generate(client(api, sleeps)), (e) => e.code === "PROVIDER_TRANSIENT" && /Couldn't reach Gemini/.test(e.message));
  assert.equal(api.calls.length, 3);
});

test("problems retrying can't fix stop at once, with advice", async () => {
  for (const [response, pattern] of [
    [{ status: 401 }, /Gemini rejected the API key\. Reconnect it in AI settings/],
    [{ status: 402 }, /out of credit/],
    [{ status: 429, body: { error: { message: "You exceeded your current quota", code: "insufficient_quota" } } }, /out of credit/],
    [{ status: 429, body: [{ error: { code: 429, message: "Quota exceeded for requests per day", status: "RESOURCE_EXHAUSTED" } }] }, /usage limit has been reached/],
    [{ status: 404, body: { error: { message: "model not found" } } }, /doesn't offer the model "gemini-4-hydrogen"/],
    [{ status: 400, body: { error: { message: "This model's maximum context length is 128000 tokens" } } }, /too much for Gemini to read at once/],
  ]) {
    const sleeps = [];
    const api = fakeApi(response);
    await assert.rejects(generate(client(api, sleeps)), (e) => e instanceof UnrecoverableError && pattern.test(e.message), JSON.stringify(response));
    assert.equal(api.calls.length, 1, "not retried");
  }
});

test("error explanations for Claude", () => {
  assert.match(explainProviderError("anthropic", { status: 400, detail: "Your credit balance is too low to access the Anthropic API." }).message, /Claude account is out of credit/);
  assert.equal(explainProviderError("anthropic", { status: 503, detail: "Overloaded" }).code, "PROVIDER_TRANSIENT");
});

test("icons: real lucide-react icons build; made-up names are caught for repair", async () => {
  const app = (icons) => ({ ...REACT_SCAFFOLD, "src/App.jsx": `import { ${icons} } from "lucide-react";\nexport default function App() { return <p><Menu className="size-5" /></p>; }\n` });
  assert.deepEqual(await checkProject(app("Menu, ArrowRight")), { ok: true });
  const bad = await checkProject(app("Menu, TotallyMadeUpIcon"));
  assert.match(bad.errors[0].message, /No matching export .* for import "TotallyMadeUpIcon"/);
  assert.ok(JSON.parse(REACT_SCAFFOLD["package.json"]).dependencies["lucide-react"], "exported projects get it too");
});

const SHOT = { label: "desktop", width: 1280, mimeType: "image/jpeg", base64: "AA==" };
const REFERENCE = [{ mimeType: "image/png", base64: "BB==", label: "desktop" }];
const visualWith = (render) => ({ rounds: 1, render });

test("visual check: only with reference images; NO_CHANGES keeps the code", async () => {
  const off = await runGeneration({ provider: scripted({ text: `${APP}\n${HERO}` }).provider, base: null, images: [], prompt: "x", visual: visualWith(async () => assert.fail("no render without references")) });
  assert.equal(off.pipeline.visualCheck, "off");

  const ai = scripted({ text: `${APP}\n${HERO}` }, { text: "NO_CHANGES" });
  const stages = [];
  const result = await runGeneration({ provider: ai.provider, base: null, images: REFERENCE, prompt: "x", visual: visualWith(async () => ({ shots: [SHOT], runtimeErrors: [] })), onStage: (s) => stages.push(s) });
  assert.deepEqual(stages, ["generating", "checking", "comparing"]);
  assert.equal(result.pipeline.visualCheck, "matched");
  const compare = ai.requests[1].content;
  assert.equal(compare.filter((part) => part.type === "image").length, 2, "reference + screenshot of the result");
  assert.match(compare.at(-1).text, /Compare the screenshots[\s\S]*NO_CHANGES/);
});

test("visual check: improvements are kept, a fix that breaks the build is dropped", async () => {
  const better = file("src/components/Hero.jsx", 'export default function Hero() { return <h1 className="text-6xl">Hi</h1>; }');
  const improved = await runGeneration({
    provider: scripted({ text: `${APP}\n${HERO}` }, { text: better }).provider,
    base: null, images: REFERENCE, prompt: "x",
    visual: visualWith(async () => ({ shots: [SHOT], runtimeErrors: ["TypeError: x is undefined"] })),
  });
  assert.equal(improved.pipeline.visualCheck, "improved");
  assert.match(improved.files["src/components/Hero.jsx"], /text-6xl/);

  const broken = file("src/components/Hero.jsx", 'import Gone from "./Gone";\nexport default function Hero() { return <Gone />; }');
  const kept = await runGeneration({
    provider: scripted({ text: `${APP}\n${HERO}` }, { text: broken }).provider,
    base: null, images: REFERENCE, prompt: "x",
    visual: visualWith(async () => ({ shots: [SHOT], runtimeErrors: [] })),
  });
  assert.equal(kept.pipeline.visualCheck, "matched", "the broken fix is not applied");
  assert.match(kept.files["src/components/Hero.jsx"], /<h1>Hi<\/h1>/);
});

test("visual check: a failed render is skipped, never failing the run", async () => {
  const result = await runGeneration({
    provider: scripted({ text: `${APP}\n${HERO}` }).provider,
    base: null, images: REFERENCE, prompt: "x",
    visual: visualWith(async () => { throw new Error("no browser"); }),
  });
  assert.equal(result.pipeline.visualCheck, "skipped: no browser");
  assert.ok(result.files["src/App.jsx"]);
});

test("the screenshot page bundles the project (React, icons, fonts) without a browser", async () => {
  const { buildPreviewPage, findBrowser } = await import("../src/generation/renderPreview.js");
  const html = await buildPreviewPage({
    ...REACT_SCAFFOLD,
    "src/index.css": '@import url("https://fonts.googleapis.com/css2?family=Inter&display=swap");\n@import "tailwindcss";\n',
    "src/App.jsx": 'import { Star } from "lucide-react";\nexport default function App() { return <h1 className="text-4xl"><Star />Hi</h1>; }\n',
  });
  assert.match(html, /<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com\/css2\?family=Inter&amp;display=swap" \/>/);
  assert.match(html, /@tailwindcss\/browser@4\.3\.5/);
  assert.ok(!/@import "tailwindcss"/.test(html), "the browser build provides Tailwind");
  assert.ok(html.includes('createRoot') || html.includes("createRoot"), "React is bundled in");
  assert.equal(findBrowser("/definitely/not/here"), null);
});

test("a page the AI left open at the end of a normal answer is kept, not lost", async () => {
  const { stackById } = await import("../src/stacks/index.js");
  const html = stackById("html");
  const page = '<file path="index.html">\n<!doctype html><html lang="en"><head><title>Kinetic</title></head><body><header>Kinetic</header><section><h1>Ship work, not status updates</h1></section></body></html>\n';
  // Finished normally (not cut off), but no </file>.
  const ai = scripted({ text: `<file path="src/style.css">\n@import "tailwindcss";\n</file>\n${page}` });
  const result = await runGeneration({ provider: ai.provider, base: null, images: [], prompt: "kinetic", stack: html });
  assert.match(result.files["index.html"], /Ship work, not status updates/);
});

test("file tags written with single quotes still count", async () => {
  const { stackById } = await import("../src/stacks/index.js");
  const html = stackById("html");
  const ai = scripted({ text: "<file path='index.html'>\n<!doctype html><html lang=\"en\"><head><title>K</title></head><body><h1>Hi</h1></body></html>\n</file>\n<file path='src/style.css'>\n@import \"tailwindcss\";\n</file>" });
  const result = await runGeneration({ provider: ai.provider, base: null, images: [], prompt: "kinetic", stack: html });
  assert.match(result.files["index.html"], /<h1>Hi<\/h1>/);
});

test("a file finished while the main page is still being written in parts doesn't throw the site away", async () => {
  const { stackById } = await import("../src/stacks/index.js");
  const html = stackById("html");
  const ai = scripted(
    { text: '<file path="index.html">\n<!doctype html><html lang="en"><head><title>Kinetic</title></head><body><header>Kinetic</header>', truncated: true },
    // It finishes the stylesheet and starts the page again, still cut off.
    { text: '<file path="src/style.css">\n@import "tailwindcss";\nbody { color: #111; }\n</file>\n<file path="index.html">\n<!doctype html><html lang="en"><head><title>Kinetic</title></head><body><header>Kinetic</header><section><h1>Ship work</h1>', truncated: true },
    { text: '<continue path="index.html">\n</section></body></html>\n</continue>' },
  );
  const result = await runGeneration({ provider: ai.provider, base: null, images: [], prompt: "kinetic", stack: html });
  assert.match(result.files["index.html"], /Ship work<\/h1>/);
});

test("a multi-page HTML site: the homepage first, then the other pages at the same time, each copying its header", async () => {
  const { stackById } = await import("../src/stacks/index.js");
  const html = stackById("html");
  const page = (name) => `<!doctype html><html lang="en"><head><title>${name}</title><link rel="stylesheet" href="/src/style.css"></head><body><header><a href="/index.html">Home</a> <a href="/menu.html">Menu</a> <a href="/contact.html">Contact</a></header><main><h1>${name}</h1></main></body></html>`;
  const requests = [];
  let running = 0;
  let most = 0;
  const provider = {
    name: "fake",
    model: "fake-1",
    async generate(request) {
      requests.push(request);
      const asked = request.content.at(-1).text;
      const wanted = /Write ONE new page: (\S+)/.exec(asked)?.[1];
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running -= 1;
      const text = wanted
        ? `<file path="${wanted}">\n${page(wanted)}\n</file>`
        : `<file path="index.html">\n${page("Home")}\n</file>\n<file path="src/style.css">\nbody { color: #222; }\n</file>`;
      return { text, truncated: false, model: "fake-1", usage: { inputTokens: 10, outputTokens: 5 } };
    },
  };
  const stages = [];
  const result = await runGeneration({ provider, base: null, images: [], prompt: "Brewly coffee. Pages: Home, Menu, About Us, Contact.", stack: html, onStage: (s) => stages.push(s) });
  assert.match(requests[0].content.at(-1).text, /write only index\.html[\s\S]*Do NOT write menu\.html, about-us\.html, contact\.html/);
  assert.ok(result.files["menu.html"] && result.files["about-us.html"] && result.files["contact.html"], "every page written");
  assert.equal(most, 3, "the three other pages were written at the same time");
  assert.equal(result.pipeline.parallelPages, 3);
  assert.ok(stages.includes("pages"));
  for (const request of requests.slice(1)) assert.match(request.content[0].text, /<file path="index\.html">/, "each writer sees the homepage");
});

test("a page that fails is tried once more; a short page list builds in one go", async () => {
  const { stackById } = await import("../src/stacks/index.js");
  const html = stackById("html");
  const doc = (name) => `<!doctype html><html><head><title>${name}</title></head><body><h1>${name}</h1></body></html>`;
  let failed = false;
  const provider = {
    name: "fake",
    model: "fake-1",
    async generate(request) {
      const wanted = /Write ONE new page: (\S+)/.exec(request.content.at(-1).text)?.[1];
      if (wanted === "menu.html" && !failed) {
        failed = true;
        throw new Error("network");
      }
      const text = wanted ? `<file path="${wanted}">\n${doc(wanted)}\n</file>` : `<file path="index.html">\n${doc("Home")}\n</file>`;
      return { text, truncated: false, model: "fake-1", usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const result = await runGeneration({ provider, base: null, images: [], prompt: "Pages: Home, Menu, Contact", stack: html });
  assert.ok(result.files["menu.html"], "the failed page was written on the second try");
  const { plannedPages } = await import("../src/generation/parallelPages.js");
  assert.equal(plannedPages("Brewly coffee. Pages: Home, Menu."), null);
  assert.equal(plannedPages("a landing page for my app"), null);
});
