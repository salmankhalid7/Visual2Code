import { withRenderedProject } from "../generation/renderPreview.js";
import { DEFAULT_STACK } from "../stacks/index.js";

const SAMPLE_WIDTH = 48;
const MAX_HEIGHT = 4_000;

/**
 * How closely a generated page looks like the reference screenshot, 0-100.
 * A rough, cheap measure for comparing AIs, not a judgement of quality:
 * both images are shrunk to 48 pixels wide (keeping the reference's shape,
 * top of the page), blurred by that, and compared colour by colour. Layout,
 * colours and big shapes count; small text and exact pixels don't.
 *
 * The page renders at 1280px (390px for a reference labelled "mobile").
 * Returns { score, width } or null when it can't be measured.
 */
export async function designMatch(files, reference, { executablePath, stack = DEFAULT_STACK, assets }) {
  if (!reference?.base64) return null;
  const width = reference.label === "mobile" ? 390 : 1280;
  const { results } = await withRenderedProject(
    files,
    { executablePath, widths: [{ label: "match", width }], html: await stack.previewPage(files), assets },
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
      // A page shorter than the reference is compared with white below it.
      const shot = await page.screenshot({ type: "png", clip: { x: 0, y: 0, width, height: Math.min(height, Math.max(pageHeight, 100)) }, fullPage: true });
      return page.evaluate(async ({ a, b, sampleWidth, targetHeight, renderedWidth }) => {
        const load = async (src) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          return img;
        };
        const [ref, rendered] = await Promise.all([load(a), load(b)]);
        const h = Math.max(1, Math.round(sampleWidth * (targetHeight / renderedWidth)));
        // Scale to the sample width and keep the top `h` rows; a shorter
        // image leaves white below.
        const pixels = (img) => {
          const canvas = document.createElement("canvas");
          canvas.width = sampleWidth;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, sampleWidth, h);
          ctx.imageSmoothingQuality = "high";
          const scale = sampleWidth / img.naturalWidth;
          const destHeight = Math.min(h, img.naturalHeight * scale);
          ctx.drawImage(img, 0, 0, img.naturalWidth, destHeight / scale, 0, 0, sampleWidth, destHeight);
          return ctx.getImageData(0, 0, sampleWidth, h).data;
        };
        const p = pixels(ref);
        const q = pixels(rendered);
        let diff = 0;
        for (let i = 0; i < p.length; i += 4) {
          diff += Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]);
        }
        return 1 - diff / ((p.length / 4) * 3 * 255);
      }, { a: referenceUrl, b: `data:image/png;base64,${shot.toString("base64")}`, sampleWidth: SAMPLE_WIDTH, targetHeight: height, renderedWidth: width });
    },
  );
  const similarity = results[0];
  return Number.isFinite(similarity) ? { score: Math.round(similarity * 100), width } : null;
}
