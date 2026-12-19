import test from "node:test";
import assert from "node:assert/strict";
import { parsePlan, planBuild, planContent, MAX_AUTO_COMPONENTS } from "../src/library/buildPlanner.js";
import { installComponents, keepLibraryCss, installedComponentsNote, setLibraryFetch, withLibraryCss, componentMenu } from "../src/library/componentLibrary.js";
import { fitSkills } from "../src/skills/skillFormat.js";
import { buildEditContent } from "../src/generation/prompt.js";
import { REACT_SCAFFOLD } from "../src/generation/scaffold.js";

const skills = [{ ref: "cat:hallmark", title: "Hallmark", description: "Anti-slop" }, { ref: "ws:1", title: "Mine", description: "My style" }];
const components = [{ id: "kokonutui/shape-hero", title: "Shape Hero", description: "A hero" }, { id: "smoothui/faq-1", title: "FAQ", description: "FAQ" }, { id: "bklit/area-chart", title: "Area", description: "Chart" }];

test("the plan keeps only menu items, within the limits", () => {
  const plan = parsePlan('Sure! {"skills":["cat:hallmark","cat:made-up"],"components":["kokonutui/shape-hero","x/y","smoothui/faq-1","bklit/area-chart"],"why":"A bold hero"}', { skills, components, edit: true });
  assert.deepEqual(plan.skills, ["cat:hallmark"]);
  assert.equal(plan.components.length, MAX_AUTO_COMPONENTS.edit);
  assert.equal(plan.why, "A bold hero");
  assert.deepEqual(parsePlan("no json here", { skills, components }), { skills: [], components: [], why: null });
});

test("planning never stops a build", async () => {
  const failing = { generate: async () => { throw new Error("down"); } };
  assert.deepEqual(await planBuild({ provider: failing, prompt: "x", skills, components }), { skills: [], components: [], why: null });
  const calls = [];
  const ok = { generate: async (req) => { calls.push(req); return { text: '{"skills":["ws:1"],"components":[]}', model: "m", usage: {} }; } };
  const plan = await planBuild({ provider: ok, prompt: "a bakery", skills, components });
  assert.deepEqual(plan.skills, ["ws:1"]);
  assert.equal(calls[0].purpose, "plan_build");
  assert.match(planContent({ prompt: "a bakery", skills, components: [] }).at(0).text, /can't use them/);
});

test("big skills are shortened, never left out", () => {
  const big = (name) => ({ name, description: "d", instructions: `${"Guidance line.\n\n".repeat(2500)}## File: ref.md\n\n${"z".repeat(30_000)}` });
  const fitted = fitSkills([big("a"), big("b"), big("c"), { name: "s", description: "", instructions: "short" }], 60_000);
  assert.equal(fitted.length, 4);
  assert.ok(fitted.reduce((sum, s) => sum + s.instructions.length, 0) <= 60_000);
  assert.equal(fitted[3].instructions, "short");
  assert.ok(fitted.every((s) => !s.instructions.includes("## File:")));
});

// A tiny registry: a component building on a shared part, written in TypeScript with "@/" imports.
const REGISTRY = {
  "https://kokonutui.com/r/registry.json": { items: [
    { name: "nice-hero", type: "registry:component", title: "Nice Hero", description: "A hero", dependencies: ["motion"] },
    { name: "heavy", type: "registry:component", title: "Heavy", description: "x", dependencies: ["three"] },
    { name: "ai-chat", type: "registry:component", title: "Chat", description: "x", dependencies: [] },
  ] },
  "https://kokonutui.com/r/nice-hero.json": {
    name: "nice-hero", type: "registry:component", title: "Nice Hero", dependencies: ["motion"],
    registryDependencies: ["@kokonutui/badge", "utils"],
    cssVars: { light: { brand: "red" } },
    files: [{ path: "components/kokonutui/nice-hero.tsx", content: 'import { motion } from "motion/react";\nimport { cn } from "@/lib/utils";\nimport Badge from "@/components/kokonutui/badge";\ninterface Props { title: string }\nexport default function NiceHero({ title }: Props) { return <motion.h1 className={cn("x")}><Badge />{title}</motion.h1>; }\n' }],
  },
  "https://kokonutui.com/r/badge.json": {
    name: "badge", type: "registry:component",
    files: [{ path: "components/kokonutui/badge.tsx", content: "export default function Badge(): JSX.Element { return <span>new</span>; }\n" }],
  },
};
const fakeFetch = async (url) => {
  const body = REGISTRY[url];
  return { ok: Boolean(body), status: body ? 200 : 404, text: async () => JSON.stringify(body ?? {}) };
};

test("components are offered only when sites have their packages", async () => {
  setLibraryFetch(fakeFetch);
  try {
    const menu = await componentMenu();
    assert.deepEqual(menu.map((m) => m.id), ["kokonutui/nice-hero"]);
  } finally {
    setLibraryFetch(null);
  }
});

test("installing a component: plain JS, fixed imports, CSS, and it builds", async () => {
  setLibraryFetch(fakeFetch);
  try {
    const result = await installComponents(["kokonutui/nice-hero", "kokonutui/missing"], REACT_SCAFFOLD);
    assert.deepEqual(result.installed.map((c) => c.id), ["kokonutui/nice-hero"]);
    assert.equal(result.failed[0].id, "kokonutui/missing");
    const hero = result.files["src/library/kokonutui/components/kokonutui/nice-hero.jsx"];
    assert.ok(hero && !/interface|: Props/.test(hero));
    assert.match(hero, /from "\.\.\/\.\.\/\.\.\/utils"/);
    assert.match(hero, /from "\.\/badge"/);
    assert.ok(result.files["src/library/utils.js"].includes("twMerge"));
    assert.match(result.files["src/index.css"], /--brand: red/);
    assert.match(result.files["src/index.css"], /--color-muted-foreground/);
    assert.match(installedComponentsNote(result.installed), /import=".\/library\/kokonutui\/components\/kokonutui\/nice-hero"/);
  } finally {
    setLibraryFetch(null);
  }
});

test("the components' CSS survives an AI rewrite of index.css", () => {
  const before = { "src/index.css": withLibraryCss('@import "tailwindcss";\n', ":root { --x: 1; }"), "src/library/utils.js": "x" };
  const after = { "src/index.css": '@import "tailwindcss";\nbody { color: red; }\n', "src/library/utils.js": "x" };
  const kept = keepLibraryCss(before, after);
  assert.match(kept["src/index.css"], /color: red/);
  assert.match(kept["src/index.css"], /--x: 1/);
  // No library files any more: nothing put back.
  assert.equal(keepLibraryCss(before, { "src/index.css": "a" })["src/index.css"], "a");
});

test("edits list library files by name, not their code", () => {
  const content = buildEditContent({ files: { "src/App.jsx": "app", "src/library/kokonutui/components/kokonutui/hero.jsx": "SECRET_CODE" }, instructions: "x" });
  assert.doesNotMatch(content[0].text, /SECRET_CODE/);
  assert.match(content[0].text, /src\/library\/kokonutui\/components\/kokonutui\/hero\.jsx/);
});
