import { STACKS } from "../stacks/index.js";
import { withBackend } from "../stacks/backend.js";
import { GeneratedOutputError, validateSourceFiles } from "../generation/parseFiles.js";
import { isSyncedPath } from "./gitSync.js";

/**
 * Working out whether a GitHub repository is one Visual2Code can edit, and
 * in which stack. Visual2Code edits projects that follow its own layout
 * (the stacks' files, no extra packages), so a repository that was exported
 * or pushed from here, or one built the same way, comes in; anything else
 * (Next.js, TypeScript React, a project with its own packages) is turned
 * down with the reason, rather than imported in a state that won't build.
 */

export class ImportProblem extends Error {
  constructor(message, { problems = [] } = {}) {
    super(message);
    this.name = "ImportProblem";
    this.problems = problems;
  }
}

// Frameworks Visual2Code has no stack for yet, named so the message can say so.
const UNSUPPORTED = [
  ["next", "Next.js"], ["react-scripts", "Create React App"], ["nuxt", "Nuxt"], ["svelte", "Svelte"], ["@sveltejs/kit", "SvelteKit"],
  ["solid-js", "Solid"], ["preact", "Preact"], ["@remix-run/react", "Remix"], ["astro", "Astro"], ["gatsby", "Gatsby"],
];

/** The packages a stack's projects may use: what its package.json lists. */
export function allowedPackages(stack) {
  const pkg = JSON.parse(stack.scaffold["package.json"]);
  return new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
}

/**
 * The stack and backend a repository's package.json and file list describe:
 * { stack, backend }, a STACKS entry and a boolean. `paths` is every file's
 * path; `packageJson` the parsed package.json (or null).
 */
export function detectProjectKind({ paths, packageJson }) {
  if (!packageJson || typeof packageJson !== "object") {
    throw new ImportProblem("This repository has no package.json, so it isn't a project Visual2Code can open.");
  }
  const packages = { ...packageJson.dependencies, ...packageJson.devDependencies };
  for (const [name, label] of UNSUPPORTED) {
    if (name in packages) throw new ImportProblem(`This repository uses ${label}, which Visual2Code can't edit yet. It works with React, Vue, Angular and plain HTML projects.`);
  }
  const known = new Set(paths);
  let stack;
  if ("@angular/core" in packages) stack = STACKS.angular;
  else if ("vue" in packages) stack = STACKS.vue;
  else if ("react" in packages) stack = STACKS.react;
  else if (known.has("index.html")) stack = STACKS.html;
  else throw new ImportProblem("Visual2Code couldn't tell which kind of project this is (React, Vue, Angular or plain HTML).");

  const serverFiles = ["server/index.js", "server/routes.js", "server/schema.sql"].filter((file) => known.has(file));
  if (serverFiles.length > 0 && serverFiles.length < 3) {
    throw new ImportProblem("This repository has a server folder that isn't the layout Visual2Code uses (server/index.js, server/routes.js and server/schema.sql).");
  }
  const backend = serverFiles.length === 3;
  const usable = backend ? withBackend(stack) : stack;

  const allowed = allowedPackages(usable);
  const extra = Object.keys(packages).filter((name) => !allowed.has(name)).sort();
  if (extra.length > 0) {
    throw new ImportProblem(
      `This repository uses packages Visual2Code can't add: ${extra.slice(0, 8).join(", ")}${extra.length > 8 ? "…" : ""}. Projects here can use only what ${stack.label} projects come with.`,
      { problems: extra },
    );
  }
  return { stack, backend };
}

/**
 * The project's code from a repository's files, ready to become version 1:
 * the stack's own files with the repository's code on top. Throws an
 * ImportProblem when the code is incomplete or doesn't build.
 * `code` is { path: text } (readCode in gitSync.js); `skipped` the paths
 * in src/ or server/ that couldn't be used.
 */
export async function assembleImport({ stack, code, skipped }) {
  let source;
  try {
    source = validateSourceFiles({ ...code }, { complete: true, rules: stack.rules });
  } catch (error) {
    if (error instanceof GeneratedOutputError) throw new ImportProblem(`The repository's code isn't complete: ${error.message}`);
    throw error;
  }
  const scaffold = Object.fromEntries(Object.entries(stack.scaffold).filter(([path]) => !isSyncedPath(stack.rules, path)));
  const files = { ...scaffold, ...source };
  const check = await stack.check(files);
  if (!check.ok) {
    const problems = check.errors.slice(0, 5).map((e) => `${e.file ?? "project"}${e.line ? `:${e.line}` : ""}: ${e.message}`);
    const hint = skipped.length ? ` (Visual2Code couldn't use ${skipped.slice(0, 5).join(", ")}.)` : "";
    throw new ImportProblem(`The repository's code doesn't build with Visual2Code's checks${hint}:\n${problems.join("\n")}`, { problems });
  }
  return files;
}
