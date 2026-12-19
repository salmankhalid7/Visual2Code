/**
 * The Theme panel's engine: the whole site's look (colour, fonts, corners,
 * spacing, text size, shadows) in one place, with no AI.
 *
 * Every stack builds with Tailwind v4, whose utilities read CSS variables
 * (--color-indigo-600, --radius-lg, --spacing, --text-xl, --shadow-md, --font-sans).
 * So one block at the end of the site's stylesheet restyles every page at
 * once. It sits between markers and carries its settings as JSON, so the
 * panel can read it back, change it or take it away. Fonts load with one
 * @import line at the very top (CSS needs @import before anything else).
 *
 * Colours written as hex in the code (bg-[#4f46e5]) have no variable: the
 * panel replaces that hex in the files instead, and remembers the original.
 */

export type Corners = "square" | "soft" | "rounded" | "extra";
export type Spacing = "compact" | "normal" | "airy";
export type TextSize = "smaller" | "normal" | "larger";
export type Shadows = "none" | "soft" | "strong";

/** null = keep what the site has. */
export type Theme = {
  accent: string | null;
  heading: string | null;
  body: string | null;
  corners: Corners | null;
  spacing: Spacing | null;
  text: TextSize | null;
  shadows: Shadows | null;
};

/** The site's main colour: a Tailwind colour name ("indigo") or a hex written in the code. */
export type AccentSource = { kind: "family"; name: string; sample: string } | { kind: "hex"; value: string } | null;

/** What the block remembers besides the choices: the hex the site had before. */
type Saved = Theme & { from?: string | null };

export const EMPTY_THEME: Theme = { accent: null, heading: null, body: null, corners: null, spacing: null, text: null, shadows: null };

export const PRESETS: { id: string; label: string; hint: string; theme: Omit<Theme, "accent"> }[] = [
  { id: "modern", label: "Clean & modern", hint: "Inter, rounded corners, soft shadows", theme: { heading: "Inter", body: "Inter", corners: "rounded", spacing: "normal", text: "normal", shadows: "soft" } },
  { id: "elegant", label: "Elegant", hint: "Serif headings, slight corners, lots of air", theme: { heading: "Playfair Display", body: "Lato", corners: "soft", spacing: "airy", text: "normal", shadows: "none" } },
  { id: "friendly", label: "Friendly", hint: "Round, soft and warm", theme: { heading: "Poppins", body: "Nunito", corners: "extra", spacing: "airy", text: "normal", shadows: "soft" } },
  { id: "bold", label: "Bold", hint: "Strong type, square edges, big text", theme: { heading: "Space Grotesk", body: "Inter", corners: "square", spacing: "normal", text: "larger", shadows: "strong" } },
  { id: "minimal", label: "Minimal", hint: "Quiet type, square, no shadows", theme: { heading: "DM Sans", body: "DM Sans", corners: "square", spacing: "airy", text: "normal", shadows: "none" } },
];

/** Google Fonts offered on their own (the brand kit's pairs are offered too). */
export const FONTS = [
  "Inter", "DM Sans", "Manrope", "Poppins", "Nunito", "Lato", "Montserrat", "Space Grotesk", "Work Sans", "Outfit",
  "Playfair Display", "Fraunces", "Lora", "Merriweather", "DM Serif Display", "Libre Baskerville", "Archivo Black", "Bricolage Grotesque",
];
const SERIF = new Set(["Playfair Display", "Fraunces", "Lora", "Merriweather", "DM Serif Display", "Libre Baskerville"]);

export const SWATCH_COLORS = ["#2563eb", "#4f46e5", "#7c3aed", "#db2777", "#e11d48", "#ea580c", "#d97706", "#16a34a", "#0d9488", "#0891b2", "#111827", "#57534e"];

const START = "/* site-theme:start ";
const END = "/* site-theme:end */";
const FONT_MARK = "/* site-theme:fonts */";

/** The file the theme lives in, or null for a site without one. */
export function stylesheetOf(files: Record<string, string>): string | null {
  if (typeof files["src/style.css"] === "string") return "src/style.css";
  if (typeof files["src/index.css"] === "string") return "src/index.css";
  return null;
}

/** The theme saved in a stylesheet (all null if there's none). */
export function readTheme(css: string): Saved {
  const start = css.indexOf(START);
  if (start < 0) return { ...EMPTY_THEME };
  const comment = css.slice(start + START.length, css.indexOf("*/", start));
  const json = comment.slice(0, comment.lastIndexOf("}") + 1);
  try {
    const saved = JSON.parse(json) as Partial<Saved>;
    return { ...EMPTY_THEME, ...saved };
  } catch {
    return { ...EMPTY_THEME };
  }
}

/** The stylesheet without the theme's block and font line. */
export function stripTheme(css: string): string {
  let out = css;
  const start = out.indexOf(START);
  const end = out.indexOf(END);
  if (start >= 0 && end > start) out = `${out.slice(0, start).replace(/\n+$/, "\n")}${out.slice(end + END.length).replace(/^\n+/, "")}`;
  out = out.split("\n").filter((line) => !line.includes(FONT_MARK)).join("\n");
  return out.replace(/\n{3,}/g, "\n\n");
}

const FAMILIES = ["red", "orange", "amber", "yellow", "lime", "green", "emerald", "teal", "cyan", "sky", "blue", "indigo", "violet", "purple", "fuchsia", "pink", "rose"];
const COLOR_CLASS = new RegExp(`\\b(?:[a-z]+:)*(?:bg|text|border|from|via|to|ring|fill|stroke|outline|decoration|accent|divide|shadow)-(${FAMILIES.join("|")})-(\\d{2,3})\\b`, "g");
const HEX_CLASS = /-\[(#[0-9a-fA-F]{6})\]/g;

/** True for a colour with a clear hue (not a grey, near-white or near-black). */
function isColourful(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max - min > 0.18 && max > 0.2 && min < 0.92;
}

/** Finds the site's main colour from the classes in its code. */
export function detectAccent(files: Record<string, string>): AccentSource {
  const families = new Map<string, number>();
  const hexes = new Map<string, number>();
  for (const [path, content] of Object.entries(files)) {
    if (!/\.(html?|jsx?|tsx?|vue|svelte|astro)$/i.test(path)) continue;
    for (const match of content.matchAll(COLOR_CLASS)) families.set(match[1], (families.get(match[1]) ?? 0) + 1);
    for (const match of content.matchAll(HEX_CLASS)) {
      const hex = match[1].toLowerCase();
      if (isColourful(hex)) hexes.set(hex, (hexes.get(hex) ?? 0) + 1);
    }
  }
  const top = <K,>(map: Map<K, number>) => [...map.entries()].sort((a, b) => b[1] - a[1])[0] ?? null;
  const family = top(families);
  const hex = top(hexes);
  if (hex && (!family || hex[1] > family[1])) return { kind: "hex", value: hex[0] };
  if (family) return { kind: "family", name: family[0], sample: TAILWIND_600[family[0]] ?? "#4f46e5" };
  return null;
}

/** Tailwind's 600 shade of each colour, to show the site's current colour. */
const TAILWIND_600: Record<string, string> = {
  red: "#dc2626", orange: "#ea580c", amber: "#d97706", yellow: "#ca8a04", lime: "#65a30d", green: "#16a34a", emerald: "#059669", teal: "#0d9488",
  cyan: "#0891b2", sky: "#0284c7", blue: "#2563eb", indigo: "#4f46e5", violet: "#7c3aed", purple: "#9333ea", fuchsia: "#c026d3", pink: "#db2777", rose: "#e11d48",
};

// --- Colour maths: hex → OKLCH, then a 50-950 scale in the same hue. ---
function hexToOklch(hex: string): [number, number, number] {
  const lin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.sqrt(A * A + B * B);
  const H = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return [L, C, H];
}

const STEPS: [number, number, number][] = [
  // shade, lightness, share of the colour's chroma
  [50, 0.975, 0.12], [100, 0.94, 0.22], [200, 0.885, 0.42], [300, 0.81, 0.65], [400, 0.71, 0.85],
  [500, 0.62, 1], [600, 0.545, 1], [700, 0.47, 0.9], [800, 0.4, 0.75], [900, 0.35, 0.6], [950, 0.26, 0.45],
];

/** A full 50-950 scale whose 600 is the chosen colour. */
export function scaleFor(hex: string): Record<number, string> {
  const [L, C, H] = hexToOklch(hex);
  const chroma = Math.max(C, 0.02);
  const shift = L - 0.545;
  const out: Record<number, string> = {};
  for (const [shade, light, share] of STEPS) {
    const l = shade === 600 ? L : Math.min(0.985, Math.max(0.12, light + (shade >= 600 ? shift : shift * 0.3)));
    out[shade] = `oklch(${l.toFixed(3)} ${(chroma * share).toFixed(3)} ${H.toFixed(1)})`;
  }
  return out;
}

const RADII: Record<Corners, number> = { square: 0, soft: 0.5, rounded: 1.25, extra: 2.25 };
const DEFAULT_RADII: [string, number][] = [["xs", 0.125], ["sm", 0.25], ["md", 0.375], ["lg", 0.5], ["xl", 0.75], ["2xl", 1], ["3xl", 1.5], ["4xl", 2]];
const SPACING: Record<Spacing, number> = { compact: 0.225, normal: 0.25, airy: 0.29 };
const TEXT: Record<TextSize, number> = { smaller: 0.93, normal: 1, larger: 1.08 };
const DEFAULT_TEXT: [string, number][] = [["xs", 0.75], ["sm", 0.875], ["base", 1], ["lg", 1.125], ["xl", 1.25], ["2xl", 1.5], ["3xl", 1.875], ["4xl", 2.25], ["5xl", 3], ["6xl", 3.75], ["7xl", 4.5], ["8xl", 6], ["9xl", 8]];
const SHADOWS: Record<Exclude<Shadows, "soft">, Record<string, string>> = {
  none: { "2xs": "0 0 #0000", xs: "0 0 #0000", sm: "0 0 #0000", md: "0 0 #0000", lg: "0 0 #0000", xl: "0 0 #0000", "2xl": "0 0 #0000" },
  strong: {
    xs: "0 1px 3px 0 rgb(0 0 0 / 0.12)", sm: "0 2px 6px 0 rgb(0 0 0 / 0.16)", md: "0 6px 14px -2px rgb(0 0 0 / 0.2)",
    lg: "0 14px 28px -6px rgb(0 0 0 / 0.24)", xl: "0 24px 44px -10px rgb(0 0 0 / 0.28)", "2xl": "0 32px 64px -12px rgb(0 0 0 / 0.36)",
  },
};
const fontStack = (font: string) => `"${font}", ${SERIF.has(font) ? "ui-serif, Georgia, serif" : "ui-sans-serif, system-ui, sans-serif"}`;
const fontUrl = (fonts: string[]) =>
  `https://fonts.googleapis.com/css2?${[...new Set(fonts)].map((f) => `family=${f.replace(/ /g, "+")}:wght@400;500;600;700`).join("&")}&display=swap`;

/** The CSS block for a theme (empty when every choice is "keep"). */
export function themeBlock(theme: Theme, source: AccentSource, from: string | null = null): string {
  const vars: string[] = [];
  if (theme.accent && source?.kind === "family") {
    for (const [shade, value] of Object.entries(scaleFor(theme.accent))) vars.push(`--color-${source.name}-${shade}: ${value};`);
  }
  if (theme.body) vars.push(`--font-sans: ${fontStack(theme.body)};`);
  if (theme.heading) vars.push(`--font-heading: ${fontStack(theme.heading)};`);
  if (theme.corners) for (const [size, rem] of DEFAULT_RADII) vars.push(`--radius-${size}: ${+(rem * RADII[theme.corners]).toFixed(3)}rem;`);
  if (theme.spacing) vars.push(`--spacing: ${SPACING[theme.spacing]}rem;`);
  if (theme.text && theme.text !== "normal") for (const [size, rem] of DEFAULT_TEXT) vars.push(`--text-${size}: ${+(rem * TEXT[theme.text]).toFixed(3)}rem;`);
  if (theme.shadows && theme.shadows !== "soft") for (const [size, value] of Object.entries(SHADOWS[theme.shadows])) vars.push(`--shadow-${size}: ${value};`);
  if (!vars.length && !theme.accent) return "";
  const saved: Saved = { ...theme, ...(source?.kind === "hex" ? { from } : {}) };
  return [
    `${START}${JSON.stringify(saved)} — made in the Theme panel; change it there */`,
    vars.length ? `@theme {\n${vars.map((v) => `  ${v}`).join("\n")}\n}` : "",
    theme.heading ? "@layer base {\n  h1, h2, h3, h4, h5, h6 { font-family: var(--font-heading); }\n}" : "",
    END,
  ].filter(Boolean).join("\n");
}

/**
 * The files changed by a theme: the stylesheet (block at the end, font line
 * at the top) and, for a site whose colour is a hex in the code, every file
 * using that hex. Returns only files that differ from `files`.
 */
export function applyTheme(files: Record<string, string>, theme: Theme, source: AccentSource): Record<string, string> {
  const sheet = stylesheetOf(files);
  if (!sheet) return {};
  const previous = readTheme(files[sheet]);
  const out: Record<string, string> = {};

  // Hex colours: swap the hex in the code; remember the site's own one to go back.
  let from: string | null = null;
  if (source?.kind === "hex") {
    from = previous.from ?? source.value;
    const current = (previous.accent ?? from).toLowerCase();
    const next = (theme.accent ?? from).toLowerCase();
    if (current !== next) {
      const pattern = new RegExp(current, "gi");
      for (const [path, content] of Object.entries(files)) {
        if (!/\.(html?|jsx?|tsx?|vue|svelte|astro|css)$/i.test(path)) continue;
        const swapped = content.replace(pattern, next);
        if (swapped !== content) out[path] = swapped;
      }
    }
  }

  let css = stripTheme(out[sheet] ?? files[sheet]);
  const block = themeBlock(theme, source, from);
  const fonts = [theme.heading, theme.body].filter((f): f is string => Boolean(f));
  if (fonts.length) css = `@import url("${fontUrl(fonts)}"); ${FONT_MARK}\n${css}`;
  if (block) css = `${css.replace(/\s*$/, "")}\n\n${block}\n`;
  if (css !== files[sheet]) out[sheet] = css;
  else delete out[sheet];
  return out;
}

/** The colour the site shows now: the theme's, else the one found in the code. */
export function currentAccent(theme: Theme, source: AccentSource): string | null {
  if (theme.accent) return theme.accent;
  if (!source) return null;
  return source.kind === "hex" ? source.value : source.sample;
}
