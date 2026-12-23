/**
 * The motion kit: a small animation file every new site gets (src/motion.js,
 * fixed like the rest of the scaffold), so the AI adds animations with
 * attributes instead of writing animation code (which cheap models get
 * wrong). It copies what the design reference does (motionReader.js).
 *
 *   data-reveal="fade-up"      appears when scrolled to (fade, fade-up, fade-down,
 *                              fade-left, fade-right, zoom, blur, clip)
 *   data-stagger="0.08"        on a parent: its data-reveal children one after another
 *   data-split="words"         a headline rises word by word (or "chars")
 *   data-marquee="60"          a strip that scrolls sideways forever (px per second)
 *   data-parallax="0.15"       moves slower than the page
 *   data-count="1200"          counts up from 0 when seen
 *   data-scrub="shrink"        shrinks and fades as it scrolls away (hero media)
 *   data-cursor (on <body>)    a small circle follows the mouse
 *
 * Everything is optional, works for content added later (React), and is
 * switched off for people who ask their device for less motion.
 */

export const MOTION_PATH = "src/motion.js";

export const MOTION_JS = `// Animations from data attributes (Visual2Code motion kit). Don't edit:
// use data-reveal, data-stagger, data-split, data-marquee, data-parallax,
// data-count, data-scrub and data-cursor in the pages.
// Screenshots (automated browsers: Visual2Code's own checks and previews)
// get the finished page at once, so nothing below the first screen is missing.
const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches || (navigator.webdriver && !window.__motionKitAnimate);
const EASE = "cubic-bezier(0.16, 1, 0.3, 1)";

const style = document.createElement("style");
style.textContent = \`
html { scroll-behavior: smooth; }
[data-reveal] { opacity: 0; }
.motion-ready [data-reveal] { transition: opacity var(--motion-duration, 0.9s) \${EASE}, transform var(--motion-duration, 0.9s) \${EASE}, filter var(--motion-duration, 0.9s) \${EASE}, clip-path var(--motion-duration, 1.1s) \${EASE}; transition-delay: var(--motion-delay, 0s); will-change: opacity, transform; }
[data-reveal="fade-up"] { transform: translateY(var(--motion-distance, 40px)); }
[data-reveal="fade-down"] { transform: translateY(calc(var(--motion-distance, 40px) * -1)); }
[data-reveal="fade-left"] { transform: translateX(var(--motion-distance, 60px)); }
[data-reveal="fade-right"] { transform: translateX(calc(var(--motion-distance, 60px) * -1)); }
[data-reveal="zoom"] { transform: scale(0.94); }
[data-reveal="blur"] { filter: blur(12px); }
[data-reveal="clip"] { opacity: 1; clip-path: inset(100% 0 0 0); }
[data-reveal].is-visible { opacity: 1; transform: none; filter: none; clip-path: inset(0 0 0 0); }
.motion-word { display: inline-block; overflow: hidden; vertical-align: top; padding-bottom: 0.08em; margin-bottom: -0.08em; }
.motion-word > span { display: inline-block; transform: translateY(105%); }
.motion-ready .motion-word > span { transition: transform 0.9s \${EASE}; transition-delay: var(--motion-delay, 0s); }
[data-split].is-visible .motion-word > span { transform: none; }
[data-marquee] { overflow: hidden; }
.motion-track { display: flex; width: max-content; animation: motion-marquee var(--motion-speed, 30s) linear infinite; }
[data-marquee-direction="right"] .motion-track { animation-direction: reverse; }
[data-marquee]:hover .motion-track { animation-play-state: paused; }
@keyframes motion-marquee { to { transform: translateX(-50%); } }
.motion-cursor { position: fixed; left: 0; top: 0; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 9999px; background: currentColor; pointer-events: none; z-index: 9999; mix-blend-mode: difference; color: #fff; transition: width 0.3s \${EASE}, height 0.3s \${EASE}, margin 0.3s \${EASE}; }
.motion-cursor.is-big { width: 48px; height: 48px; margin: -24px 0 0 -24px; }
@media (prefers-reduced-motion: reduce) {
  [data-reveal], .motion-word > span { opacity: 1 !important; transform: none !important; filter: none !important; clip-path: none !important; transition: none !important; }
  .motion-track { animation: none; }
}
\`;
document.head.appendChild(style);

const seen = new WeakSet();
const once = (el) => (seen.has(el) ? false : (seen.add(el), true));

const reveal = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    entry.target.classList.add("is-visible");
    const to = entry.target.getAttribute("data-count");
    if (to !== null) countUp(entry.target, to);
    reveal.unobserve(entry.target);
  }
}, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" });

function countUp(el, to) {
  const end = Number(String(to).replace(/[^\\d.]/g, "")) || 0;
  const decimals = (String(to).split(".")[1] || "").length;
  const suffix = el.getAttribute("data-suffix") || "";
  const prefix = el.getAttribute("data-prefix") || "";
  if (reduce) { el.textContent = prefix + end.toLocaleString(undefined, { minimumFractionDigits: decimals }) + suffix; return; }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / 1600);
    const eased = 1 - Math.pow(1 - t, 3);
    el.textContent = prefix + (end * eased).toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + suffix;
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

function split(el) {
  const mode = el.getAttribute("data-split") || "words";
  const text = el.textContent.trim().replace(/\\s+/g, " ");
  if (!text) return;
  el.setAttribute("aria-label", text);
  el.textContent = "";
  const pieces = mode === "chars" ? text.split("") : text.split(" ");
  const gap = mode === "chars" ? 0.025 : 0.06;
  pieces.forEach((piece, index) => {
    const outer = document.createElement("span");
    outer.className = "motion-word";
    outer.setAttribute("aria-hidden", "true");
    const inner = document.createElement("span");
    inner.textContent = piece === " " ? "\\u00a0" : piece;
    inner.style.setProperty("--motion-delay", (index * gap).toFixed(3) + "s");
    outer.appendChild(inner);
    el.appendChild(outer);
    if (mode !== "chars" && index < pieces.length - 1) el.appendChild(document.createTextNode(" "));
  });
}

function marquee(el) {
  const speed = Number(el.getAttribute("data-marquee")) || 60;
  const track = document.createElement("div");
  track.className = "motion-track";
  while (el.firstChild) track.appendChild(el.firstChild);
  const copy = track.cloneNode(true);
  [...copy.childNodes].forEach((node) => { if (node.nodeType === 1) node.setAttribute("aria-hidden", "true"); track.appendChild(node); });
  el.appendChild(track);
  requestAnimationFrame(() => track.style.setProperty("--motion-speed", Math.max(8, track.scrollWidth / 2 / speed) + "s"));
}

const moving = new Set();
let ticking = false;
function onScroll() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => {
    ticking = false;
    const middle = window.innerHeight / 2;
    for (const el of moving) {
      if (!el.isConnected) { moving.delete(el); continue; }
      const box = el.getBoundingClientRect();
      if (box.bottom < -200 || box.top > window.innerHeight + 200) continue;
      if (el.hasAttribute("data-parallax")) {
        const speed = Number(el.getAttribute("data-parallax")) || 0.15;
        const shift = (box.top + box.height / 2 - middle) * -speed;
        el.style.transform = "translate3d(0," + shift.toFixed(1) + "px,0)" + (el.tagName === "IMG" ? " scale(1.15)" : "");
      } else {
        const past = Math.min(1, Math.max(0, -box.top / Math.max(1, box.height)));
        el.style.transform = "scale(" + (1 - past * 0.12).toFixed(3) + ")";
        el.style.opacity = String(1 - past * 0.6);
      }
    }
  });
}
window.addEventListener("scroll", onScroll, { passive: true });
window.addEventListener("resize", onScroll);

function cursor() {
  if (!window.matchMedia("(pointer: fine)").matches || document.querySelector(".motion-cursor")) return;
  const dot = document.createElement("div");
  dot.className = "motion-cursor";
  document.body.appendChild(dot);
  let x = -100, y = -100, cx = -100, cy = -100;
  window.addEventListener("mousemove", (event) => { x = event.clientX; y = event.clientY; });
  document.addEventListener("mouseover", (event) => dot.classList.toggle("is-big", Boolean(event.target.closest("a, button, [data-cursor-grow]"))));
  const loop = () => { cx += (x - cx) * 0.2; cy += (y - cy) * 0.2; dot.style.transform = "translate3d(" + cx + "px," + cy + "px,0)"; requestAnimationFrame(loop); };
  loop();
}

function setUp(root) {
  if (root.nodeType !== 1) return;
  const all = (selector) => [...(root.matches(selector) ? [root] : []), ...root.querySelectorAll(selector)];
  for (const parent of all("[data-stagger]")) {
    const gap = Number(parent.getAttribute("data-stagger")) || 0.08;
    [...parent.querySelectorAll("[data-reveal]")].forEach((child, index) => {
      if (!child.style.getPropertyValue("--motion-delay")) child.style.setProperty("--motion-delay", (index * gap).toFixed(3) + "s");
    });
  }
  for (const el of all("[data-split]")) if (once(el)) { if (!reduce) split(el); reveal.observe(el); }
  for (const el of all("[data-reveal], [data-count]")) if (once(el)) {
    const delay = el.getAttribute("data-delay");
    if (delay) el.style.setProperty("--motion-delay", delay + "s");
    const duration = el.getAttribute("data-duration");
    if (duration) el.style.setProperty("--motion-duration", duration + "s");
    if (reduce) el.classList.add("is-visible");
    reveal.observe(el);
  }
  for (const el of all("[data-marquee]")) if (once(el) && !reduce) marquee(el);
  for (const el of all("[data-parallax], [data-scrub]")) if (once(el) && !reduce) moving.add(el);
  if (!reduce && document.body?.hasAttribute("data-cursor")) cursor();
  onScroll();
}

setUp(document.body);
// Hidden at once (no fade-out on load); animations only from the next frames on.
requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.add("motion-ready")));
new MutationObserver((changes) => {
  for (const change of changes) for (const node of change.addedNodes) setUp(node);
}).observe(document.body, { childList: true, subtree: true });
`;

/** What the AI is told about the kit (always, for new sites with it). */
export const MOTION_KIT_NOTE = `Animations: the project has a ready-made animation file, ${MOTION_PATH} (already loaded on every page; never write, import or change it). Add motion with these attributes only, no animation code of your own:
- data-reveal="fade-up" makes an element appear when scrolled to. Values: fade, fade-up, fade-down, fade-left, fade-right, zoom, blur, clip (a mask that uncovers images). Optional data-delay="0.2" and data-duration="1.2" (seconds), and style="--motion-distance: 24px" for how far it travels.
- data-stagger="0.08" on a parent: its data-reveal children appear one after another (cards, list items, gallery images).
- data-split="words" (or "chars") on a headline: it rises word by word when seen. Plain text only inside it.
- data-marquee="60" on a strip (logos, words, photos) in a row: it scrolls sideways forever (60 = pixels per second; data-marquee-direction="right" to reverse). Put the items directly inside it, in one row.
- data-parallax="0.15" on an image inside a box with overflow-hidden: it moves slower than the page.
- data-count="1200" (with optional data-prefix="Rs " / data-suffix="+") on a number: it counts up when seen.
- data-scrub="shrink" on a big hero image or video: it shrinks and fades a little as you scroll past it.
- data-cursor on <body>: a small circle follows the mouse.
Hover effects are Tailwind classes: transition duration-500 plus hover:scale-105 on images inside overflow-hidden boxes, hover:-translate-y-1 on cards, colour changes on buttons and links. Sticky sections are Tailwind sticky top-0.
Keep it tasteful: reveal the main blocks of each section, not every word; never on the header or navigation.`;

/** The note that tells the AI how the design reference moves, or null. */
export function motionNote(designs) {
  const lines = designs.filter((design) => design.facts?.length).map((design) => `${design.url ? `${design.url}: ` : ""}\n${design.facts.map((fact) => `- ${fact}`).join("\n")}`);
  if (!lines.length) return null;
  return `How the design reference moves (read from the live site; its screenshots can't show this). Recreate these animations with the animation attributes above, as closely as they allow:\n${lines.join("\n")}`;
}
