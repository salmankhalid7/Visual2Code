/**
 * Reading Figma designs (pure parts): links, the frames to import, and the
 * facts the AI needs that a picture alone doesn't give exactly (the words,
 * colours, fonts and sizes).
 */

export class FigmaError extends Error {}

/**
 * The file key and (optional) frame id from a Figma link:
 * figma.com/design/<key>/<name>?node-id=12-34 (also /file/ and /proto/).
 */
export function parseFigmaUrl(input) {
  let url;
  try {
    url = new URL(String(input ?? "").trim());
  } catch {
    throw new FigmaError("Paste the link of a Figma file or frame (it starts with https://www.figma.com/).");
  }
  if (!/(^|\.)figma\.com$/i.test(url.hostname)) throw new FigmaError("That isn't a Figma link. In Figma, use Share → Copy link.");
  const match = /^\/(?:design|file|proto)\/([A-Za-z0-9]{10,64})/.exec(url.pathname);
  if (!match) throw new FigmaError("That Figma link doesn't point to a design file. In Figma, use Share → Copy link.");
  const rawNode = url.searchParams.get("node-id");
  const nodeId = rawNode && /^[0-9]+[-:][0-9]+$/.test(rawNode) ? rawNode.replace("-", ":") : null;
  return { fileKey: match[1], nodeId };
}

const FRAME_TYPES = new Set(["FRAME", "COMPONENT", "COMPONENT_SET", "SECTION", "INSTANCE", "GROUP"]);

/**
 * The frames to import when the link names no frame: the top-level frames
 * of the first page that has any, biggest first (pages for a computer
 * before phone versions), at most `max`.
 */
export function pickFrames(document, { max = 3 } = {}) {
  for (const page of document?.children ?? []) {
    const frames = (page.children ?? []).filter((node) => FRAME_TYPES.has(node.type) && node.visible !== false && node.absoluteBoundingBox);
    if (frames.length) {
      return frames
        .sort((a, b) => b.absoluteBoundingBox.width - a.absoluteBoundingBox.width || a.absoluteBoundingBox.y - b.absoluteBoundingBox.y)
        .slice(0, max)
        .map((frame) => ({ id: frame.id, name: frame.name }));
    }
  }
  return [];
}

const hex = ({ r, g, b }) => `#${[r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;

/** "phone" / "tablet" / "desktop" from a frame's width. */
export const viewportOf = (width) => (width < 600 ? "phone" : width < 1000 ? "tablet" : "desktop");

/**
 * What a frame contains: its words in reading order, colours used (by how
 * often), fonts with sizes, and its size. Texts are capped at `maxText`.
 */
export function describeFrame(node, { maxText = 12_000 } = {}) {
  const texts = [];
  const colors = new Map();
  const fonts = new Map();
  let length = 0;
  let truncated = false;
  const addColor = (paint, weight) => {
    if (paint?.type !== "SOLID" || paint.visible === false || !paint.color) return;
    if ((paint.opacity ?? 1) * (paint.color.a ?? 1) < 0.2) return;
    const value = hex(paint.color);
    colors.set(value, (colors.get(value) ?? 0) + weight);
  };
  const walk = (current) => {
    if (!current || current.visible === false) return;
    const box = current.absoluteBoundingBox;
    const area = box ? Math.max(1, (box.width * box.height) / 10_000) : 1;
    if (current.type === "TEXT") {
      for (const fill of current.fills ?? []) addColor(fill, 3);
      const words = String(current.characters ?? "").replace(/\s+/g, " ").trim();
      const style = current.style ?? {};
      if (style.fontFamily) {
        const key = style.fontFamily;
        const entry = fonts.get(key) ?? { family: key, sizes: new Set(), weights: new Set(), uses: 0 };
        if (style.fontSize) entry.sizes.add(Math.round(style.fontSize));
        if (style.fontWeight) entry.weights.add(style.fontWeight);
        entry.uses += words.length || 1;
        fonts.set(key, entry);
      }
      if (words) {
        if (length + words.length > maxText) truncated = true;
        else {
          const size = style.fontSize ? Math.round(style.fontSize) : null;
          texts.push(size && size >= 28 ? `# ${words}` : size && size >= 20 ? `## ${words}` : words);
          length += words.length;
        }
      }
    } else {
      for (const fill of current.fills ?? []) addColor(fill, area);
    }
    for (const stroke of current.strokes ?? []) addColor(stroke, 1);
    for (const child of current.children ?? []) walk(child);
  };
  walk(node);
  const box = node?.absoluteBoundingBox ?? { width: 0, height: 0 };
  return {
    name: node?.name ?? "Frame",
    width: Math.round(box.width),
    height: Math.round(box.height),
    viewport: viewportOf(box.width),
    texts,
    truncated,
    colors: [...colors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([value]) => value),
    fonts: [...fonts.values()].sort((a, b) => b.uses - a.uses).slice(0, 4).map((font) => ({
      family: font.family,
      sizes: [...font.sizes].sort((a, b) => b - a),
      weights: [...font.weights].sort((a, b) => a - b),
    })),
  };
}

/** The text a frame's description gives the AI (stored with its picture). */
export function frameText(fileName, frame) {
  const lines = [
    `Figma design "${fileName}", frame "${frame.name}" (${frame.width}×${frame.height}px, a ${frame.viewport} layout).`,
  ];
  if (frame.colors.length) lines.push(`Colours used (most used first): ${frame.colors.join(", ")}.`);
  if (frame.fonts.length) {
    lines.push(`Fonts (Google Fonts where available): ${frame.fonts.map((f) => `"${f.family}" (sizes ${f.sizes.join("/") || "?"}px${f.weights.length ? `, weights ${f.weights.join("/")}` : ""})`).join("; ")}.`);
  }
  if (frame.texts.length) lines.push(`Text, top to bottom ("#" marks big headings):\n${frame.texts.join("\n")}${frame.truncated ? "\n(cut short)" : ""}`);
  return lines.join("\n");
}

/** The note the AI gets for imported Figma frames. */
export function figmaTextNote(frames) {
  const withText = frames.filter((frame) => frame.text);
  if (!withText.length) return null;
  return `These reference images are frames exported from the user's Figma design. Build it faithfully: the same layout, spacing, exact colours and fonts below, and the text word for word.\n\n${withText.map((frame) => frame.text).join("\n\n")}`;
}
