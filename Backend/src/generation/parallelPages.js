/**
 * Faster multi-page sites: the homepage (with the shared header, footer and
 * styles) is written first, then every other page AT THE SAME TIME, each by
 * its own AI call that copies the homepage's header, footer and look.
 * Before, one answer wrote every page one after another (a 5-page restaurant
 * took ~14 minutes, 7 calls); now the other pages take about as long as one.
 *
 * Only for new plain-HTML sites whose request lists its pages
 * ("Pages: Home, Menu, About, Contact") — at least 3, so there is something
 * to share. Anything else is built as before.
 */

const HOME = /^(home|homepage|home page|index|landing|landing page|main)$/i;
const MAX_PAGES = 8;

/** A page's file name: "Chef's Table" -> "chefs-table.html", Home -> "index.html". */
export function pageFile(name) {
  if (HOME.test(name.trim())) return "index.html";
  const slug = name.toLowerCase().replace(/['’]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return slug ? `${slug}.html` : null;
}

/**
 * The pages the request lists, homepage first: [{ name, path }], or null
 * when it lists fewer than 3 (then the site is written in one go).
 */
export function plannedPages(prompt) {
  const match = /\bpages?\s*(?:[:\-–—]|are|include|should be)\s*([^\n.]+)/i.exec(String(prompt ?? ""));
  if (!match) return null;
  const names = match[1]
    .split(/\s*(?:,|\band\b|&(?=\s)|\/|\|)\s*/i)
    .map((name) => name.replace(/^(a|an|the)\s+/i, "").replace(/\s+page$/i, "").trim())
    .filter((name) => name && name.length <= 40 && /[a-z]/i.test(name));
  const pages = [];
  for (const name of names) {
    const path = pageFile(name);
    if (path && !pages.some((page) => page.path === path)) pages.push({ name: HOME.test(name) ? "Home" : name, path });
  }
  if (!pages.some((page) => page.path === "index.html")) pages.unshift({ name: "Home", path: "index.html" });
  pages.sort((a, b) => (a.path === "index.html" ? -1 : b.path === "index.html" ? 1 : 0));
  return pages.length >= 3 ? pages.slice(0, MAX_PAGES) : null;
}

/** Added to the request for the first answer: only the homepage and what's shared. */
export function homeFirstNote(pages) {
  const others = pages.filter((page) => page.path !== "index.html");
  return [
    "How this site is built: you write the HOME PAGE now; the other pages are written right after, at the same time, by other writers who copy your header, footer and styles exactly.",
    `So in this answer write only index.html (the Home page), src/style.css and, if pages need JavaScript, src/main.js. Do NOT write ${others.map((page) => page.path).join(", ")}.`,
    `The header's navigation must link to every page with these exact file names: ${pages.map((page) => `${page.name} → /${page.path}`).join(", ")}. Put the header and footer in index.html, and every style the pages share (colours, fonts, buttons, cards) in src/style.css, so the other pages can reuse them.`,
  ].join("\n");
}

/** The instructions for writing one of the other pages. */
export function pageInstructions({ page, pages, request }) {
  return [
    `Write ONE new page: ${page.path} (the "${page.name}" page). Answer with exactly one <file path="${page.path}"> block and nothing else; do not change or rewrite any other file.`,
    "It must look like part of the same site as index.html above: copy index.html's <head> (fonts, the stylesheet link, scripts), its header with the navigation, and its footer EXACTLY, marking this page as the current one in the navigation. Use the same classes, colours, fonts, spacing and section style as the home page, and the design reference if one is shown.",
    `Fill it with complete, specific content for the ${page.name} page, taken from the request below: real names, prices, hours and details, not placeholders. Make it a full page, not a stub.`,
    `The site's pages: ${pages.map((item) => `${item.name} (${item.path})`).join(", ")}.`,
    `The original request was:\n${request}`,
  ].join("\n\n");
}

/** The pages from the plan that the project doesn't have yet. */
export function missingPages(pages, files) {
  return pages.filter((page) => page.path !== "index.html" && typeof files[page.path] !== "string");
}

/** Runs `work` over the items, at most `limit` at a time, in order of results. */
export async function inBatches(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
