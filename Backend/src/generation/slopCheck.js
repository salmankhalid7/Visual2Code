/**
 * Spots the tell-tale signs of generic AI-made sites ("slop") in a
 * project's code: filler words, emoji used as icons, purple gradients,
 * gradient text, glowing blobs, made-up statistics. Cheap and local (no AI);
 * the pipeline asks the AI for one polish pass when it finds some.
 */

const CODE_FILE = /\.(html?|jsx?|tsx?|vue)$/i;

// Filler phrases, matched in the page's text (not in code identifiers).
const FILLER = [
  /\belevat(e|es|ing)\b/i,
  /\bunlock(s|ing)?\b/i,
  /\bseamless(ly)?\b/i,
  /\brevolutioni[sz](e|es|ing)\b/i,
  /\bempower(s|ing)?\b/i,
  /\bcutting[- ]edge\b/i,
  /\bnext[- ]level\b/i,
  /\bgame[- ]chang(er|ing)\b/i,
  /\bsupercharg(e|es|ing)\b/i,
  /\bunleash(es|ing)?\b/i,
  /\bwelcome to (our|my) (website|site)\b/i,
  /\bone[- ]stop (shop|solution|destination)\b/i,
  /\blook no further\b/i,
  /\blorem ipsum\b/i,
  /\bin today'?s (fast[- ]paced|digital|modern) world\b/i,
  /\btake your \w+( \w+)? to the next\b/i,
];

const EMOJI = /\p{Extended_Pictographic}/gu;
const STAT = /\b\d{1,3}(?:[,.]\d{3})*\s*(?:k|K|M)?\+\s*(?:happy|satisfied|customers|clients|users|members|students|reviews|projects)\b/g;

/** The text people see: tag contents and quoted attributes like alt/title, roughly. */
function visibleText(code) {
  const tagText = [...code.matchAll(/>([^<>{}]+)</g)].map((m) => m[1]);
  const strings = [...code.matchAll(/(?:alt|title|placeholder|aria-label)=["']([^"']+)["']/g)].map((m) => m[1]);
  // Copy kept in JS data arrays (e.g. features = [{ title: "…" }]).
  const dataText = [...code.matchAll(/\b(?:title|heading|text|body|description|desc|label|subtitle|tagline|name)\s*:\s*["'`]([^"'`]{3,})["'`]/g)].map((m) => m[1]);
  return [...tagText, ...strings, ...dataText].join("\n");
}

/**
 * The slop found in `files` ({ path: content }): a list of
 * { id, message, examples } (empty when the site looks hand-made).
 */
export function findSlop(files) {
  const code = Object.entries(files).filter(([path]) => CODE_FILE.test(path)).map(([, content]) => content).join("\n");
  const css = Object.entries(files).filter(([path]) => /\.css$/i.test(path)).map(([, content]) => content).join("\n");
  const text = visibleText(code);
  const found = [];

  const filler = FILLER.flatMap((pattern) => {
    const match = pattern.exec(text);
    return match ? [match[0]] : [];
  });
  if (filler.length) {
    found.push({ id: "filler-words", message: "Generic filler words in the text. Rewrite those lines to say something specific about this business.", examples: filler.slice(0, 6) });
  }

  const emoji = [...new Set(text.match(EMOJI) ?? [])];
  if (emoji.length >= 2) {
    found.push({ id: "emoji-icons", message: "Emoji used as icons or decoration. Use a fitting lucide icon (or nothing) instead.", examples: emoji.slice(0, 6) });
  }

  const purpleGradient = code.match(/\b(?:from|via)-(?:purple|violet|indigo|fuchsia)-\d{2,3}\b[^"'`]*\bto-(?:pink|purple|violet|indigo|blue|fuchsia)-\d{2,3}\b|\bfrom-(?:pink|blue)-\d{2,3}\b[^"'`]*\bto-(?:purple|violet|indigo|fuchsia)-\d{2,3}\b/g) ?? [];
  if (purpleGradient.length) {
    found.push({ id: "purple-gradient", message: "Purple/indigo gradients, the most recognisable AI look. Use a solid colour from the business's own palette instead.", examples: purpleGradient.slice(0, 3).map((m) => m.slice(0, 60)) });
  }

  const gradientText = (code.match(/\bbg-clip-text\b[^"'`]*\btext-transparent\b|\btext-transparent\b[^"'`]*\bbg-clip-text\b/g) ?? []).length
    + (css.match(/background-clip:\s*text/g) ?? []).length;
  if (gradientText) {
    found.push({ id: "gradient-text", message: "Gradient-filled text. Use solid text colour; let the type itself carry the headline.", examples: [] });
  }

  const blobs = (code.match(/\bblur-(?:2xl|3xl|\[\d+px\])\b/g) ?? []).length;
  const glass = (code.match(/\bbackdrop-blur(?:-\w+)?\b/g) ?? []).length;
  if (blobs >= 2 || glass >= 3) {
    found.push({ id: "blur-effects", message: "Blurred glowing blobs or frosted-glass panels everywhere. Remove the decorative blobs and use plain backgrounds (a sticky header may keep its blur).", examples: [] });
  }

  const stats = [...new Set(text.match(STAT) ?? [])];
  if (stats.length) {
    found.push({ id: "made-up-stats", message: "Statistics that look made up. Remove them, or turn them into clearly marked placeholders the owner will fill in.", examples: stats.slice(0, 4) });
  }

  const shoutyHeadings = (code.match(/<h[1-3]\b[^>]*>[^<]*!\s*</g) ?? []).length;
  if (shoutyHeadings >= 2) {
    found.push({ id: "exclamations", message: "Exclamation marks in headings. Make the headings calm and specific.", examples: [] });
  }

  return found;
}

/** The polish request sent to the AI for what `findSlop` found. */
export function slopInstructions(found) {
  const list = found.map((item) => `- ${item.message}${item.examples.length ? ` Found: ${item.examples.map((e) => `"${e}"`).join(", ")}.` : ""}`).join("\n");
  return `Polish this site so it looks made by a good human designer for this one business, not like generic AI output. Fix exactly these problems:
${list}
Keep the layout, the sections and everything not listed above as it is. Return only the files you change, each complete.`;
}
