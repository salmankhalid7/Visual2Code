import test from "node:test";
import assert from "node:assert/strict";
import { readEnv } from "../src/env.js";
import { createProvider } from "../src/ai/index.js";
import { createMockProvider } from "../src/ai/providers/mock.js";
import { createOpenAICompatibleProvider } from "../src/ai/providers/openaiCompatible.js";
import { GeneratedOutputError, normaliseGeneratedPath, parseGeneratedFiles } from "../src/generation/parseFiles.js";
import { buildGenerationContent } from "../src/generation/prompt.js";
import { sniffImageType } from "../src/storage/assetStorage.js";
import { validateGenerationRequest } from "../src/jobs/generationValidation.js";
import { validateCreateProject } from "../src/projects/projectValidation.js";

const ASSET_ID = "8f14e45f-ea12-4e00-b4d5-4c7a6d8e9f01";

test("parses <file> blocks, strips code fences and skips protected files", () => {
  const files = parseGeneratedFiles(`Sure.
<file path="src/App.jsx">
\`\`\`jsx
export default function App() { return <h1>Hi</h1>; }
\`\`\`
</file>
<file path="./src/components/Nav.jsx">
export default function Nav() { return <nav />; }
</file>
<file path="package.json">{"name":"evil"}</file>`);

  assert.deepEqual(Object.keys(files).sort(), ["src/App.jsx", "src/components/Nav.jsx"]);
  assert.equal(files["src/App.jsx"], "export default function App() { return <h1>Hi</h1>; }\n");
});

test("rejects unsafe paths, missing App.jsx and empty output", () => {
  for (const bad of ["../etc/passwd.js", "/src/App.jsx", "src/../../x.js", "public/a.jsx", "src/a.sh", "src/a\0.js"]) {
    assert.throws(() => normaliseGeneratedPath(bad), GeneratedOutputError, bad);
  }
  assert.throws(() => parseGeneratedFiles("no files here"), /no files/);
  assert.throws(
    () => parseGeneratedFiles('<file path="src/components/A.jsx">x</file>'),
    /src\/App\.jsx/,
  );
});

test("keeps the Tailwind import when the model rewrites index.css", () => {
  const files = parseGeneratedFiles(`<file path="src/App.jsx">x</file>
<file path="src/index.css">body { margin: 0; }</file>`);
  assert.match(files["src/index.css"], /^@import "tailwindcss";/);
});

test("labels each reference image and falls back to default instructions", () => {
  const content = buildGenerationContent({
    images: [{ mimeType: "image/png", base64: "AAA", label: "desktop" }, { mimeType: "image/png", base64: "BBB" }],
  });
  assert.deepEqual(content.map((part) => part.type), ["text", "image", "text", "image", "text"]);
  assert.equal(content[0].text, "Reference image 1 (desktop):");
  assert.match(content.at(-1).text, /Recreate this design/);
});

test("detects image types from file bytes", () => {
  assert.equal(sniffImageType(Buffer.from("89504e470d0a1a0a0000", "hex")).mimeType, "image/png");
  assert.equal(sniffImageType(Buffer.from("ffd8ffe000104a464946", "hex")).mimeType, "image/jpeg");
  assert.equal(sniffImageType(Buffer.from("<svg></svg>")), null);
});

test("generation requests accept images without a prompt", () => {
  const request = validateGenerationRequest({ assetIds: [ASSET_ID, ASSET_ID.toUpperCase()] });
  assert.deepEqual(request.input, { assetIds: [ASSET_ID] });
  assert.throws(() => validateGenerationRequest({}), /prompt/);
  assert.throws(() => validateGenerationRequest({ assetIds: [] }), /assetIds/);
  assert.throws(() => validateGenerationRequest({ assetIds: ["nope"] }), /assetIds/);
});

test("project validation: React by default, a chosen stack, or AI's choice", () => {
  assert.deepEqual(validateCreateProject({ name: " Landing " }), {
    name: "Landing",
    description: null,
    framework: "REACT",
    sourceType: "SCREENSHOT",
    settings: { stack: { mode: "user", chosenBy: "user" }, backend: { enabled: false, mode: "user", chosenBy: "user" } },
  });
  assert.equal(validateCreateProject({ name: "x", stack: "html" }).framework, "VANILLA");
  assert.equal(validateCreateProject({ name: "x", framework: "VANILLA" }).framework, "VANILLA", "the old field still works");
  assert.deepEqual(validateCreateProject({ name: "x", stack: "auto" }).settings, {
    stack: { mode: "auto", chosenBy: null },
    backend: { enabled: null, mode: "auto", chosenBy: null },
  }, "a beginner who lets the AI pick the stack lets it decide on a backend too");
  assert.equal(validateCreateProject({ name: "x", stack: "vue" }).framework, "VUE");
  assert.equal(validateCreateProject({ name: "x", stack: "angular" }).framework, "ANGULAR");
  assert.throws(() => validateCreateProject({ name: "x", stack: "cobol" }), /stack must be one of: auto, react, html, vue, angular/);
  assert.throws(() => validateCreateProject({ name: "" }), /name/);
});

test("AI config requires a key and model for real providers", () => {
  assert.equal(readEnv({ NODE_ENV: "development" }).values.aiProvider, "mock");

  const missing = readEnv({ NODE_ENV: "development", AI_PROVIDER: "deepseek" });
  assert.match(missing.problems.join(" "), /AI_API_KEY is required/);
  assert.match(missing.problems.join(" "), /AI_MODEL is required/);

  const anthropic = readEnv({ NODE_ENV: "development", AI_PROVIDER: "anthropic", AI_API_KEY: "k" });
  assert.equal(anthropic.ok, true);
  assert.equal(anthropic.values.aiModel, "claude-opus-5-5");

  assert.equal(readEnv({ NODE_ENV: "development", AI_PROVIDER: "nope" }).ok, false);
});

test("provider factory applies presets and the AI_VISION override", () => {
  const base = readEnv({ NODE_ENV: "development", AI_PROVIDER: "deepseek", AI_API_KEY: "k", AI_MODEL: "m" }).values;
  const deepseek = createProvider(base);
  assert.equal(deepseek.name, "deepseek");
  assert.equal(deepseek.supportsVision, false);
  assert.equal(createProvider({ ...base, aiProvider: "kimi", aiVision: true }).supportsVision, true);
  assert.equal(createProvider({ ...base, aiProvider: "mock" }).name, "mock");
});

test("OpenAI-compatible provider sends images as data URLs and maps errors", async () => {
  let sent;
  const provider = createOpenAICompatibleProvider({
    name: "openai",
    baseUrl: "https://example.test/v1/",
    apiKey: "secret-key",
    model: "vision-model",
    supportsVision: true,
    maxOutputTokens: 4096,
    timeoutMs: 10_000,
    fetchImpl: async (url, init) => {
      sent = { url, init, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({
        model: "vision-model",
        choices: [{ message: { content: "<file path=\"src/App.jsx\">x</file>" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }));
    },
  });

  const result = await provider.generate({
    system: "sys",
    content: [{ type: "image", mimeType: "image/png", base64: "AAA" }, { type: "text", text: "go" }],
  });
  assert.equal(sent.url, "https://example.test/v1/chat/completions");
  assert.equal(sent.init.headers.authorization, "Bearer secret-key");
  assert.equal(sent.body.messages[1].content[0].image_url.url, "data:image/png;base64,AAA");
  assert.equal(result.truncated, false);
  assert.deepEqual(result.usage, { inputTokens: 10, outputTokens: 5 });

  const failing = createOpenAICompatibleProvider({
    name: "openai",
    baseUrl: "https://example.test",
    apiKey: "k",
    model: "m",
    supportsVision: true,
    maxOutputTokens: 1024,
    timeoutMs: 10_000,
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }),
  });
  await assert.rejects(failing.generate({ system: "s", content: [{ type: "text", text: "t" }] }), {
    name: "UnrecoverableError",
    message: /OpenAI rejected the API key/,
  });
});

test("text-only providers refuse images before calling the API", async () => {
  const provider = createOpenAICompatibleProvider({
    name: "deepseek",
    baseUrl: "https://example.test",
    apiKey: "k",
    model: "m",
    supportsVision: false,
    maxOutputTokens: 1024,
    timeoutMs: 10_000,
    fetchImpl: async () => assert.fail("should not call the API"),
  });
  await assert.rejects(
    provider.generate({ system: "s", content: [{ type: "image", mimeType: "image/png", base64: "A" }] }),
    { name: "UnrecoverableError", message: /can't read images/ },
  );
});

test("mock provider output parses into a valid project", async () => {
  const output = await createMockProvider().generate({ content: [{ type: "text", text: "x" }] });
  const files = parseGeneratedFiles(output.text);
  assert.deepEqual(Object.keys(files).sort(), ["src/App.jsx", "src/components/Hero.jsx"]);
});

test("edits replace changed files, apply deletes and keep the rest", async () => {
  const { applyModelEdit, splitSourceFiles } = await import("../src/generation/parseFiles.js");
  const { REACT_SCAFFOLD } = await import("../src/generation/scaffold.js");
  const current = { "src/App.jsx": "app", "src/components/A.jsx": "a", "src/components/B.jsx": "b" };

  const { source, scaffold } = splitSourceFiles({ ...REACT_SCAFFOLD, ...current });
  assert.deepEqual(Object.keys(source).sort(), [...Object.keys(current), "src/index.css"].sort());
  assert.ok(scaffold["package.json"] && scaffold["src/main.jsx"]);

  const edit = applyModelEdit(current, `<file path="src/components/A.jsx">a2</file>
<delete path="src/components/B.jsx"/>
<delete path="src/App.jsx"/>
<delete path="package.json"/>`);
  assert.deepEqual(edit.files, { "src/App.jsx": "app", "src/components/A.jsx": "a2\n" });
  assert.deepEqual(edit.changed, ["src/components/A.jsx"]);
  assert.deepEqual(edit.deleted, ["src/components/B.jsx"]);
  assert.throws(() => applyModelEdit(current, "nothing"), /no changes/);
});

test("edit requests need a prompt and a valid base version", () => {
  const edit = validateGenerationRequest({ baseVersionId: ASSET_ID, prompt: "make it blue" });
  assert.deepEqual(edit.input, { prompt: "make it blue", baseVersionId: ASSET_ID });
  assert.throws(() => validateGenerationRequest({ baseVersionId: ASSET_ID, assetIds: [ASSET_ID] }), /prompt/);
  assert.throws(() => validateGenerationRequest({ baseVersionId: "v1", prompt: "x" }), /baseVersionId/);
});

test("edit prompt lists current files before the change request", async () => {
  const { buildEditContent } = await import("../src/generation/prompt.js");
  const content = buildEditContent({ files: { "src/App.jsx": "x\n" }, instructions: " add a navbar " });
  assert.match(content[0].text, /<file path="src\/App.jsx">\nx\n<\/file>/);
  assert.equal(content.at(-1).text, "Change request from the user:\nadd a navbar");
});

test("edits never remove required files and ignore delete tags inside file contents", async () => {
  const { applyModelEdit } = await import("../src/generation/parseFiles.js");
  const current = { "src/App.jsx": "app\n", "src/index.css": "@import \"tailwindcss\";\n", "src/components/Nav.jsx": "nav\n" };

  const edit = applyModelEdit(current, `<file path="src/components/Docs.jsx">
const sample = '<delete path="src/components/Nav.jsx"/>';
</file>
<delete path="src/index.css"/>
<delete path="src/components/Missing.jsx"/>`);
  assert.ok(edit.files["src/components/Nav.jsx"], "a delete tag inside a file block must not run");
  assert.ok(edit.files["src/index.css"], "src/index.css is required by src/main.jsx");
  assert.deepEqual(edit.changed, ["src/components/Docs.jsx"]);
  assert.deepEqual(edit.deleted, [], "deleting a file that never existed is not a change");

  // Rewriting a file with identical content, or deleting nothing real, is no change at all.
  assert.throws(() => applyModelEdit(current, `<file path="src/App.jsx">app</file>`), /no changes/);
  assert.throws(() => applyModelEdit(current, `<delete path="src/components/Missing.jsx"/>`), /no changes/);
});

test("saved source files may not include scaffold files and must keep required files", async () => {
  const { validateSourceFiles } = await import("../src/generation/parseFiles.js");
  const complete = { "src/App.jsx": "app", "src/index.css": "@import \"tailwindcss\";" };

  assert.throws(() => validateSourceFiles({ ...complete, "src/main.jsx": "" }, { complete: true }), /src\/main.jsx cannot be changed/);
  assert.throws(() => validateSourceFiles({ "src/App.jsx": "app" }, { complete: true }), /src\/index.css/);
  assert.deepEqual(Object.keys(validateSourceFiles(complete, { complete: true })).sort(), ["src/App.jsx", "src/index.css"]);
  // A fresh generation may leave index.css to the scaffold.
  assert.ok(validateSourceFiles({ "src/App.jsx": "app" }));
});
