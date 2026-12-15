import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { badRequest, conflict, httpError, notFound } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { Permission } from "../auth/permissions.js";
import { findBrowser, launchBrowser } from "../generation/renderPreview.js";
import { readStoredFile } from "../storage/assetStorage.js";
import { findAccessibleProject, startGeneration } from "../projects/projectService.js";
import { dominantColors, FONT_PAIRS, paletteFrom, rgbOf, suggestFonts } from "./palette.js";

/**
 * Brand kit: colours and fonts for the whole site, made from the owner's
 * logo. Saved on the project (settings.brand), it's given to the AI on every
 * generation and edit (brandPromptText), and "Apply" restyles the current
 * site with it.
 */

const log = logger.child({ component: "brand" });
const COLOR_KEYS = ["primary", "secondary", "accent", "text", "background", "surface", "button", "onButton"];
const SAMPLE = 96;

/** The logo's pixels, decoded and shrunk in the headless browser (any image type, SVG too). */
async function logoPixels(buffer, mimeType) {
  const browserPath = findBrowser(env.chromiumPath);
  if (!browserPath) throw httpError(503, "Reading logo colours isn't available on this server (no browser installed)");
  const browser = await launchBrowser(browserPath);
  try {
    const page = await browser.newPage();
    await page.route("**/*", (route) => route.abort());
    return await page.evaluate(async ({ src, size }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const scale = Math.min(1, size / Math.max(img.naturalWidth || size, img.naturalHeight || size));
      const w = Math.max(1, Math.round((img.naturalWidth || size) * scale));
      const h = Math.max(1, Math.round((img.naturalHeight || size) * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      return Array.from(ctx.getImageData(0, 0, w, h).data);
    }, { src: `data:${mimeType};base64,${buffer.toString("base64")}`, size: SAMPLE });
  } finally {
    await browser.close().catch(() => {});
  }
}

async function findLogo(projectId, assetId) {
  const asset = await prisma.asset.findFirst({ where: { id: typeof assetId === "string" ? assetId : "", projectId, kind: "IMAGE" } }).catch(() => null);
  if (!asset) throw notFound("Pick a logo you uploaded to this project.");
  return asset;
}

/** A suggested kit from a logo (not saved): its colours, a palette and fonts. */
export async function brandFromLogo(access, projectId, body) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const logo = await findLogo(projectId, body?.assetId);
  let pixels;
  try {
    pixels = await logoPixels(await readStoredFile(logo.storageKey), logo.mimeType);
  } catch (error) {
    if (error?.status) throw error;
    log.warn("Couldn't read a logo", { projectId, assetId: logo.id, error: error?.message });
    throw httpError(422, "This image couldn't be read. Try a PNG, JPG or SVG of the logo.");
  }
  const extracted = dominantColors(pixels);
  if (!extracted.length) throw httpError(422, "No colours found in this image (is it fully transparent?).");
  const fonts = suggestFonts(extracted);
  return {
    logoAssetId: logo.id,
    logoUrl: logo.fileName ? `/assets/${logo.fileName}` : null,
    extracted,
    colors: paletteFrom(extracted),
    fonts: { id: fonts.id, heading: fonts.heading, body: fonts.body },
  };
}

/** Checks a kit sent by the owner. */
export function readBrand(body) {
  const colors = {};
  for (const key of COLOR_KEYS) {
    const value = body?.colors?.[key];
    if (!rgbOf(value)) throw badRequest(`Pick a colour for ${key} (like #1d4ed8).`);
    colors[key] = value.toLowerCase().startsWith("#") ? value.toLowerCase() : `#${value.toLowerCase()}`;
  }
  const pair = FONT_PAIRS.find((f) => f.id === body?.fonts?.id);
  const clean = (v) => (typeof v === "string" && /^[A-Za-z0-9 ]{2,40}$/.test(v.trim()) ? v.trim() : null);
  const heading = clean(body?.fonts?.heading) ?? pair?.heading;
  const text = clean(body?.fonts?.body) ?? pair?.body;
  if (!heading || !text) throw badRequest("Pick fonts for headings and text.");
  return { colors, fonts: { id: pair?.id ?? "custom", heading, body: text } };
}

/** The project's saved kit, or null. */
export async function getBrand(access, projectId) {
  const project = await findAccessibleProject(access, projectId);
  return { brand: project.settings?.brand ?? null, fontPairs: FONT_PAIRS };
}

/** Saves the kit ({ colors, fonts, logoAssetId? }); the AI uses it from now on. */
export async function saveBrand(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const kit = readBrand(body);
  let logo = null;
  if (body?.logoAssetId) {
    const asset = await findLogo(projectId, body.logoAssetId);
    logo = { assetId: asset.id, url: asset.fileName ? `/assets/${asset.fileName}` : null };
  }
  const settings = project.settings ?? {};
  const seo = settings.seo;
  const brand = { ...kit, logo, updatedAt: new Date().toISOString() };
  await prisma.project.update({
    where: { id: projectId },
    data: {
      settings: {
        ...settings,
        brand,
        // The browser bar colour on phones follows the brand (unless set by hand).
        ...(!seo || seo.source !== "user" ? { seo: { ...(seo ?? {}), themeColor: kit.colors.primary } } : {}),
      },
    },
  });
  return { brand, fontPairs: FONT_PAIRS };
}

export async function removeBrand(access, projectId) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const { brand: _removed, ...settings } = project.settings ?? {};
  await prisma.project.update({ where: { id: projectId }, data: { settings } });
}

/** The note the AI gets on every generation when the project has a kit, or null. */
export function brandPromptText(brand) {
  if (!brand?.colors || !brand?.fonts) return null;
  const c = brand.colors;
  return `Brand kit (use it for the whole site; it overrides colours and fonts in any design or screenshot):
- Colours: brand ${c.primary} (key highlights, links, icons); buttons ${c.button} with ${c.onButton} text; secondary ${c.secondary} (headings, footer or a bold section background); accent ${c.accent} (small highlights, badges, stars); text ${c.text}; page background ${c.background}; soft section background ${c.surface}. Don't add other strong colours; lighter or darker shades of these are fine.
- Fonts (Google Fonts, load them with a <link> in the page head or an @import at the top of the CSS): headings "${brand.fonts.heading}", body text "${brand.fonts.body}".${brand.logo?.url ? `\n- Logo: ${brand.logo.url} — in the header (about 40px tall, linking to the home page) and as the favicon (<link rel="icon" href="${brand.logo.url}">). Don't redraw it or replace it with text.` : ""}`;
}

/** Restyles the newest version with the saved kit (an AI edit). */
export async function applyBrand(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const note = brandPromptText(project.settings?.brand);
  if (!note) throw badRequest("Save a brand kit first.");
  const latest = await prisma.projectVersion.findFirst({ where: { projectId }, orderBy: { number: "desc" }, select: { id: true } });
  if (!latest) throw conflict("Generate the site first, then apply the brand kit to it.");
  return startGeneration(access, projectId, {
    prompt: `Restyle the whole site with the brand kit: its colours on every section, button and link, its fonts for all headings and text${project.settings.brand.logo?.url ? ", and the logo in the header and as the favicon" : ""}. Keep the content, layout and features as they are. Check text stays easy to read on every background.`,
    baseVersionId: latest.id,
    metadata: { label: "Applied the brand kit" },
    ...(body?.ai && typeof body.ai === "object" ? { ai: body.ai } : {}),
  });
}
