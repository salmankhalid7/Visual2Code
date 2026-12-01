import { BUSINESS_TYPES } from "./seoSettings.js";

/**
 * The SEO files of an exported site, built from the project's SEO settings
 * (they are project-wide, so changing them applies to every version
 * without regenerating code):
 *
 *   index.html          title, description, canonical, Open Graph, Twitter
 *                       card, theme colour, favicon, JSON-LD structured data,
 *                       and (when given) the pre-rendered page markup
 *   public/robots.txt   allows crawling; points at the sitemap
 *   public/sitemap.xml  the page's address (when the site address is set)
 *   public/favicon.svg  a simple letter icon in the theme colour
 */

const escapeHtml = (value) => String(value)
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

/** JSON for a <script> tag: no way to close the tag from inside. */
const safeJson = (value) => JSON.stringify(value, null, 2).replace(/</g, "\\u003c");

function absolute(settings, pathOrUrl) {
  if (!pathOrUrl) return "";
  if (/^https:\/\//.test(pathOrUrl)) return pathOrUrl;
  return settings.url ? `${settings.url}${pathOrUrl}` : pathOrUrl;
}

export function structuredData(settings, { socialImage } = {}) {
  const type = BUSINESS_TYPES[settings.businessType]?.schemaType ?? "WebSite";
  const data = {
    "@context": "https://schema.org",
    "@type": type,
    name: settings.siteName,
    ...(settings.description ? { description: settings.description } : {}),
    ...(settings.url ? { url: settings.url } : {}),
    ...(socialImage ? { image: absolute(settings, socialImage) } : {}),
  };
  if (type === "LocalBusiness" || type === "Organization") {
    if (settings.phone) data.telephone = settings.phone;
    if (settings.address) data.address = settings.address;
  }
  if (type === "Product" && settings.description) data.description = settings.description;
  return data;
}

function favicon(settings) {
  const letter = escapeHtml((settings.siteName.match(/[A-Za-z0-9]/)?.[0] ?? "S").toUpperCase());
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${escapeHtml(settings.themeColor)}"/><text x="32" y="44" font-family="system-ui, sans-serif" font-size="34" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text></svg>\n`;
}

/**
 * @param settings  seoSettingsOf(project)
 * @param options.prerendered  the page's HTML to put inside #root (optional)
 * @param options.socialImagePath  e.g. "/og-image.jpg" when one was generated
 */
export function buildSeoFiles(settings, { prerendered = "", socialImagePath = "", mountId = "root", mountTag = "div", entry = "/src/main.jsx", routes = ["/"] } = {}) {
  const head = [
    `<meta charset="UTF-8" />`,
    `<meta name="viewport" content="width=device-width, initial-scale=1.0" />`,
    ...seoHeadTags(settings, { socialImagePath }),
  ].map((line) => `    ${line}`).join("\n");

  const indexHtml = `<!doctype html>
<html lang="${escapeHtml(settings.language)}">
  <head>
${head}
  </head>
  <body>
    <${mountTag}${mountTag === "div" ? ` id="${mountId}"` : ""}>${PAGE_START}${prerendered}${PAGE_END}</${mountTag}>
    <script type="module" src="${entry}"></script>
  </body>
</html>
`;

  return { "index.html": indexHtml, ...seoSiteFiles(settings, routes) };
}

// Mark the pre-rendered page inside the app's root element, so the build
// step below can swap in each page's own content.
const PAGE_START = "<!--v2c-page-->";
const PAGE_END = "<!--/v2c-page-->";

/** A page's title and description: from the SEO settings, else made up. */
function pageMeta(settings, path) {
  const own = settings.pages?.find((page) => page.path === path);
  const name = path.split("/").filter(Boolean).pop()?.replace(/[-_]+/g, " ") ?? "";
  const label = name.charAt(0).toUpperCase() + name.slice(1);
  return {
    title: own?.title || `${label} – ${settings.siteName}`,
    description: own?.description || settings.description,
  };
}

/**
 * For React and Vue sites with several pages: after \`vite build\`,
 * scripts/write-pages.mjs writes dist/<page>/index.html for every page, with
 * that page's own title, description, canonical address and pre-rendered
 * content. Search engines then see each page, and links to /about work on
 * any static host without rewrite rules. \`pages\`: [{ path, html }] (html
 * may be "" when the page couldn't be pre-rendered).
 */
export function spaPageFiles(settings, pages, { packageJson }) {
  const list = pages
    .filter((page) => page.path !== "/")
    .map((page) => ({ path: page.path, ...pageMeta(settings, page.path), url: settings.url ? `${settings.url}${page.path}` : "", html: page.html ?? "" }));
  if (list.length === 0) return {};
  const pkg = JSON.parse(packageJson);
  pkg.scripts = { ...pkg.scripts, build: "vite build && node scripts/write-pages.mjs" };
  return {
    "package.json": `${JSON.stringify(pkg, null, 2)}\n`,
    "scripts/pages.json": `${JSON.stringify(list, null, 2)}\n`,
    "scripts/write-pages.mjs": WRITE_PAGES_SCRIPT,
  };
}

const WRITE_PAGES_SCRIPT = `// Runs after \`vite build\` (see package.json): writes dist/<page>/index.html for
// each page of the site listed in scripts/pages.json, from dist/index.html,
// with the page's own title, description, address and content. Generated by
// Visual2Code; edit scripts/pages.json to change a page's title.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const pages = JSON.parse(readFileSync(new URL("./pages.json", import.meta.url), "utf8"));
const home = readFileSync("dist/index.html", "utf8");
const escape = (value) => String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

for (const page of pages) {
  let html = home
    .replace(/<title>[\\s\\S]*?<\\/title>/, () => \`<title>\${escape(page.title)}</title>\`)
    .replace(/(<meta (?:name="description"|property="og:description"|name="twitter:description") content=")[^"]*"/g, (_, start) => \`\${start}\${escape(page.description)}"\`)
    .replace(/(<meta (?:property="og:title"|name="twitter:title") content=")[^"]*"/g, (_, start) => \`\${start}\${escape(page.title)}"\`)
    .replace(/<!--v2c-page-->[\\s\\S]*?<!--\\/v2c-page-->/, () => \`<!--v2c-page-->\${page.html}<!--/v2c-page-->\`);
  if (page.url) {
    html = html
      .replace(/(<link rel="canonical" href=")[^"]*"/, (_, start) => \`\${start}\${escape(page.url)}"\`)
      .replace(/(<meta property="og:url" content=")[^"]*"/, (_, start) => \`\${start}\${escape(page.url)}"\`);
  }
  mkdirSync(\`dist\${page.path}\`, { recursive: true });
  writeFileSync(\`dist\${page.path}/index.html\`, html);
  console.log(\`wrote dist\${page.path}/index.html\`);
}
`;

/**
 * The search and sharing tags for one page's <head> (title, description,
 * canonical, Open Graph, Twitter card, theme colour, favicon, JSON-LD).
 * `pagePath` is the page's address on the site, e.g. "/" or "/about.html";
 * `title` overrides the page title (other pages of a multi-page site).
 */
export function seoHeadTags(settings, { socialImagePath = "", pagePath = "/", title } = {}) {
  const socialImage = settings.socialImageUrl || socialImagePath;
  const imageUrl = absolute(settings, socialImage);
  const canonical = settings.url ? `${settings.url}${pagePath}` : "";
  const pageTitle = title ?? settings.title;
  return [
    `<title>${escapeHtml(pageTitle)}</title>`,
    settings.description && `<meta name="description" content="${escapeHtml(settings.description)}" />`,
    canonical && `<link rel="canonical" href="${escapeHtml(canonical)}" />`,
    `<meta name="robots" content="index, follow" />`,
    `<meta name="theme-color" content="${escapeHtml(settings.themeColor)}" />`,
    `<link rel="icon" type="image/svg+xml" href="/favicon.svg" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${escapeHtml(settings.siteName)}" />`,
    `<meta property="og:title" content="${escapeHtml(pageTitle)}" />`,
    settings.description && `<meta property="og:description" content="${escapeHtml(settings.description)}" />`,
    canonical && `<meta property="og:url" content="${escapeHtml(canonical)}" />`,
    imageUrl && `<meta property="og:image" content="${escapeHtml(imageUrl)}" />`,
    `<meta name="twitter:card" content="${imageUrl ? "summary_large_image" : "summary"}" />`,
    `<meta name="twitter:title" content="${escapeHtml(pageTitle)}" />`,
    settings.description && `<meta name="twitter:description" content="${escapeHtml(settings.description)}" />`,
    imageUrl && `<meta name="twitter:image" content="${escapeHtml(imageUrl)}" />`,
    `<script type="application/ld+json">\n${safeJson(structuredData(settings, { socialImage }))}\n    </script>`,
  ].filter(Boolean);
}

/** robots.txt, favicon and (with a site address) a sitemap of `pagePaths`. */
export function seoSiteFiles(settings, pagePaths = ["/"]) {
  const files = {
    "public/favicon.svg": favicon(settings),
    "public/robots.txt": `User-agent: *\nAllow: /\n${settings.url ? `\nSitemap: ${settings.url}/sitemap.xml\n` : ""}`,
  };
  if (settings.url) {
    const lastmod = new Date().toISOString().slice(0, 10);
    const urls = pagePaths.map((pagePath) => `  <url>
    <loc>${escapeHtml(`${settings.url}${pagePath}`)}</loc>
    <lastmod>${lastmod}</lastmod>
  </url>`).join("\n");
    files["public/sitemap.xml"] = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
  }
  return files;
}

export { escapeHtml };
