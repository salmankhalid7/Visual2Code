/**
 * Colour maths for brand kits: the main colours of a logo, and a full site
 * palette built from them (pure functions, no I/O).
 */

export const hexOf = ([r, g, b]) => `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("")}`;

export function rgbOf(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function hslOf([r, g, b]) {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  return [h * 60, s, l];
}

export function rgbFromHsl([h, s, l]) {
  const hue = ((h % 360) + 360) % 360 / 360;
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [channel(hue + 1 / 3) * 255, channel(hue) * 255, channel(hue - 1 / 3) * 255];
}

const hexFromHsl = (hsl) => hexOf(rgbFromHsl(hsl));

function luminance([r, g, b]) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio of two hex colours (1-21). */
export function contrast(a, b) {
  const [x, y] = [luminance(rgbOf(a)), luminance(rgbOf(b))].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * The main colours of a picture from its RGBA pixels (a small sample, e.g.
 * 96×96): [{ hex, share }] by share, at most `count`. Transparent pixels
 * are skipped; similar shades are merged (k-means).
 */
export function dominantColors(pixels, { count = 6 } = {}) {
  const points = [];
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    points.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
  }
  if (!points.length) return [];
  // Seeds: the most common shades (coarse buckets), kept apart from each other.
  const buckets = new Map();
  for (const p of points) {
    const key = (p[0] >> 4) * 256 + (p[1] >> 4) * 16 + (p[2] >> 4);
    const entry = buckets.get(key) ?? { sum: [0, 0, 0], n: 0 };
    entry.sum[0] += p[0]; entry.sum[1] += p[1]; entry.sum[2] += p[2]; entry.n += 1;
    buckets.set(key, entry);
  }
  const seeds = [];
  for (const { sum, n } of [...buckets.values()].sort((a, b) => b.n - a.n)) {
    const c = [sum[0] / n, sum[1] / n, sum[2] / n];
    if (seeds.every((s) => distance(s, c) > 40)) seeds.push(c);
    if (seeds.length === count) break;
  }
  let centers = seeds;
  let assigned = [];
  for (let round = 0; round < 8; round += 1) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    assigned = points.map((p) => {
      let best = 0;
      for (let k = 1; k < centers.length; k += 1) if (distance(p, centers[k]) < distance(p, centers[best])) best = k;
      const s = sums[best];
      s[0] += p[0]; s[1] += p[1]; s[2] += p[2]; s[3] += 1;
      return best;
    });
    centers = sums.map((s, k) => (s[3] ? [s[0] / s[3], s[1] / s[3], s[2] / s[3]] : centers[k]));
  }
  const counts = centers.map((_, k) => assigned.filter((a) => a === k).length);
  return centers
    .map((c, k) => ({ hex: hexOf(c), share: counts[k] / points.length }))
    .filter((c) => c.share >= 0.01)
    .sort((a, b) => b.share - a.share);
}

const isNeutral = (hex) => {
  const [, s, l] = hslOf(rgbOf(hex));
  return s < 0.15 || l > 0.94 || l < 0.06;
};

/** A colour readable as button background with white text: darkened until it is. */
function readableOnWhite(hex) {
  let [h, s, l] = hslOf(rgbOf(hex));
  let out = hex;
  while (contrast(out, "#ffffff") < 4.5 && l > 0.05) {
    l -= 0.03;
    out = hexFromHsl([h, s, l]);
  }
  return out;
}

export const FONT_PAIRS = [
  { id: "modern", label: "Modern", heading: "Poppins", body: "Inter" },
  { id: "elegant", label: "Elegant", heading: "Playfair Display", body: "Lato" },
  { id: "friendly", label: "Friendly", heading: "Nunito", body: "Nunito Sans" },
  { id: "bold", label: "Bold", heading: "Montserrat", body: "Open Sans" },
  { id: "classic", label: "Classic", heading: "Merriweather", body: "Source Sans 3" },
  { id: "tech", label: "Tech", heading: "Space Grotesk", body: "IBM Plex Sans" },
  { id: "minimal", label: "Minimal", heading: "DM Sans", body: "DM Sans" },
];

/** A font pair that suits the logo's colours (the owner can change it). */
export function suggestFonts(colors) {
  const brand = colors.filter((c) => !isNeutral(c.hex));
  if (!brand.length) return FONT_PAIRS.find((f) => f.id === "minimal");
  const [h, s] = hslOf(rgbOf(brand[0].hex));
  if (s > 0.65 && (h < 60 || h > 300)) return FONT_PAIRS.find((f) => f.id === "friendly");
  if (s > 0.7) return FONT_PAIRS.find((f) => f.id === "bold");
  if (s < 0.35) return FONT_PAIRS.find((f) => f.id === "elegant");
  return FONT_PAIRS.find((f) => f.id === "modern");
}

/**
 * A full site palette from a logo's colours: primary (the brand colour, as
 * in the logo), button (primary, or a darker shade of it when white text
 * wouldn't be readable on it) with its text colour onButton, secondary
 * (headings, footer), accent (highlights), text, background, and a soft
 * surface for sections.
 */
export function paletteFrom(colors) {
  const brand = colors.filter((c) => !isNeutral(c.hex)).map((c) => c.hex);
  const darkNeutral = colors.map((c) => c.hex).find((hex) => hslOf(rgbOf(hex))[2] < 0.3);
  const primary = brand[0] ?? darkNeutral ?? "#111827";
  const [h, s] = hslOf(rgbOf(primary));
  const differs = (a, b) => {
    const [ha, , la] = hslOf(rgbOf(a));
    const [hb, , lb] = hslOf(rgbOf(b));
    const dh = Math.min(Math.abs(ha - hb), 360 - Math.abs(ha - hb));
    return dh > 25 || Math.abs(la - lb) > 0.25;
  };
  const secondary = brand.find((hex) => hex !== primary && differs(hex, primary))
    ?? (s < 0.15 ? "#374151" : hexFromHsl([h, Math.min(0.6, s), 0.22]));
  const accent = brand.find((hex) => hex !== primary && hex !== secondary && differs(hex, primary) && differs(hex, secondary))
    // Warm amber goes with most brands; with an amber or orange brand, a deep blue.
    ?? (s >= 0.15 && h >= 25 && h <= 70 ? "#1e40af" : "#f59e0b");
  // Light brand colours (yellow, mint) keep dark text; others get white text,
  // on a darker shade of the colour if needed to be readable.
  const light = hslOf(rgbOf(primary))[2] > 0.6 && contrast(primary, "#111111") >= 4.5;
  const button = light || contrast(primary, "#ffffff") >= 4.5 ? primary : readableOnWhite(primary);
  const onButton = light ? "#111111" : "#ffffff";
  const tint = s < 0.15 ? 0 : 0.3;
  return {
    primary,
    secondary,
    accent,
    text: hexFromHsl([h, s < 0.15 ? 0 : 0.2, 0.12]),
    background: "#ffffff",
    surface: hexFromHsl([h, tint, 0.96]),
    button,
    onButton,
  };
}
