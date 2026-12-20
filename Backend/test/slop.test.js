import test from "node:test";
import assert from "node:assert/strict";
import { findSlop, slopInstructions } from "../src/generation/slopCheck.js";
import { runGeneration } from "../src/generation/pipeline.js";

const SLOP = {
  "src/App.jsx": `export default function App() {
  const features = [{ title: "Seamless ordering", text: "🚀 Fast" }, { title: "Quality", text: "✨ Fresh" }];
  return (
    <main>
      <section className="bg-gradient-to-r from-purple-600 to-pink-500">
        <div className="absolute size-72 rounded-full blur-3xl" /><div className="absolute size-72 rounded-full blur-3xl" />
        <h1 className="bg-clip-text text-transparent bg-gradient-to-r from-indigo-500 to-purple-500">Elevate your mornings!</h1>
        <h2>Unlock amazing bread!</h2>
        <p>Join 10,000+ happy customers. Welcome to our website.</p>
      </section>
    </main>
  );
}`,
};
const CLEAN = {
  "src/App.jsx": `export default function App() {
  return (
    <main>
      <section className="bg-stone-50">
        <h1 className="font-serif text-6xl">Sourdough baked every morning at 6</h1>
        <p>Rye, spelt and white loaves from £3.20. Open Tuesday to Sunday on Mill Lane, Leeds.</p>
        <img src="https://placehold.co/1200x600?text=Baker+shaping+loaves" alt="Baker shaping loaves at dawn" width="1200" height="600" />
      </section>
    </main>
  );
}`,
  "src/index.css": '@import "tailwindcss";\n',
};

test("finds the generic-AI tells, and nothing on a hand-made-looking page", () => {
  const ids = findSlop(SLOP).map((f) => f.id);
  assert.deepEqual(ids, ["filler-words", "emoji-icons", "purple-gradient", "gradient-text", "blur-effects", "made-up-stats", "exclamations"]);
  const filler = findSlop(SLOP).find((f) => f.id === "filler-words").examples.map((e) => e.toLowerCase());
  assert.deepEqual(filler.sort(), ["elevate", "seamless", "unlock", "welcome to our website"]);
  assert.deepEqual(findSlop(CLEAN), []);
  // Words inside code (names, imports) aren't page text.
  assert.deepEqual(findSlop({ "src/App.jsx": "import { unlockDoor } from './x';\nconst elevate = 1;\nexport default function App() { return <p>Hi there</p>; }" }), []);
});

test("the polish request lists each problem with what was found", () => {
  const text = slopInstructions(findSlop(SLOP));
  assert.match(text, /Generic filler words[^\n]*Found: "Elevate", "Unlock", "Seamless"/);
  assert.match(text, /Keep the layout, the sections and everything not listed/);
});

/** A stand-in AI with scripted answers. */
function scripted(...answers) {
  const requests = [];
  return { requests, provider: { name: "fake", model: "fake-1", async generate(request) { requests.push(request); const next = answers.shift(); if (!next) throw new Error("unexpected extra call"); return { text: next, truncated: false, model: "fake-1", usage: {} }; } } };
}
const asFile = (path, body) => `<file path="${path}">\n${body}\n</file>`;

test("a new site described in words gets one polish pass when it looks generic", async () => {
  const ai = scripted(asFile("src/App.jsx", SLOP["src/App.jsx"]), asFile("src/App.jsx", CLEAN["src/App.jsx"]));
  const stages = [];
  const result = await runGeneration({ provider: ai.provider, base: null, images: [], prompt: "a bakery", onStage: (s) => stages.push(s) });
  assert.deepEqual(stages, ["generating", "checking", "polishing"]);
  assert.match(ai.requests[1].content.at(-1).text, /Polish this site[\s\S]*Purple\/indigo gradients/);
  assert.match(result.files["src/App.jsx"], /Sourdough baked/);
  assert.equal(result.pipeline.polish, "polished: filler-words, emoji-icons, purple-gradient, gradient-text, blur-effects, made-up-stats, exclamations");
});

test("a polish that breaks the build is dropped; edits and copies of pictures aren't polished", async () => {
  const broken = scripted(asFile("src/App.jsx", SLOP["src/App.jsx"]), asFile("src/App.jsx", 'import X from "./nope";\nexport default function App() { return <X />; }'));
  const kept = await runGeneration({ provider: broken.provider, base: null, images: [], prompt: "a bakery" });
  assert.equal(kept.pipeline.polish, "kept");
  assert.match(kept.files["src/App.jsx"], /Elevate your mornings/);

  const edit = scripted(asFile("src/App.jsx", SLOP["src/App.jsx"]));
  const edited = await runGeneration({ provider: edit.provider, base: { source: CLEAN }, images: [], prompt: "make it purple" });
  assert.equal(edited.pipeline.polish, "off");
  assert.equal(edit.requests.length, 1);
});

test("a redesign of an existing site gets the full restyle note and a polish pass", async () => {
  const ai = scripted(asFile("src/App.jsx", SLOP["src/App.jsx"]), asFile("src/App.jsx", CLEAN["src/App.jsx"]));
  const result = await runGeneration({ provider: ai.provider, base: { source: CLEAN }, images: [], prompt: "use these skills and make the UI better" });
  assert.match(ai.requests[0].content.at(-1).text, /redesign of the whole look/);
  assert.equal(ai.requests.length, 2);
  assert.match(result.pipeline.polish, /^polished: /);
  assert.equal(result.pipeline.redesign, true);
  assert.match(result.files["src/App.jsx"], /Sourdough baked/);
});
