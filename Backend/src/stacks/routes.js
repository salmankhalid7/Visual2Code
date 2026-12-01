/**
 * The pages of a generated site, as addresses ("/", "/about"), read from its
 * code: React's <Route path="…">, Vue's src/router.js, Angular's
 * src/routes.ts, HTML's *.html files.
 * Used for the preview's page picker, the sitemap and exports. Pages with
 * parameters (":id") or catch-alls ("*") aren't listed: they aren't
 * addresses someone can visit as they are.
 */

const PLAIN_PATH = /^\/[a-z0-9\-/._~]*$/i;
const MAX_ROUTES = 50;

/**
 * The code with its comments blanked out, so an example in a comment (the
 * scaffold's own "e.g. { path: \"about\" }") is never read as a real page.
 * Strings keep their contents, so "https://…" is not mistaken for a comment.
 */
export function withoutComments(source) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (quote) {
      if (char === "\\") { out += source.slice(i, i + 2); i += 2; continue; }
      if (char === quote) quote = null;
      out += char;
      i += 1;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") { quote = char; out += char; i += 1; continue; }
    if (char === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      const close = source.indexOf("*/", i + 2);
      i = close < 0 ? source.length : close + 2;
      continue;
    }
    out += char;
    i += 1;
  }
  return out;
}

function tidy(paths) {
  const unique = new Set(["/"]);
  for (const raw of paths) {
    const path = raw.startsWith("/") ? raw : `/${raw}`;
    const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
    if (PLAIN_PATH.test(clean)) unique.add(clean);
  }
  return [...unique].slice(0, MAX_ROUTES);
}

/** React: every <Route path="…"> (and index routes) in the project's code. */
export function reactRoutes(files) {
  const paths = [];
  for (const [filePath, content] of Object.entries(files)) {
    if (!filePath.startsWith("src/") || !/\.(jsx|js)$/.test(filePath)) continue;
    for (const [tag] of withoutComments(content).matchAll(/<Route\b[^>]*>/g)) {
      const path = /\bpath\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["'`]([^"'`]*)["'`]\s*\})/.exec(tag);
      if (path) paths.push(path[1] ?? path[2] ?? path[3]);
    }
  }
  return tidy(paths);
}

/** Vue: the `path:` entries of src/router.js. */
export function vueRoutes(files) {
  const router = withoutComments(files["src/router.js"] ?? "");
  return tidy([...router.matchAll(/\bpath\s*:\s*["'`]([^"'`]*)["'`]/g)].map((match) => match[1]));
}

/**
 * Angular: the `path:` entries of src/routes.ts. Angular writes them
 * without a leading slash ("about", and "" for the home page), which tidy()
 * turns back into "/about" and "/".
 */
export function angularRoutes(files) {
  const routes = withoutComments(files["src/routes.ts"] ?? "");
  return tidy([...routes.matchAll(/\bpath\s*:\s*["'`]([^"'`]*)["'`]/g)].map((match) => match[1]));
}

/** HTML: "/" for index.html, "/about.html" for about.html. */
export function htmlRoutes(files) {
  const pages = Object.keys(files).filter((filePath) => /^[a-z0-9][a-z0-9-]*\.html$/i.test(filePath) && filePath !== "index.html").sort();
  return ["/", ...pages.map((page) => `/${page}`)];
}

/** "/our-team" -> "Our team"; "/" -> "Home". */
export function routeLabel(route) {
  if (route === "/") return "Home";
  const last = route.split("/").filter(Boolean).pop().replace(/\.html$/, "");
  const words = last.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
