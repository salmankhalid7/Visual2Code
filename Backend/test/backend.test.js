import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, existsSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { STACKS, backendPending, projectBackendInfo, stackOfProject } from "../src/stacks/index.js";
import { BACKEND_REQUIRED, backendScaffold, checkBackendFiles, withBackend } from "../src/stacks/backend.js";
import { PREVIEW_API_RUNTIME } from "../src/stacks/backendPreview.js";
import { chooseStack, chooseSystemPrompt, parseBackendChoice } from "../src/stacks/choose.js";
import { GeneratedOutputError, normaliseGeneratedPath, splitSourceFiles, validateSourceFiles } from "../src/generation/parseFiles.js";
import { editSystemPromptFor, systemPromptFor } from "../src/generation/prompt.js";
import { runGeneration } from "../src/generation/pipeline.js";
import { createMockProvider } from "../src/ai/providers/mock.js";
import { validateBackendChoice } from "../src/projects/projectValidation.js";
import { findBrowser, withRenderedProject } from "../src/generation/renderPreview.js";

const ids = ["react", "html", "vue", "angular"];
const generate = (id, prompt = "a guestbook") => runGeneration({ provider: createMockProvider(), stack: withBackend(STACKS[id]), base: null, images: [], prompt });

test("a backend adds the server to any stack: scripts, express, node version, gitignore", () => {
  for (const id of ids) {
    const stack = withBackend(STACKS[id]);
    assert.equal(stack.id, id, "same stack, same id");
    assert.equal(stack.backend, true);
    assert.equal(STACKS[id].backend, undefined, "the plain stack is untouched");
    assert.equal(withBackend(stack), stack, "idempotent");
    const scaffold = stack.scaffold;
    for (const file of ["server/index.js", "server/dev.js", "server/db.js", "server/routes.js", "server/schema.sql"]) assert.ok(scaffold[file], `${id}: ${file}`);
    const pkg = JSON.parse(scaffold["package.json"]);
    assert.equal(pkg.scripts.dev, "node server/dev.js");
    assert.equal(pkg.scripts.start, "npm run build && node server/index.js");
    assert.equal(pkg.scripts.build, JSON.parse(STACKS[id].scaffold["package.json"]).scripts.build, "build is the stack's own");
    assert.match(pkg.dependencies.express, /^\^5/);
    assert.equal(pkg.engines.node, ">=22.13");
    assert.match(scaffold[".gitignore"], /^data$/m);
  }
  assert.match(backendScaffold(STACKS.html)["server/dev.js"], /appType: "mpa"/, "several HTML pages");
  assert.match(backendScaffold(STACKS.react)["server/dev.js"], /appType: "spa"/);
  assert.match(backendScaffold(STACKS.html)["server/index.js"], /if \(false\)/, "no single-page fallback for HTML pages");
  assert.match(backendScaffold(STACKS.vue)["server/index.js"], /req\.method === "GET"/);
});

test("the AI may write only server/routes.js and server/schema.sql under server/", () => {
  const { rules } = withBackend(STACKS.react);
  for (const ok of BACKEND_REQUIRED) assert.equal(normaliseGeneratedPath(ok, rules), ok);
  assert.equal(normaliseGeneratedPath("src/App.jsx", rules), "src/App.jsx", "the stack's own rules still apply");
  for (const bad of ["server/index.js", "server/dev.js", "server/db.js", "server/helpers.js", "server/../package.json", "server/data/app.db"]) {
    assert.throws(() => normaliseGeneratedPath(bad, rules), GeneratedOutputError, bad);
  }
  const { source, scaffold } = splitSourceFiles(withBackend(STACKS.react).scaffold, rules);
  assert.deepEqual(Object.keys(source).filter((f) => f.startsWith("server/")).sort(), [...BACKEND_REQUIRED]);
  assert.ok(scaffold["server/index.js"] && scaffold["server/db.js"] && !scaffold["server/routes.js"]);
  // A project saved before it had a server still gets the (empty) server files.
  const fixed = validateSourceFiles({ "src/App.jsx": "export default function App() { return null; }", "src/index.css": '@import "tailwindcss";' }, { complete: true, rules });
  assert.match(fixed["server/routes.js"], /export function registerRoutes/);
  assert.ok(typeof fixed["server/schema.sql"] === "string");
});

test("the AI is told how to write the server, and never to delete its files", () => {
  const plain = systemPromptFor(STACKS.react.prompt);
  assert.doesNotMatch(plain, /server\/routes\.js/);
  for (const id of ids) {
    const prompt = systemPromptFor(withBackend(STACKS[id]).prompt);
    assert.match(prompt, /server\/routes\.js/, id);
    assert.match(prompt, /node:sqlite/);
    assert.match(prompt, /req\.body \?\? \{\}/);
    assert.match(prompt, /no import, no require/);
    assert.match(prompt, /fetch\("\/api\/…"\)/);
    assert.match(prompt, /do not build accounts/);
    assert.match(editSystemPromptFor(withBackend(STACKS[id]).prompt), /Never delete .*server\/routes\.js or server\/schema\.sql/);
  }
});

test("projects: backend settings, who decided, and the stack they give", () => {
  assert.deepEqual(validateBackendChoice(undefined), { enabled: false, mode: "user", chosenBy: "user" });
  assert.deepEqual(validateBackendChoice(undefined, { stackIsAuto: true }), { enabled: null, mode: "auto", chosenBy: null });
  assert.deepEqual(validateBackendChoice("express"), { enabled: true, mode: "user", chosenBy: "user" });
  assert.deepEqual(validateBackendChoice(true), { enabled: true, mode: "user", chosenBy: "user" });
  assert.deepEqual(validateBackendChoice("none", { stackIsAuto: true }), { enabled: false, mode: "user", chosenBy: "user" });
  assert.throws(() => validateBackendChoice("mongo"), /backend must be one of: none, express, auto/);

  const withServer = { framework: "VUE", settings: { backend: { enabled: true, mode: "user", chosenBy: "user" } } };
  assert.equal(stackOfProject(withServer).backend, true);
  assert.equal(stackOfProject(withServer).id, "vue");
  assert.equal(stackOfProject({ framework: "VUE", settings: {} }).backend, undefined, "older projects have none");
  assert.deepEqual(projectBackendInfo(withServer), { backend: "express", backendChosenBy: "user" });
  assert.deepEqual(projectBackendInfo({ settings: { backend: { enabled: null, mode: "auto", chosenBy: null } } }), { backend: "auto", backendChosenBy: null });
  assert.deepEqual(projectBackendInfo({ settings: { backend: { enabled: true, mode: "auto", chosenBy: "ai" } } }), { backend: "express", backendChosenBy: "ai" });
  assert.equal(backendPending({ settings: { backend: { enabled: null, mode: "auto", chosenBy: null } } }), true);
  assert.equal(backendPending({ settings: { backend: { enabled: true, mode: "auto", chosenBy: "ai" } } }), false);
  assert.equal(backendPending({ settings: {} }), false);
});

test("beginner mode decides the backend too, asking only for what was left to the AI", async () => {
  assert.equal(parseBackendChoice("react backend"), true);
  assert.equal(parseBackendChoice("html static"), false);
  assert.equal(parseBackendChoice("maybe"), null);

  assert.match(chooseSystemPrompt(), /two words/);
  assert.match(chooseSystemPrompt({ backend: false }), /exactly one word/);
  assert.doesNotMatch(chooseSystemPrompt({ backend: false }), /backend or static/);
  assert.doesNotMatch(chooseSystemPrompt({ stack: false }), /html or react/);

  const both = await chooseStack({ provider: createMockProvider(), prompt: "a bakery site with a guestbook" });
  assert.equal(both.stack.id, "html");
  assert.equal(both.backend, true);
  assert.equal((await chooseStack({ provider: createMockProvider(), prompt: "a bakery landing page" })).backend, false);

  const backendOnly = await chooseStack({ provider: createMockProvider(), prompt: "a guestbook", decide: { stack: false, backend: true } });
  assert.equal(backendOnly.stack, null, "the stack wasn't asked, so none is returned");
  assert.equal(backendOnly.backend, true);
  const stackOnly = await chooseStack({ provider: createMockProvider(), prompt: "a guestbook", decide: { stack: true, backend: false } });
  assert.equal(stackOnly.backend, null);

  const failing = { name: "x", async generate() { throw new Error("down"); } };
  assert.deepEqual(await chooseStack({ provider: failing, prompt: "x" }), { stack: STACKS.html, backend: false, reason: "fallback" });
});

test("the server check: SQL against the schema, routes the page calls, what routes.js may use", async () => {
  const { files } = await generate("react");
  const stack = withBackend(STACKS.react);
  assert.deepEqual(await stack.check(files), { ok: true });

  const routes = files["server/routes.js"];
  const problems = async (change) => (await checkBackendFiles({ ...files, ...change })).map((p) => `${p.file}:${p.line ?? ""} ${p.message}`).join("\n");
  assert.match(await problems({ "server/routes.js": `import fs from "node:fs";\n${routes}` }), /can't import anything/);
  assert.match(await problems({ "server/routes.js": routes.replace("SELECT id, name, message, created_at FROM entries ORDER BY id DESC LIMIT 100", "SELECT id, nope FROM entries") }), /no such column: nope/);
  assert.match(await problems({ "server/schema.sql": "CREATE TABEL x (a);" }), /schema doesn't run: near "TABEL"/);
  assert.match(await problems({ "src/App.jsx": files["src/App.jsx"].replaceAll('"/api/entries"', '"/api/messages"') }), /calls \/api\/messages, but server\/routes\.js has no route for it/);
  assert.match(await problems({ "server/routes.js": `${routes}\napp.use(1);` }), /Use only app\.get/);
  assert.match(await problems({ "server/routes.js": `${routes}\nconst x = process.env.A;` }), /can't use process/);
  assert.match(await problems({ "server/routes.js": `${routes}\nawait fetch("https://x.test");` }), /can't call other servers/);
  assert.match(await problems({ "server/routes.js": routes.replace('"/api/entries/:id"', '"/entries/:id"') }), /must start with \/api\//);
  assert.match(await problems({ "server/routes.js": "export function registerRoutes(app, db) {" }), /Unexpected end of file/);
  assert.match(await problems({ "server/routes.js": "export const other = 1;" }), /must export a function registerRoutes/);
  assert.match(await problems({ "server/routes.js": undefined }), /server\/routes\.js is missing/);
  // A parameter in the page's address matches a route's :id; comments are ignored.
  assert.equal(await problems({ "src/App.jsx": `${files["src/App.jsx"]}\n// fetch("/api/ghost")\nfetch(\`/api/entries/\${id}\`);` }), "");
  // A bad frontend and a bad server are both reported together.
  const both = await stack.check({ ...files, "src/App.jsx": "export default function App() { return <div> }", "server/routes.js": `import x from "y";\n${routes}` });
  assert.ok(both.errors.some((e) => e.file === "src/App.jsx") && both.errors.some((e) => e.file === "server/routes.js"));
});

test("every stack generates a project with a server that checks out", async () => {
  for (const id of ids) {
    const result = await generate(id);
    assert.equal(result.pipeline.repairs, 0, id);
    for (const file of ["server/routes.js", "server/schema.sql", "server/index.js"]) assert.ok(result.files[file], `${id}: ${file}`);
    assert.match(result.files["server/routes.js"], /app\.get\("\/api\/entries"/);
  }
});

test("the exported server really runs: API, validation, database file, static site", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "v2c-server-"));
  try {
    const { files } = await generate("react");
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), content);
    }
    // The server imports "express": share this project's copy.
    symlinkSync(path.resolve("node_modules"), path.join(dir, "node_modules"), "dir");
    mkdirSync(path.join(dir, "dist"));
    writeFileSync(path.join(dir, "dist", "index.html"), "<!doctype html><title>built</title>");

    const server = await import(pathToFileURL(path.join(dir, "server/index.js")).href);
    const { openDatabase } = await import(pathToFileURL(path.join(dir, "server/db.js")).href);
    const file = path.join(dir, "data", "app.db");
    const listener = server.startServer.call(null, { port: 0 });
    // startServer uses its own database file under the project: data/app.db.
    await new Promise((resolve) => listener.once("listening", resolve));
    const base = `http://127.0.0.1:${listener.address().port}`;
    const json = async (url, init) => {
      const response = await fetch(base + url, init);
      return { status: response.status, body: response.status === 204 ? null : await response.json().catch(() => null) };
    };
    const post = (body) => json("/api/entries", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    try {
      assert.ok(existsSync(file), "the database file is created on first run");
      const first = await json("/api/entries");
      assert.equal(first.body[0].message, "Welcome to the guestbook!", "schema.sql ran, with its starter row");
      const created = await post(JSON.stringify({ name: "Ada", message: "Hi" }));
      assert.equal(created.status, 201);
      assert.equal(created.body.name, "Ada");
      assert.equal((await post(JSON.stringify({ name: "" }))).status, 400);
      assert.equal((await post("{bad json")).status, 400);
      assert.equal((await post(undefined)).status, 400, "no body at all: req.body is undefined");
      assert.equal((await json(`/api/entries/${created.body.id}`, { method: "DELETE" })).status, 204);
      assert.equal((await json("/api/entries/9999", { method: "DELETE" })).status, 404);
      assert.deepEqual((await json("/api/nope")).body, { error: "Not found" });
      const home = await fetch(`${base}/anything/at/all`);
      assert.match(await home.text(), /<title>built<\/title>/, "the built site is served, with a single-page fallback");
    } finally {
      await new Promise((resolve) => listener.close(resolve));
    }
    // Opening the same file again keeps its data.
    const db = openDatabase(file);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM entries").get().n, 1);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the app's preview runs the same backend code as the server's", () => {
  const frontend = path.resolve("..", "Frontend", "visual2code", "lib", "previewApi.ts");
  if (!existsSync(frontend)) return;
  const text = readFileSync(frontend, "utf8");
  const match = /\/\/ <runtime>\nexport const PREVIEW_API_RUNTIME = String\.raw`([\s\S]*)`;\n\/\/ <\/runtime>/.exec(text);
  assert.ok(match, "lib/previewApi.ts keeps the runtime between its markers");
  assert.equal(match[1], PREVIEW_API_RUNTIME, "Frontend/visual2code/lib/previewApi.ts must hold the same runtime as backendPreview.js");
});

test("previews run the project's own routes and database, in every stack", { skip: !findBrowser() && "no Chromium installed" }, async () => {
  for (const id of ids) {
    const stack = withBackend(STACKS[id]);
    const { files } = await generate(id);
    const { results, runtimeErrors, blockedHosts } = await withRenderedProject(
      files,
      { executablePath: findBrowser(), widths: [{ label: "page", width: 1000 }], html: await stack.previewPage(files) },
      async (page) => {
        await page.waitForSelector("li", { timeout: 20_000 });
        const before = await page.$$eval("li", (items) => items.map((item) => item.textContent.trim()));
        await page.fill("#name", "Ada");
        await page.fill("#message", "Hello from the preview");
        await page.click("button[type=submit]");
        await page.waitForFunction(() => [...document.querySelectorAll("li")].some((item) => item.textContent.includes("Hello from the preview")), null, { timeout: 10_000 });
        const after = await page.$$eval("li", (items) => items.map((item) => item.textContent.trim()));
        // The stand-in answers like the real server does: unknown routes, bad input.
        const odd = await page.evaluate(async () => {
          const unknown = await fetch("/api/nope");
          const bad = await fetch("/api/entries", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "" }) });
          const gone = await fetch("/api/entries/9999", { method: "DELETE" });
          return [unknown.status, bad.status, gone.status];
        });
        return { before, after, odd };
      },
    );
    assert.deepEqual(results[0].before, ["Visual2CodeWelcome to the guestbook!"], `${id}: the starter row from schema.sql`);
    assert.equal(results[0].after[0], "AdaHello from the preview", `${id}: newest first`);
    assert.deepEqual(results[0].odd, [404, 400, 404], id);
    assert.deepEqual(runtimeErrors, [], id);
    assert.deepEqual(blockedHosts, [], id);
  }
});
