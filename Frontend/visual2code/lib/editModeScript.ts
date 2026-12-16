// The visual editor's script, run inside the preview page in edit mode.
// Plain JavaScript in a string (the page is sandboxed and has no bundler):
// keep it ES2019, no imports, no backticks and no dollar-brace (it's a
// template string). It talks to the workspace with postMessage: source
// "v2c-preview" (from the page) and "v2c-editor" (to the page).

/**
 * Runs inside the preview in edit mode:
 * - hover outlines and names an element; a click selects it (Shift+click
 *   adds more); links and buttons do nothing while editing;
 * - a toolbar over the selection offers what works for it;
 * - text is typed in place (double-click or Enter) with bold, italic,
 *   underline, links and colours;
 * - drag to move (Snap: into the layout; Free: exactly where dropped),
 *   resize handles, arrow keys nudge in Free mode;
 * - things from the Add panel are dropped in with the same blue line;
 * - a photo from the computer can be dropped onto an image;
 * - the usual shortcuts (Ctrl+Z/Y/S/C/X/V/D, Delete, Alt+↑/↓, Esc);
 * - popups that cover the page are hidden while editing.
 * Everything is sent to the workspace, which changes the code.
 */
export function editModeScript(attribute: string): string {
  return `<script>${SCRIPT.replace("ATTR_PLACEHOLDER", attribute)}</script>`;
}

const SCRIPT = String.raw`(() => {
  const ATTR = "ATTR_PLACEHOLDER";
  const SEL = "[" + ATTR + "]";
  const OVERLAY = "data-v2c-overlay";
  const NAMES = { h1: "Main heading", h2: "Heading", h3: "Heading", h4: "Small heading", h5: "Small heading", h6: "Small heading", p: "Text", span: "Text", strong: "Bold text", b: "Bold text", em: "Italic text", i: "Italic text", small: "Small text", blockquote: "Quote", a: "Link", button: "Button", img: "Image", picture: "Image", figure: "Picture", video: "Video", iframe: "Map or video", svg: "Icon", nav: "Menu", header: "Header", footer: "Footer", section: "Section", main: "Page", aside: "Side panel", article: "Card", form: "Form", input: "Form field", textarea: "Form field", select: "Form field", label: "Label", ul: "List", ol: "List", li: "List item", table: "Table", div: "Box", hr: "Divider" };
  const nameOf = (el) => { const tag = el.tagName.toLowerCase(); if (tag === "a" && /(^|\s)bg-/.test(el.getAttribute("class") || "")) return "Button"; return NAMES[tag] || "Element"; };
  const post = (data) => parent.postMessage(Object.assign({ source: "v2c-preview" }, data), "*");
  const idOf = (el) => el.getAttribute(ATTR);
  const byId = (id) => (id ? document.querySelector("[" + ATTR + '="' + id + '"]') : null);
  const find = (node) => (node && node.closest ? node.closest(SEL) : null);

  /* ---------------- Overlays ---------------- */
  const box = (style) => { const el = document.createElement("div"); el.setAttribute(OVERLAY, ""); el.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;display:none;border-radius:3px;" + style; return el; };
  const label = (bg) => { const el = document.createElement("div"); el.setAttribute(OVERLAY, ""); el.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;display:none;color:#fff;font:600 11px/1.5 system-ui,sans-serif;padding:0 6px;border-radius:3px;white-space:nowrap;background:" + bg; return el; };
  const hoverBox = box("outline:1px dashed #2563eb;outline-offset:1px;");
  const hoverLabel = label("rgba(37,99,235,.85)");
  const selectBox = box("outline:2px solid #2563eb;outline-offset:1px;");
  const extraBoxes = [];
  const imageDropBox = box("outline:3px dashed #16a34a;outline-offset:-3px;background:rgba(22,163,74,.15);");
  const imageDropLabel = label("#16a34a");
  imageDropLabel.textContent = "Drop to use this photo";
  const dropLine = box("background:#2563eb;border-radius:2px;box-shadow:0 0 0 1px #fff;");
  const insideBox = box("outline:2px solid #2563eb;outline-offset:-2px;background:rgba(37,99,235,.08);");
  const moveTag = label("#1e293b");
  const guideX = box("background:#db2777;border-radius:0;");
  const guideY = box("background:#db2777;border-radius:0;");
  const sizeTag = label("#2563eb");
  const handle = (cursor, mode) => {
    const el = document.createElement("div");
    el.setAttribute(OVERLAY, "");
    el.dataset.v2cHandle = mode;
    el.title = mode === "e" ? "Drag to change the width" : mode === "s" ? "Drag to change the height" : "Drag to resize (photos keep their shape; Shift keeps it for anything)";
    el.style.cssText = "position:fixed;z-index:2147483647;display:none;width:10px;height:10px;margin:-5px 0 0 -5px;background:#fff;border:2px solid #2563eb;border-radius:2px;box-sizing:border-box;cursor:" + cursor + ";";
    return el;
  };
  const handles = { e: handle("ew-resize", "e"), s: handle("ns-resize", "s"), se: handle("nwse-resize", "se") };
  const overlayStyle = document.createElement("style");
  overlayStyle.setAttribute(OVERLAY, "");

  // Toolbars, in shadow roots so the page's styles can't touch them.
  const BAR_CSS = ".bar{display:flex;align-items:center;gap:2px;background:#1e293b;color:#fff;border-radius:8px;padding:3px;box-shadow:0 4px 14px rgba(0,0,0,.25);font:600 12px/1 system-ui,sans-serif}.name{padding:0 8px 0 6px;opacity:.85;white-space:nowrap}button{all:unset;cursor:pointer;min-width:26px;height:26px;padding:0 6px;border-radius:5px;display:inline-flex;align-items:center;justify-content:center;gap:4px;font:600 12px/1 system-ui,sans-serif;color:#fff;white-space:nowrap;box-sizing:border-box}button:hover{background:#334155}button:focus-visible{outline:2px solid #60a5fa}button.main{background:#2563eb}button.main:hover{background:#1d4ed8}button.danger:hover{background:#b91c1c}button.on{background:#475569}.sep{width:1px;height:18px;background:#475569;margin:0 2px}.dot{min-width:18px;width:18px;height:18px;padding:0;border-radius:50%;border:2px solid #fff}";
  const makeBar = (labelText) => {
    const host = document.createElement("div");
    host.setAttribute(OVERLAY, "");
    host.style.cssText = "position:fixed;z-index:2147483647;display:none;";
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = "<style>" + BAR_CSS + "</style><div class='bar' role='toolbar' aria-label='" + labelText + "'></div>";
    return { host: host, bar: shadow.querySelector(".bar") };
  };
  const main = makeBar("Edit the selected element");
  const fmt = makeBar("Format the text");
  const BUTTONS = [
    ["edit-text", "✎ Edit text", "Type new text (Enter, or double-click it)", "text", "main"],
    ["image", "🖼 Replace", "Upload, pick a free photo, or drag one onto it", "image", "main"],
    ["link", "🔗 Link", "Where it goes when clicked", "link", ""],
    ["sep"],
    ["drag", "✥", "Drag to move it anywhere (or drag the element itself)", "drag", ""],
    ["reset", "⤺", "Put it back in its place (undo free moves)", "reset", ""],
    ["up", "↑", "Move up (Alt+↑)", "up", ""],
    ["down", "↓", "Move down (Alt+↓)", "down", ""],
    ["duplicate", "⧉", "Duplicate (Ctrl+D)", "remove", ""],
    ["delete", "🗑", "Delete (Del)", "remove", "danger"],
    ["parent", "⬑", "Select the box around it (Shift+Enter)", "parent", ""],
    ["sep"],
    ["ask", "✨ AI", "Ask the AI to change it", "ask", ""],
  ];
  const MULTI_BUTTONS = [
    ["row", "⇆ Row", "Put them side by side in a new row", "group", ""],
    ["column", "⇅ Column", "Stack them in a new column", "group", ""],
    ["sep"],
    ["duplicate", "⧉", "Duplicate them (Ctrl+D)", "any", ""],
    ["delete", "🗑", "Delete them (Del)", "any", "danger"],
  ];

  /* ---------------- State ---------------- */
  let caps = {};
  let texts = new Set();
  let rich = new Set();
  let brand = [];
  let room = {};
  let movable = new Set();
  let free = new Set();
  let holders = new Set();
  let hovered = null;
  let selectedId = null;
  let extra = [];
  let editing = null; // { el, html, before, nodes }
  let imageDropTarget = null;
  let testing = false;
  let freeMode = false;
  let drag = null;
  let resize = null;
  let ignoreClick = false;
  let restored = false;
  let layersOn = false;
  let hiddenIds = [];

  /* ---------------- Popups ---------------- */
  // Popups (a sign-up box, a sale banner, a cookie bar, a <dialog>…) cover
  // the page, can't be closed while clicks select things, and every rebuild
  // or timer opens them again. While editing they're hidden the moment they
  // appear (before they're even drawn), along with what they do to the page:
  // scroll locks, a frozen page (inert, pointer-events:none), blocked mouse
  // wheel, focus traps that steal the cursor. The workspace can ask to show
  // one to edit it; Test shows everything as a visitor sees it.
  const POPUP = "data-v2c-popup";
  overlayStyle.textContent = "[" + POPUP + "=hidden],[data-v2c-hide]{display:none !important}html.v2c-unlock,html.v2c-unlock body{overflow:auto !important;pointer-events:auto !important;touch-action:auto !important}html.v2c-unlock body{position:static !important}";
  const PROMO = /cookie|consent|privacy|gdpr|subscribe|newsletter|sign ?up|offer|discount|% ?off|\bsale\b|\bdeal|coupon|promo|free shipping|limited|don.?t miss|exclusive|giveaway|claim/i;
  const DIALOGS = "dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]";
  let shownPopups = new Set();
  let sentPopups = "";
  const popups = new Set(); // every popup found (hidden by us, or shown to edit)
  const unInerted = new Set(); // elements a popup made inert, freed while editing
  let unlocked = false;
  const area = (r) => {
    const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
    return w > 0 && h > 0 ? w * h : 0;
  };
  // Whether it's what you'd see (and click) at some point of its box.
  const onTop = (el, r) => {
    const left = Math.max(r.left, 0), right = Math.min(r.right, innerWidth), top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight);
    const pts = [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]];
    for (const p of pts) {
      const hit = document.elementFromPoint(left + (right - left) * p[0], top + (bottom - top) * p[1]);
      if (hit && (el === hit || el.contains(hit))) return true;
    }
    return false;
  };
  // A see-through wrapper (pointer-events:none) counts by the solid box inside it.
  const solidPart = (el) => {
    const kids = el.querySelectorAll("*");
    for (let i = 0; i < kids.length && i < 60; i++) {
      const k = kids[i];
      if (getComputedStyle(k).pointerEvents !== "none" && area(k.getBoundingClientRect()) >= innerWidth * innerHeight * 0.03) return k;
    }
    return null;
  };
  const isBackdrop = (st) => {
    if (st.backdropFilter && st.backdropFilter !== "none") return true;
    const m = /rgba?\(([^)]+)\)/.exec(st.backgroundColor);
    const alpha = m ? (m[1].split(",")[3] === undefined ? 1 : parseFloat(m[1].split(",")[3])) : 1;
    return alpha > 0.04 && alpha < 0.97;
  };
  const isPopup = (el) => {
    if (el.nodeType !== 1 || el === document.body || el === document.documentElement || el.hasAttribute(OVERLAY) || el.hasAttribute("data-v2c-hide")) return false;
    if (el.closest("[" + OVERLAY + "]")) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden") return false;
    const dialog = el.matches(DIALOGS);
    let r = el.getBoundingClientRect();
    if (dialog) return area(r) > 0;
    // Popups are fixed to the screen (page parts like a hero's overlay scroll with the page).
    if (st.position !== "fixed" || Number(st.zIndex) < 0) return false;
    let target = el;
    if (st.pointerEvents === "none") { target = solidPart(el); if (!target) return false; r = target.getBoundingClientRect(); }
    // Invisible: only while it's fading in.
    if (Number(st.opacity) === 0 && !/[1-9]/.test(st.transitionDuration) && !/[1-9]/.test(st.animationDuration)) return false;
    const share = area(r) / (innerWidth * innerHeight);
    if (share === 0) return false;
    const cx = (r.left + r.right) / 2, cy = (r.top + r.bottom) / 2;
    const tag = el.tagName;
    const centred = share >= 0.03 && Math.abs(cx - innerWidth / 2) <= innerWidth * 0.15 && Math.abs(cy - innerHeight / 2) <= innerHeight * 0.25 && r.top > 4 && r.bottom < innerHeight - 4;
    // A bar or box with an offer, a cookie notice… (not a menu: menus are mostly links).
    const promo = share >= 0.015 && tag !== "HEADER" && tag !== "NAV" && !el.querySelector("nav") && el.querySelectorAll("a").length < 3
      && (el.textContent || "").length < 800 && PROMO.test(el.textContent || "");
    // A full-screen layer: with something in it, or a dimmed/blurred backdrop (a plain
    // solid or see-through layer with nothing in it is the site's background).
    const big = r.width >= innerWidth * 0.6 && r.height >= innerHeight * 0.5 && (hasContent(el) || isBackdrop(st));
    if (!(big || centred || promo)) return false;
    return onTop(target, r);
  };
  // Worth naming in the workspace (a backdrop alone isn't).
  const hasContent = (el) => Boolean((el.textContent || "").trim() || el.querySelector("img,video,iframe,svg,picture"));
  const popupKey = (el, index) => el.getAttribute(ATTR) || (el.querySelector(SEL) || el).getAttribute(ATTR) || "popup-" + index;
  const popupLabel = (el) => {
    const title = el.querySelector("h1,h2,h3,h4,strong,p");
    const text = (title ? title.textContent : el.textContent || "").replace(/\s+/g, " ").trim();
    return text ? text.slice(0, 40) : "Popup";
  };
  // Hides or shows each popup and keeps the page usable. Keeps the scroll spot.
  const settle = () => {
    const x = scrollX, y = scrollY;
    for (const el of Array.from(popups)) if (!el.isConnected) popups.delete(el);
    const list = Array.from(popups).filter((el) => !Array.from(popups).some((o) => o !== el && o.contains(el)));
    const named = list.filter(hasContent);
    const items = named.map((el, index) => ({ el: el, key: popupKey(el, index), label: popupLabel(el) }));
    const anyShown = items.some((item) => shownPopups.has(item.key));
    const showEl = (el) => {
      if (el.getAttribute(POPUP) !== "shown") el.setAttribute(POPUP, "shown");
      // Back to the page's own inline display.
      if (el.v2cDisplay) { const d = el.v2cDisplay; el.v2cDisplay = null; if (d[0]) el.style.setProperty("display", d[0], d[1]); else el.style.removeProperty("display"); }
      if (el.v2cClosed) { el.v2cClosed = false; try { el.show(); } catch (e) {} }
    };
    const hideEl = (el) => {
      if (el.tagName === "DIALOG" && el.open) { el.close(); el.v2cClosed = true; }
      if (el.getAttribute(POPUP) !== "hidden") el.setAttribute(POPUP, "hidden");
      // Inline and !important: no stylesheet of the page can show it again.
      if (!(el.style.getPropertyValue("display") === "none" && el.style.getPropertyPriority("display") === "important")) {
        if (!el.v2cDisplay) el.v2cDisplay = [el.style.getPropertyValue("display"), el.style.getPropertyPriority("display")];
        el.style.setProperty("display", "none", "important");
      }
    };
    for (const el of list) {
      const item = items.find((i) => i.el === el);
      const show = testing || (item ? shownPopups.has(item.key) : anyShown);
      if (show) showEl(el); else hideEl(el);
    }
    setUnlocked(!testing && list.length > 0);
    if (scrollX !== x || scrollY !== y) scrollTo(x, y);
    const report = items.filter((i) => i.el.getAttribute(POPUP) === "hidden" || i.el.getClientRects().length > 0)
      .map((i) => ({ key: i.key, label: i.label, shown: testing || shownPopups.has(i.key) }));
    const summary = JSON.stringify(report);
    if (summary !== sentPopups) { sentPopups = summary; post({ type: "popups", items: report }); }
  };
  // What a popup does to the rest of the page, undone while editing (redone in Test).
  const setUnlocked = (on) => {
    if (on) {
      for (const el of document.querySelectorAll("[inert]")) if (!el.closest("[" + POPUP + "]")) { el.removeAttribute("inert"); unInerted.add(el); }
    } else if (testing) {
      for (const el of unInerted) if (el.isConnected) el.setAttribute("inert", "");
      unInerted.clear();
    }
    if (on === unlocked) return;
    unlocked = on;
    const body = document.body;
    // A page locked with "position:fixed; top:-Npx" goes back to where it was.
    const lockedTop = on && body && getComputedStyle(body).position === "fixed" ? -parseFloat(body.style.top || "0") : 0;
    document.documentElement.classList.toggle("v2c-unlock", on);
    if (lockedTop > 0) scrollTo(0, lockedTop);
  };
  // Scroll locks and focus traps listen on the document: stop them first.
  for (const type of ["wheel", "touchmove", "focusin", "focusout"]) {
    addEventListener(type, (event) => { if (unlocked) event.stopPropagation(); }, { capture: true, passive: true });
  }
  // Checks some elements (just changed, or all of them).
  const check = (els) => {
    let found = false;
    for (const el of els) {
      if (popups.has(el)) continue;
      if (el.parentElement && el.parentElement.closest("[" + POPUP + "]")) continue;
      if (isPopup(el)) { popups.add(el); found = true; }
    }
    return found;
  };
  const candidate = (el) => {
    if (popups.has(el) || el.hasAttribute(OVERLAY)) return false;
    return getComputedStyle(el).position === "fixed";
  };
  const dialogsNow = () => Array.prototype.filter.call(document.querySelectorAll(DIALOGS), (el) => !popups.has(el));
  // The whole page at once: on load, and when a class on the page or body changes.
  const scanPopups = () => {
    if (!document.body) return;
    const all = document.body.getElementsByTagName("*");
    const els = dialogsNow();
    for (let i = 0; i < all.length && i < 20000; i++) if (candidate(all[i])) els.push(all[i]);
    check(els);
    settle();
  };
  // A safety net for popups that appear without a change to the page (a CSS
  // delay, a media query): the whole page in small slices while the browser
  // is idle, so it never holds up a frame.
  let sweep = null;
  const sweepStep = (deadline) => {
    const sw = sweep;
    if (!sw) return;
    const until = performance.now() + (deadline && deadline.timeRemaining ? Math.max(2, Math.min(8, deadline.timeRemaining() - 1)) : 4);
    while (sw.i < sw.all.length && performance.now() < until) { const el = sw.all[sw.i++]; if (candidate(el)) sw.found.push(el); }
    if (sw.i < sw.all.length && sw.i < 20000) { idle(sweepStep); return; }
    sweep = null;
    if (testing || !document.body) return;
    check(sw.found.concat(dialogsNow()));
    settle();
  };
  const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 500 }) : setTimeout(fn, 16));
  const sweepPopups = () => {
    if (sweep || testing || !document.body) return;
    sweep = { all: document.body.getElementsByTagName("*"), i: 0, found: [] };
    idle(sweepStep);
  };
  // Changes the moment they happen (before the page is drawn): a popup never flashes.
  const quickCheck = (records) => {
    const els = [];
    const add = (el, deep) => {
      if (el.nodeType !== 1 || el === document.body || el === document.documentElement || el.hasAttribute(OVERLAY)) return;
      els.push(el);
      if (deep) { const kids = el.getElementsByTagName("*"); for (let i = 0; i < kids.length && i < 150; i++) els.push(kids[i]); }
    };
    for (const r of records) {
      if (els.length > 600) break;
      if (r.type === "childList") r.addedNodes.forEach((n) => add(n, true));
      else if (r.attributeName === "inert") { if (unlocked && r.target.hasAttribute("inert") && !r.target.closest("[" + POPUP + "]")) { r.target.removeAttribute("inert"); unInerted.add(r.target); } }
      else add(r.target, true);
    }
    // New popups, ones gone, or ones the page re-rendered (lost how we hid them).
    if (check(els) || Array.from(popups).some((el) => !el.isConnected || !el.hasAttribute(POPUP) || (el.getAttribute(POPUP) === "hidden" && el.style.getPropertyPriority("display") !== "important"))) settle();
  };

  /* ---------------- Layers ---------------- */
  // The page's elements as a tree for the Layers panel (only while it's open).
  let sentLayers = "";
  const layerText = (el) => {
    if (el.tagName === "IMG") return el.getAttribute("alt") || "";
    // Words from separate parts with a space between ("Card A First card"), cheaply.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let out = "";
    while (out.length < 60 && walker.nextNode()) { const t = walker.currentNode.nodeValue.trim(); if (t) out += (out ? " " : "") + t; }
    return out.replace(/\s+/g, " ").slice(0, 40);
  };
  const buildLayers = () => {
    let count = 0;
    const walk = (node, out, depth) => {
      for (const child of node.children) {
        if (count > 3000) return;
        if (child.hasAttribute(OVERLAY)) continue;
        if (child.hasAttribute(ATTR)) {
          count += 1;
          const item = { id: idOf(child), n: nameOf(child), t: layerText(child), h: child.getClientRects().length === 0 ? 1 : 0, c: [] };
          out.push(item);
          if (depth < 60) walk(child, item.c, depth + 1);
        } else if (depth < 80) walk(child, out, depth + 1);
      }
    };
    const tree = [];
    if (document.body) walk(document.body, tree, 0);
    return tree;
  };
  const sendLayers = () => {
    if (!layersOn) return;
    const tree = buildLayers();
    const json = JSON.stringify(tree);
    if (json !== sentLayers) { sentLayers = json; post({ type: "layers", tree: tree }); }
  };
  const applyHidden = () => {
    for (const el of document.querySelectorAll("[data-v2c-hide]")) if (hiddenIds.indexOf(idOf(el)) < 0) el.removeAttribute("data-v2c-hide");
    for (const id of hiddenIds) { const el = byId(id); if (el && !el.hasAttribute("data-v2c-hide")) el.setAttribute("data-v2c-hide", ""); }
  };

  // One watcher for page changes (not our own overlays): popups, layers, hidden layers.
  let watchTimer = 0;
  let lastFull = 0;
  const onlyUnlock = (r) => r.target === document.documentElement && r.attributeName === "class"
    && (r.oldValue || "").split(/\s+/).filter((c) => c && c !== "v2c-unlock").join(" ") === r.target.className.split(/\s+/).filter((c) => c && c !== "v2c-unlock").join(" ");
  const ours_ = (r) => r.target.nodeType === 1 && (r.target.hasAttribute(OVERLAY) || r.attributeName === POPUP || r.attributeName === "data-v2c-hide" || onlyUnlock(r)
    || (drag && drag.els && drag.els.indexOf(r.target) >= 0) || (resize && r.target === resize.el) || (editing && editing.el.contains(r.target)));
  new MutationObserver((records) => {
    const page = records.filter((r) => !ours_(r));
    if (page.length === 0) return;
    if (!testing) {
      // A class on the page or body can open a popup anywhere: look at everything now.
      if (page.some((r) => r.type === "attributes" && (r.target === document.documentElement || r.target === document.body) && r.attributeName !== "inert")) {
        // At once (no flash), but at most twice a second: some pages change these while scrolling.
        if (performance.now() - lastFull > 500) { lastFull = performance.now(); scanPopups(); } else sweepPopups();
      }
      else quickCheck(page);
    }
    clearTimeout(watchTimer);
    watchTimer = setTimeout(() => { applyHidden(); sendLayers(); schedule(); }, 150);
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "open", "hidden", "inert", "role", "aria-modal"], attributeOldValue: true });
  addEventListener("DOMContentLoaded", () => { scanPopups(); applyHidden(); sendLayers(); });
  addEventListener("load", scanPopups);
  // Fades and slide-ins: look again when they start and end.
  for (const type of ["transitionend", "animationstart", "animationend"]) {
    addEventListener(type, (event) => { if (!testing && event.target.nodeType === 1 && !event.target.hasAttribute(OVERLAY)) { if (check([event.target])) settle(); } }, true);
  }
  setInterval(() => { if (!drag && !resize && !editing && !document.hidden) sweepPopups(); }, 1500);

  /* ---------------- Drawing ---------------- */
  const mount = () => {
    if (!main.host.isConnected) {
      document.documentElement.append(overlayStyle, hoverBox, hoverLabel, selectBox, imageDropBox, imageDropLabel, dropLine, insideBox, moveTag, guideX, guideY, sizeTag, handles.e, handles.s, handles.se, main.host, fmt.host);
    }
  };
  const place = (overlay, el) => {
    // Not drawn (hidden popup or layer, closed menu): nothing to outline.
    if (!el || !el.isConnected || el.getClientRects().length === 0) { overlay.style.display = "none"; return null; }
    const r = el.getBoundingClientRect();
    Object.assign(overlay.style, { display: "block", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
    return r;
  };
  const tag = (lbl, r, text) => {
    if (!r) { lbl.style.display = "none"; return; }
    if (text !== undefined) lbl.textContent = text;
    Object.assign(lbl.style, { display: "block", left: Math.max(0, r.left) + "px", top: Math.max(0, r.top - 20) + "px" });
  };
  const selected = () => byId(selectedId);
  const selectedEls = () => [selectedId].concat(extra).map(byId).filter(Boolean);
  const placeBar = (host, r, below) => {
    host.style.display = "block";
    const w = host.offsetWidth || 200, h = host.offsetHeight || 32;
    // Above it; with no room there, inside its top-right corner (never over the next element).
    const above = r.top - h - 6 >= 0;
    const top = below ? Math.min(innerHeight - h - 4, r.bottom + 6) : above ? r.top - h - 6 : Math.max(0, r.top) + 4;
    const left = above || below ? r.left : r.right - w - 4;
    Object.assign(host.style, { left: Math.max(4, Math.min(innerWidth - w - 4, left)) + "px", top: Math.max(0, Math.min(innerHeight - h, top)) + "px" });
  };
  let frameWanted = 0;
  const schedule = () => { if (!frameWanted) frameWanted = requestAnimationFrame(draw); };
  const ALL = () => [hoverBox, hoverLabel, selectBox, imageDropBox, imageDropLabel, dropLine, insideBox, moveTag, guideX, guideY, sizeTag, handles.e, handles.s, handles.se, main.host, fmt.host].concat(extraBoxes);
  const draw = () => {
    frameWanted = 0;
    mount();
    if (testing) { for (const el of ALL()) el.style.display = "none"; return; }
    const sel = selected();
    const busy = Boolean((drag && drag.on) || resize);
    const hov = hovered && hovered !== sel && !editing && !busy && hovered.isConnected ? hovered : null;
    tag(hoverLabel, place(hoverBox, hov), hov ? nameOf(hov) : "");
    const r = place(selectBox, sel);
    selectBox.style.outlineColor = editing ? "#16a34a" : "#2563eb";
    // The others selected with Shift+click.
    const others = extra.map(byId);
    while (extraBoxes.length < others.length) { const b = box("outline:2px solid #2563eb;outline-offset:1px;"); extraBoxes.push(b); document.documentElement.append(b); }
    extraBoxes.forEach((b, i) => place(b, others[i] || null));
    if (r && !editing && !busy) placeBar(main.host, r, false); else main.host.style.display = "none";
    if (editing && r) placeBar(fmt.host, r, r.top < 44); else fmt.host.style.display = "none";
    // Resize handles on a single selection.
    const showHandles = Boolean(r) && (Boolean(resize) || (caps.resize && extra.length === 0 && !editing && !(drag && drag.on)));
    for (const mode of ["e", "s", "se"]) {
      const h = handles[mode];
      if (!showHandles || (resize && resize.mode !== mode)) { h.style.display = "none"; continue; }
      const x = mode === "s" ? r.left + r.width / 2 : r.right;
      const y = mode === "e" ? r.top + r.height / 2 : r.bottom;
      Object.assign(h.style, { display: "block", left: x + "px", top: y + "px" });
    }
    if (resize && r) tag(sizeTag, { left: r.left, top: r.bottom + 26 }, resize.text); else sizeTag.style.display = "none";
    tag(imageDropLabel, place(imageDropBox, imageDropTarget));
    drawDrop();
  };

  const renderBar = () => {
    const bar = main.bar;
    bar.textContent = "";
    const sel = selected();
    if (!sel) return;
    const multi = extra.length > 0;
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = multi ? (extra.length + 1) + " selected" : nameOf(sel);
    bar.append(name);
    let lastSep = true;
    for (const [action, text, title, cap, kind] of multi ? MULTI_BUTTONS : BUTTONS) {
      if (action === "sep") { if (!lastSep) { const s = document.createElement("span"); s.className = "sep"; bar.append(s); lastSep = true; } continue; }
      if (!multi && !caps[cap]) continue;
      if (multi && cap === "group" && !caps.multiEdit) continue;
      if (multi && cap === "any" && !caps.multiEdit) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.title = title;
      b.setAttribute("aria-label", title);
      if (kind) b.className = kind;
      if (action === "drag") {
        b.style.cursor = "grab";
        b.addEventListener("mousedown", (event) => { event.stopPropagation(); event.preventDefault(); const s = selected(); if (s) startDrag(s, event, true); });
        b.addEventListener("click", (event) => { event.stopPropagation(); event.preventDefault(); });
      } else b.addEventListener("click", (event) => { event.stopPropagation(); event.preventDefault(); act(action); });
      bar.append(b);
      lastSep = false;
    }
    if (lastSep && bar.lastChild && bar.lastChild.className === "sep") bar.lastChild.remove();
  };

  const select = (id, fromPage, add) => {
    if (editing) finish(true);
    if (add && id) {
      if (id === selectedId) { selectedId = extra.shift() || null; }
      else if (extra.indexOf(id) >= 0) extra = extra.filter((x) => x !== id);
      else if (!selectedId) selectedId = id;
      else extra.push(id);
    } else { selectedId = id; extra = []; }
    if (fromPage) post({ type: "select", id: selectedId, ids: extra });
    renderBar();
    schedule();
  };
  const ours = (event) => { const path = event.composedPath(); return path.includes(main.host) || path.includes(fmt.host) || (event.target && event.target.dataset && event.target.dataset.v2cHandle); };

  /* ---------------- Typing, with formatting ---------------- */
  const SAFE = /^(https?:\/\/|mailto:|tel:|\/|#)/i;
  const hex = (value) => {
    if (!value) return undefined;
    if (/^#[0-9a-f]{3,8}$/i.test(value)) return value.toLowerCase();
    const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value);
    return m ? "#" + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, "0")).join("") : undefined;
  };
  // The typed text as plain strings and inline tags (the workspace writes the code).
  const serialize = (node) => {
    const out = [];
    node.childNodes.forEach((n) => {
      if (n.nodeType === 3) { const t = n.nodeValue.replace(/\s+/g, " "); if (t) out.push(t); return; }
      if (n.nodeType !== 1 || n.hasAttribute(OVERLAY)) return;
      const t = n.tagName.toLowerCase();
      if (t === "br") { out.push({ tag: "br", children: [] }); return; }
      if (t === "div" || t === "p") { if (out.length) out.push({ tag: "br", children: [] }); out.push.apply(out, serialize(n)); return; }
      const item = { tag: t === "font" ? "span" : t, children: serialize(n) };
      const cls = n.getAttribute("class");
      if (cls && t !== "font") item.cls = cls;
      if (t === "a") item.href = n.getAttribute("href") || "";
      const color = t === "font" ? hex(n.getAttribute("color")) : n.style && n.style.color ? hex(n.style.color) : undefined;
      if (color) item.color = color;
      out.push(item);
    });
    return out;
  };
  const trimNodes = (nodes) => {
    const out = [];
    for (const n of nodes) {
      if (typeof n === "string" && typeof out[out.length - 1] === "string") out[out.length - 1] += n;
      else out.push(n);
    }
    if (typeof out[0] === "string") out[0] = out[0].replace(/^\s+/, "");
    if (typeof out[out.length - 1] === "string") out[out.length - 1] = out[out.length - 1].replace(/\s+$/, "");
    return out.filter((n) => n !== "");
  };
  const COLORS = ["#000000", "#ffffff", "#dc2626", "#f59e0b", "#059669", "#2563eb"];
  let prompting = false;
  const renderFmt = () => {
    const bar = fmt.bar;
    bar.textContent = "";
    const linkOk = editing && editing.el.tagName !== "A";
    const items = [["bold", "B", "Bold (Ctrl+B)"], ["italic", "I", "Italic (Ctrl+I)"], ["underline", "U", "Underline (Ctrl+U)"]].concat(linkOk ? [["link", "🔗", "Link (Ctrl+K)"], ["unlink", "⛓", "Remove link"]] : []).concat([["clear", "Tx", "Clear formatting"]]);
    for (const [cmd, text, title] of items) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.title = title;
      b.setAttribute("aria-label", title);
      if (cmd === "bold") b.style.fontWeight = "800";
      if (cmd === "italic") b.style.fontStyle = "italic";
      if (cmd === "underline") b.style.textDecoration = "underline";
      b.addEventListener("mousedown", (event) => { event.preventDefault(); event.stopPropagation(); format(cmd); });
      bar.append(b);
    }
    const s = document.createElement("span"); s.className = "sep"; bar.append(s);
    const colors = brand.concat(COLORS.filter((c) => brand.indexOf(c) < 0)).slice(0, 9);
    for (const c of colors) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "dot";
      b.style.background = c;
      b.title = "Colour " + c;
      b.setAttribute("aria-label", "Text colour " + c);
      b.addEventListener("mousedown", (event) => { event.preventDefault(); event.stopPropagation(); format("color", c); });
      bar.append(b);
    }
  };
  const format = (cmd, value) => {
    if (!editing) return;
    editing.el.focus();
    if (cmd === "bold" || cmd === "italic" || cmd === "underline") document.execCommand(cmd);
    else if (cmd === "unlink") document.execCommand("unlink");
    else if (cmd === "clear") { document.execCommand("removeFormat"); document.execCommand("unlink"); }
    else if (cmd === "color") document.execCommand("foreColor", false, value);
    else if (cmd === "link") {
      const s = getSelection();
      const range = s.rangeCount ? s.getRangeAt(0).cloneRange() : null;
      if (!range || range.collapsed) { post({ type: "action", action: "select-words" }); return; }
      prompting = true;
      const url = prompt("Link address: https://…, /page, #section, mailto: or tel:", "https://");
      prompting = false;
      editing.el.focus();
      s.removeAllRanges();
      s.addRange(range);
      if (url && SAFE.test(url.trim())) document.execCommand("createLink", false, url.trim());
      else if (url) post({ type: "action", action: "bad-link" });
    }
  };
  const startEdit = () => {
    const el = selected();
    if (!el || extra.length || editing || !(texts.has(selectedId) || rich.has(selectedId))) return;
    editing = { el: el, html: el.innerHTML, before: JSON.stringify(trimNodes(serialize(el))) };
    el.setAttribute("contenteditable", "true");
    el.setAttribute("spellcheck", "true");
    try { document.execCommand("styleWithCSS", false, false); } catch (e) {}
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(range);
    renderFmt();
    post({ type: "typing", on: true });
    schedule();
  };
  const finish = (save) => {
    const e = editing;
    if (!e) return;
    editing = null;
    const el = e.el;
    el.removeAttribute("contenteditable");
    el.removeAttribute("spellcheck");
    const nodes = trimNodes(serialize(el));
    const changed = JSON.stringify(nodes) !== e.before;
    const empty = !nodes.some((n) => typeof n !== "string" || n.trim());
    if (!save || empty) {
      if (changed) { el.innerHTML = e.html; post({ type: "action", action: "reload" }); }
    } else if (changed) {
      const id = idOf(el);
      if (texts.has(id) && nodes.every((n) => typeof n === "string")) post({ type: "text", id: id, value: nodes.join("").replace(/\s+/g, " ").trim() });
      else post({ type: "rich", id: id, nodes: nodes });
    }
    post({ type: "typing", on: false });
    schedule();
  };
  // On the window: it runs even when a popup's focus trap is being kept out.
  addEventListener("focusout", (event) => { if (editing && !prompting && event.target === editing.el) finish(true); }, true);
  document.addEventListener("paste", (event) => {
    if (!editing) return;
    event.preventDefault();
    const text = (event.clipboardData && event.clipboardData.getData("text/plain")) || "";
    document.execCommand("insertText", false, text.replace(/\s+/g, " "));
  }, true);

  /* ---------------- Moving ---------------- */
  // Snap: a blue line shows where it lands in the layout (before or after
  // another element, or a box when it goes into an empty one); the code is
  // reordered so the page works on every screen. Free: it follows the
  // mouse and stays exactly where it's dropped (tablets and computers),
  // with pink guides to line it up. Several selected things move together.
  const canMoveEl = (el) => Boolean(el) && movable.has(idOf(el)) && !/^(HTML|BODY|HEAD)$/.test(el.tagName);
  const translateOf = (el) => {
    const t = getComputedStyle(el).translate;
    if (/%/.test(t)) return null;
    const parts = !t || t === "none" ? [] : t.split(" ");
    return { x: parseFloat(parts[0]) || 0, y: parseFloat(parts[1]) || 0 };
  };
  const startDrag = (el, event, now) => {
    if (!canMoveEl(el)) { if (now) post({ type: "action", action: "cant-drag" }); return; }
    const group = el === selected() && extra.length ? [el].concat(extra.map(byId).filter((x) => x && canMoveEl(x))) : [el];
    const narrow = freeMode && innerWidth < 768;
    drag = { el: el, els: group, ids: group.map(idOf), x: event.clientX, y: event.clientY, px: event.clientX, py: event.clientY, on: false, target: null, position: null, free: freeMode && !narrow, narrow: narrow, axis: new Map() };
    if (now) begin();
  };
  const begin = () => {
    drag.on = true;
    if (drag.narrow) post({ type: "action", action: "free-narrow" });
    if (drag.free) {
      drag.bases = [];
      for (const el of drag.els) {
        const t = translateOf(el);
        if (!t) { post({ type: "action", action: "cant-free" }); drag = null; return; }
        const inline = getComputedStyle(el).display === "inline";
        if (inline) el.style.setProperty("display", "inline-block", "important");
        drag.bases.push({ el: el, x: t.x, y: t.y, inline: inline });
      }
      drag.base = drag.el.getBoundingClientRect();
      // Edges and centres to line up with: the box around it and its neighbours.
      const others = [];
      const parentEl = drag.el.parentElement;
      if (parentEl) {
        others.push(parentEl.getBoundingClientRect());
        for (const sib of parentEl.children) if (drag.els.indexOf(sib) < 0 && sib.hasAttribute(ATTR)) others.push(sib.getBoundingClientRect());
      }
      drag.lines = { x: [], y: [] };
      for (const r of others) { drag.lines.x.push(r.left, r.left + r.width / 2, r.right); drag.lines.y.push(r.top, r.top + r.height / 2, r.bottom); }
      drag.scroll0 = scrollY;
      drag.dx = 0;
      drag.dy = 0;
    } else for (const el of drag.els) el.style.setProperty("opacity", "0.35", "important");
    document.documentElement.style.setProperty("cursor", "grabbing", "important");
    document.documentElement.style.setProperty("user-select", "none", "important");
    if (drag.ids.indexOf(selectedId) < 0) select(drag.ids[0], true);
    schedule();
  };
  const endDrag = (drop) => {
    const d = drag;
    drag = null;
    if (!d) return;
    if (d.on) {
      document.documentElement.style.removeProperty("cursor");
      document.documentElement.style.removeProperty("user-select");
      ignoreClick = true;
      setTimeout(() => { ignoreClick = false; }, 80);
      if (d.insert) { /* handled by the drop event */ }
      else if (d.free) {
        if (drop && (d.dx || d.dy)) post({ type: "nudge", items: d.bases.map((b) => ({ id: idOf(b.el), x: Math.round(b.x + d.dx), y: Math.round(b.y + d.dy), inline: b.inline })) });
        else for (const b of d.bases) { b.el.style.removeProperty("translate"); if (b.inline) b.el.style.removeProperty("display"); }
      } else {
        for (const el of d.els) el.style.removeProperty("opacity");
        if (drop && d.target) {
          // Show it there at once; the rebuilt page follows.
          try {
            if (d.position === "before") for (const el of d.els) d.target.before(el);
            else if (d.position === "after") { let ref = d.target; for (const el of d.els) { ref.after(el); ref = el; } }
            else for (const el of d.els) d.target.append(el);
          } catch (e) {}
          post({ type: "move-to", id: d.ids[0], others: d.ids.slice(1), target: idOf(d.target), position: d.position });
        }
      }
    }
    schedule();
  };
  // Elements laid out side by side (a row of cards, menu links) use left/right.
  const sideBySide = (el) => {
    const cache = drag && drag.axis;
    if (cache && cache.has(el)) return cache.get(el);
    let across = false;
    const parentEl = el.parentElement;
    if (parentEl) {
      const st = getComputedStyle(parentEl);
      if (st.display.indexOf("flex") >= 0) across = st.flexDirection.indexOf("column") !== 0;
      else {
        const r = el.getBoundingClientRect();
        for (const sib of [el.previousElementSibling, el.nextElementSibling]) {
          if (!sib) continue;
          const s = sib.getBoundingClientRect();
          if (s.width && Math.abs(s.top - r.top) < Math.min(r.height, s.height) / 2) across = true;
        }
      }
    }
    if (cache) cache.set(el, across);
    return across;
  };
  // Code that shows data stays in its group; plain markup (and new things) goes anywhere.
  const fits = (r) => drag.insert || drag.ids.every((id) => free.has(id) || room[id] === r);
  const canInside = (el) => { const id = idOf(el); return holders.has(id) && fits(movable.has(id) ? room[id] : id); };
  const canBeside = (el) => { const id = idOf(el); return movable.has(id) && fits(room[id]); };
  const isDragged = (el) => drag.els && drag.els.some((d) => d === el || d.contains(el));
  const half = (el, x, y) => {
    const r = el.getBoundingClientRect();
    return sideBySide(el) ? (x < r.left + r.width / 2 ? "before" : "after") : (y < r.top + r.height / 2 ? "before" : "after");
  };
  const nearest = (list, x, y) => {
    let best = null, bestDist = Infinity;
    for (const kid of list) {
      if (isDragged(kid) || !canBeside(kid)) continue;
      const k = kid.getBoundingClientRect();
      if (!k.width && !k.height) continue;
      const dx = Math.max(k.left - x, 0, x - k.right), dy = Math.max(k.top - y, 0, y - k.bottom);
      const dist = dx * dx + dy * dy;
      if (dist < bestDist) { best = kid; bestDist = dist; }
    }
    return best;
  };
  const dropAt = (x, y) => {
    let el = find(document.elementFromPoint(x, y));
    while (el) {
      if (isDragged(el)) { el = find(drag.el.parentElement); continue; }
      const r = el.getBoundingClientRect();
      const across = sideBySide(el);
      const edge = across ? Math.min(x - r.left, r.right - x) : Math.min(y - r.top, r.bottom - y);
      const size = across ? r.width : r.height;
      // A box with things in it: only its rim means "next to it". A box with just text: its outer thirds.
      const kids = Array.prototype.filter.call(el.children, (kid) => kid.hasAttribute(ATTR) && !isDragged(kid));
      const rim = kids.length ? 10 : size / 3;
      if (canBeside(el) && (edge < rim || !canInside(el))) return { target: el, position: half(el, x, y) };
      if (canInside(el)) {
        // In a box: next to the closest thing in it (exact spot), or into it when it's empty.
        const best = nearest(kids, x, y);
        return best ? { target: best, position: half(best, x, y) } : { target: el, position: "inside" };
      }
      el = find(el.parentElement);
    }
    // Over empty page space: next to the closest top-level part of the page.
    const best = nearest(Array.prototype.filter.call(document.querySelectorAll(SEL), (e) => !find(e.parentElement)), x, y);
    return best ? { target: best, position: half(best, x, y) } : null;
  };
  const SNAP = 6;
  const moveFree = () => {
    const scrolled = scrollY - drag.scroll0;
    let dx = drag.px - drag.x, dy = drag.py - drag.y + scrolled;
    const b = drag.base;
    let gx = null, gy = null;
    const snap = (values, lines) => { for (const line of lines) for (const v of values) if (Math.abs(line - v) <= SNAP) return { shift: line - v, at: line }; return null; };
    const sx = snap([b.left + dx, b.left + b.width / 2 + dx, b.right + dx], drag.lines.x);
    if (sx) { dx += sx.shift; gx = sx.at; }
    const top = b.top - scrolled;
    const sy = snap([top + dy, top + b.height / 2 + dy, top + b.height + dy], drag.lines.y.map((v) => v - scrolled));
    if (sy) { dy += sy.shift; gy = sy.at; }
    drag.dx = dx;
    drag.dy = dy;
    for (const base of drag.bases) base.el.style.setProperty("translate", (base.x + dx) + "px " + (base.y + dy) + "px", "important");
    guideX.style.display = gx === null ? "none" : "block";
    if (gx !== null) Object.assign(guideX.style, { left: gx + "px", top: "0px", width: "1px", height: innerHeight + "px" });
    guideY.style.display = gy === null ? "none" : "block";
    if (gy !== null) Object.assign(guideY.style, { left: "0px", top: gy + "px", width: innerWidth + "px", height: "1px" });
  };
  const drawDrop = () => {
    const on = drag && drag.on;
    if (!on || !drag.free) guideX.style.display = guideY.style.display = "none";
    const show = on && !drag.free && drag.target && drag.target.isConnected;
    if (!show) dropLine.style.display = insideBox.style.display = "none";
    if (on) {
      const what = drag.insert ? "Add " + drag.insertLabel : drag.els.length > 1 ? drag.els.length + " items" : nameOf(drag.el);
      const text = drag.free ? Math.round(drag.bases[0].x + drag.dx) + ", " + Math.round(drag.bases[0].y + drag.dy) : show ? (drag.position === "inside" ? what + " inside " + nameOf(drag.target) : what + " here") : "Moving " + what;
      tag(moveTag, { left: drag.px + 14, top: drag.py + 34 }, text);
    } else moveTag.style.display = "none";
    if (!show) return;
    if (drag.position === "inside") { dropLine.style.display = "none"; place(insideBox, drag.target); return; }
    insideBox.style.display = "none";
    const r = drag.target.getBoundingClientRect();
    const edge = drag.position === "before" ? 0 : 1;
    if (sideBySide(drag.target)) {
      const x = r.left + r.width * edge;
      Object.assign(dropLine.style, { display: "block", left: x - 2 + "px", top: r.top + "px", width: "4px", height: r.height + "px" });
    } else {
      const y = r.top + r.height * edge;
      Object.assign(dropLine.style, { display: "block", left: r.left + "px", top: y - 2 + "px", width: r.width + "px", height: "4px" });
    }
  };
  let dragFrame = 0;
  const step = () => {
    dragFrame = 0;
    if (!drag || !drag.on) return;
    if (drag.free) moveFree();
    else {
      const spot = dropAt(drag.px, drag.py);
      drag.target = spot ? spot.target : null;
      drag.position = spot ? spot.position : null;
    }
    schedule();
  };

  /* ---------------- Resizing ---------------- */
  const startResize = (mode, event) => {
    const el = selected();
    if (!el) return;
    event.preventDefault();
    event.stopPropagation();
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    const parentEl = el.parentElement;
    let space = Infinity;
    if (parentEl) { const ps = getComputedStyle(parentEl); space = parentEl.clientWidth - parseFloat(ps.paddingLeft) - parseFloat(ps.paddingRight); }
    resize = { el: el, mode: mode, x: event.clientX, y: event.clientY, w0: r.width, h0: r.height, w: r.width, h: r.height, full: false, room: space, image: el.tagName === "IMG", inline: st.display === "inline", text: "" };
    if (resize.inline) el.style.setProperty("display", "inline-block", "important");
    document.documentElement.style.setProperty("user-select", "none", "important");
    document.documentElement.style.setProperty("cursor", mode === "e" ? "ew-resize" : mode === "s" ? "ns-resize" : "nwse-resize", "important");
  };
  let resizeFrame = 0;
  const resizeStep = (event) => {
    const z = resize;
    const dx = event.clientX - z.x, dy = event.clientY - z.y;
    let w = z.w0, h = z.h0;
    if (z.mode !== "s") w = Math.max(16, z.w0 + dx);
    if (z.mode !== "e") h = Math.max(8, z.h0 + dy);
    if (z.mode === "se" && (z.image || event.shiftKey)) h = Math.max(8, w * (z.h0 / z.w0));
    z.full = z.mode !== "s" && Math.abs(w - z.room) <= 8;
    if (z.full) w = z.room;
    if (!event.altKey) { w = Math.round(w / 4) * 4; h = Math.round(h / 4) * 4; }
    if (z.full) w = z.room;
    z.w = w;
    z.h = h;
    if (z.mode !== "s") z.el.style.setProperty("width", z.full ? "100%" : w + "px", "important");
    if (z.mode !== "e") z.el.style.setProperty("height", h + "px", "important");
    if (z.mode !== "s") z.el.style.setProperty("max-width", "100%", "important");
    z.text = z.mode === "s" ? "Height " + Math.round(h) : (z.full ? "Full width" : Math.round(w)) + (z.mode === "e" ? "" : " × " + Math.round(h));
    schedule();
  };
  const endResize = (save) => {
    const z = resize;
    resize = null;
    document.documentElement.style.removeProperty("user-select");
    document.documentElement.style.removeProperty("cursor");
    ignoreClick = true;
    setTimeout(() => { ignoreClick = false; }, 80);
    const changedW = z.mode !== "s" && Math.abs(z.w - z.w0) >= 1;
    const changedH = z.mode !== "e" && Math.abs(z.h - z.h0) >= 1;
    if (save && (changedW || changedH)) {
      post({ type: "resize", id: idOf(z.el), width: changedW ? (z.full ? "full" : Math.round(z.w)) : undefined, height: changedH ? Math.round(z.h) : undefined, inline: z.inline, image: z.image, current: { width: Math.round(z.w0), height: Math.round(z.h0) } });
    } else {
      for (const p of ["width", "height", "max-width"]) z.el.style.removeProperty(p);
      if (z.inline) z.el.style.removeProperty("display");
    }
    schedule();
  };
  for (const mode of ["e", "s", "se"]) handles[mode].addEventListener("mousedown", (event) => { if (event.button === 0) startResize(mode, event); });

  /* ---------------- Free mode: arrow keys and lining up ---------------- */
  let nudge = null;
  const nudgeBy = (dx, dy) => {
    if (innerWidth < 768) { post({ type: "action", action: "free-narrow" }); return; }
    if (!nudge) {
      const bases = [];
      for (const el of selectedEls()) {
        const t = translateOf(el);
        if (!t) { post({ type: "action", action: "cant-free" }); return; }
        const inline = getComputedStyle(el).display === "inline";
        if (inline) el.style.setProperty("display", "inline-block", "important");
        bases.push({ el: el, x: t.x, y: t.y, inline: inline, dx: 0, dy: 0 });
      }
      nudge = { bases: bases, timer: 0 };
    }
    for (const b of nudge.bases) { b.dx += dx; b.dy += dy; b.el.style.setProperty("translate", (b.x + b.dx) + "px " + (b.y + b.dy) + "px", "important"); }
    clearTimeout(nudge.timer);
    nudge.timer = setTimeout(() => {
      const n = nudge;
      nudge = null;
      post({ type: "nudge", items: n.bases.map((b) => ({ id: idOf(b.el), x: Math.round(b.x + b.dx), y: Math.round(b.y + b.dy), inline: b.inline })) });
    }, 450);
    schedule();
  };
  // Line up the selected things (Free placement), from the workspace's buttons.
  const lineUp = (how) => {
    if (innerWidth < 768) { post({ type: "action", action: "free-narrow" }); return; }
    const els = selectedEls();
    if (els.length < 2) return;
    const items = [];
    for (const el of els) {
      const t = translateOf(el);
      if (!t) { post({ type: "action", action: "cant-free" }); return; }
      items.push({ el: el, t: t, r: el.getBoundingClientRect(), inline: getComputedStyle(el).display === "inline" });
    }
    const left = Math.min.apply(null, items.map((i) => i.r.left)), right = Math.max.apply(null, items.map((i) => i.r.right));
    const top = Math.min.apply(null, items.map((i) => i.r.top)), bottom = Math.max.apply(null, items.map((i) => i.r.bottom));
    const moves = items.map((i) => ({ i: i, dx: 0, dy: 0 }));
    if (how === "left") moves.forEach((m) => { m.dx = left - m.i.r.left; });
    if (how === "right") moves.forEach((m) => { m.dx = right - m.i.r.right; });
    if (how === "center") moves.forEach((m) => { m.dx = (left + right) / 2 - (m.i.r.left + m.i.r.width / 2); });
    if (how === "top") moves.forEach((m) => { m.dy = top - m.i.r.top; });
    if (how === "bottom") moves.forEach((m) => { m.dy = bottom - m.i.r.bottom; });
    if (how === "middle") moves.forEach((m) => { m.dy = (top + bottom) / 2 - (m.i.r.top + m.i.r.height / 2); });
    if (how === "spread-x" || how === "spread-y") {
      const across = how === "spread-x";
      const sorted = moves.slice().sort((a, b) => (across ? a.i.r.left - b.i.r.left : a.i.r.top - b.i.r.top));
      const total = sorted.reduce((n, m) => n + (across ? m.i.r.width : m.i.r.height), 0);
      const gap = ((across ? right - left : bottom - top) - total) / (sorted.length - 1);
      let at = across ? left : top;
      for (const m of sorted) {
        if (across) { m.dx = at - m.i.r.left; at += m.i.r.width + gap; } else { m.dy = at - m.i.r.top; at += m.i.r.height + gap; }
      }
    }
    for (const m of moves) {
      if (m.i.inline) m.i.el.style.setProperty("display", "inline-block", "important");
      m.i.el.style.setProperty("translate", (m.i.t.x + m.dx) + "px " + (m.i.t.y + m.dy) + "px", "important");
    }
    post({ type: "nudge", items: moves.map((m) => ({ id: idOf(m.i.el), x: Math.round(m.i.t.x + m.dx), y: Math.round(m.i.t.y + m.dy), inline: m.i.inline })) });
    schedule();
  };

  /* ---------------- Mouse ---------------- */
  const act = (action) => {
    if (action === "edit-text") return startEdit();
    post({ type: "action", action: action });
  };
  document.addEventListener("mouseover", (event) => { if (testing || ours(event)) return; hovered = find(event.target); schedule(); }, true);
  document.addEventListener("mouseleave", () => { hovered = null; schedule(); });
  document.addEventListener("mousedown", (event) => {
    if (testing || ours(event) || editing || event.button !== 0) return;
    // Shift+click adds to the selection: don't let it highlight page text.
    if (event.shiftKey) { event.preventDefault(); return; }
    let el = find(event.target);
    const sel = selected();
    // Pressing inside the selected element drags it (select a whole card, then drag it).
    if (sel && sel.contains(event.target)) el = sel;
    else if (extra.length) { const hit = extra.map(byId).find((x) => x && x.contains(event.target)); if (hit) el = sel; }
    while (el && !canMoveEl(el)) el = find(el.parentElement);
    if (el) startDrag(el, event, false);
  }, true);
  document.addEventListener("mousemove", (event) => {
    if (resize) { event.preventDefault(); if (!resizeFrame) { const e = event; resizeFrame = requestAnimationFrame(() => { resizeFrame = 0; if (resize) resizeStep(e); }); } return; }
    if (!drag) return;
    drag.px = event.clientX;
    drag.py = event.clientY;
    if (!drag.on) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
      begin();
      if (!drag) return;
    }
    event.preventDefault();
    // At most once per frame: smooth on long pages.
    if (!dragFrame) dragFrame = requestAnimationFrame(step);
  }, true);
  document.addEventListener("mouseup", (event) => {
    if (resize) { if (resizeFrame) { cancelAnimationFrame(resizeFrame); resizeFrame = 0; } resizeStep(event); endResize(true); return; }
    if (!drag) return;
    // Where it was let go, even if the last move hasn't been drawn yet.
    if (drag.on) {
      drag.px = event.clientX;
      drag.py = event.clientY;
      if (dragFrame) { cancelAnimationFrame(dragFrame); dragFrame = 0; }
      step();
    }
    endDrag(event.button === 0);
  }, true);
  // Near the top or bottom edge, scroll while dragging.
  setInterval(() => {
    if (!drag || !drag.on) return;
    const dy = drag.py < 50 ? -18 : drag.py > innerHeight - 50 ? 18 : 0;
    if (!dy) return;
    scrollBy(0, dy);
    if (!dragFrame) dragFrame = requestAnimationFrame(step);
  }, 30);
  for (const type of ["click", "submit", "auxclick"]) {
    window.addEventListener(type, (event) => {
      if (testing || ours(event)) return;
      if (editing && editing.el.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (type !== "click" || ignoreClick) return;
      const el = find(event.target);
      if (!el) return select(null, true);
      const id = idOf(el);
      if (event.shiftKey) return select(id, true, true);
      // A second click on selected text starts typing, like in a slide editor.
      if (id === selectedId && !extra.length && (texts.has(id) || rich.has(id))) return startEdit();
      select(id, true);
    }, true);
  }
  window.addEventListener("dblclick", (event) => {
    if (testing || ours(event) || editing) return;
    event.preventDefault();
    const el = find(event.target);
    if (!el) return;
    select(idOf(el), true);
    startEdit();
  }, true);

  /* ---------------- Keyboard ---------------- */
  document.addEventListener("keydown", (event) => {
    if (testing) return;
    const mod = event.ctrlKey || event.metaKey;
    if (drag && drag.on && event.key === "Escape") { event.preventDefault(); return endDrag(false); }
    if (resize && event.key === "Escape") { event.preventDefault(); return endResize(false); }
    if (editing) {
      if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); finish(true); }
      else if (event.key === "Enter") { event.preventDefault(); document.execCommand("insertLineBreak"); }
      else if (event.key === "Escape") { event.preventDefault(); finish(false); }
      else if (mod && event.key.toLowerCase() === "k" && editing.el.tagName !== "A") { event.preventDefault(); format("link"); }
      return;
    }
    const key = event.key.toLowerCase();
    let action = null;
    if (mod && key === "z") action = event.shiftKey ? "redo" : "undo";
    else if (mod && key === "y") action = "redo";
    else if (mod && key === "s") action = "save";
    else if (mod && key === "v") action = event.altKey ? "paste-style" : "paste";
    else if (!selectedId) return;
    else if (mod && key === "c") action = event.altKey ? "copy-style" : "copy";
    else if (mod && key === "x") action = "cut";
    else if (mod && key === "d") action = "duplicate";
    else if (event.altKey && event.key === "ArrowUp") action = "up";
    else if (event.altKey && event.key === "ArrowDown") action = "down";
    else if (freeMode && !mod && !event.altKey && /^Arrow/.test(event.key)) {
      event.preventDefault();
      const n = event.shiftKey ? 10 : 1;
      return nudgeBy(event.key === "ArrowLeft" ? -n : event.key === "ArrowRight" ? n : 0, event.key === "ArrowUp" ? -n : event.key === "ArrowDown" ? n : 0);
    }
    else if (event.key === "Delete" || event.key === "Backspace") action = "delete";
    else if (event.key === "Enter" && event.shiftKey) action = "parent";
    else if (event.key === "Enter") action = "edit-text";
    else if (event.key === "Escape") { event.preventDefault(); return select(extra.length ? selectedId : null, true); }
    if (!action) return;
    event.preventDefault();
    act(action);
  }, true);

  /* ---------------- Dropping things in ---------------- */
  // A photo from the computer onto an image; or a new part from the Add panel.
  const INSERT_TYPE = "application/x-v2c-insert";
  const imageAt = (node) => { const el = find(node); return el && el.tagName === "IMG" && caps.dropImages ? el : null; };
  const types = (event) => (event.dataTransfer ? Array.prototype.slice.call(event.dataTransfer.types || []) : []);
  document.addEventListener("dragstart", (event) => { if (!testing) event.preventDefault(); }, true);
  document.addEventListener("dragover", (event) => {
    if (testing) return;
    const t = types(event);
    if (t.indexOf(INSERT_TYPE) >= 0) {
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      if (!drag || !drag.insert) {
        const label = t.filter((x) => x.indexOf(INSERT_TYPE + "-") === 0)[0];
        drag = { insert: true, insertLabel: label ? decodeURIComponent(label.slice(INSERT_TYPE.length + 1)) : "", els: [], ids: [], on: true, free: false, axis: new Map(), target: null, position: null, px: 0, py: 0 };
      }
      drag.px = event.clientX;
      drag.py = event.clientY;
      if (!dragFrame) dragFrame = requestAnimationFrame(step);
      return;
    }
    if (t.indexOf("Files") < 0) return;
    event.preventDefault();
    imageDropTarget = imageAt(event.target);
    event.dataTransfer.dropEffect = imageDropTarget ? "copy" : "none";
    schedule();
  }, true);
  document.addEventListener("dragleave", (event) => {
    if (event.relatedTarget) return;
    imageDropTarget = null;
    if (drag && drag.insert) drag = null;
    schedule();
  }, true);
  document.addEventListener("drop", (event) => {
    if (testing) return;
    const t = types(event);
    if (t.indexOf(INSERT_TYPE) >= 0) {
      event.preventDefault();
      if (!drag || !drag.insert) drag = { insert: true, insertLabel: "", els: [], ids: [], on: true, free: false, axis: new Map() };
      const spot = dropAt(event.clientX, event.clientY);
      drag = null;
      if (dragFrame) { cancelAnimationFrame(dragFrame); dragFrame = 0; }
      const kind = event.dataTransfer.getData(INSERT_TYPE);
      if (spot && kind) post({ type: "insert", kind: kind, target: idOf(spot.target), position: spot.position });
      else post({ type: "action", action: "no-spot" });
      schedule();
      return;
    }
    if (t.indexOf("Files") < 0) return;
    event.preventDefault();
    const img = imageAt(event.target);
    imageDropTarget = null;
    schedule();
    const file = event.dataTransfer.files[0];
    if (!img) return;
    if (!file || !/^image\//.test(file.type)) return post({ type: "action", action: "not-an-image" });
    select(idOf(img), true);
    post({ type: "drop-image", id: idOf(img), file: file });
  }, true);

  /* ---------------- From the workspace ---------------- */
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.source !== "v2c-editor") return;
    if (data.type === "map") {
      texts = new Set(data.texts || []);
      rich = new Set(data.rich || []);
      brand = (data.brand || []).filter((c) => /^#[0-9a-f]{3,8}$/i.test(c)).map((c) => c.toLowerCase());
      if (data.drag) {
        room = data.drag.room || {};
        movable = new Set(data.drag.movable || []);
        free = new Set(data.drag.free || []);
        holders = new Set(data.drag.holders || []);
      }
      const nextLayers = Boolean(data.layers);
      if (nextLayers && !layersOn) sentLayers = "";
      layersOn = nextLayers;
      hiddenIds = data.hidden || [];
      applyHidden();
      sendLayers();
      return;
    }
    if (data.type === "select") {
      const ids = data.ids || [];
      const changed = data.id !== selectedId || ids.join() !== extra.join();
      if (editing && changed) finish(true);
      selectedId = data.id;
      extra = ids;
      caps = data.caps || {};
      freeMode = Boolean(data.free);
      const nextShown = new Set(data.shownPopups || []);
      const nextTesting = Boolean(data.testing);
      if (nextTesting !== testing || Array.from(nextShown).join() !== Array.from(shownPopups).join()) {
        if (nextTesting && editing) finish(true);
        testing = nextTesting;
        shownPopups = nextShown;
        scanPopups();
      }
      // A freshly built page: back to where the person was, and report popups again.
      if (typeof data.scroll === "number" && !restored) {
        restored = true;
        const want = data.scroll;
        let tries = 0;
        const go = () => { scrollTo(0, want); if (Math.abs(scrollY - want) > 2 && ++tries < 12) setTimeout(go, 40); };
        go();
        sentPopups = "";
        setTimeout(settle, 100);
      }
      renderBar();
      if (changed && data.reveal) { const el = selected(); if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
      schedule();
      return;
    }
    if (data.type === "place" && typeof data.kind === "string") {
      // Added by a click (or pasted): after what's selected, else at the end of the page.
      let target = selected(), position = "after";
      if (!target) {
        const tops = Array.prototype.filter.call(document.querySelectorAll(SEL), (e) => !find(e.parentElement));
        const mainEl = tops.length === 1 && holders.has(idOf(tops[0])) ? tops[0] : null;
        target = mainEl || tops[tops.length - 1] || null;
        position = mainEl ? "inside" : "after";
        // Inside the page's main part: after the last thing in it.
        if (mainEl) {
          const kids = Array.prototype.filter.call(mainEl.querySelectorAll(SEL), (e) => find(e.parentElement) === mainEl);
          if (kids.length) { target = kids[kids.length - 1]; position = "after"; }
        }
      }
      if (target) post({ type: "insert", kind: data.kind, target: idOf(target), position: position });
      else post({ type: "action", action: "no-spot" });
      return;
    }
    if (data.type === "edit-text") startEdit();
    if (data.type === "align") lineUp(data.how);
    if (data.type === "hover") { hovered = byId(data.id); schedule(); }
  });

  // Layout changes (fonts, images, late renders) move things: keep up.
  setInterval(() => { if (selectedId || extra.length) schedule(); }, 250);
  let scrollTimer = 0;
  addEventListener("scroll", () => {
    schedule();
    if (!scrollTimer) scrollTimer = setTimeout(() => { scrollTimer = 0; post({ type: "scroll", y: scrollY }); }, 100);
  }, true);
  addEventListener("resize", schedule);
})();
`;
