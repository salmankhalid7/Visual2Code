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
export function buildSeoFiles(settings, { prerendered = "", socialImagePath = "", mountId = "root", entry = "/src/main.jsx" } = {}) {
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
    <div id="${mountId}">${prerendered}</div>
    <script type="module" src="${entry}"></script>
  </body>
</html>
`;

  return { "index.html": indexHtml, ...seoSiteFiles(settings, ["/"]) };
}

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
