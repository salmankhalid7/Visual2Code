import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { SITE_PACKAGE_NAMES } from "./sitePackages.js";

/**
 * Checks a generated project before it is saved: bundles src/main.jsx from
 * the in-memory files with esbuild, which catches syntax errors, imports of
 * files that don't exist, missing exports and packages that aren't
 * installed. Nothing touches the disk or the network.
 *
 * Returns { ok: true } or { ok: false, errors: [{ file, line, column, message }] }.
 */

// The packages a generated project has (see scaffold.js package.json).
// React stays external; lucide-react is bundled from this server's copy so a
// made-up icon name is reported as a missing export.
const INSTALLED_PACKAGES = ["react", "react-dom"];
const CHECKED_PACKAGES = SITE_PACKAGE_NAMES;
const SERVER_ROOT = path.dirname(fileURLToPath(new URL("../../package.json", import.meta.url)));
const MAX_ERRORS = 20;
const NAMESPACE = "v2c";

function isInstalled(specifier) {
  return INSTALLED_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));
}

/** Resolves a relative import the way Vite does for this project. */
function resolveLocal(files, importer, specifier) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
  const candidates = [base, `${base}.jsx`, `${base}.js`, `${base}/index.jsx`, `${base}/index.js`];
  return candidates.find((candidate) => Object.hasOwn(files, candidate)) ?? null;
}

export async function checkProject(files) {
  const entry = Object.hasOwn(files, "src/main.jsx") ? "src/main.jsx" : "src/App.jsx";
  const problems = [];

  const virtualFiles = {
    name: "visual2code-files",
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /.*/ }, async (args) => {
        // Our own lookup of a package below, and files inside an installed
        // package (lucide-react's own modules): esbuild's normal resolution.
        if (args.pluginData?.ownLookup || args.namespace === "file") return undefined;
        if (args.kind === "entry-point") return { path: entry, namespace: NAMESPACE };
        if (isInstalled(args.path)) return { path: args.path, external: true };
        if (args.path === "react-router-dom" || args.path.startsWith("react-router-dom/")) {
          return { errors: [{ text: 'Import routing from "react-router" (react-router-dom is not installed; react-router has the same components).' }] };
        }
        if (CHECKED_PACKAGES.some((name) => args.path === name || args.path.startsWith(`${name}/`))) {
          // pluginData marks this lookup so the callback above steps aside
          // (otherwise it would resolve itself forever).
          const result = await pluginBuild.resolve(args.path, { kind: args.kind, resolveDir: SERVER_ROOT, pluginData: { ownLookup: true } });
          return result.errors.length ? { errors: result.errors } : { path: result.path };
        }
        if (args.path.startsWith(".")) {
          const resolved = resolveLocal(files, args.importer, args.path);
          if (resolved) return { path: resolved, namespace: NAMESPACE };
          return { errors: [{ text: `Cannot find "${args.path}" (imported by ${args.importer})` }] };
        }
        return {
          errors: [{
            text: `The package "${args.path}" isn't installed. Only React and ${SITE_PACKAGE_NAMES.join(", ")} are available: write it without that package.`,
          }],
        };
      });
      pluginBuild.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => ({
        contents: files[args.path],
        loader: args.path.endsWith(".css") ? "empty" : "jsx",
        resolveDir: "/",
      }));
    },
  };

  try {
    await build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      format: "esm",
      jsx: "automatic",
      logLevel: "silent",
      plugins: [virtualFiles],
    });
  } catch (error) {
    for (const message of error.errors ?? []) {
      problems.push({
        file: message.location?.file?.replace(/^v2c:/, "") ?? null,
        line: message.location?.line ?? null,
        column: message.location?.column ?? null,
        message: message.text,
      });
    }
    if (!error.errors) throw error;
  }

  // App.jsx must default-export the page (main.jsx renders it).
  if (problems.length === 0 && !/export\s+default\b/.test(files["src/App.jsx"] ?? "")) {
    problems.push({ file: "src/App.jsx", line: null, column: null, message: "src/App.jsx must default-export the page component" });
  }

  return problems.length === 0 ? { ok: true } : { ok: false, errors: problems.slice(0, MAX_ERRORS) };
}

/** The errors as plain lines, for the repair prompt and logs. */
export function formatProblems(errors) {
  return errors
    .map((e) => `${e.file ?? "project"}${e.line ? `:${e.line}${e.column != null ? `:${e.column + 1}` : ""}` : ""}: ${e.message}`)
    .join("\n");
}
