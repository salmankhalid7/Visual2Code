/**
 * Reads a live website's animations while it is being captured, so the new
 * site can move like the design it copies. A screenshot can't show motion:
 * sections that fade and slide in as you scroll, headlines that rise word
 * by word, logo strips that scroll forever, images that drift (parallax),
 * hover effects, sticky sections, smooth scrolling, a custom cursor.
 *
 * Three steps run in the page (playwright's page.evaluate):
 *   markMotion()      before the slow scroll: notes how every element
 *                     below the first screen looks while it's still unseen
 *   sampleMotion()    at each scroll step: running CSS animations, and where
 *                     images sit (to spot parallax)
 *   finishMotion()    after: what changed once things were scrolled to,
 *                     what keeps moving on its own, hover rules, libraries
 * summarizeMotion() turns the result into a small plain object (stored with
 * the design) and motionFacts() into sentences for the AI.
 */

/* c8 ignore start — these run inside the browser */
export function markMotion() {
  const state = { marked: 0, samples: [], animations: {}, images: {} };
  window.__v2cMotion = state;
  const below = window.innerHeight * 1.05;
  // Any visible-sized element below the first screen (sites animate wrappers
  // as often as headings and pictures).
  const skip = /^(SCRIPT|STYLE|LINK|META|NOSCRIPT|BR|svg|path|g|use|SOURCE|TEMPLATE|OPTION)$/;
  const els = [...document.querySelectorAll("body *")].filter((el) => {
    if (skip.test(el.tagName)) return false;
    const r = el.getBoundingClientRect();
    return r.top > below && r.width > 20 && r.height > 10;
  }).slice(0, 2000);
  els.forEach((el, index) => {
    const cs = getComputedStyle(el);
    el.setAttribute("data-v2c-m", String(index));
    state.samples[index] = { tag: el.tagName, opacity: Number(cs.opacity), transform: cs.transform, filter: cs.filter, clip: cs.clipPath, visibility: cs.visibility };
  });
  state.marked = els.length;
  return els.length;
}

export function sampleMotion() {
  const state = window.__v2cMotion;
  if (!state) return;
  for (const animation of document.getAnimations ? document.getAnimations() : []) {
    const timing = animation.effect?.getComputedTiming?.() ?? {};
    const target = animation.effect?.target;
    const name = animation.animationName || animation.transitionProperty || animation.constructor?.name || "animation";
    const key = `${animation.constructor?.name}:${name}:${timing.duration}:${timing.iterations}`;
    if (state.animations[key]) { state.animations[key].seen += 1; continue; }
    let props = [];
    try { props = [...new Set((animation.effect.getKeyframes?.() ?? []).flatMap((frame) => Object.keys(frame).filter((k) => !["offset", "easing", "composite", "computedOffset"].includes(k))))]; } catch { props = []; }
    state.animations[key] = {
      kind: animation.constructor?.name ?? "Animation",
      name: String(name).slice(0, 40),
      duration: typeof timing.duration === "number" ? Math.round(timing.duration) : null,
      iterations: timing.iterations === Infinity ? "infinite" : timing.iterations ?? 1,
      easing: String(animation.effect?.getTiming?.().easing ?? timing.easing ?? "").slice(0, 60),
      props: props.slice(0, 6),
      tag: target?.tagName ?? null,
      seen: 1,
    };
  }
  // Marked elements in view now: how they look once scrolled to (some sites
  // hide them again when they leave, so this is kept, not read at the end).
  state.inview ??= {};
  document.querySelectorAll("[data-v2c-m]").forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.top > window.innerHeight * 0.75 || r.bottom < 0) return;
    const cs = getComputedStyle(el);
    state.inview[el.getAttribute("data-v2c-m")] = { opacity: Number(cs.opacity), transform: cs.transform, filter: cs.filter, clip: cs.clipPath, visibility: cs.visibility, transitionDuration: cs.transitionDuration, transitionTimingFunction: cs.transitionTimingFunction, transitionDelay: cs.transitionDelay };
  });
  // Images in view: where they sit relative to their box, to spot parallax.
  document.querySelectorAll("img, [style*='background-image']").forEach((el, index) => {
    if (index > 300) return;
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > window.innerHeight || r.height < 80) return;
    const box = (el.parentElement ?? el).getBoundingClientRect();
    const id = el.getAttribute("data-v2c-i") ?? String(Math.random()).slice(2, 9);
    el.setAttribute("data-v2c-i", id);
    (state.images[id] ??= []).push({ offset: r.top - box.top, transform: getComputedStyle(el).transform, scroll: window.scrollY });
  });
}

export async function finishMotion() {
  const state = window.__v2cMotion ?? { samples: [], animations: {}, images: {} };
  const parse = (transform) => {
    if (!transform || transform === "none") return { x: 0, y: 0, scale: 1, rotate: 0 };
    const m = /matrix(3d)?\(([^)]+)\)/.exec(transform);
    if (!m) return { x: 0, y: 0, scale: 1, rotate: 0 };
    const v = m[2].split(",").map(Number);
    if (m[1]) return { x: v[12], y: v[13], scale: Math.hypot(v[0], v[1]), rotate: Math.round(Math.atan2(v[1], v[0]) * 180 / Math.PI) };
    return { x: v[4], y: v[5], scale: Math.hypot(v[0], v[1]), rotate: Math.round(Math.atan2(v[1], v[0]) * 180 / Math.PI) };
  };
  // 1. What appeared on scroll: how it looked before vs now.
  const reveals = [];
  document.querySelectorAll("[data-v2c-m]").forEach((el) => {
    const before = state.samples[Number(el.getAttribute("data-v2c-m"))];
    if (!before) return;
    const now = getComputedStyle(el);
    const seen = state.inview?.[el.getAttribute("data-v2c-m")];
    // Seen while in view (more reliable), else as it is now.
    const cs = seen
      ? { opacity: seen.opacity, transform: seen.transform, filter: seen.filter, clipPath: seen.clip, visibility: seen.visibility, transitionDuration: seen.transitionDuration, transitionTimingFunction: seen.transitionTimingFunction, transitionDelay: seen.transitionDelay }
      : now;
    const a = parse(before.transform);
    const b = parse(cs.transform);
    const faded = before.opacity < 0.5 && Number(cs.opacity) > 0.9;
    const moved = Math.abs(a.x - b.x) > 8 || Math.abs(a.y - b.y) > 8;
    const scaled = Math.abs(a.scale - b.scale) > 0.03;
    const blurred = /blur/.test(before.filter) && !/blur/.test(cs.filter);
    const clipped = before.clip !== "none" && before.clip !== cs.clipPath;
    const shown = before.visibility === "hidden" && cs.visibility === "visible";
    if (!(faded || moved || scaled || blurred || clipped || shown)) return;
    reveals.push({
      el,
      tag: el.tagName,
      fade: faded || shown,
      dx: Math.round(a.x - b.x),
      dy: Math.round(a.y - b.y),
      scale: Math.round(a.scale * 100) / 100,
      rotate: a.rotate - b.rotate,
      blur: blurred,
      clip: clipped,
      duration: cs.transitionDuration && cs.transitionDuration !== "0s" ? cs.transitionDuration.split(",")[0] : null,
      easing: cs.transitionDuration && cs.transitionDuration !== "0s" ? cs.transitionTimingFunction.split(",")[0] : null,
      delay: cs.transitionDelay && cs.transitionDelay !== "0s" ? cs.transitionDelay.split(",")[0] : null,
    });
  });
  // Only the outermost moving element counts (a card, not also its heading).
  const movedEls = new Set(reveals.map((r) => r.el));
  const outer = reveals.filter((r) => {
    for (let up = r.el.parentElement; up; up = up.parentElement) if (movedEls.has(up)) return false;
    return true;
  }).map(({ el, ...rest }) => rest);
  reveals.length = 0;
  reveals.push(...outer);
  // 2. Things that move on their own (marquees, sliders, loops): two looks, 600ms apart.
  const movers = [...document.querySelectorAll("body *")].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 200 && r.height > 20 && r.top < document.documentElement.scrollHeight;
  }).slice(0, 2500);
  const first = movers.map((el) => parse(getComputedStyle(el).transform));
  await new Promise((resolve) => setTimeout(resolve, 600));
  let marquee = 0;
  let floating = 0;
  movers.forEach((el, index) => {
    const now = parse(getComputedStyle(el).transform);
    const dx = Math.abs(now.x - first[index].x);
    const dy = Math.abs(now.y - first[index].y);
    if (dx > 3 && dy < 2 && el.scrollWidth > (el.parentElement?.clientWidth ?? 0) * 1.3) marquee += 1;
    else if (dx > 1 || dy > 1 || Math.abs(now.rotate - first[index].rotate) > 0) floating += 1;
  });
  // 3. Parallax: images whose offset in their box changed as the page scrolled.
  let parallax = 0;
  for (const list of Object.values(state.images)) {
    if (list.length < 2) continue;
    const spread = Math.max(...list.map((s) => s.offset)) - Math.min(...list.map((s) => s.offset));
    const changed = new Set(list.map((s) => s.transform)).size > 1;
    if (spread > 12 || changed) parallax += 1;
  }
  // 4. Headlines split into words or letters (each its own moving piece).
  const split = [...document.querySelectorAll("h1, h2, h3")].filter((h) => {
    const parts = h.querySelectorAll("span, div");
    return parts.length >= 4 && [...parts].slice(0, 8).filter((p) => /inline-block|block|flex/.test(getComputedStyle(p).display)).length >= 3;
  }).length;
  // 5. Hover effects from the site's own CSS (other sites' sheets can't be read).
  const hover = { imageZoom: 0, lift: 0, colour: 0, underline: 0, total: 0 };
  for (const sheet of [...document.styleSheets]) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    const walk = (list) => {
      for (const rule of [...(list ?? [])]) {
        if (rule.cssRules && !rule.selectorText) { walk(rule.cssRules); continue; }
        if (!rule.selectorText || !/:hover/.test(rule.selectorText)) continue;
        hover.total += 1;
        const st = rule.style;
        if (/img|image|media|photo|picture|thumb/i.test(rule.selectorText) && /scale/.test(st.transform || st.scale || "")) hover.imageZoom += 1;
        else if (/translate|scale/.test(st.transform || st.translate || st.scale || "")) hover.lift += 1;
        if (st.backgroundColor || st.color) hover.colour += 1;
        if (/underline/.test(st.textDecoration || "") || /scaleX|width/.test(st.transform || st.width || "")) hover.underline += 1;
      }
    };
    walk(rules);
  }
  // 6. Sticky sections, smooth scrolling, libraries, a custom cursor.
  const sticky = [...document.querySelectorAll("body *")].slice(0, 4000).filter((el) => getComputedStyle(el).position === "sticky" && el.getBoundingClientRect().height > 120).length;
  const html = document.documentElement;
  const libraries = [];
  if (window.gsap) libraries.push("GSAP");
  if (window.ScrollTrigger || window.gsap?.plugins?.scrollTrigger) libraries.push("ScrollTrigger");
  if (window.Lenis || window.lenis || html.classList.contains("lenis") || document.querySelector("[data-lenis-prevent]")) libraries.push("Lenis smooth scroll");
  if (document.querySelector("[data-scroll-container], .has-scroll-smooth")) libraries.push("Locomotive Scroll");
  if (window.ScrollSmoother) libraries.push("GSAP ScrollSmoother");
  if (window.AOS || document.querySelector("[data-aos]")) libraries.push("AOS");
  if (window.Swiper || document.querySelector(".swiper, .swiper-container")) libraries.push("Swiper slider");
  if (document.querySelector(".splide")) libraries.push("Splide slider");
  if (document.querySelector("[data-framer-name], [data-framer-component-type]")) libraries.push("Framer");
  if (document.querySelector("[data-w-id]")) libraries.push("Webflow interactions");
  if (window.lottie || window.bodymovin || document.querySelector("lottie-player, dotlottie-player")) libraries.push("Lottie");
  if (window.THREE || [...document.querySelectorAll("canvas")].some((c) => c.width > 300 && c.height > 200)) libraries.push("WebGL / canvas");
  if (window.barba || document.querySelector("[data-barba]")) libraries.push("Barba page transitions");
  if (window.SplitType || window.Splitting || window.SplitText) libraries.push("split text");
  const smooth = libraries.some((l) => /Lenis|Locomotive|ScrollSmoother/.test(l)) || getComputedStyle(html).scrollBehavior === "smooth";
  const cursor = [...document.querySelectorAll("body > *, body > * > *")].some((el) => {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return cs.position === "fixed" && cs.pointerEvents === "none" && r.width > 4 && r.width < 90 && Math.abs(r.width - r.height) < 4 && /%|9999|50/.test(cs.borderRadius);
  });
  document.querySelectorAll("[data-v2c-m], [data-v2c-i]").forEach((el) => { el.removeAttribute("data-v2c-m"); el.removeAttribute("data-v2c-i"); });
  return { marked: state.marked ?? 0, reveals, animations: Object.values(state.animations), marquee, floating, parallax, split, hover, sticky, libraries, smooth, cursor };
}
/* c8 ignore stop */

const ms = (value) => {
  const m = /([\d.]+)(m?s)/.exec(String(value ?? ""));
  if (!m) return null;
  return Math.round(Number(m[1]) * (m[2] === "s" ? 1000 : 1));
};
const most = (values) => {
  const counts = new Map();
  for (const value of values) if (value !== null && value !== undefined) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
};
const round = (n, step) => Math.round(n / step) * step;

/** The raw reading as a small object worth keeping with the design, or null. */
export function summarizeMotion(raw) {
  if (!raw || typeof raw !== "object") return null;
  const reveals = Array.isArray(raw.reveals) ? raw.reveals : [];
  // The reveal most elements use.
  let reveal = null;
  if (reveals.length >= 3) {
    const kinds = reveals.map((r) => {
      if (r.clip) return "clip";
      if (r.blur) return "blur";
      if (Math.abs(r.dy) > 8) return r.dy > 0 ? "up" : "down";
      if (Math.abs(r.dx) > 8) return r.dx > 0 ? "left" : "right";
      if (Math.abs(r.scale - 1) > 0.03) return "zoom";
      return "fade";
    });
    const kind = most(kinds);
    const same = reveals.filter((_, i) => kinds[i] === kind);
    const distance = kind === "up" || kind === "down" ? round(Math.abs(most(same.map((r) => round(r.dy, 10)))), 10) : kind === "left" || kind === "right" ? round(Math.abs(most(same.map((r) => round(r.dx, 10)))), 10) : null;
    const durations = same.map((r) => ms(r.duration)).filter(Boolean);
    // Hundreds of pixels is a panel sliding in, not a reveal: copied as a long but sane rise.
    const sane = distance && distance > 120 ? 120 : distance;
    reveal = {
      kind,
      count: reveals.length,
      share: raw.marked ? Math.round((reveals.length / raw.marked) * 100) / 100 : null,
      distance: sane,
      scale: kind === "zoom" ? most(same.map((r) => r.scale)) : null,
      duration: durations.length ? most(durations.map((d) => round(d, 100))) : null,
      easing: most(same.map((r) => r.easing).filter(Boolean)),
      staggered: same.filter((r) => ms(r.delay)).length >= 2,
      images: reveals.filter((r) => /IMG|PICTURE|FIGURE|VIDEO/.test(r.tag)).length,
    };
  }
  const animations = Array.isArray(raw.animations) ? raw.animations : [];
  const loops = animations.filter((a) => a.iterations === "infinite").map((a) => a.name).filter(Boolean);
  const keyframeNames = [...new Set(animations.filter((a) => a.kind === "CSSAnimation").map((a) => a.name))].slice(0, 8);
  const summary = {
    reveal,
    splitHeadings: raw.split ?? 0,
    marquee: raw.marquee ?? 0,
    parallax: raw.parallax ?? 0,
    sticky: raw.sticky ?? 0,
    loops: [...new Set(loops)].slice(0, 6),
    keyframes: keyframeNames,
    floating: raw.floating ?? 0,
    hover: raw.hover ?? null,
    libraries: Array.isArray(raw.libraries) ? raw.libraries.slice(0, 10) : [],
    smooth: Boolean(raw.smooth),
    cursor: Boolean(raw.cursor),
  };
  const anything = reveal || summary.splitHeadings || summary.marquee || summary.parallax || summary.sticky || summary.loops.length || summary.libraries.length || summary.smooth || summary.cursor || (summary.hover?.total ?? 0) > 0;
  return anything ? summary : null;
}

/** The design's motion as plain sentences (for the AI and the logs), or []. */
export function motionFacts(motion) {
  if (!motion) return [];
  const facts = [];
  const r = motion.reveal;
  if (r) {
    const how = { up: `fade in while rising ${r.distance || 40}px`, down: `fade in while dropping ${r.distance || 40}px`, left: `slide in from the right (${r.distance || 60}px) while fading in`, right: `slide in from the left (${r.distance || 60}px) while fading in`, zoom: `fade in while scaling from ${r.scale ?? 0.95}`, blur: "fade in from a blur", clip: "are uncovered by a mask (clip reveal)", fade: "fade in" }[r.kind];
    facts.push(`As you scroll, ${r.count} elements ${how}${r.duration ? ` over about ${(r.duration / 1000).toFixed(1)}s` : ""}${r.easing && r.easing !== "ease" ? ` (easing ${r.easing})` : ""}${r.staggered ? ", one after another (staggered)" : ""}.${r.images ? ` Images reveal too (${r.images}).` : ""}`);
  }
  if (motion.splitHeadings) facts.push(`Headlines are split into words or letters that animate in one by one (${motion.splitHeadings} headline${motion.splitHeadings > 1 ? "s" : ""}).`);
  if (motion.marquee) facts.push("A strip (logos, words or images) scrolls sideways forever: a marquee.");
  if (motion.parallax) facts.push(`Images move slower than the page as you scroll (parallax, ${motion.parallax} image${motion.parallax > 1 ? "s" : ""}).`);
  if (motion.sticky) facts.push(`${motion.sticky} section${motion.sticky > 1 ? "s stay" : " stays"} pinned while the content beside or over it scrolls (sticky).`);
  if (motion.loops?.length) facts.push(`Looping animations keep running (${motion.loops.join(", ")}).`);
  const h = motion.hover;
  if (h?.total) {
    const parts = [h.imageZoom && "images zoom in", h.lift && "cards or buttons move or grow", h.colour && "colours change", h.underline && "links get an animated underline"].filter(Boolean);
    if (parts.length) facts.push(`On hover: ${parts.join(", ")}.`);
  }
  if (motion.smooth) facts.push("Scrolling is smooth (eased).");
  if (motion.cursor) facts.push("A custom cursor (a small circle) follows the mouse.");
  if (motion.libraries?.length) facts.push(`Built with: ${motion.libraries.join(", ")}.`);
  return facts;
}
