import { withRenderedProject } from "../generation/renderPreview.js";
import { DEFAULT_STACK } from "../stacks/index.js";

const MAX_PRERENDER_BYTES = 600 * 1024;

/**
 * Renders the page once (in the locked-down browser) and returns:
 *   html          the markup React produced inside #root, so search engines
 *                 that don't run JavaScript still see the content. Scripts
 *                 and iframes are removed; React replaces it all on load.
 *   socialImage   a 1200x630 JPEG of the first screen, for link previews.
 * Returns null parts when the page can't be rendered.
 */
export async function prerenderProject(files, { executablePath, stack = DEFAULT_STACK, route = "/", assets }) {
  const { results } = await withRenderedProject(
    files,
    { executablePath, widths: [{ label: "social", width: 1200, height: 630 }], html: await stack.previewPage(files, { route }), assets },
    async (page) => {
      // Stacks whose pages are already HTML (stack.prerender false) only
      // need the social image.
      const html = !stack.prerender ? "" : await page.evaluate((rootSelector) => {
        const root = document.querySelector(rootSelector)?.cloneNode(true);
        if (!root) return "";
        root.querySelectorAll("script, iframe, object, embed").forEach((node) => node.remove());
        return root.innerHTML;
      }, stack.rootSelector);
      const socialImage = await page.screenshot({ type: "jpeg", quality: 82, clip: { x: 0, y: 0, width: 1200, height: 630 } });
      return { html, socialImage };
    },
  );
  const { html, socialImage } = results[0];
  return {
    html: Buffer.byteLength(html, "utf8") <= MAX_PRERENDER_BYTES ? html : "",
    socialImage,
  };
}
