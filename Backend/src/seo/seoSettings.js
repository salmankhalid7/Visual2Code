import { badRequest } from "../lib/httpError.js";

/**
 * A project's SEO settings, kept in project.settings.seo. Filled first by
 * the AI's suggestions from the screenshot (source "ai"); once the user
 * saves the form they are theirs (source "user") and the AI no longer
 * changes them.
 */

// What kind of site it is: picks the structured data (schema.org type).
export const BUSINESS_TYPES = Object.freeze({
  website: { label: "Website", schemaType: "WebSite" },
  organization: { label: "Company or organisation", schemaType: "Organization" },
  local_business: { label: "Local business (shop, restaurant, salon…)", schemaType: "LocalBusiness" },
  product: { label: "Product or app", schemaType: "Product" },
  blog: { label: "Blog", schemaType: "Blog" },
  portfolio: { label: "Portfolio or personal site", schemaType: "Person" },
});

const LIMITS = { siteName: 80, title: 70, description: 200, url: 300, socialImageUrl: 500, phone: 40, address: 200 };

export function defaultSeoSettings(project) {
  return {
    siteName: project.name,
    title: project.name,
    description: "",
    url: "",
    language: "en",
    businessType: "website",
    socialImageUrl: "",
    themeColor: "#111827",
    phone: "",
    address: "",
    // Titles and descriptions of a multi-page site's other pages:
    // [{ path: "/about", title, description }].
    pages: [],
    source: "default",
  };
}

/** The project's settings, filled in with defaults. */
export function seoSettingsOf(project) {
  return { ...defaultSeoSettings(project), ...(project.settings?.seo ?? {}) };
}

function text(value, field, max, { required = false } = {}) {
  if (value === undefined || value === null) return required ? fail(`${field} is required`) : "";
  if (typeof value !== "string") fail(`${field} must be text`);
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (required && !trimmed) fail(`${field} is required`);
  if (trimmed.length > max) fail(`${field} must be at most ${max} characters`);
  return trimmed;
}

function fail(message) {
  throw badRequest(message);
}

function httpsUrl(value, field) {
  const url = text(value, field, LIMITS.url);
  if (!url) return "";
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    fail(`${field} must be a full web address, like https://www.example.com`);
  }
  if (parsed.protocol !== "https:") fail(`${field} must start with https://`);
  return parsed.href.replace(/\/$/, "");
}

const PAGE_PATH = /^\/[a-z0-9\-/._~]*$/i;
const MAX_PAGES = 50;

/** A multi-page site's per-page titles; strict for the form. */
function validatePages(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail("pages must be a list of { path, title, description }");
  if (value.length > MAX_PAGES) fail(`At most ${MAX_PAGES} pages`);
  return value.map((page, index) => {
    if (!page || typeof page !== "object" || typeof page.path !== "string" || !PAGE_PATH.test(page.path) || page.path === "/") {
      fail(`Page ${index + 1} needs a path like /about`);
    }
    return {
      path: page.path.replace(/\/+$/, "") || "/",
      title: text(page.title, `The title of ${page.path}`, LIMITS.title),
      description: text(page.description, `The description of ${page.path}`, LIMITS.description),
    };
  });
}

/**
 * Validates settings from the form (or the AI). Unknown fields are refused;
 * missing ones keep their current value.
 */
export function validateSeoSettings(body, current) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) fail("Send the SEO settings as a JSON object");
  const allowed = ["siteName", "title", "description", "url", "language", "businessType", "socialImageUrl", "themeColor", "phone", "address", "pages"];
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  if (unknown) fail(`Unknown SEO setting: ${unknown}`);
  const merged = { ...current, ...body };

  const settings = {
    siteName: text(merged.siteName, "Site name", LIMITS.siteName, { required: true }),
    title: text(merged.title, "Page title", LIMITS.title, { required: true }),
    description: text(merged.description, "Description", LIMITS.description),
    url: httpsUrl(merged.url, "Website address"),
    language: text(merged.language || "en", "Language", 12),
    businessType: merged.businessType || "website",
    socialImageUrl: httpsUrl(merged.socialImageUrl, "Social image"),
    themeColor: text(merged.themeColor || "#111827", "Theme colour", 7),
    phone: text(merged.phone, "Phone", LIMITS.phone),
    address: text(merged.address, "Address", LIMITS.address),
    pages: validatePages(merged.pages),
  };
  if (!/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(settings.language)) fail("Language must be a code like en, de or pt-BR");
  if (!Object.hasOwn(BUSINESS_TYPES, settings.businessType)) fail("Pick a site type from the list");
  if (!/^#[0-9a-fA-F]{6}$/.test(settings.themeColor)) fail("Theme colour must look like #1f2937");
  return settings;
}

/**
 * The AI's suggestions (from its <seo> block), made safe: invalid or
 * oversized values are dropped rather than failing the generation.
 */
export function cleanAiSuggestion(suggestion, current) {
  if (!suggestion || typeof suggestion !== "object") return null;
  const picked = {};
  for (const key of ["siteName", "title", "description", "businessType", "themeColor", "language"]) {
    if (typeof suggestion[key] === "string" && suggestion[key].trim()) picked[key] = suggestion[key].trim();
  }
  if (picked.title) picked.title = picked.title.slice(0, LIMITS.title);
  if (picked.description) picked.description = picked.description.slice(0, LIMITS.description);
  if (picked.siteName) picked.siteName = picked.siteName.slice(0, LIMITS.siteName);
  if (picked.businessType && !Object.hasOwn(BUSINESS_TYPES, picked.businessType)) delete picked.businessType;
  if (picked.themeColor && !/^#[0-9a-fA-F]{6}$/.test(picked.themeColor)) delete picked.themeColor;
  if (picked.language && !/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(picked.language)) delete picked.language;
  // Per-page titles: keep the well-formed entries, shortened to fit.
  if (Array.isArray(suggestion.pages)) {
    picked.pages = suggestion.pages
      .filter((page) => page && typeof page.path === "string" && PAGE_PATH.test(page.path) && page.path !== "/" && typeof page.title === "string" && page.title.trim())
      .slice(0, MAX_PAGES)
      .map((page) => ({
        path: page.path.replace(/\/+$/, ""),
        title: page.title.trim().replace(/\s+/g, " ").slice(0, LIMITS.title),
        description: typeof page.description === "string" ? page.description.trim().replace(/\s+/g, " ").slice(0, LIMITS.description) : "",
      }));
  }
  try {
    return validateSeoSettings(picked, current);
  } catch {
    return null;
  }
}
