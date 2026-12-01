import { transform } from "esbuild";
import initSqlJs from "sql.js";
import { previewApiScripts, withPreviewApi } from "./backendPreview.js";
import { withoutComments } from "./routes.js";

/**
 * Full-stack projects: any stack plus a small Express server with a SQLite
 * database, all in one project. `npm run dev` runs the site and the API
 * together on one address, `npm start` builds and serves both, and the
 * front end calls the API with fetch("/api/…"): no second server, no CORS,
 * nothing to configure.
 *
 * The AI writes two files, server/routes.js (the endpoints) and
 * server/schema.sql (the tables). server/index.js, server/dev.js and
 * server/db.js are fixed. Visual2Code doesn't create or host databases: the
 * project makes its own SQLite file (data/app.db) when it first runs.
 *
 * The AI's server code is never run here. It is checked statically, its SQL
 * is checked against an in-memory SQLite (WebAssembly: no files, no
 * network), and previews run it inside the page (backendPreview.js).
 */

const EXPRESS_VERSION = "^5.3.0";
const NODE_VERSION = ">=22.13";
const MAX_ERRORS = 20;

export const BACKEND_PROTECTED = Object.freeze(["server/index.js", "server/dev.js", "server/db.js"]);
export const BACKEND_REQUIRED = Object.freeze(["server/routes.js", "server/schema.sql"]);

const DEFAULT_ROUTES = `// The site's API. Add endpoints with app.get / app.post / app.put / app.patch /
// app.delete, each answering with res.json(...). db is the SQLite database.
export function registerRoutes(app, db) {
  // app.get("/api/entries", (req, res) => {
  //   res.json(db.prepare("SELECT * FROM entries ORDER BY id DESC").all());
  // });
}
`;

const DEFAULT_SCHEMA = `-- The database's tables, written in SQLite. This file runs every time the
-- server starts, so each table is created only if it isn't there yet:
--
--   CREATE TABLE IF NOT EXISTS entries (
--     id INTEGER PRIMARY KEY AUTOINCREMENT,
--     name TEXT NOT NULL,
--     created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
--   );
`;

function serverIndex({ spa }) {
  return `import express from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "./db.js";
import { registerRoutes } from "./routes.js";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The API: JSON in, JSON out, everything under /api. */
export function createApp({ database = openDatabase() } = {}) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "100kb" }));
  registerRoutes(app, database);
  app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    // Bad requests (such as invalid JSON) say so; anything else is a bug.
    const known = Number.isInteger(error.status) && error.status >= 400 && error.status < 500;
    if (!known) console.error(error);
    res.status(known ? error.status : 500).json({ error: known ? "The request couldn't be read" : "Something went wrong" });
  });
  return app;
}

/** Serves the built site (dist/) and the API from one address. */
export function startServer({ port = Number(process.env.PORT) || 3000 } = {}) {
  const dist = path.join(here, "..", "dist");
  if (!existsSync(dist)) {
    console.error("There is no dist/ folder yet: run \`npm run build\` first (\`npm start\` does it for you).");
    process.exit(1);
  }
  const app = createApp();
  app.use(express.static(dist, { extensions: ["html"] }));
  app.use((req, res) => {
    if (${spa ? 'req.method === "GET"' : "false"}) return res.sendFile(path.join(dist, "index.html"));
    res.status(404).send("Not found");
  });
  return app.listen(port, () => console.log(\`Running at http://localhost:\${port}\`));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startServer();
`;
}

function serverDev({ spa }) {
  return `import { createServer } from "vite";
import { createApp } from "./index.js";

// One address for everything: the API first, then Vite for the site, with
// live reload. Open the address printed below.
const port = Number(process.env.PORT) || 5173;
const app = createApp();
const vite = await createServer({ server: { middlewareMode: true }, appType: "${spa ? "spa" : "mpa"}" });
app.use(vite.middlewares);
app.listen(port, () => console.log(\`Running at http://localhost:\${port}\`));
`;
}

const SERVER_DB = `import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Opens the SQLite database (data/app.db, or the file named by DATABASE_FILE)
 * and applies schema.sql. The file is created the first time the server runs.
 */
export function openDatabase(file = process.env.DATABASE_FILE || path.join(here, "..", "data", "app.db")) {
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(readFileSync(path.join(here, "schema.sql"), "utf8"));
  return db;
}
`;

/** The stack's files plus the server, with package.json and .gitignore updated. */
export function backendScaffold(stack) {
  const spa = stack.id !== "html";
  const base = stack.scaffold;
  const pkg = JSON.parse(base["package.json"]);
  pkg.scripts = {
    dev: "node server/dev.js",
    "dev:client": "vite",
    build: pkg.scripts.build,
    start: "npm run build && node server/index.js",
    preview: pkg.scripts.preview,
  };
  pkg.dependencies = { ...pkg.dependencies, express: EXPRESS_VERSION };
  pkg.engines = { node: NODE_VERSION };
  return Object.freeze({
    ...base,
    "package.json": `${JSON.stringify(pkg, null, 2)}\n`,
    ".gitignore": `${base[".gitignore"] ?? "node_modules\ndist\n"}data\n`,
    "server/index.js": serverIndex({ spa }),
    "server/dev.js": serverDev({ spa }),
    "server/db.js": SERVER_DB,
    "server/routes.js": DEFAULT_ROUTES,
    "server/schema.sql": DEFAULT_SCHEMA,
  });
}

function backendRules(base) {
  const protectedPaths = new Set([...base.protectedPaths, ...BACKEND_PROTECTED]);
  return Object.freeze({
    ...base,
    protectedPaths,
    pathProblem(filePath) {
      if (filePath.startsWith("server/")) return BACKEND_REQUIRED.includes(filePath) ? null : "only server/routes.js and server/schema.sql can be written";
      return base.pathProblem(filePath);
    },
    required: Object.freeze([...base.required, ...BACKEND_REQUIRED]),
    isSource: (filePath) => (filePath.startsWith("server/") ? BACKEND_REQUIRED.includes(filePath) : base.isSource(filePath)),
    fixup(files) {
      base.fixup(files);
      if (typeof files["server/routes.js"] !== "string") files["server/routes.js"] = DEFAULT_ROUTES;
      if (typeof files["server/schema.sql"] !== "string") files["server/schema.sql"] = DEFAULT_SCHEMA;
      return files;
    },
  });
}

const BACKEND_STACK = `- Backend: this project has a small Express 5 server in server/ with a SQLite database (Node's built-in node:sqlite). It already serves the site and the API at /api, runs the site in development, and creates the tables from server/schema.sql when it starts. You write only two files: server/routes.js and server/schema.sql.`;

const BACKEND_STRUCTURE = `- Backend, step by step:
  - server/schema.sql is plain SQLite. Create each table with CREATE TABLE IF NOT EXISTS (id INTEGER PRIMARY KEY AUTOINCREMENT, TEXT / INTEGER / REAL columns, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP). It runs on every start, so it must be safe to run again. Starter rows only if the page really needs them, written so they are added once: INSERT INTO t (a) SELECT 'x' WHERE NOT EXISTS (SELECT 1 FROM t).
  - server/routes.js has the form export function registerRoutes(app, db) { app.get("/api/entries", (req, res) => { … }); … }. Use only app.get, app.post, app.put, app.patch and app.delete with handlers (req, res), which may be async. Every path starts with /api/. The file gets app and db and nothing else: no import, no require (crypto.randomUUID() is available as a global). Read req.params, req.query and req.body (req.body is undefined when nothing was sent, so write req.body ?? {}). Answer with res.json(...), res.status(201).json(...), res.sendStatus(204) or res.status(404).json({ error: "…" }).
  - db is node:sqlite: db.prepare("SELECT … WHERE id = ?").get(id) returns one row or undefined, .all(...) returns an array of rows, .run(...) returns { changes, lastInsertRowid }. Write the SQL as plain string literals with ? placeholders and pass the values separately; never join values into the string. Values can only be strings, numbers or null (use 0 and 1 for booleans).
  - Validate everything that comes in: required fields and types, trimmed text, sensible length limits. Answer 400 with { error: "…" } for bad input and 404 when an id does not exist.
  - The page calls the API with fetch("/api/…"): same address, no base URL, no CORS. Send JSON with headers { "Content-Type": "application/json" }, check response.ok, and show loading, empty and error states. Build only what the user asked to save or show (a contact form, sign-ups, comments, bookings, a list of items…). There is no sign-in or password handling, so do not build accounts.`;

const BACKEND_OUTPUT = `- Backend files: server/routes.js and server/schema.sql are required. They are the only files allowed under server/ (this is the one exception to the paths rule above); do not write server/index.js, server/dev.js or server/db.js.`;

const BACKEND_REPAIR = "SQL problems come from server/schema.sql or from a db.prepare(...) string in server/routes.js: fix the SQL there. server/routes.js must not import anything, and may only use app.get, app.post, app.put, app.patch and app.delete.";

function backendPrompt(parts) {
  return Object.freeze({
    ...parts,
    stack: `${parts.stack}\n${BACKEND_STACK}`,
    structure: `${parts.structure}\n${BACKEND_STRUCTURE}`,
    output: `${parts.output}\n${BACKEND_OUTPUT}`,
    keep: Object.freeze([...parts.keep, ...BACKEND_REQUIRED]),
    repairHint: `${parts.repairHint} ${BACKEND_REPAIR}`,
  });
}

/* ------------------------------------------------------------------ */
/* The check                                                           */
/* ------------------------------------------------------------------ */

let sqlJs;
const loadSqlJs = () => (sqlJs ??= initSqlJs());

// Things routes.js can't use: it gets app and db and nothing else, and the
// preview's stand-in for Express only knows the methods below.
const ROUTE_RULES = [
  { pattern: /^\s*import\s/m, message: "server/routes.js can't import anything: it receives app and db, and nothing else" },
  { pattern: /\bimport\s*\(/, message: "server/routes.js can't import anything" },
  { pattern: /\brequire\s*\(/, message: "server/routes.js can't use require: it receives app and db, and nothing else" },
  { pattern: /\bprocess\b/, message: "server/routes.js can't use process" },
  { pattern: /\b(?:eval|Function)\s*\(/, message: "server/routes.js can't use eval or Function" },
  { pattern: /\bfetch\s*\(/, message: "server/routes.js can't call other servers with fetch" },
  { pattern: /\bapp\.(?:use|route|all|listen|set|locals)\b/, message: "Use only app.get, app.post, app.put, app.patch and app.delete in server/routes.js" },
  { pattern: /\bRouter\s*\(/, message: "Don't use a Router: register every route directly with app.get / app.post / app.put / app.patch / app.delete" },
];

const ROUTE_CALL = /\bapp\.(get|post|put|patch|delete)\s*\(\s*(["'`])([^"'`]*)\2/g;

const lineOf = (source, index) => source.slice(0, index).split("\n").length;

/** The segments of a path with parameters as ":" so two paths can be compared. */
const shape = (route) => route.split("?")[0].replace(/\$\{[^}]*\}/g, ":p").split("/").filter(Boolean).map((part) => (part.startsWith(":") ? ":" : part));

const sameShape = (a, b) => a.length === b.length && a.every((part, index) => part === ":" || b[index] === ":" || part === b[index]);

/** The SQL of every db.prepare("…") call that is a plain string literal. */
function preparedStatements(source) {
  const found = [];
  for (const match of source.matchAll(/\.prepare\(\s*(`[^`]*`|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')\s*\)/g)) {
    const literal = match[1];
    if (literal.startsWith("`") && literal.includes("${")) continue;
    found.push({ sql: literal.slice(1, -1).replace(/\\(["'`\\])/g, "$1"), line: lineOf(source, match.index) });
  }
  return found;
}

/**
 * The checks specific to the server, as { file, line, column, message }
 * problems (the shape checkProject.js returns). `frontend` is the files
 * whose fetch("/api/…") calls must have a matching route.
 */
export async function checkBackendFiles(files) {
  const problems = [];
  const add = (file, line, message) => problems.push({ file, line: line ?? null, column: null, message });

  const routes = files["server/routes.js"];
  const schema = files["server/schema.sql"];
  if (typeof routes !== "string") add("server/routes.js", null, "server/routes.js is missing");
  if (typeof schema !== "string") add("server/schema.sql", null, "server/schema.sql is missing");
  if (typeof routes !== "string" || typeof schema !== "string") return problems;

  // The code, without comments (an example in a comment isn't a problem).
  const code = withoutComments(routes);
  for (const { pattern, message } of ROUTE_RULES) {
    const match = pattern.exec(code);
    if (match) add("server/routes.js", lineOf(code, match.index), message);
  }
  if (!/\bexport\s+(?:async\s+)?function\s+registerRoutes\b|\bexport\s+const\s+registerRoutes\b/.test(code)) {
    add("server/routes.js", null, "server/routes.js must export a function registerRoutes(app, db)");
  }
  try {
    await transform(routes, { loader: "js", format: "esm", target: "es2022" });
  } catch (error) {
    for (const e of (error.errors ?? []).slice(0, 5)) add("server/routes.js", e.location?.line, e.text);
    return problems;
  }

  const defined = [];
  for (const match of code.matchAll(ROUTE_CALL)) {
    if (!match[3].startsWith("/api/") && match[3] !== "/api") {
      add("server/routes.js", lineOf(code, match.index), `The route ${match[3]} must start with /api/`);
    }
    defined.push({ method: match[1].toUpperCase(), path: match[3], shape: shape(match[3]) });
  }

  // The SQL, against an in-memory SQLite (no files, no network).
  const SQL = await loadSqlJs();
  const db = new SQL.Database();
  try {
    try {
      db.exec(schema);
    } catch (error) {
      add("server/schema.sql", null, `The schema doesn't run: ${error.message}`);
      return problems;
    }
    for (const { sql, line } of preparedStatements(code)) {
      try {
        db.prepare(sql).free();
      } catch (error) {
        add("server/routes.js", line, `The SQL "${sql.replace(/\s+/g, " ").trim().slice(0, 80)}" doesn't work with the schema: ${error.message}`);
      }
    }
  } finally {
    db.close();
  }

  // Every /api address the page calls needs a route.
  for (const [filePath, content] of Object.entries(files)) {
    if (filePath.startsWith("server/") || !/\.(jsx?|tsx?|vue|html)$/.test(filePath)) continue;
    const seen = new Set();
    for (const match of withoutComments(content).matchAll(/(["'`])(\/api(?:\/[^"'`\s?#]*)?)(?:[?#][^"'`]*)?\1/g)) {
      const called = match[2];
      if (seen.has(called)) continue;
      seen.add(called);
      const wanted = shape(called);
      if (!defined.some((route) => sameShape(route.shape, wanted))) {
        add(filePath, lineOf(content, match.index), `The page calls ${called}, but server/routes.js has no route for it`);
      }
    }
  }
  return problems;
}

/* ------------------------------------------------------------------ */
/* The stack                                                           */
/* ------------------------------------------------------------------ */

const composed = new Map();

/**
 * `stack` with a backend: same id and label, `backend: true`, and its
 * scaffold, file rules, prompt, check and previews extended. Cached, since
 * it's asked for on every request.
 */
export function withBackend(stack) {
  if (stack.backend) return stack;
  if (composed.has(stack.id)) return composed.get(stack.id);
  const result = Object.freeze({
    ...stack,
    backend: true,
    scaffold: backendScaffold(stack),
    rules: backendRules(stack.rules),
    prompt: backendPrompt(stack.prompt),
    async check(files) {
      const [frontend, server] = await Promise.all([stack.check(files), checkBackendFiles(files)]);
      const errors = [...(frontend.ok ? [] : frontend.errors), ...server];
      return errors.length ? { ok: false, errors: errors.slice(0, MAX_ERRORS) } : { ok: true };
    },
    async previewPage(files, options) {
      const [html, scripts] = await Promise.all([stack.previewPage(files, options), previewApiScripts(files)]);
      return withPreviewApi(html, scripts);
    },
  });
  composed.set(stack.id, result);
  return result;
}

/** The notes about the server in an export's README. */
export const BACKEND_README = `## The server and database

This project has a small Express server with a SQLite database, in \`server/\`:

- \`npm run dev\` runs the site and the API together at http://localhost:5173 (one address, with live reload).
- \`npm start\` builds the site and serves it and the API from one address (set \`PORT\`, default 3000).
- The endpoints are in \`server/routes.js\` and the tables in \`server/schema.sql\`. The database file, \`data/app.db\`, is created the first time the server runs (set \`DATABASE_FILE\` to put it elsewhere), and \`data/\` is kept out of git.
- It needs Node.js 22.13 or newer (the database is Node's built-in \`node:sqlite\`).

To put it online you need a host that runs Node (not a static-file host) and keeps its files between deploys, such as a small VPS or a platform with a persistent disk. On a host that wipes files on every deploy the data would be lost: use a hosted database there instead.

There is no sign-in: anyone who can reach the site can use its API.
`;
