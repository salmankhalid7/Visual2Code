/**
 * Site files: images, fonts and other files (PDFs, videos) a user uploads
 * for the generated site to use. Each one is served at /assets/<fileName>
 * (exports put it in public/assets/, which Vite copies to the site root),
 * and the AI is told which ones exist and how to use them.
 *
 * Reference images (screenshots the AI copies) are a different thing: they
 * are sent to the AI as pictures and never become part of the site.
 */

export const ASSET_URL_PREFIX = "/assets/";
export const FONTS_CSS_FILE = "fonts.css";
export const MAX_SITE_ASSETS_IN_PROMPT = 40;

const TYPES = [
  // Images
  { kind: "IMAGE", mimeType: "image/png", ext: "png", test: (b) => b.length > 24 && b.readUInt32BE(0) === 0x89504e47 },
  { kind: "IMAGE", mimeType: "image/jpeg", ext: "jpg", test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { kind: "IMAGE", mimeType: "image/webp", ext: "webp", test: (b) => b.length > 16 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP" },
  { kind: "IMAGE", mimeType: "image/gif", ext: "gif", test: (b) => b.length > 10 && b.toString("ascii", 0, 4) === "GIF8" },
  { kind: "IMAGE", mimeType: "image/x-icon", ext: "ico", test: (b) => b.length > 6 && b.readUInt32BE(0) === 0x00000100 },
  { kind: "IMAGE", mimeType: "image/svg+xml", ext: "svg", test: (b) => looksLikeSvg(b) },
  // Fonts
  { kind: "FONT", mimeType: "font/woff2", ext: "woff2", test: (b) => b.length > 4 && b.toString("ascii", 0, 4) === "wOF2" },
  { kind: "FONT", mimeType: "font/woff", ext: "woff", test: (b) => b.length > 4 && b.toString("ascii", 0, 4) === "wOFF" },
  { kind: "FONT", mimeType: "font/otf", ext: "otf", test: (b) => b.length > 4 && b.toString("ascii", 0, 4) === "OTTO" },
  { kind: "FONT", mimeType: "font/ttf", ext: "ttf", test: (b) => b.length > 4 && (b.readUInt32BE(0) === 0x00010000 || b.toString("ascii", 0, 4) === "true") },
  // Other files
  { kind: "FILE", mimeType: "application/pdf", ext: "pdf", test: (b) => b.length > 5 && b.toString("ascii", 0, 5) === "%PDF-" },
  { kind: "FILE", mimeType: "video/mp4", ext: "mp4", test: (b) => b.length > 12 && b.toString("ascii", 4, 8) === "ftyp" },
  { kind: "FILE", mimeType: "video/webm", ext: "webm", test: (b) => b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3 },
  { kind: "FILE", mimeType: "audio/mpeg", ext: "mp3", test: (b) => b.length > 3 && (b.toString("ascii", 0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) },
];

function looksLikeSvg(buffer) {
  const head = buffer.subarray(0, 1024).toString("utf8").replace(/^﻿/, "").trimStart();
  return /^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head);
}

/**
 * The file's type from its first bytes (the client's claim is ignored).
 * Returns { kind, mimeType, ext } or null for anything not supported.
 */
export function sniffSiteFile(buffer) {
  const type = TYPES.find((candidate) => candidate.test(buffer));
  return type ? { kind: type.kind, mimeType: type.mimeType, ext: type.ext } : null;
}

export const SUPPORTED_SITE_FILES = "images (PNG, JPEG, WebP, GIF, SVG, ICO), fonts (WOFF2, WOFF, TTF, OTF) and PDF, MP4, WebM or MP3 files";

/**
 * SVGs can carry scripts. They are refused when they do; the file is also
 * served with a sandboxing Content-Security-Policy (projectRoutes.js).
 */
export function svgProblem(buffer) {
  const text = buffer.toString("utf8");
  if (/<script[\s>]/i.test(text)) return "SVG files with scripts aren't allowed";
  if (/\son[a-z]+\s*=/i.test(text)) return "SVG files with event handlers (onload=…) aren't allowed";
  if (/(?:href|src)\s*=\s*["']\s*javascript:/i.test(text)) return "SVG files with javascript: links aren't allowed";
  if (/<foreignObject[\s>]/i.test(text)) return "SVG files with embedded HTML (foreignObject) aren't allowed";
  return null;
}

/** { width, height } of an image, or {} when it can't be read. */
export function imageSize(buffer, mimeType) {
  try {
    switch (mimeType) {
      case "image/png":
        return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
      case "image/gif":
        return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
      case "image/webp":
        return webpSize(buffer);
      case "image/jpeg":
        return jpegSize(buffer);
      case "image/svg+xml":
        return svgSize(buffer.subarray(0, 4096).toString("utf8"));
      default:
        return {};
    }
  } catch {
    return {};
  }
}

function webpSize(b) {
  const chunk = b.toString("ascii", 12, 16);
  if (chunk === "VP8X") return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  if (chunk === "VP8L") {
    const bits = b.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  if (chunk === "VP8 ") return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  return {};
}

function jpegSize(b) {
  let offset = 2;
  while (offset + 9 < b.length) {
    if (b[offset] !== 0xff) return {};
    const marker = b[offset + 1];
    const length = b.readUInt16BE(offset + 2);
    // Start-of-frame markers (not DHT 0xc4, JPG 0xc8 or DAC 0xcc).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: b.readUInt16BE(offset + 7), height: b.readUInt16BE(offset + 5) };
    }
    offset += 2 + length;
  }
  return {};
}

function svgSize(text) {
  const tag = /<svg\b[^>]*>/i.exec(text)?.[0] ?? "";
  const number = (name) => {
    const value = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)(px)?\\s*["']`, "i").exec(tag);
    return value ? Math.round(Number(value[1])) : null;
  };
  const width = number("width");
  const height = number("height");
  if (width && height) return { width, height };
  const box = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag);
  return box ? { width: Math.round(Number(box[1])), height: Math.round(Number(box[2])) } : {};
}

const WEIGHTS = [
  [/hairline|thin/, 100],
  [/(extra|ultra)[- ]?light/, 200],
  [/light/, 300],
  [/medium/, 500],
  [/(semi|demi)[- ]?bold/, 600],
  [/(extra|ultra)[- ]?bold/, 800],
  [/black|heavy/, 900],
  [/bold/, 700],
];
const WEIGHT_WORDS = /[-_ ]?\b(hairline|thin|(?:extra|ultra)[- ]?light|light|regular|normal|book|medium|(?:semi|demi)[- ]?bold|(?:extra|ultra)[- ]?bold|bold|black|heavy|italic|oblique|variable|vf|webfont)\b/gi;

/**
 * Guesses a font's family, weight and style from its file name:
 * "Inter-SemiBoldItalic.woff2" -> { family: "Inter", weight: 600, style: "italic" }.
 */
export function fontDetails(originalName) {
  const base = String(originalName ?? "font").replace(/\.[a-z0-9]+$/i, "");
  const spaced = base.replace(/_+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
  const lower = spaced.toLowerCase();
  const weight = WEIGHTS.find(([pattern]) => pattern.test(lower))?.[1] ?? 400;
  const style = /italic|oblique/.test(lower) ? "italic" : "normal";
  const family = spaced
    .replace(WEIGHT_WORDS, " ")
    .replace(/[-_]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60) || "Custom font";
  return { family, weight, style };
}

/**
 * A safe, readable name for /assets/: "My Logo (final).PNG" -> "my-logo-final.png",
 * made unique among `taken` with -2, -3…
 */
export function siteFileName(originalName, ext, taken = new Set()) {
  const base = String(originalName ?? "")
    .replace(/\.[a-z0-9]+$/i, "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/, "") || "file";
  let name = `${base}.${ext}`;
  for (let n = 2; taken.has(name); n += 1) name = `${base}-${n}.${ext}`;
  return name;
}

export function assetUrl(fileName) {
  return `${ASSET_URL_PREFIX}${fileName}`;
}

const FONT_FORMAT = { "font/woff2": "woff2", "font/woff": "woff", "font/ttf": "truetype", "font/otf": "opentype" };

function cssString(value) {
  return `"${String(value).replace(/["\\\n\r<>]/g, "")}"`;
}

/** @font-face rules for the project's fonts, or "" when there are none. */
export function fontFaceCss(assets) {
  return assets
    .filter((asset) => asset.kind === "FONT" && asset.fileName)
    .map((asset) => {
      const weight = Number.isInteger(asset.details?.weight) ? asset.details.weight : 400;
      const style = asset.details?.style === "italic" ? "italic" : "normal";
      const format = FONT_FORMAT[asset.mimeType] ? ` format("${FONT_FORMAT[asset.mimeType]}")` : "";
      return `@font-face { font-family: ${cssString(asset.label || "Custom font")}; src: url("${assetUrl(asset.fileName)}")${format}; font-weight: ${weight}; font-style: ${style}; font-display: swap; }`;
    })
    .join("\n");
}

/**
 * Adds the @font-face rules to a page: a <link> to /assets/fonts.css for
 * exports, or the rules themselves for previews.
 */
export function addFontsToPage(html, assets, { inline }) {
  const css = fontFaceCss(assets);
  if (!css) return html;
  const tag = inline
    ? `<style data-v2c-fonts>${css}</style>`
    : `<link rel="stylesheet" href="${assetUrl(FONTS_CSS_FILE)}" />`;
  return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${tag}\n</head>`) : `${tag}\n${html}`;
}

function describe(asset) {
  const url = assetUrl(asset.fileName);
  const what = asset.kind === "FONT" ? "" : asset.label ? ` – ${asset.label}` : "";
  if (asset.kind === "IMAGE") {
    const size = asset.details?.width && asset.details?.height ? ` (${asset.details.width}×${asset.details.height})` : "";
    return `- ${url}${size}${what}`;
  }
  if (asset.kind === "FONT") {
    return `- font-family: "${asset.label}" (weight ${asset.details?.weight ?? 400}${asset.details?.style === "italic" ? ", italic" : ""}) from ${url}`;
  }
  return `- ${url} (${asset.mimeType})${what}`;
}

/**
 * The note the AI gets about the user's files, or null when there are none.
 * Fonts are already loaded with @font-face; the AI only names the family.
 */
export function assetsPromptText(assets) {
  const usable = assets.filter((asset) => asset.fileName && ["IMAGE", "FONT", "FILE"].includes(asset.kind)).slice(0, MAX_SITE_ASSETS_IN_PROMPT);
  if (usable.length === 0) return null;
  const images = usable.filter((asset) => asset.kind === "IMAGE");
  const fonts = usable.filter((asset) => asset.kind === "FONT");
  const others = usable.filter((asset) => asset.kind === "FILE");
  const sections = [
    "The user uploaded these files for the site. Use them where they fit (a logo in the header, photos in the matching sections, the user's fonts for text) instead of placeholders, and refer to them by these exact addresses as plain strings, e.g. src=\"/assets/logo.png\"; never import them.",
  ];
  if (images.length) sections.push(`Images:\n${images.map(describe).join("\n")}`);
  if (fonts.length) {
    sections.push(`Fonts (already loaded with @font-face; just use the family, e.g. style={{ fontFamily: '"${fonts[0].label}", sans-serif' }} or a CSS rule):\n${[...new Set(fonts.map(describe))].join("\n")}`);
  }
  if (others.length) sections.push(`Other files (link to them, e.g. a "Download the menu (PDF)" link, or a <video> for videos):\n${others.map(describe).join("\n")}`);
  return sections.join("\n\n");
}

// Not "./assets/x" or "src/assets/x": those are the project's own files.
const ASSET_REFERENCE = /(?<![\w.])\/assets\/([a-z0-9][a-z0-9._-]*\.[a-z0-9]+)/gi;

/**
 * Code that refers to /assets/<name> files that don't exist: they would be
 * broken images or links. Reported like build problems so the AI fixes them.
 */
export function assetReferenceProblems(files, assets) {
  const known = new Set(assets.filter((asset) => asset.fileName).map((asset) => asset.fileName.toLowerCase()));
  const problems = [];
  for (const [filePath, content] of Object.entries(files)) {
    if (typeof content !== "string" || filePath === "package.json" || filePath.startsWith("public/")) continue;
    const missing = new Set();
    for (const match of content.matchAll(ASSET_REFERENCE)) {
      if (!known.has(match[1].toLowerCase())) missing.add(match[0]);
    }
    for (const url of missing) {
      problems.push({
        file: filePath,
        line: null,
        column: null,
        message: known.size
          ? `${url} doesn't exist. Use one of the uploaded files (${[...known].slice(0, 8).map(assetUrl).join(", ")}) or a placeholder image instead.`
          : `${url} doesn't exist: no files were uploaded. Use a placeholder image (https://placehold.co/…) instead.`,
      });
    }
  }
  return problems;
}
