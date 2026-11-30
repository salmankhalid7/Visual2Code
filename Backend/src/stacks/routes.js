/**
 * The pages of a generated site, as addresses ("/", "/about"), read from its
 * code: React's <Route path="…">, Vue's src/router.js, HTML's *.html files.
 * Used for the preview's page picker, the sitemap and exports. Pages with
 * parameters (":id") or catch-alls ("*") aren't listed: they aren't
 * addresses someone can visit as they are.
 */

const PLAIN_PATH = /^\/[a-z0-9\-/._~]*$/i;
const MAX_ROUTES = 50;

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
    for (const [tag] of content.matchAll(/<Route\b[^>]*>/g)) {
      const path = /\bpath\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*["'`]([^"'`]*)["'`]\s*\})/.exec(tag);
      if (path) paths.push(path[1] ?? path[2] ?? path[3]);
    }
  }
  return tidy(paths);
}

/** Vue: the `path:` entries of src/router.js. */
export function vueRoutes(files) {
  const router = files["src/router.js"] ?? "";
  return tidy([...router.matchAll(/\bpath\s*:\s*["'`]([^"'`]*)["'`]/g)].map((match) => match[1]));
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
