import { withRenderedProject } from "../generation/renderPreview.js";
import { DEFAULT_STACK } from "../stacks/index.js";

const SCORE_WIDTH = 48;
const GRID_SAMPLE_WIDTH = 160;
const GRID_COLUMNS = 8;
const MAX_GRID_ROWS = 40;
const MAX_HEIGHT = 4_000;
const SHOWN_WIDTH = 720;
// A grid cell this different (0-1) counts as "different here".
export const HOT_CELL = 0.14;

/**
 * "Does it match?": renders the page at the reference's width and compares
 * it with the reference picture. Returns
 *   { score: 0-100, width, aspect, cells: [{ x, y, w, h, diff }] (0-1 of the picture),
 *     rendered: Buffer (JPEG of the page, cut to the reference's shape) }
 * or null when it can't be measured. The score is the same rough measure as
 * the AI comparison's (designMatch.js): layout, colours and big shapes count;
 * small text and exact pixels don't. The cells say where they differ most.
 */
export async function designCheck(files, reference, { executablePath, stack = DEFAULT_STACK, assets }) {
  if (!reference?.base64) return null;
  const width = reference.label === "mobile" ? 390 : 1280;
  const { results } = await withRenderedProject(
    files,
    { executablePath, widths: [{ label: "check", width }], html: await stack.previewPage(files), assets },
    async (page) => {
      const referenceUrl = `data:${reference.mimeType};base64,${reference.base64}`;
      const aspect = await page.evaluate(async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        return img.naturalHeight / img.naturalWidth;
      }, referenceUrl);
      const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
      const height = Math.max(100, Math.min(Math.round(width * aspect), MAX_HEIGHT));
      const clip = { x: 0, y: 0, width, height: Math.min(height, Math.max(pageHeight, 100)) };
      const shot = await page.screenshot({ type: "png", clip, fullPage: true });
      const measured = await page.evaluate(async ({ a, b, scoreWidth, gridWidth, columns, maxRows, targetHeight, renderedWidth, shownWidth }) => {
        const load = async (src) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          return img;
        };
        const [ref, rendered] = await Promise.all([load(a), load(b)]);
        // Both pictures at `w` wide, top `h` rows; a shorter one is white below.
        const pixels = (img, w) => {
          const h = Math.max(1, Math.round(w * (targetHeight / renderedWidth)));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, w, h);
          ctx.imageSmoothingQuality = "high";
          const scale = w / img.naturalWidth;
          const destHeight = Math.min(h, img.naturalHeight * scale);
          ctx.drawImage(img, 0, 0, img.naturalWidth, destHeight / scale, 0, 0, w, destHeight);
          return { data: ctx.getImageData(0, 0, w, h).data, w, h };
        };
        const difference = (p, q, i) => (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2])) / (3 * 255);

        const s1 = pixels(ref, scoreWidth);
        const s2 = pixels(rendered, scoreWidth);
        let total = 0;
        for (let i = 0; i < s1.data.length; i += 4) total += difference(s1.data, s2.data, i);
        const similarity = 1 - total / (s1.data.length / 4);

        const g1 = pixels(ref, gridWidth);
        const g2 = pixels(rendered, gridWidth);
        const rows = Math.max(1, Math.min(maxRows, Math.round(columns * (g1.h / g1.w))));
        const cells = [];
        for (let row = 0; row < rows; row += 1) {
          for (let col = 0; col < columns; col += 1) {
            const x0 = Math.floor((col * g1.w) / columns);
            const x1 = Math.floor(((col + 1) * g1.w) / columns);
            const y0 = Math.floor((row * g1.h) / rows);
            const y1 = Math.floor(((row + 1) * g1.h) / rows);
            let sum = 0;
            let count = 0;
            for (let y = y0; y < y1; y += 1) {
              for (let x = x0; x < x1; x += 1) {
                sum += difference(g1.data, g2.data, (y * g1.w + x) * 4);
                count += 1;
              }
            }
            cells.push({ x: col / columns, y: row / rows, w: 1 / columns, h: 1 / rows, diff: count ? sum / count : 0 });
          }
        }

        // The page as shown next to the reference: the same shape, smaller.
        const shownHeight = Math.round(shownWidth * (targetHeight / renderedWidth));
        const canvas = document.createElement("canvas");
        canvas.width = shownWidth;
        canvas.height = shownHeight;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, shownWidth, shownHeight);
        const scale = shownWidth / rendered.naturalWidth;
        ctx.drawImage(rendered, 0, 0, rendered.naturalWidth, rendered.naturalHeight, 0, 0, shownWidth, rendered.naturalHeight * scale);
        return { similarity, cells, shown: canvas.toDataURL("image/jpeg", 0.8).split(",")[1] };
      }, {
        a: referenceUrl, b: `data:image/png;base64,${shot.toString("base64")}`,
        scoreWidth: SCORE_WIDTH, gridWidth: GRID_SAMPLE_WIDTH, columns: GRID_COLUMNS, maxRows: MAX_GRID_ROWS,
        targetHeight: height, renderedWidth: width, shownWidth: SHOWN_WIDTH,
      });
      return { ...measured, aspect: height / width };
    },
  );
  const result = results[0];
  if (!result || !Number.isFinite(result.similarity)) return null;
  const round = (n) => Math.round(n * 1000) / 1000;
  return {
    score: Math.round(result.similarity * 100),
    width,
    aspect: round(result.aspect),
    cells: result.cells.map((c) => ({ x: round(c.x), y: round(c.y), w: round(c.w), h: round(c.h), diff: round(c.diff) })),
    rendered: Buffer.from(result.shown, "base64"),
  };
}

/** A few words for a score. */
export function verdictFor(score) {
  if (score >= 88) return "Very close to the design";
  if (score >= 75) return "Close, with some differences";
  if (score >= 60) return "Noticeable differences";
  return "Quite different from the design";
}

/**
 * Where the page differs most, in words for the AI ("the top of the page,
 * on the right"): the hottest areas, top to bottom.
 */
export function differenceAreas(cells, { max = 4 } = {}) {
  const hot = cells.filter((c) => c.diff >= HOT_CELL).sort((a, b) => b.diff - a.diff).slice(0, 12);
  const words = [];
  for (const cell of hot.sort((a, b) => a.y - b.y || a.x - b.x)) {
    const middleY = cell.y + cell.h / 2;
    const middleX = cell.x + cell.w / 2;
    const vertical = middleY < 0.12 ? "the very top of the page (header)" : middleY < 0.35 ? "the upper part of the page" : middleY < 0.65 ? "the middle of the page" : middleY < 0.88 ? "the lower part of the page" : "the bottom of the page (footer)";
    const horizontal = middleX < 0.34 ? "on the left" : middleX > 0.66 ? "on the right" : "in the centre";
    const phrase = `${vertical}, ${horizontal}`;
    if (!words.includes(phrase)) words.push(phrase);
    if (words.length >= max) break;
  }
  return words;
}
