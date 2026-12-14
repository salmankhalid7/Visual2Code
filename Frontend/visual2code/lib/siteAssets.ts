import { downloadAsset, isSiteAsset, type Asset } from "./api";

/**
 * Site files (logo, photos, fonts, PDFs) in the workspace preview. The
 * generated code refers to them as /assets/<fileName>; the preview runs in a
 * sandboxed iframe that can't send the session token, so each file is
 * fetched once with it and put in the page as a data: URL instead. Fonts
 * also get their @font-face rules (as in exports, where every page links to
 * /assets/fonts.css). Keep in step with Backend/src/assets/siteAssets.js.
 */

export type LoadedAsset = Asset & { dataUrl: string | null };

// Files bigger than this aren't inlined (a long video would make every
// preview rebuild slow); they show as missing in the preview only.
export const MAX_INLINE_BYTES = 8 * 1024 * 1024;

const cache = new Map<string, Promise<string | null>>();

function toDataUrl(blob: Blob, mimeType: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^;,]*/, `data:${mimeType}`));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** The site files with their contents, for the preview. */
export async function loadSiteAssets(
  projectId: string,
  assets: Asset[],
  /** How to fetch a file (a share link's page has no session: it uses the link's own address). */
  download: (assetId: string) => Promise<Blob> = (assetId) => downloadAsset(projectId, assetId),
): Promise<LoadedAsset[]> {
  const site = assets.filter((asset) => isSiteAsset(asset) && asset.fileName);
  return Promise.all(site.map(async (asset) => {
    if (asset.sizeBytes > MAX_INLINE_BYTES) return { ...asset, dataUrl: null };
    let pending = cache.get(asset.id);
    if (!pending) {
      pending = download(asset.id)
        .then((blob) => toDataUrl(blob, asset.mimeType))
        .catch(() => {
          cache.delete(asset.id);
          return null;
        });
      cache.set(asset.id, pending);
    }
    return { ...asset, dataUrl: await pending };
  }));
}

const FONT_FORMAT: Record<string, string> = { "font/woff2": "woff2", "font/woff": "woff", "font/ttf": "truetype", "font/otf": "opentype" };
const cssString = (value: string) => `"${value.replace(/["\\\n\r<>]/g, "")}"`;

function fontFaces(assets: LoadedAsset[]): string {
  return assets
    .filter((asset) => asset.kind === "FONT" && asset.dataUrl)
    .map((asset) => {
      const format = FONT_FORMAT[asset.mimeType] ? ` format("${FONT_FORMAT[asset.mimeType]}")` : "";
      return `@font-face { font-family: ${cssString(asset.label || "Custom font")}; src: url("${asset.dataUrl}")${format}; font-weight: ${asset.details.weight ?? 400}; font-style: ${asset.details.style === "italic" ? "italic" : "normal"}; font-display: swap; }`;
    })
    .join("\n");
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The preview page with /assets/<name> pointing at the files' contents and
 * the fonts loaded. Not "./assets/x" or "src/assets/x": those are the
 * project's own files.
 */
export function withSiteAssets(html: string, assets: LoadedAsset[]): string {
  let page = html;
  for (const asset of assets) {
    if (!asset.dataUrl || !asset.fileName) continue;
    const reference = new RegExp(`(?<![\\w.])/assets/${escapeRegExp(asset.fileName)}(?![\\w.-])`, "gi");
    // A function, so "$" in the data URL is never read as a pattern.
    page = page.replace(reference, () => asset.dataUrl as string);
  }
  const css = fontFaces(assets);
  if (css) {
    const style = `<style data-v2c-fonts>${css}</style>`;
    page = /<\/head>/i.test(page) ? page.replace(/<\/head>/i, () => `${style}\n</head>`) : `${style}\n${page}`;
  }
  return page;
}

/** Whether the code uses a file (so deleting it would break something). */
export function isAssetUsed(asset: Asset, files: Record<string, string> | null): boolean {
  if (!files || !asset.fileName) return false;
  if (asset.kind === "FONT") {
    const family = (asset.label ?? "").toLowerCase();
    return Boolean(family) && Object.values(files).some((content) => content.toLowerCase().includes(family));
  }
  const reference = new RegExp(`(?<![\\w.])/assets/${escapeRegExp(asset.fileName)}(?![\\w.-])`, "i");
  return Object.values(files).some((content) => reference.test(content));
}
