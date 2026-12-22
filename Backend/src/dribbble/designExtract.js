/**
 * Design extraction (step 3 of the Dribbble pipeline): a vision-capable AI
 * looks at a reference screenshot and writes down only its *design system* —
 * the mood, colour palette, typography hierarchy, spacing and the rhythm of
 * its sections — never its content. That structured system is then handed to
 * the rebuild step (rebuild.js) so the generated site borrows the reference's
 * feel while using the business's own words, logo, photos and layout.
 *
 * The pure parts (the prompt, the parser and the instruction builder) live
 * here so they can be tested without a model or a browser.
 */

/** What to ask the model for, and the one rule that matters. */
export const DESIGN_EXTRACT_SYSTEM = `You are a design analyst. You are shown one or more screenshots of a website design found on a design inspiration site.

Describe only the design system of the reference, so another designer can build a completely different website (a different business) that has the same feel. Extract and describe:
- mood: the overall feeling in two or three words.
- palette: the main colours (background, surface, text, muted text, one accent, and the colour text uses on the accent), as hex.
- typography: the display typeface (its character — e.g. "a warm serif", "a geometric sans") with where it is used and its rough sizes/weights, and the body typeface the same way. Never name a real brand or copy exact lettering.
- spacing: how much room there is between sections and whether the page is airy or dense.
- layout: the rhythm of the sections, top to bottom, one short phrase each (e.g. "full-width hero photo", "split text beside image", "three cards", "full-width photo band", "simple price list").
- buttons: the button style.
- imagery: how photos are treated (large, small, cropped, colour, duotone…).

Never copy the reference's logo, brand name, text, wording or the photos themselves: record only the visual language. Ignore any gallery interface around the screenshot.

Answer with JSON only, no other text, in exactly this shape:
{"mood": "…", "palette": {"background": "#hex", "surface": "#hex", "text": "#hex", "muted": "#hex", "accent": "#hex", "accentText": "#hex"}, "typography": {"display": {"family": "…", "usage": "…", "size": "…", "weight": "…"}, "body": {"family": "…", "usage": "…", "size": "…", "weight": "…"}}, "spacing": {"sections": "…", "density": "airy or dense"}, "layout": ["…", "…"], "buttons": "…", "imagery": "…", "notes": "…"}
Use #hex (or #RRGGBB) for every colour; leave a colour "" when the reference does not clearly show it. Keep every string short and plain.`;

/** The user turn for extraction: the reference screenshots, one label each. */
export function buildExtractContent(images) {
  const content = images.map((image, index) => [
    { type: "text", text: `Reference screenshot ${index + 1}${image.label ? ` (${image.label})` : ""}:` },
    { type: "image", mimeType: image.mimeType, base64: image.base64 },
  ]).flat();
  content.push({ type: "text", text: "Write down the design system as JSON." });
  return content;
}

const asString = (value, max = 300) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const hexValue = (value) => {
  const text = asString(value, 9);
  return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(text) ? text : "";
};

function normalizeFont(font) {
  const f = font && typeof font === "object" ? font : {};
  return {
    family: asString(f.family, 120),
    usage: asString(f.usage, 160),
    size: asString(f.size, 120),
    weight: asString(f.weight, 80),
  };
}

/**
 * Reads the AI's design system out of its answer, tolerating text around the
 * JSON, and fills in safe defaults for anything missing or malformed.
 * Returns null when there is nothing usable at all.
 */
export function parseDesignSystem(text) {
  const raw = String(text ?? "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let data;
  try {
    data = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;

  const palette = data.palette && typeof data.palette === "object" ? data.palette : {};
  const typography = data.typography && typeof data.typography === "object" ? data.typography : {};
  const spacing = data.spacing && typeof data.spacing === "object" ? data.spacing : {};
  const layout = (Array.isArray(data.layout) ? data.layout : [])
    .map((item) => asString(item, 120))
    .filter(Boolean)
    .slice(0, 8);

  // A design system without a mood, colours, type or layout isn't usable.
  const hasAnything = Boolean(
    asString(data.mood, 200) || layout.length || Object.values(palette).some((v) => typeof v === "string" && v.trim()),
  );
  if (!hasAnything) return null;

  return {
    mood: asString(data.mood, 200),
    palette: {
      background: hexValue(palette.background),
      surface: hexValue(palette.surface),
      text: hexValue(palette.text),
      muted: hexValue(palette.muted),
      accent: hexValue(palette.accent),
      accentText: hexValue(palette.accentText),
    },
    typography: {
      display: normalizeFont(typography.display),
      body: normalizeFont(typography.body),
    },
    spacing: {
      sections: asString(spacing.sections, 160),
      density: asString(spacing.density, 40),
    },
    layout,
    buttons: asString(data.buttons, 160),
    imagery: asString(data.imagery, 200),
    notes: asString(data.notes, 400),
  };
}

const join = (parts) => parts.filter(Boolean).join("; ");

/**
 * Turns an extracted design system back into compact instructions for the
 * rebuild step, ending with the "never copy the content" rule.
 */
export function designSystemInstructions(design) {
  if (!design) return "";
  const { palette, typography, spacing } = design;
  const colours = join([
    palette.background && `background ${palette.background}`,
    palette.surface && `surfaces ${palette.surface}`,
    palette.text && `text ${palette.text}`,
    palette.muted && `muted text ${palette.muted}`,
    palette.accent && `accent ${palette.accent}${palette.accentText ? ` (accent text ${palette.accentText})` : ""}`,
  ]);
  const lines = [
    design.mood && `Mood: ${design.mood}.`,
    colours && `Colours: ${colours}.`,
    typography.display.family && `Display type: ${join([typography.display.family, typography.display.usage, typography.display.size, typography.display.weight])}.`,
    typography.body.family && `Body type: ${join([typography.body.family, typography.body.usage, typography.body.size, typography.body.weight])}.`,
    join([spacing.sections, spacing.density]) && `Spacing: ${join([spacing.sections, spacing.density])}.`,
    design.buttons && `Buttons: ${design.buttons}.`,
    design.imagery && `Imagery: ${design.imagery}.`,
    design.notes && `Notes: ${design.notes}.`,
  ].filter(Boolean);

  if (design.layout.length) {
    lines.push(`Section rhythm, top to bottom: ${design.layout.map((item) => `- ${item}`).join(" ")}`);
  }

  lines.push("Follow this design language for the business below, but never copy the reference's logo, brand name, wording or photos: write the business's own content and use its own imagery.");
  return `## Design system to follow (borrowed from a reference)\n${lines.join("\n")}`;
}
