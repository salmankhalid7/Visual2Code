/**
 * The visual editor's link between the preview and the code. Every element
 * written in the source (a JSX tag, a Vue template tag, an HTML tag) gets an
 * id; the preview is built from a copy of the files where each one carries
 * data-v2c-id="<id>", so a click in the preview names the exact place in
 * the code. Edits (text, classes, image, link, duplicate, delete) are then
 * made to the source text itself, leaving everything else as written.
 *
 * React files are parsed with Babel (from Vue's browser compiler, loaded on
 * demand); Vue templates and HTML pages with the small tag scanner below.
 */

export type EditStack = "react" | "vue" | "html";

type Attr = {
  name: string;
  /** The whole attribute, `name="value"`. */
  start: number;
  end: number;
  /** The value with its quotes (or braces), for replacing it. */
  valueStart: number | null;
  valueEnd: number | null;
  /** The value when it's a plain string; null when it's computed in code. */
  value: string | null;
};

export type SourceElement = {
  id: string;
  file: string;
  tag: string;
  line: number;
  start: number;
  end: number;
  /** Where new attributes go: just after the tag name. */
  nameEnd: number;
  attrs: Attr[];
  /** The element's content when it's only plain text (no tags, no code). */
  text: { start: number; end: number; value: string } | null;
  /** False for an element that is the whole of a JSX expression (deleting it would break the code). */
  removable: boolean;
};

export type Analysis = { stack: EditStack; elements: Map<string, SourceElement> };

export const ID_ATTRIBUTE = "data-v2c-id";

// Tags that make no visible box, or that hold the page's head.
const SKIPPED = new Set(["html", "head", "body", "meta", "link", "title", "script", "style", "base", "noscript", "template", "slot"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);
const HTML_TAGS = new Set(("a abbr address article aside audio b bdi bdo blockquote br button canvas caption cite code col colgroup data datalist dd del details dfn dialog div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr i iframe img input ins kbd label legend li main map mark menu meter nav object ol optgroup option output p picture pre progress q rp rt ruby s samp search section select small source span strong sub summary sup table tbody td textarea tfoot th thead time tr track u ul var video wbr "
  + "svg path circle rect line polyline polygon ellipse g defs use text").split(" "));

type Compiler = typeof import("@vue/compiler-sfc");
let compilerPromise: Promise<Compiler> | null = null;
let compiler: Compiler | null = null;

/** Loads the parser React files need; call (and await) before analyse(). */
export async function loadEditParser(stack: EditStack): Promise<void> {
  if (stack !== "react" || compiler) return;
  compilerPromise ??= import("@vue/compiler-sfc/dist/compiler-sfc.esm-browser.js") as Promise<Compiler>;
  compiler = await compilerPromise;
}

export const isEditStack = (stack: string): stack is EditStack => stack === "react" || stack === "vue" || stack === "html";

function lineOf(source: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (source.charCodeAt(i) === 10) line += 1;
  return line;
}

const decodeEntities = (value: string) =>
  value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/* ------------------------------------------------------------------ */
/* Markup (Vue templates, HTML pages)                                  */
/* ------------------------------------------------------------------ */

type Partial = Omit<SourceElement, "id" | "file" | "line"> & { openEnd: number; children: number };

/**
 * Scans tags between `from` and `to`, nesting them, and returns the ones
 * `include` accepts, in source order.
 */
function scanMarkup(src: string, from: number, to: number, include: (tag: string, stack: string[]) => boolean): Partial[] {
  const found: Partial[] = [];
  const open: { el: Partial | null; tag: string }[] = [];
  let i = from;
  while (i < to) {
    if (src.startsWith("<!--", i)) {
      const close = src.indexOf("-->", i + 4);
      i = close < 0 ? to : close + 3;
      continue;
    }
    if (src[i] === "<" && src[i + 1] === "/") {
      const match = /^<\/([A-Za-z][\w:.-]*)\s*>/.exec(src.slice(i, i + 200));
      if (!match) { i += 2; continue; }
      const tag = match[1].toLowerCase();
      const index = open.map((entry) => entry.tag).lastIndexOf(tag);
      if (index >= 0) {
        while (open.length > index) {
          const entry = open.pop()!;
          if (!entry.el) continue;
          const el = entry.el;
          if (open.length === index) {
            el.end = i + match[0].length;
            if (el.children === 0) {
              const raw = src.slice(el.openEnd, i);
              if (raw.trim() && !/[<>]|\{\{/.test(raw)) el.text = { start: el.openEnd, end: i, value: decodeEntities(raw.trim().replace(/\s+/g, " ")) };
            }
          } else {
            el.end = i; // left unclosed: ends where its parent does
          }
        }
      }
      i += match[0].length;
      continue;
    }
    if (src[i] === "<" && /[A-Za-z]/.test(src[i + 1] ?? "")) {
      const name = /^<([A-Za-z][\w:.-]*)/.exec(src.slice(i, i + 100))![1];
      const tag = name.toLowerCase();
      const nameEnd = i + 1 + name.length;
      const attrs: Attr[] = [];
      let j = nameEnd;
      let selfClosing = false;
      while (j < to) {
        while (j < to && /\s/.test(src[j])) j += 1;
        if (src[j] === ">") { j += 1; break; }
        if (src[j] === "/" && src[j + 1] === ">") { selfClosing = true; j += 2; break; }
        const attrName = /^[^\s"'>/=]+/.exec(src.slice(j, j + 200))?.[0];
        if (!attrName) { j += 1; continue; }
        const start = j;
        j += attrName.length;
        let k = j;
        while (k < to && /\s/.test(src[k])) k += 1;
        if (src[k] === "=") {
          k += 1;
          while (k < to && /\s/.test(src[k])) k += 1;
          const quote = src[k];
          let valueEnd: number;
          if (quote === '"' || quote === "'") {
            const close = src.indexOf(quote, k + 1);
            valueEnd = close < 0 ? to : close + 1;
          } else {
            valueEnd = k;
            while (valueEnd < to && !/[\s>]/.test(src[valueEnd])) valueEnd += 1;
          }
          const raw = quote === '"' || quote === "'" ? src.slice(k + 1, valueEnd - 1) : src.slice(k, valueEnd);
          const dynamic = /^[:@#]|^v-/.test(attrName);
          attrs.push({ name: attrName, start, end: valueEnd, valueStart: k, valueEnd, value: dynamic ? null : decodeEntities(raw) });
          j = valueEnd;
        } else {
          attrs.push({ name: attrName, start, end: j, valueStart: null, valueEnd: null, value: "" });
        }
      }
      const parent = [...open].reverse().find((entry) => entry.el)?.el;
      if (parent) parent.children += 1;
      const stackTags = open.map((entry) => entry.tag);
      const el: Partial | null = include(tag, stackTags)
        ? { tag, start: i, end: j, nameEnd, attrs, text: null, removable: true, openEnd: j, children: 0 }
        : null;
      if (el) found.push(el);
      if (RAW_TEXT.has(tag) && !selfClosing) {
        const close = src.toLowerCase().indexOf(`</${tag}`, j);
        const closeEnd = close < 0 ? to : src.indexOf(">", close) + 1;
        if (el) {
          el.end = closeEnd;
          const raw = src.slice(j, close < 0 ? to : close);
          if (tag === "textarea" && raw.trim() && !/\{\{/.test(raw)) el.text = { start: j, end: close, value: decodeEntities(raw) };
        }
        i = closeEnd;
        continue;
      }
      if (!selfClosing && !VOID.has(tag)) open.push({ el, tag });
      i = j;
      continue;
    }
    i += 1;
  }
  for (const entry of open) if (entry.el) entry.el.end = to;
  return found;
}

function vueElements(src: string): Partial[] {
  // The file's top-level <template> block.
  const blocks = scanMarkup(src, 0, src.length, (tag, stack) => tag === "template" && stack.length === 0);
  const template = blocks[0];
  if (!template) return [];
  const closeStart = src.lastIndexOf("</template", template.end);
  return scanMarkup(src, template.openEnd, closeStart, (tag) => HTML_TAGS.has(tag) && !SKIPPED.has(tag));
}

function htmlElements(src: string): Partial[] {
  return scanMarkup(src, 0, src.length, (tag, stack) => !SKIPPED.has(tag) && !stack.includes("head") && !tag.includes("-"));
}

/* ------------------------------------------------------------------ */
/* JSX                                                                 */
/* ------------------------------------------------------------------ */

type Node = { type: string; start: number; end: number; [key: string]: unknown };

/** The text of a JSX string, written plainly ("a") or in braces ({"a"}). */
function plainString(node: Node): string | null {
  if (node.type === "StringLiteral") return String(node.value);
  if (node.type === "JSXExpressionContainer") {
    const inner = node.expression as Node;
    if (inner?.type === "StringLiteral") return String(inner.value);
  }
  return null;
}

function jsxElements(src: string): Partial[] {
  if (!compiler) throw new Error("loadEditParser() first");
  let ast: Node;
  try {
    ast = compiler.babelParse(src, { sourceType: "module", plugins: ["jsx"], errorRecovery: false }) as unknown as Node;
  } catch {
    return []; // Being typed: no elements until it parses again.
  }
  const found: Partial[] = [];
  const visit = (node: unknown, parent: Node | null) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach((child) => visit(child, parent)); return; }
    const n = node as Node;
    if (typeof n.type !== "string") return;
    if (n.type === "JSXElement") {
      const opening = n.openingElement as Node & { name: Node & { name?: string }; attributes: Node[] };
      const tag = opening.name.type === "JSXIdentifier" ? String(opening.name.name) : "";
      if (/^[a-z]/.test(tag) && !SKIPPED.has(tag)) {
        const attrs: Attr[] = [];
        for (const attribute of opening.attributes) {
          if (attribute.type !== "JSXAttribute") continue;
          const nameNode = attribute.name as Node & { name: unknown };
          const name = nameNode.type === "JSXIdentifier" ? String(nameNode.name) : src.slice(nameNode.start, nameNode.end);
          const value = attribute.value as (Node & { value?: unknown }) | null;
          attrs.push({
            name,
            start: attribute.start,
            end: attribute.end,
            valueStart: value?.start ?? null,
            valueEnd: value?.end ?? null,
            // "a", or {"a"} as a value with quotes or backslashes is written.
            value: !value ? "" : plainString(value),
          });
        }
        const children = (n.children as Node[]).filter((child) => !(child.type === "JSXText" && !String(child.value).trim()));
        // Plain text, or one string in braces ({"a < b"}, as text edits write it).
        const only = children.length === 1 ? children[0] : null;
        const literal = only && only.type === "JSXExpressionContainer" ? plainString(only) : null;
        const onlyText = only?.type === "JSXText" || literal !== null ? only : null;
        found.push({
          tag,
          start: n.start,
          end: n.end,
          nameEnd: opening.name.end,
          attrs,
          text: onlyText ? { start: onlyText.start, end: onlyText.end, value: literal ?? String(onlyText.value).trim().replace(/\s+/g, " ") } : null,
          removable: parent?.type === "JSXElement" || parent?.type === "JSXFragment",
          openEnd: opening.end,
          children: children.length,
        });
      }
    }
    for (const key of Object.keys(n)) {
      if (key === "loc" || key === "leadingComments" || key === "trailingComments" || key === "extra") continue;
      visit(n[key], n);
    }
  };
  visit(ast, null);
  return found.sort((a, b) => a.start - b.start);
}

/* ------------------------------------------------------------------ */
/* Analysis and instrumentation                                        */
/* ------------------------------------------------------------------ */

/** The files whose elements can be edited, per stack. */
export function editableSourceFiles(files: Record<string, string>, stack: EditStack): string[] {
  return Object.keys(files).sort().filter((path) =>
    stack === "react" ? /^src\/.+\.(jsx|js)$/.test(path) && path !== "src/main.jsx"
      : stack === "vue" ? /^src\/.+\.vue$/.test(path)
        : /^[^/]+\.html$/.test(path));
}

/** Finds every element in the editable files. Ids are "<file number>.<element number>". */
export function analyse(files: Record<string, string>, stack: EditStack): Analysis {
  const elements = new Map<string, SourceElement>();
  editableSourceFiles(files, stack).forEach((file, fileIndex) => {
    const src = files[file];
    const found = stack === "react" ? jsxElements(src) : stack === "vue" ? vueElements(src) : htmlElements(src);
    found.forEach((el, index) => {
      const id = `${fileIndex}.${index}`;
      elements.set(id, { id, file, tag: el.tag, line: lineOf(src, el.start), start: el.start, end: el.end, nameEnd: el.nameEnd, attrs: el.attrs, text: el.text, removable: el.removable });
    });
  });
  return { stack, elements };
}

/** A copy of the files where each element carries data-v2c-id, for the preview. */
export function instrument(files: Record<string, string>, analysis: Analysis): Record<string, string> {
  const byFile = new Map<string, SourceElement[]>();
  for (const el of analysis.elements.values()) byFile.set(el.file, [...(byFile.get(el.file) ?? []), el]);
  const out = { ...files };
  for (const [file, list] of byFile) {
    let src = files[file];
    for (const el of [...list].sort((a, b) => b.nameEnd - a.nameEnd)) {
      src = `${src.slice(0, el.nameEnd)} ${ID_ATTRIBUTE}="${el.id}"${src.slice(el.nameEnd)}`;
    }
    out[file] = src;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Edits                                                               */
/* ------------------------------------------------------------------ */

export type Edit =
  | { type: "text"; value: string }
  | { type: "attr"; name: string; value: string | null }
  | { type: "classes"; value: string }
  | { type: "delete" }
  | { type: "duplicate" };

export const classAttribute = (stack: EditStack) => (stack === "react" ? "className" : "class");

/** The element's static classes, or null when they're computed in code. */
export function classesOf(el: SourceElement, stack: EditStack): string[] | null {
  const attr = el.attrs.find((a) => a.name === classAttribute(stack));
  if (!attr) return [];
  return attr.value === null ? null : attr.value.split(/\s+/).filter(Boolean);
}

export const attrValue = (el: SourceElement, name: string) => el.attrs.find((a) => a.name === name)?.value;

function escapeMarkupText(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\{\{/g, "{&#123;");
}

function quoteAttr(value: string, stack: EditStack) {
  if (stack === "react") return value.includes('"') || value.includes("\\") ? `{${JSON.stringify(value)}}` : `"${value}"`;
  return `"${value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`;
}

/**
 * Applies one edit to the element's file. Returns the new file content, or
 * throws an Error explaining why it can't be done.
 */
export function applyEdit(files: Record<string, string>, analysis: Analysis, id: string, edit: Edit): { file: string; content: string } {
  const el = analysis.elements.get(id);
  if (!el) throw new Error("That element is no longer in the code.");
  const src = files[el.file];
  const { stack } = analysis;
  const replace = (start: number, end: number, text: string) => `${src.slice(0, start)}${text}${src.slice(end)}`;

  switch (edit.type) {
    case "text": {
      if (!el.text) throw new Error("This element's text is mixed with other elements or code; edit it in the code.");
      const raw = src.slice(el.text.start, el.text.end);
      const lead = /^\s*/.exec(raw)![0];
      const trail = /\s*$/.exec(raw)![0];
      const value = edit.value.replace(/\s*\n\s*/g, " ");
      const body = stack === "react"
        ? (/[{}<>]/.test(value) || /^\s|\s$/.test(value) ? `{${JSON.stringify(value)}}` : value)
        : escapeMarkupText(value);
      return { file: el.file, content: replace(el.text.start, el.text.end, `${lead}${body}${trail}`) };
    }
    case "classes":
      return applyEdit(files, analysis, id, { type: "attr", name: classAttribute(stack), value: edit.value.trim().replace(/\s+/g, " ") || null });
    case "attr": {
      const attr = el.attrs.find((a) => a.name === edit.name);
      if (attr && attr.value === null) throw new Error(`This element's ${edit.name} is computed in code; change it in the code.`);
      if (edit.value === null) {
        if (!attr) return { file: el.file, content: src };
        // Remove it with the space before it.
        const start = /\s$/.test(src.slice(0, attr.start)) ? attr.start - 1 : attr.start;
        return { file: el.file, content: replace(start, attr.end, "") };
      }
      if (attr && attr.valueStart !== null && attr.valueEnd !== null) {
        return { file: el.file, content: replace(attr.valueStart, attr.valueEnd, quoteAttr(edit.value, stack)) };
      }
      if (attr) return { file: el.file, content: replace(attr.start, attr.end, `${edit.name}=${quoteAttr(edit.value, stack)}`) };
      return { file: el.file, content: replace(el.nameEnd, el.nameEnd, ` ${edit.name}=${quoteAttr(edit.value, stack)}`) };
    }
    case "delete": {
      if (!el.removable) throw new Error("This is the outermost element of a component; delete it in the code.");
      // Take the whole line when the element is alone on it.
      const lineStart = src.lastIndexOf("\n", el.start - 1) + 1;
      const lineEnd = src.indexOf("\n", el.end);
      const alone = !src.slice(lineStart, el.start).trim() && !src.slice(el.end, lineEnd < 0 ? src.length : lineEnd).trim();
      return { file: el.file, content: alone ? replace(lineStart, lineEnd < 0 ? src.length : lineEnd + 1, "") : replace(el.start, el.end, "") };
    }
    case "duplicate": {
      if (!el.removable) throw new Error("This is the outermost element of a component; copy it in the code.");
      const lineStart = src.lastIndexOf("\n", el.start - 1) + 1;
      const indent = /^\s*$/.test(src.slice(lineStart, el.start)) ? src.slice(lineStart, el.start) : "";
      return { file: el.file, content: replace(el.end, el.end, `\n${indent}${src.slice(el.start, el.end)}`) };
    }
  }
}

/* ------------------------------------------------------------------ */
/* Tailwind controls                                                   */
/* ------------------------------------------------------------------ */

const COLOR_NAMES = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const COLOR = `(?:(?:${COLOR_NAMES})-(?:50|[1-9]00|950)|white|black|transparent)`;

/** Groups of mutually exclusive classes the inspector sets with one control. */
export const CLASS_GROUPS = {
  fontSize: { label: "Size", pattern: /^text-(xs|sm|base|lg|xl|[2-9]xl)$/, options: ["text-xs", "text-sm", "text-base", "text-lg", "text-xl", "text-2xl", "text-3xl", "text-4xl", "text-5xl", "text-6xl"] },
  fontWeight: { label: "Weight", pattern: /^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/, options: ["font-light", "font-normal", "font-medium", "font-semibold", "font-bold", "font-extrabold"] },
  textAlign: { label: "Align", pattern: /^text-(left|center|right|justify)$/, options: ["text-left", "text-center", "text-right"] },
  textColor: { label: "Text colour", pattern: new RegExp(`^text-${COLOR}$`), options: [] as string[] },
  background: { label: "Background", pattern: new RegExp(`^bg-${COLOR}$`), options: [] as string[] },
  padding: { label: "Padding", pattern: /^p-(\d+(\.5)?|px)$/, options: ["p-0", "p-1", "p-2", "p-3", "p-4", "p-6", "p-8", "p-10", "p-12", "p-16"] },
  rounded: { label: "Corners", pattern: /^rounded(-(none|sm|md|lg|xl|2xl|3xl|full))?$/, options: ["rounded-none", "rounded-sm", "rounded", "rounded-md", "rounded-lg", "rounded-xl", "rounded-2xl", "rounded-full"] },
} as const;

export type ClassGroup = keyof typeof CLASS_GROUPS;

/** Swatches for the colour controls: [class suffix, CSS colour]. */
export const SWATCHES: [string, string][] = [
  ["white", "#ffffff"], ["black", "#000000"],
  ["slate-500", "#64748b"], ["slate-900", "#0f172a"],
  ["red-600", "#dc2626"], ["orange-500", "#f97316"], ["amber-500", "#f59e0b"],
  ["emerald-600", "#059669"], ["teal-600", "#0d9488"], ["sky-500", "#0ea5e9"],
  ["blue-600", "#2563eb"], ["indigo-600", "#4f46e5"], ["violet-600", "#7c3aed"], ["pink-600", "#db2777"],
  ["slate-100", "#f1f5f9"], ["amber-50", "#fffbeb"],
];

/** The group's current class (unprefixed: md:… and hover:… are left alone). */
export const currentInGroup = (classes: string[], group: ClassGroup) => classes.find((c) => CLASS_GROUPS[group].pattern.test(c)) ?? "";

/** The classes with the group's class replaced by `value` ("" removes it). */
export function setInGroup(classes: string[], group: ClassGroup, value: string): string[] {
  const kept = classes.filter((c) => !CLASS_GROUPS[group].pattern.test(c));
  return value ? [...kept, value] : kept;
}

/* ------------------------------------------------------------------ */
/* In the preview                                                      */
/* ------------------------------------------------------------------ */

/**
 * Runs inside the preview in edit mode: outlines the element under the
 * pointer, and on click (which then does nothing else: no links, no
 * buttons) tells the workspace which element was picked. The workspace
 * sends back which one is selected, so it stays outlined across reloads.
 */
const EDIT_MODE_SCRIPT = `<script>(() => {
  const ATTR = "${ID_ATTRIBUTE}";
  const box = (style) => { const el = document.createElement("div"); el.setAttribute("data-v2c-overlay", ""); el.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;display:none;border-radius:2px;" + style; return el; };
  const hoverBox = box("outline:1px dashed #2563eb;outline-offset:1px;");
  const selectBox = box("outline:2px solid #2563eb;outline-offset:1px;background:rgba(37,99,235,.06);");
  const tagLabel = document.createElement("div");
  tagLabel.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;display:none;background:#2563eb;color:#fff;font:11px/1.4 ui-monospace,monospace;padding:1px 4px;border-radius:2px;";
  let hovered = null, selectedId = null;
  const mount = () => { if (!hoverBox.isConnected) document.documentElement.append(hoverBox, selectBox, tagLabel); };
  const find = (node) => (node && node.closest ? node.closest("[" + ATTR + "]") : null);
  const place = (overlay, el, label) => {
    if (!el) { overlay.style.display = "none"; if (label) tagLabel.style.display = "none"; return; }
    const r = el.getBoundingClientRect();
    Object.assign(overlay.style, { display: "block", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
    if (label) { tagLabel.textContent = el.tagName.toLowerCase(); Object.assign(tagLabel.style, { display: "block", left: r.left + "px", top: Math.max(0, r.top - 18) + "px" }); }
  };
  const selected = () => (selectedId ? document.querySelector("[" + ATTR + '="' + selectedId + '"]') : null);
  const refresh = () => { mount(); place(hoverBox, hovered && hovered !== selected() ? hovered : null); place(selectBox, selected(), true); };
  document.addEventListener("mouseover", (event) => { hovered = find(event.target); refresh(); }, true);
  document.addEventListener("mouseleave", () => { hovered = null; refresh(); });
  for (const type of ["click", "submit", "auxclick"]) {
    window.addEventListener(type, (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (type !== "click") return;
      const el = find(event.target);
      if (!el) return;
      selectedId = el.getAttribute(ATTR);
      refresh();
      parent.postMessage({ source: "v2c-preview", type: "select", id: selectedId }, "*");
    }, true);
  }
  window.addEventListener("message", (event) => {
    if (event.data && event.data.source === "v2c-editor" && event.data.type === "select") { selectedId = event.data.id; refresh(); }
  });
  // Layout changes (fonts, images, late renders) move things: keep up.
  setInterval(refresh, 300);
  addEventListener("scroll", refresh, true);
  addEventListener("resize", refresh);
})();</script>`;

/** The preview page with the edit-mode script added. */
export function withEditMode(html: string): string {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${EDIT_MODE_SCRIPT}`) : `${EDIT_MODE_SCRIPT}${html}`;
}
