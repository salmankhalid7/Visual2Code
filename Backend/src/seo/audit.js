import { withRenderedProject } from "../generation/renderPreview.js";
import { DEFAULT_STACK } from "../stacks/index.js";

/**
 * SEO, accessibility and performance checks for a generated page, in two
 * parts so scores stay current without re-rendering:
 *
 *   collectPageFacts()  renders the page once (locked-down browser) and
 *                       records what's on it; stored on the version.
 *   scoreAudit()        turns those facts plus the project's current SEO
 *                       settings into scores and plain-language checks.
 *
 * Each failed check says how to fix it: "code" (the AI can fix it) or
 * "settings" (the SEO settings form).
 */

export const AUDIT_FACTS_VERSION = 1;

/** Runs in the page. Plain DOM inspection, no network. */
function inspectPage(root) {
  const viewportHeight = window.innerHeight;
  const describe = (element) => (element.outerHTML.match(/^<[^>]{0,120}/)?.[0] ?? element.tagName.toLowerCase()) + (element.outerHTML.length > 120 ? "…" : "");
  const accessibleName = (element) => (
    element.getAttribute("aria-label")
    || element.getAttribute("title")
    || [...element.querySelectorAll("img[alt]")].map((img) => img.alt).join(" ")
    || element.textContent
    || ""
  ).trim();

  const images = [...document.querySelectorAll(`${root} img`)].map((img) => {
    const rect = img.getBoundingClientRect();
    return {
      html: describe(img),
      hasAlt: img.hasAttribute("alt"),
      hasSize: img.hasAttribute("width") && img.hasAttribute("height"),
      lazy: img.loading === "lazy",
      belowFold: rect.top >= viewportHeight,
      inlineData: (img.getAttribute("src") ?? "").startsWith("data:") && (img.getAttribute("src") ?? "").length > 2000,
    };
  });
  const headings = [...document.querySelectorAll(["h1", "h2", "h3", "h4", "h5", "h6"].map((h) => `${root} ${h}`).join(", "))].map((h) => Number(h.tagName[1]));
  const unnamed = (selector) => [...document.querySelectorAll(selector)].filter((el) => !accessibleName(el)).map(describe);
  const inputs = [...document.querySelectorAll(`${root} input:not([type=hidden]):not([type=submit]):not([type=button]), ${root} select, ${root} textarea`)];
  const unlabelledInputs = inputs.filter((input) => {
    if (input.getAttribute("aria-label") || input.getAttribute("aria-labelledby") || input.closest("label")) return false;
    return !(input.id && document.querySelector(`label[for="${CSS.escape(input.id)}"]`));
  }).map(describe);
  const fontFamilies = new Set([...document.querySelectorAll('link[href*="fonts.googleapis.com"]')]
    .flatMap((link) => [...new URL(link.href).searchParams.getAll("family")].map((family) => family.split(":")[0])));

  return {
    h1Count: document.querySelectorAll(`${root} h1`).length,
    headingLevels: headings,
    images,
    unnamedLinks: unnamed(`${root} a`),
    unnamedButtons: unnamed(`${root} button`),
    unlabelledInputs,
    landmarks: {
      main: Boolean(document.querySelector(`${root} main, ${root} [role=main]`)),
      header: Boolean(document.querySelector(`${root} header`)),
      footer: Boolean(document.querySelector(`${root} footer`)),
    },
    fontFamilies: fontFamilies.size,
    elementCount: document.querySelectorAll(`${root} *`).length,
    textLength: (document.querySelector(root)?.innerText ?? "").trim().length,
  };
}

export async function collectPageFacts(files, { executablePath, stack = DEFAULT_STACK, assets }) {
  const { results, runtimeErrors } = await withRenderedProject(
    files,
    { executablePath, widths: [{ label: "desktop", width: 1280, height: 800 }], html: await stack.previewPage(files), assets },
    (page) => page.evaluate(inspectPage, stack.rootSelector),
  );
  return { version: AUDIT_FACTS_VERSION, collectedAt: new Date().toISOString(), ...results[0], runtimeErrors };
}

const list = (items, max = 3) => items.slice(0, max).map((item) => `\n  ${item}`).join("") + (items.length > max ? `\n  …and ${items.length - max} more` : "");

/** Scores (0-100 per category) and the checks behind them. */
export function scoreAudit(facts, settings) {
  const checks = [];
  const add = (category, id, weight, passed, message, fix = "code") => checks.push({ category, id, weight, passed, message: passed ? null : message, fix: passed ? null : fix });

  const images = facts.images ?? [];
  const noAlt = images.filter((img) => !img.hasAlt);
  const noSize = images.filter((img) => !img.hasSize);
  const eagerBelowFold = images.filter((img) => img.belowFold && !img.lazy);
  const levels = facts.headingLevels ?? [];
  const skipsLevel = levels.some((level, index) => index > 0 && level > levels[index - 1] + 1);
  const titleLength = settings.title?.length ?? 0;
  const descriptionLength = settings.description?.length ?? 0;

  // SEO
  add("seo", "title", 2, titleLength >= 10 && titleLength <= 60,
    titleLength === 0 ? "The page has no title." : `The page title is ${titleLength} characters; aim for 10–60 so it isn't cut off in search results.`, "settings");
  add("seo", "description", 2, descriptionLength >= 50 && descriptionLength <= 160,
    descriptionLength === 0 ? "Add a description: it's the text search engines show under your title." : `The description is ${descriptionLength} characters; aim for 50–160.`, "settings");
  add("seo", "site-address", 1, Boolean(settings.url),
    "Add your website address so the page gets a canonical URL, a sitemap and full links for social previews.", "settings");
  add("seo", "one-h1", 2, facts.h1Count === 1,
    facts.h1Count === 0 ? "The page has no main heading (<h1>)." : `The page has ${facts.h1Count} main headings (<h1>); use exactly one.`);
  add("seo", "heading-order", 1, !skipsLevel, "Headings skip levels (e.g. an <h4> right after an <h2>). Keep them in order.");
  add("seo", "content", 1, (facts.textLength ?? 0) >= 150, "The page has very little text for search engines to read.");
  add("seo", "link-text", 1, facts.unnamedLinks.length === 0, `Some links have no readable text:${list(facts.unnamedLinks)}`);

  // Accessibility
  add("accessibility", "image-alt", 2, noAlt.length === 0, `Some images have no alt text:${list(noAlt.map((img) => img.html))}`);
  add("accessibility", "button-names", 2, facts.unnamedButtons.length === 0, `Some buttons have no label (icon-only buttons need aria-label):${list(facts.unnamedButtons)}`);
  add("accessibility", "form-labels", 2, facts.unlabelledInputs.length === 0, `Some form fields have no label:${list(facts.unlabelledInputs)}`);
  add("accessibility", "landmarks", 1, Boolean(facts.landmarks?.main), "Wrap the page's main content in <main> so screen readers can jump to it.");
  add("accessibility", "language", 1, Boolean(settings.language), "Set the page language in the SEO settings.", "settings");
  add("accessibility", "runtime-errors", 1, (facts.runtimeErrors ?? []).length === 0, `The page reported errors in the browser:${list(facts.runtimeErrors ?? [])}`);

  // Performance
  add("performance", "image-size", 2, noSize.length === 0, `Some images have no width and height, so the page jumps while loading:${list(noSize.map((img) => img.html))}`);
  add("performance", "lazy-images", 2, eagerBelowFold.length === 0, `Images further down the page should load lazily (loading="lazy"):${list(eagerBelowFold.map((img) => img.html))}`);
  add("performance", "inline-images", 1, images.every((img) => !img.inlineData), "Large images are embedded in the code; use image files instead.");
  add("performance", "fonts", 1, (facts.fontFamilies ?? 0) <= 2, `The page loads ${facts.fontFamilies} font families; two or fewer load faster.`);
  add("performance", "page-size", 1, (facts.elementCount ?? 0) <= 1500, `The page has ${facts.elementCount} elements; very large pages are slow on phones.`);

  const score = (category) => {
    const inCategory = checks.filter((check) => check.category === category);
    const total = inCategory.reduce((sum, check) => sum + check.weight, 0);
    const passed = inCategory.filter((check) => check.passed).reduce((sum, check) => sum + check.weight, 0);
    return Math.round((100 * passed) / total);
  };
  return {
    scores: { seo: score("seo"), accessibility: score("accessibility"), performance: score("performance") },
    checks,
  };
}

/** The failed checks the AI can fix, as instructions for an AI edit. */
export function fixInstructions(report) {
  const issues = report.checks.filter((check) => !check.passed && check.fix === "code").map((check) => `- ${check.message}`);
  if (issues.length === 0) return null;
  return `Fix these search engine, accessibility and speed problems found on the page, without changing how it looks:\n${issues.join("\n")}`;
}
