/**
 * Feedback pins inside the preview iframe (any stack). The page is
 * sandboxed, so it talks to the app with messages:
 *  - the app sends { source: "v2c-comments", type: "state", placing, pins: [{ id, n, x, y }] }
 *  - a click while placing sends { source: "v2c-preview", type: "comment-point", x, y, width, element }
 *  - a click on a pin sends { source: "v2c-preview", type: "comment-open", id }
 * x is 0-1 of the page's width; y is pixels from the top of the page.
 */
const SCRIPT = `<script>(() => {
  let placing = false, pins = [], layer = null;
  const css = "position:absolute;z-index:2147483646;";
  function ensureLayer() {
    if (layer && layer.isConnected) return layer;
    layer = document.createElement("div");
    layer.setAttribute("data-v2c-comments", "");
    layer.style.cssText = css + "left:0;top:0;width:0;height:0;";
    document.documentElement.appendChild(layer);
    return layer;
  }
  function draw() {
    const root = ensureLayer();
    root.textContent = "";
    const width = document.documentElement.scrollWidth;
    for (const pin of pins) {
      if (pin.x == null || pin.y == null) continue;
      const dot = document.createElement("button");
      dot.type = "button";
      dot.textContent = String(pin.n);
      dot.title = "Feedback " + pin.n;
      dot.setAttribute("aria-label", "Feedback " + pin.n);
      dot.style.cssText = css + "left:" + (pin.x * width - 12) + "px;top:" + (pin.y - 12) + "px;width:24px;height:24px;border-radius:12px 12px 12px 2px;border:2px solid #fff;background:#7c3aed;color:#fff;font:600 11px/20px system-ui,sans-serif;text-align:center;padding:0;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,.35);";
      dot.addEventListener("click", (event) => {
        event.preventDefault(); event.stopPropagation();
        parent.postMessage({ source: "v2c-preview", type: "comment-open", id: pin.id }, "*");
      });
      root.appendChild(dot);
    }
    document.documentElement.style.cursor = placing ? "crosshair" : "";
  }
  function describe(el) {
    const parts = [];
    for (let node = el, depth = 0; node && node.nodeType === 1 && depth < 3; node = node.parentElement, depth++) {
      const tag = node.tagName.toLowerCase();
      if (tag === "html" || tag === "body") break;
      const label = (node.getAttribute("aria-label") || node.getAttribute("alt") || node.getAttribute("title") || (node.innerText || "").trim()).replace(/\\s+/g, " ").slice(0, 60);
      parts.push(label ? tag + ' "' + label + '"' : tag);
      if (label) break;
    }
    return parts.join(" in ").slice(0, 200);
  }
  addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.source !== "v2c-comments" || data.type !== "state") return;
    placing = Boolean(data.placing);
    pins = Array.isArray(data.pins) ? data.pins : [];
    draw();
  });
  addEventListener("click", (event) => {
    if (!placing) return;
    if (event.target && event.target.closest && event.target.closest("[data-v2c-comments]")) return;
    event.preventDefault(); event.stopPropagation();
    const width = document.documentElement.scrollWidth || innerWidth;
    parent.postMessage({ source: "v2c-preview", type: "comment-point", x: Math.min(1, Math.max(0, event.pageX / width)), y: Math.round(event.pageY), width: innerWidth, element: describe(event.target) }, "*");
  }, true);
  // Links and forms do nothing while placing a note.
  addEventListener("submit", (event) => { if (placing) { event.preventDefault(); event.stopPropagation(); } }, true);
  addEventListener("resize", () => pins.length && draw());
})();</script>`;

export function withCommentLayer(html: string): string {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${SCRIPT}`) : `${SCRIPT}${html}`;
}

export type CommentPin = { id: string; n: number; x: number | null; y: number | null; route: string };
export type CommentPoint = { x: number; y: number; width: number; element: string; route: string };
