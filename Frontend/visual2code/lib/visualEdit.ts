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
  | { type: "duplicate" }
  /** Swap places with the element before or after it (same parent). */
  | { type: "move"; direction: "up" | "down" }
  /** Drag and drop: put it before, after or inside another element (same file). */
  | { type: "moveTo"; target: string; position: DropPosition };

export type DropPosition = "before" | "after" | "inside";

/** An applied edit: the file's new content, and where the edited element now starts (to keep it selected). */
/** The changed file (where the element now is), and a second one when it moved between files. */
export type EditResult = { file: string; content: string; selectStart: number | null; also?: { file: string; content: string } };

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
export function applyEdit(files: Record<string, string>, analysis: Analysis, id: string, edit: Edit): EditResult {
  const el = analysis.elements.get(id);
  if (el && edit.type === "move") return moveElement(files, analysis, el, edit.direction);
  if (el && edit.type === "moveTo") return moveElementTo(files, analysis, el, edit.target, edit.position);
  const result = applySimpleEdit(files, analysis, id, edit);
  return { ...result, selectStart: edit.type === "delete" || !el ? null : el.start };
}

function applySimpleEdit(files: Record<string, string>, analysis: Analysis, id: string, edit: Edit): { file: string; content: string } {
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
      return applySimpleEdit(files, analysis, id, { type: "attr", name: classAttribute(stack), value: edit.value.trim().replace(/\s+/g, " ") || null });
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
    case "move":
    case "moveTo":
      throw new Error("Moving is handled separately.");
  }
}

/* ------------------------------------------------------------------ */
/* Structure: parents, neighbours, moving                              */
/* ------------------------------------------------------------------ */

/** The element directly around this one in the code (its parent), if any. */
export function parentOf(analysis: Analysis, id: string): SourceElement | null {
  const el = analysis.elements.get(id);
  if (!el) return null;
  let best: SourceElement | null = null;
  for (const other of analysis.elements.values()) {
    if (other.file !== el.file || other.id === el.id) continue;
    const contains = other.start <= el.start && other.end >= el.end && (other.start < el.start || other.end > el.end);
    if (contains && (!best || (other.start >= best.start && other.end <= best.end))) best = other;
  }
  return best;
}

/** The elements around this one, outermost first (for a "Section › Box › Heading" trail). */
export function ancestorsOf(analysis: Analysis, id: string, max = 4): SourceElement[] {
  const chain: SourceElement[] = [];
  let current = parentOf(analysis, id);
  while (current && chain.length < max) {
    chain.unshift(current);
    current = parentOf(analysis, current.id);
  }
  return chain;
}

/**
 * The element it would swap places with, moving up or down: the nearest
 * one with the same parent, when only spaces are between them and both
 * can be moved (no code in between, like a condition or a list).
 */
export function moveTarget(files: Record<string, string>, analysis: Analysis, id: string, direction: "up" | "down"): SourceElement | null {
  const el = analysis.elements.get(id);
  if (!el || !el.removable) return null;
  const parent = parentOf(analysis, id)?.id ?? null;
  const siblings = [...analysis.elements.values()]
    .filter((other) => other.file === el.file && other.id !== el.id && (parentOf(analysis, other.id)?.id ?? null) === parent)
    .sort((a, b) => a.start - b.start);
  const neighbour = direction === "up"
    ? siblings.filter((other) => other.end <= el.start).at(-1)
    : siblings.find((other) => other.start >= el.end);
  if (!neighbour || !neighbour.removable) return null;
  const src = files[el.file];
  const between = direction === "up" ? src.slice(neighbour.end, el.start) : src.slice(el.end, neighbour.start);
  return /^\s*$/.test(between) ? neighbour : null;
}

function moveElement(files: Record<string, string>, analysis: Analysis, el: SourceElement, direction: "up" | "down"): EditResult {
  const neighbour = moveTarget(files, analysis, el.id, direction);
  if (!neighbour) {
    throw new Error(direction === "up" ? "It's already first here (or the code around it decides the order)." : "It's already last here (or the code around it decides the order).");
  }
  const src = files[el.file];
  const [first, second] = direction === "up" ? [neighbour, el] : [el, neighbour];
  const between = src.slice(first.end, second.start);
  const content = `${src.slice(0, first.start)}${src.slice(second.start, second.end)}${between}${src.slice(first.start, first.end)}${src.slice(second.end)}`;
  const selectStart = direction === "up" ? first.start : first.start + (second.end - second.start) + between.length;
  return { file: el.file, content, selectStart };
}

/** Tags that hold other elements (a heading or a button doesn't take a dropped card). */
const CONTAINERS = /^(div|section|main|header|footer|nav|article|aside|ul|ol|li|form|figure|fieldset|details|blockquote|body|label|template)$/;

/** Whether an element can hold others dropped inside it. */
export function canHoldChildren(files: Record<string, string>, el: SourceElement): boolean {
  if (!CONTAINERS.test(el.tag)) return false;
  const src = files[el.file];
  if (src.slice(el.end - 2, el.end) === "/>") return false;
  return src.lastIndexOf("</", el.end - 1) > el.nameEnd;
}

/**
 * Plain markup with no code in it (no {values}, no components): it works
 * anywhere, so it can go into another section, another group or another file.
 */
export function isSelfContained(files: Record<string, string>, analysis: Analysis, el: SourceElement): boolean {
  const text = files[el.file].slice(el.start, el.end);
  if (/<[A-Z]/.test(text)) return false;
  if (analysis.stack === "react") return !/[{}]/.test(text);
  if (analysis.stack === "vue") return !/\{\{|\s(?::|v-|@|#)[\w-]/.test(text);
  return true;
}

/**
 * The "room" an element lives in: its nearest ancestor that can't be moved
 * (a component's outer element, a loop's item) or the file. Code-holding
 * elements only move within their room (a loop item's {item.name} can't
 * leave the loop); plain markup goes anywhere.
 */
function roomOf(analysis: Analysis, el: SourceElement): string {
  let current = parentOf(analysis, el.id);
  while (current && current.removable) current = parentOf(analysis, current.id);
  return current ? current.id : `file:${el.file}`;
}

/** What the page needs to show valid drop spots while dragging. */
export function dragMap(files: Record<string, string>, analysis: Analysis, canEditFile: (file: string) => boolean) {
  const room: Record<string, string> = {};
  const movable: string[] = [];
  const free: string[] = [];
  const holders: string[] = [];
  const byFile = new Map<string, SourceElement[]>();
  for (const el of analysis.elements.values()) {
    if (!canEditFile(el.file)) continue;
    const list = byFile.get(el.file) ?? [];
    list.push(el);
    byFile.set(el.file, list);
  }
  for (const [file, list] of byFile) {
    list.sort((a, b) => a.start - b.start || b.end - a.end);
    // Ancestors so far; the room is the nearest one that can't move.
    const stack: SourceElement[] = [];
    for (const el of list) {
      while (stack.length && stack[stack.length - 1].end <= el.start) stack.pop();
      let r = `file:${file}`;
      for (let i = stack.length - 1; i >= 0; i--) if (!stack[i].removable) { r = stack[i].id; break; }
      room[el.id] = r;
      if (el.removable) {
        movable.push(el.id);
        if (isSelfContained(files, analysis, el)) free.push(el.id);
      }
      if (canHoldChildren(files, el)) holders.push(el.id);
      stack.push(el);
    }
  }
  return { room, movable, free, holders };
}

const lineStartOf = (src: string, pos: number) => src.lastIndexOf("\n", pos - 1) + 1;
const lineEndOf = (src: string, pos: number) => { const i = src.indexOf("\n", pos); return i < 0 ? src.length : i; };
const aloneOnLine = (src: string, s: number, e: number) => !src.slice(lineStartOf(src, s), s).trim() && !src.slice(e, lineEndOf(src, e)).trim();
const indentAt = (src: string, pos: number) => /^[ \t]*/.exec(src.slice(lineStartOf(src, pos), pos))![0];
/** Re-indents the lines after the first from one indent to another. */
function reindent(text: string, from: string, to: string) {
  if (from === to) return text;
  return text.split("\n").map((line, i) => (i === 0 ? line : line.startsWith(from) ? to + line.slice(from.length) : line)).join("\n");
}

/**
 * Drag and drop: cuts the element out of the code and puts it before or
 * after another element, or at the end of one's content, in the same file
 * or another one (another section's component).
 */
function moveElementTo(files: Record<string, string>, analysis: Analysis, el: SourceElement, targetId: string, position: DropPosition): EditResult {
  const target = analysis.elements.get(targetId);
  if (!target) throw new Error("That spot is no longer in the code. Try again.");
  if (!el.removable) throw new Error("This one holds a whole part of the site, so it can't be dragged. Drag what's inside it, or ask the AI.");
  const sameFile = target.file === el.file;
  if (target.id === el.id || (sameFile && target.start >= el.start && target.end <= el.end)) throw new Error("It can't go inside itself.");
  const free = isSelfContained(files, analysis, el);
  if (!free) {
    if (!sameFile) throw new Error("It shows data from its own part of the site, so it can't go to another part. Ask the AI to move it.");
    const newRoom = position === "inside" && !target.removable ? target.id : roomOf(analysis, target);
    if (newRoom !== roomOf(analysis, el)) throw new Error("It can't move out of its group (it shows data from there). Ask the AI to move it.");
  }

  const src = files[el.file];
  const dest = files[target.file];
  const fromIndent = indentAt(src, el.start);
  const raw = src.slice(el.start, el.end);

  // Where it goes in the destination file (positions in its current text).
  let insertAt: number;
  let before = "";
  let after = "";
  let indent: string;
  if (position === "inside") {
    if (!canHoldChildren(files, target)) throw new Error("Nothing can go inside this one.");
    const closing = dest.lastIndexOf("</", target.end - 1);
    const closeLine = lineStartOf(dest, closing);
    if (!dest.slice(closeLine, closing).trim()) {
      indent = `${indentAt(dest, closing)}  `;
      insertAt = closeLine;
      before = indent;
      after = "\n";
    } else {
      indent = indentAt(dest, target.start);
      insertAt = closing;
    }
  } else {
    if (!target.removable) throw new Error("It can't go next to that one: drop it inside it instead.");
    indent = indentAt(dest, target.start);
    if (aloneOnLine(dest, target.start, target.end)) {
      if (position === "before") { insertAt = lineStartOf(dest, target.start); before = indent; after = "\n"; }
      else { insertAt = lineEndOf(dest, target.end); before = `\n${indent}`; }
    } else {
      insertAt = position === "before" ? target.start : target.end;
    }
  }
  const text = reindent(raw, fromIndent, indent);
  const insertText = before + text + after;

  // Cut it out (its whole line when it's alone on it).
  let cutStart = el.start;
  let cutEnd = el.end;
  if (aloneOnLine(src, el.start, el.end)) {
    cutStart = lineStartOf(src, el.start);
    const end = src.indexOf("\n", el.end);
    cutEnd = end < 0 ? src.length : end + 1;
  }
  const without = src.slice(0, cutStart) + src.slice(cutEnd);
  if (!sameFile) {
    const content = dest.slice(0, insertAt) + insertText + dest.slice(insertAt);
    return { file: target.file, content, selectStart: insertAt + before.length, also: { file: el.file, content: without } };
  }
  if (insertAt > cutStart && insertAt < cutEnd) insertAt = insertAt <= el.start ? cutStart : cutEnd;
  const at = insertAt >= cutEnd ? insertAt - (cutEnd - cutStart) : insertAt;
  const content = without.slice(0, at) + insertText + without.slice(at);
  if (content === src) throw new Error("It's already there.");
  return { file: el.file, content, selectStart: at + before.length };
}

/** Finds the element starting at a position (after an edit, to keep it selected). */
export function elementAt(analysis: Analysis, file: string, start: number): SourceElement | null {
  for (const el of analysis.elements.values()) if (el.file === file && el.start === start) return el;
  return null;
}

/* ------------------------------------------------------------------ */
/* Plain names                                                         */
/* ------------------------------------------------------------------ */

const NAMES: Record<string, string> = {
  h1: "Main heading", h2: "Heading", h3: "Heading", h4: "Small heading", h5: "Small heading", h6: "Small heading",
  p: "Text", span: "Text", strong: "Bold text", b: "Bold text", em: "Italic text", i: "Italic text", small: "Small text", blockquote: "Quote",
  a: "Link", button: "Button", img: "Image", picture: "Image", figure: "Picture", video: "Video", iframe: "Map or video", svg: "Icon",
  nav: "Menu", header: "Header", footer: "Footer", section: "Section", main: "Page", aside: "Side panel", article: "Card",
  form: "Form", input: "Form field", textarea: "Form field", select: "Form field", label: "Label",
  ul: "List", ol: "List", li: "List item", table: "Table", tr: "Table row", td: "Table cell", th: "Table cell", div: "Box",
};

/** What a non-technical person would call it: "Heading", "Button", "Image"… */
export function friendlyName(el: Pick<SourceElement, "tag" | "attrs">, classes: string[] | null = null): string {
  if (el.tag === "a" && classes?.some((c) => /^bg-/.test(c))) return "Button";
  if (/^[A-Z]/.test(el.tag)) return el.tag.replace(/([a-z])([A-Z])/g, "$1 $2");
  return NAMES[el.tag] ?? "Element";
}

/* ------------------------------------------------------------------ */
/* Links                                                               */
/* ------------------------------------------------------------------ */

export type LinkKind = "page" | "section" | "web" | "phone" | "email" | "whatsapp";

export const LINK_KINDS: { id: LinkKind; label: string; placeholder: string }[] = [
  { id: "page", label: "A page on this site", placeholder: "/about" },
  { id: "section", label: "A part of this page", placeholder: "contact" },
  { id: "web", label: "Another website", placeholder: "example.com" },
  { id: "phone", label: "Call a phone number", placeholder: "+1 555 123 4567" },
  { id: "email", label: "Send an email", placeholder: "hello@example.com" },
  { id: "whatsapp", label: "WhatsApp chat", placeholder: "+1 555 123 4567" },
];

/** What a link does, in the editor's terms. */
export function parseLink(href: string): { kind: LinkKind; value: string } {
  const value = href.trim();
  if (/^tel:/i.test(value)) return { kind: "phone", value: value.slice(4) };
  if (/^mailto:/i.test(value)) return { kind: "email", value: value.slice(7).split("?")[0] };
  const wa = /^https?:\/\/(?:wa\.me|api\.whatsapp\.com\/send\?phone=)\/?\+?(\d+)/i.exec(value);
  if (wa) return { kind: "whatsapp", value: `+${wa[1]}` };
  if (value.startsWith("#")) return { kind: "section", value: value.slice(1) };
  if (/^(https?:)?\/\//i.test(value)) return { kind: "web", value };
  return { kind: "page", value: value || "/" };
}

/** The link address for a kind and what was typed. */
export function buildLink(kind: LinkKind, raw: string): string {
  const value = raw.trim();
  switch (kind) {
    case "phone": return `tel:${value.replace(/[^\d+]/g, "")}`;
    case "email": return `mailto:${value}`;
    case "whatsapp": return `https://wa.me/${value.replace(/\D/g, "")}`;
    case "section": return `#${value.replace(/^#/, "").trim().replace(/\s+/g, "-")}`;
    case "web": return /^(https?:)?\/\//i.test(value) ? value : `https://${value}`;
    case "page": return value.startsWith("/") || /\.html?$/i.test(value) ? value : `/${value}`;
  }
}

/** Whether what was typed makes a usable link of that kind (else a hint). */
export function linkProblem(kind: LinkKind, raw: string): string | null {
  const value = raw.trim();
  if (!value) return "Fill this in.";
  if ((kind === "phone" || kind === "whatsapp") && value.replace(/\D/g, "").length < 6) return "Type the full number, with the country code.";
  if (kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return "That doesn't look like an email address.";
  if (kind === "web" && !/^(https?:\/\/)?[^\s/]+\.[^\s]+/.test(value)) return "That doesn't look like a website address.";
  return null;
}

/* ------------------------------------------------------------------ */
/* Tailwind controls                                                   */
/* ------------------------------------------------------------------ */

const COLOR_NAMES = "slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose";
const COLOR = `(?:(?:${COLOR_NAMES})-(?:50|[1-9]00|950)|white|black|transparent|\\[#[0-9a-fA-F]{3,8}\\])`;

/** Groups of mutually exclusive classes the inspector sets with one control. */
export const CLASS_GROUPS = {
  fontSize: { label: "Size", pattern: /^text-(xs|sm|base|lg|xl|[2-9]xl)$/, options: ["text-xs", "text-sm", "text-base", "text-lg", "text-xl", "text-2xl", "text-3xl", "text-4xl", "text-5xl", "text-6xl"] },
  fontWeight: { label: "Weight", pattern: /^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/, options: ["font-light", "font-normal", "font-medium", "font-semibold", "font-bold", "font-extrabold"] },
  textAlign: { label: "Align", pattern: /^text-(left|center|right|justify)$/, options: ["text-left", "text-center", "text-right"] },
  textColor: { label: "Text colour", pattern: new RegExp(`^text-${COLOR}$`), options: [] as string[] },
  background: { label: "Background", pattern: new RegExp(`^bg-${COLOR}$`), options: [] as string[] },
  padding: { label: "Padding", pattern: /^p-(\d+(\.5)?|px)$/, options: ["p-0", "p-1", "p-2", "p-3", "p-4", "p-6", "p-8", "p-10", "p-12", "p-16"] },
  rounded: { label: "Corners", pattern: /^rounded(-(none|sm|md|lg|xl|2xl|3xl|full))?$/, options: ["rounded-none", "rounded-sm", "rounded", "rounded-md", "rounded-lg", "rounded-xl", "rounded-2xl", "rounded-full"] },
  spaceBelow: { label: "Space below", pattern: /^mb-(\d+(\.5)?|px|auto)$/, options: ["mb-0", "mb-2", "mb-4", "mb-6", "mb-8", "mb-12", "mb-16", "mb-24"] },
  shadow: { label: "Shadow", pattern: /^shadow(-(none|xs|sm|md|lg|xl|2xl|inner))?$/, options: ["shadow-none", "shadow-sm", "shadow", "shadow-md", "shadow-lg", "shadow-xl", "shadow-2xl"] },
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

/** A colour class for any hex colour (Tailwind's bracket form): "bg-[#1d4ed8]". */
export const hexClass = (prefix: "text" | "bg", hex: string) => `${prefix}-[${hex.toLowerCase()}]`;

/** The CSS colour of a colour class, for showing it ("bg-[#1d4ed8]" → "#1d4ed8"; named ones from the swatches). */
export function colorOfClass(value: string): string | null {
  const hex = /\[(#[0-9a-fA-F]{3,8})\]$/.exec(value);
  if (hex) return hex[1];
  const suffix = value.replace(/^(text|bg)-/, "");
  return SWATCHES.find(([name]) => name === suffix)?.[1] ?? null;
}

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
 * Runs inside the preview in edit mode. Outlines the element under the
 * pointer with its plain name; a click selects it (links and buttons do
 * nothing while editing) and shows a small toolbar over it. Text can be
 * typed straight into the page (double-click, or Enter), a photo dragged
 * from the computer onto an image replaces it, and the usual shortcuts
 * work (Ctrl+Z, Ctrl+D, Delete, Alt+↑/↓, Esc). Everything is sent to the
 * workspace, which changes the code; the workspace sends back what the
 * selected element allows, so the toolbar only offers what will work.
 */
const EDIT_MODE_SCRIPT = `<script>${String.raw`(() => {
  const ATTR = "ATTR_PLACEHOLDER";
  const NAMES = { h1: "Main heading", h2: "Heading", h3: "Heading", h4: "Small heading", h5: "Small heading", h6: "Small heading", p: "Text", span: "Text", strong: "Bold text", b: "Bold text", em: "Italic text", i: "Italic text", small: "Small text", blockquote: "Quote", a: "Link", button: "Button", img: "Image", picture: "Image", figure: "Picture", video: "Video", iframe: "Map or video", svg: "Icon", nav: "Menu", header: "Header", footer: "Footer", section: "Section", main: "Page", aside: "Side panel", article: "Card", form: "Form", input: "Form field", textarea: "Form field", select: "Form field", label: "Label", ul: "List", ol: "List", li: "List item", table: "Table", div: "Box" };
  const nameOf = (el) => { const tag = el.tagName.toLowerCase(); if (tag === "a" && /(^|\s)bg-/.test(el.getAttribute("class") || "")) return "Button"; return NAMES[tag] || "Element"; };
  const post = (data) => parent.postMessage(Object.assign({ source: "v2c-preview" }, data), "*");
  const box = (style) => { const el = document.createElement("div"); el.setAttribute("data-v2c-overlay", ""); el.style.cssText = "position:fixed;pointer-events:none;z-index:2147483646;display:none;border-radius:3px;" + style; return el; };
  const hoverBox = box("outline:1px dashed #2563eb;outline-offset:1px;");
  const selectBox = box("outline:2px solid #2563eb;outline-offset:1px;");
  const dropBox = box("outline:3px dashed #16a34a;outline-offset:-3px;background:rgba(22,163,74,.15);");
  const label = (bg) => { const el = document.createElement("div"); el.setAttribute("data-v2c-overlay", ""); el.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;display:none;color:#fff;font:600 11px/1.5 system-ui,sans-serif;padding:0 6px;border-radius:3px;white-space:nowrap;background:" + bg; return el; };
  const hoverLabel = label("rgba(37,99,235,.85)");
  const dropLabel = label("#16a34a");
  dropLabel.textContent = "Drop to use this photo";
  // Drag to move: a line where it will land (or a box when it goes inside), and a tag by the pointer.
  const dropLine = box("background:#2563eb;border-radius:2px;box-shadow:0 0 0 1px #fff;");
  const insideBox = box("outline:2px solid #2563eb;outline-offset:-2px;background:rgba(37,99,235,.08);");
  const moveTag = label("#1e293b");
  const guideX = box("background:#db2777;border-radius:0;");
  const guideY = box("background:#db2777;border-radius:0;");

  // The toolbar over the selected element, in its own shadow root so the page's styles can't touch it.
  const host = document.createElement("div");
  host.setAttribute("data-v2c-overlay", "");
  host.style.cssText = "position:fixed;z-index:2147483647;display:none;";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = "<style>.bar{display:flex;align-items:center;gap:2px;background:#1e293b;color:#fff;border-radius:8px;padding:3px;box-shadow:0 4px 14px rgba(0,0,0,.25);font:600 12px/1 system-ui,sans-serif}.name{padding:0 8px 0 6px;opacity:.85;white-space:nowrap}button{all:unset;cursor:pointer;min-width:26px;height:26px;padding:0 6px;border-radius:5px;display:inline-flex;align-items:center;justify-content:center;gap:4px;font:600 12px/1 system-ui,sans-serif;color:#fff;white-space:nowrap}button:hover{background:#334155}button:focus-visible{outline:2px solid #60a5fa}button.main{background:#2563eb}button.main:hover{background:#1d4ed8}button.danger:hover{background:#b91c1c}.sep{width:1px;height:18px;background:#475569;margin:0 2px}</style><div class='bar' role='toolbar' aria-label='Edit the selected element'></div>";
  const bar = shadow.querySelector(".bar");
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
  let caps = {};
  let texts = new Set();
  let hovered = null, selectedId = null, editingEl = null, original = "", dropTarget = null;
  // Test mode: the page works like for a visitor (nothing is selected).
  let testing = false;
  // Drag to move: which elements can move, and where (same "room" in the code).
  let room = {};
  let movable = new Set();
  let free = new Set();
  let freeMode = false;
  let holders = new Set();
  let drag = null; // { el, id, x, y, on, target, position }
  let ignoreClick = false;
  let restored = false;
  let scrollTimer = 0;
  addEventListener("scroll", () => { if (!scrollTimer) scrollTimer = setTimeout(() => { scrollTimer = 0; post({ type: "scroll", y: scrollY }); }, 100); });

  // Popups (a sign-up box, a sale banner, a cookie notice…) cover the page
  // and can't be closed while clicks select things, and every rebuild
  // opens them again. While editing they're hidden, with the scroll lock
  // they put on the page, unless the workspace asks to show one to edit it.
  const POPUP = "data-v2c-popup";
  const popupStyle = document.createElement("style");
  popupStyle.setAttribute("data-v2c-overlay", "");
  popupStyle.textContent = "[" + POPUP + "=hidden]{display:none !important}html.v2c-unlock,html.v2c-unlock body{overflow:auto !important;position:static !important}";
  let shownPopups = new Set();
  let sentPopups = "";
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const isPopup = (el) => {
    if (el.hasAttribute("data-v2c-overlay") || el === host) return false;
    if (el.getAttribute(POPUP) === "hidden") return true;
    if (el.matches("dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]")) return visible(el);
    const st = getComputedStyle(el);
    if (st.position !== "fixed" || st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return false;
    // A fixed background (behind the page, or not clickable) isn't in the way.
    if (st.pointerEvents === "none" || Number(st.zIndex) < 0) return false;
    const r = el.getBoundingClientRect();
    // Big enough to be in the way (not a sticky menu bar or a chat bubble).
    return r.width * r.height >= innerWidth * innerHeight * 0.2;
  };
  const popupKey = (el, index) => el.getAttribute(ATTR) || (el.querySelector("[" + ATTR + "]") || el).getAttribute(ATTR) || "popup-" + index;
  const popupLabel = (el) => {
    const title = el.querySelector("h1,h2,h3,h4,strong,p");
    const text = (title ? title.textContent : el.textContent || "").replace(/ +/g, " ").trim();
    return text ? text.slice(0, 40) : "Popup";
  };
  const scanPopups = () => {
    if (!document.body) return;
    const found = [];
    for (const el of document.body.querySelectorAll("*")) {
      if (found.some((f) => f.contains(el))) continue;
      if (isPopup(el)) found.push(el);
    }
    let anyHidden = false;
    const items = found.map((el, index) => {
      const key = popupKey(el, index);
      const show = testing || shownPopups.has(key);
      if (show) {
        if (el.getAttribute(POPUP) === "hidden") {
          el.removeAttribute(POPUP);
          if (el.v2cClosed) { el.v2cClosed = false; try { el.show(); } catch (e) {} }
        }
      } else {
        if (el.tagName === "DIALOG" && el.open) { el.close(); el.v2cClosed = true; }
        el.setAttribute(POPUP, "hidden");
        anyHidden = true;
      }
      return { key: key, label: popupLabel(el), shown: show };
    });
    document.documentElement.classList.toggle("v2c-unlock", anyHidden);
    if (!popupStyle.isConnected) document.documentElement.append(popupStyle);
    const summary = JSON.stringify(items);
    if (summary !== sentPopups) { sentPopups = summary; post({ type: "popups", items: items }); }
  };
  new MutationObserver(() => { clearTimeout(scanPopups.timer); scanPopups.timer = setTimeout(scanPopups, 60); })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "style", "open", "hidden"] });
  addEventListener("DOMContentLoaded", scanPopups);
  setInterval(scanPopups, 1000);
  const renderBar = (el) => {
    bar.textContent = "";
    bar.dataset.shown = el ? "1" : "0";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = el ? nameOf(el) : "";
    bar.append(name);
    let lastSep = true;
    for (const [action, text, title, cap, kind] of BUTTONS) {
      if (action === "sep") { if (!lastSep) { const s = document.createElement("span"); s.className = "sep"; bar.append(s); lastSep = true; } continue; }
      if (!caps[cap]) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.title = title;
      b.setAttribute("aria-label", title);
      if (kind) b.className = kind;
      if (action === "drag") {
        b.style.cursor = "grab";
        b.addEventListener("mousedown", (event) => { event.stopPropagation(); event.preventDefault(); const sel = selected(); if (sel) startDrag(sel, event, true); });
        b.addEventListener("click", (event) => { event.stopPropagation(); event.preventDefault(); });
      } else b.addEventListener("click", (event) => { event.stopPropagation(); event.preventDefault(); act(action); });
      bar.append(b);
      lastSep = false;
    }
    if (lastSep && bar.lastChild && bar.lastChild.className === "sep") bar.lastChild.remove();
  };
  const mount = () => { if (!host.isConnected) document.documentElement.append(hoverBox, selectBox, dropBox, hoverLabel, dropLabel, dropLine, insideBox, moveTag, guideX, guideY, host); };
  const find = (node) => (node && node.closest ? node.closest("[" + ATTR + "]") : null);
  const ours = (event) => event.composedPath().includes(host);
  const place = (overlay, el) => {
    if (!el) { overlay.style.display = "none"; return null; }
    const r = el.getBoundingClientRect();
    Object.assign(overlay.style, { display: "block", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
    return r;
  };
  const tag = (lbl, r, text) => {
    if (!r) { lbl.style.display = "none"; return; }
    if (text !== undefined) lbl.textContent = text;
    Object.assign(lbl.style, { display: "block", left: Math.max(0, r.left) + "px", top: Math.max(0, r.top - 20) + "px" });
  };
  const selected = () => (selectedId ? document.querySelector("[" + ATTR + '="' + selectedId + '"]') : null);
  const refresh = () => {
    mount();
    if (testing) {
      for (const el of [hoverBox, selectBox, dropBox, hoverLabel, dropLabel, dropLine, insideBox, moveTag, guideX, guideY, host]) el.style.display = "none";
      return;
    }
    const sel = selected();
    const dragging = drag && drag.on;
    const hov = hovered && hovered !== sel && !editingEl && !dragging ? hovered : null;
    tag(hoverLabel, place(hoverBox, hov), hov ? nameOf(hov) : "");
    const r = place(selectBox, sel);
    selectBox.style.outlineColor = editingEl ? "#16a34a" : "#2563eb";
    if (r && !editingEl && !dragging) {
      host.style.display = "block";
      const w = host.offsetWidth || 200, h = host.offsetHeight || 32;
      // Above it; with no room there, inside its top-right corner (never over the next element).
      const above = r.top - h - 6 >= 0;
      const top = above ? r.top - h - 6 : Math.max(0, r.top) + 4;
      const left = above ? r.left : r.right - w - 4;
      Object.assign(host.style, { left: Math.max(4, Math.min(innerWidth - w - 4, left)) + "px", top: Math.min(innerHeight - h, top) + "px" });
    } else host.style.display = "none";
    const d = place(dropBox, dropTarget);
    tag(dropLabel, d);
    showDrop();
  };

  // Drag to move. Press on an element (or the toolbar's ✥) and move the
  // mouse. Snap: a blue line shows where it lands in the layout (before or
  // after another element, or a blue box when it goes into an empty box);
  // the code is reordered so the page works on every screen. Free: it
  // follows the mouse and stays exactly where it's dropped (on tablets and
  // computers), with pink guides to line it up.
  const idOf = (el) => el.getAttribute(ATTR);
  const canMoveEl = (el) => Boolean(el) && movable.has(idOf(el)) && !/^(HTML|BODY|HEAD)$/.test(el.tagName);
  const startDrag = (el, event, now) => {
    if (!canMoveEl(el)) { if (now) post({ type: "action", action: "cant-drag" }); return; }
    // Free placement shows from tablet width up (md); a narrower page drags with Snap.
    const narrow = freeMode && innerWidth < 768;
    drag = { el: el, id: idOf(el), x: event.clientX, y: event.clientY, on: false, target: null, position: null, px: event.clientX, py: event.clientY, free: freeMode && !narrow, narrow: narrow, ox: 0, oy: 0, dx: 0, dy: 0, axis: new Map() };
    if (now) begin();
  };
  const begin = () => {
    drag.on = true;
    if (drag.narrow) post({ type: "action", action: "free-narrow" });
    if (drag.free) {
      const t = getComputedStyle(drag.el).translate;
      if (/%/.test(t)) { post({ type: "action", action: "cant-free" }); drag = null; return; }
      const parts = t === "none" ? [] : t.split(" ");
      drag.ox = parseFloat(parts[0]) || 0;
      drag.oy = parseFloat(parts[1]) || 0;
      // Inline things (a link, a bit of text) only shift as inline blocks.
      drag.inline = getComputedStyle(drag.el).display === "inline";
      if (drag.inline) drag.el.style.setProperty("display", "inline-block", "important");
      drag.base = drag.el.getBoundingClientRect();
      // Edges and centres to line up with: the box around it and its neighbours.
      const others = [];
      const parent = drag.el.parentElement;
      if (parent) {
        others.push(parent.getBoundingClientRect());
        for (const sib of parent.children) if (sib !== drag.el && sib.hasAttribute(ATTR)) others.push(sib.getBoundingClientRect());
      }
      drag.lines = { x: [], y: [] };
      for (const r of others) { drag.lines.x.push(r.left, r.left + r.width / 2, r.right); drag.lines.y.push(r.top, r.top + r.height / 2, r.bottom); }
      drag.scroll0 = scrollY;
    } else drag.el.style.setProperty("opacity", "0.35", "important");
    document.documentElement.style.setProperty("cursor", "grabbing", "important");
    document.documentElement.style.setProperty("user-select", "none", "important");
    if (drag.id !== selectedId) select(drag.id, true);
    refresh();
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
      if (d.free) {
        const x = Math.round(d.ox + d.dx), y = Math.round(d.oy + d.dy);
        if (drop && (d.dx || d.dy)) post({ type: "nudge", id: d.id, x: x, y: y, inline: Boolean(d.inline) });
        else { d.el.style.removeProperty("translate"); if (d.inline) d.el.style.removeProperty("display"); }
      } else {
        d.el.style.removeProperty("opacity");
        if (drop && d.target) {
          // Show it there at once; the rebuilt page follows.
          try {
            if (d.position === "before") d.target.before(d.el);
            else if (d.position === "after") d.target.after(d.el);
            else d.target.append(d.el);
          } catch (e) {}
          post({ type: "move-to", id: d.id, target: idOf(d.target), position: d.position });
        }
      }
    }
    refresh();
  };
  // Elements laid out side by side (a row of cards, menu links) use left/right.
  const sideBySide = (el) => {
    if (drag.axis.has(el)) return drag.axis.get(el);
    let across = false;
    const parent = el.parentElement;
    if (parent) {
      const st = getComputedStyle(parent);
      if (st.display.includes("flex")) across = !st.flexDirection.startsWith("column");
      else {
        const r = el.getBoundingClientRect();
        for (const sib of [el.previousElementSibling, el.nextElementSibling]) {
          if (!sib) continue;
          const s = sib.getBoundingClientRect();
          if (s.width && Math.abs(s.top - r.top) < Math.min(r.height, s.height) / 2) across = true;
        }
      }
    }
    drag.axis.set(el, across);
    return across;
  };
  // Code that shows data stays in its group; plain markup goes anywhere.
  const fits = (r) => free.has(drag.id) || r === room[drag.id];
  const canInside = (el) => { const id = idOf(el); return holders.has(id) && fits(movable.has(id) ? room[id] : id); };
  const canBeside = (el) => { const id = idOf(el); return movable.has(id) && fits(room[id]); };
  const half = (el, x, y) => {
    const r = el.getBoundingClientRect();
    return sideBySide(el) ? (x < r.left + r.width / 2 ? "before" : "after") : (y < r.top + r.height / 2 ? "before" : "after");
  };
  const dropAt = (x, y) => {
    const dragged = drag.el;
    let el = find(document.elementFromPoint(x, y));
    while (el) {
      if (el === dragged || dragged.contains(el)) { el = find(dragged.parentElement); continue; }
      const r = el.getBoundingClientRect();
      const across = sideBySide(el);
      // Near an edge of something movable: next to it.
      const edge = across ? Math.min(x - r.left, r.right - x) : Math.min(y - r.top, r.bottom - y);
      const size = across ? r.width : r.height;
      // A box with things in it: only its rim means "next to it". A box with just text: its outer thirds.
      const hasKids = Array.prototype.some.call(el.children, (kid) => kid !== dragged && kid.hasAttribute(ATTR));
      const rim = hasKids ? 10 : size / 3;
      if (canBeside(el) && (edge < rim || !canInside(el))) return { target: el, position: half(el, x, y) };
      if (canInside(el)) {
        // In a box: next to the closest thing in it (exact spot), or into it when it's empty.
        let best = null, bestDist = Infinity;
        for (const kid of el.children) {
          if (kid === dragged || !kid.hasAttribute(ATTR) || !canBeside(kid)) continue;
          const k = kid.getBoundingClientRect();
          if (!k.width && !k.height) continue;
          const dx = Math.max(k.left - x, 0, x - k.right), dy = Math.max(k.top - y, 0, y - k.bottom);
          const dist = dx * dx + dy * dy;
          if (dist < bestDist) { best = kid; bestDist = dist; }
        }
        if (best) return { target: best, position: half(best, x, y) };
        return { target: el, position: "inside" };
      }
      el = find(el.parentElement);
    }
    return null;
  };
  const SNAP = 6;
  const moveFree = () => {
    let dx = drag.px - drag.x, dy = drag.py - drag.y + (scrollY - drag.scroll0);
    const b = drag.base;
    let gx = null, gy = null;
    const snap = (pos, lines) => { for (const line of lines) for (const p of pos) if (Math.abs(line - p.v) <= SNAP) return { shift: line - p.v, at: line }; return null; };
    const sx = snap([{ v: b.left + dx }, { v: b.left + b.width / 2 + dx }, { v: b.right + dx }], drag.lines.x);
    if (sx) { dx += sx.shift; gx = sx.at; }
    const top = b.top - (scrollY - drag.scroll0);
    const sy = snap([{ v: top + dy }, { v: top + b.height / 2 + dy }, { v: top + b.height + dy }], drag.lines.y.map((v) => v - (scrollY - drag.scroll0)));
    if (sy) { dy += sy.shift; gy = sy.at; }
    drag.dx = dx;
    drag.dy = dy;
    drag.el.style.setProperty("translate", (drag.ox + dx) + "px " + (drag.oy + dy) + "px", "important");
    guideX.style.display = gx === null ? "none" : "block";
    if (gx !== null) Object.assign(guideX.style, { left: gx + "px", top: "0px", width: "1px", height: innerHeight + "px" });
    guideY.style.display = gy === null ? "none" : "block";
    if (gy !== null) Object.assign(guideY.style, { left: "0px", top: gy + "px", width: innerWidth + "px", height: "1px" });
  };
  const showDrop = () => {
    const on = drag && drag.on;
    if (!on || !drag.free) guideX.style.display = guideY.style.display = "none";
    const show = on && !drag.free && drag.target;
    if (!show) dropLine.style.display = insideBox.style.display = "none";
    if (on) {
      const text = drag.free ? Math.round(drag.ox + drag.dx) + ", " + Math.round(drag.oy + drag.dy) : show ? (drag.position === "inside" ? "Put inside " + nameOf(drag.target) : "Move here") : "Moving: " + nameOf(drag.el);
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
  let frame = 0;
  const step = () => {
    frame = 0;
    if (!drag || !drag.on) return;
    if (drag.free) moveFree();
    else {
      const spot = dropAt(drag.px, drag.py);
      drag.target = spot ? spot.target : null;
      drag.position = spot ? spot.position : null;
    }
    refresh();
  };
  document.addEventListener("mousedown", (event) => {
    if (testing || ours(event) || editingEl || event.button !== 0) return;
    let el = find(event.target);
    const sel = selected();
    // Pressing inside the selected element drags it (select a whole card, then drag it).
    if (sel && sel.contains(event.target)) el = sel;
    while (el && !canMoveEl(el)) el = find(el.parentElement);
    if (el) startDrag(el, event, false);
  }, true);
  document.addEventListener("mousemove", (event) => {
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
    if (!frame) frame = requestAnimationFrame(step);
  }, true);
  document.addEventListener("mouseup", (event) => {
    if (!drag) return;
    // Where it was let go, even if the last move hasn't been drawn yet.
    if (drag.on) {
      drag.px = event.clientX;
      drag.py = event.clientY;
      if (frame) { cancelAnimationFrame(frame); frame = 0; }
      step();
    }
    endDrag(event.button === 0);
  }, true);
  // Near the top or bottom edge, scroll while dragging.
  setInterval(() => {
    if (!drag || !drag.on) return;
    const edge = 50;
    const dy = drag.py < edge ? -18 : drag.py > innerHeight - edge ? 18 : 0;
    if (!dy) return;
    scrollBy(0, dy);
    if (!frame) frame = requestAnimationFrame(step);
  }, 30);
  // The browser's own dragging of images and links would get in the way.
  document.addEventListener("dragstart", (event) => { if (!testing) event.preventDefault(); }, true);
  const select = (id, fromPage) => {
    if (editingEl) finish(true);
    selectedId = id;
    if (fromPage) post({ type: "select", id });
    refresh();
  };

  // Typing straight into the page.
  const startEdit = () => {
    const el = selected();
    if (!el || !texts.has(selectedId) || editingEl) return;
    editingEl = el;
    original = el.textContent;
    el.setAttribute("contenteditable", "plaintext-only");
    if (el.contentEditable !== "plaintext-only") el.setAttribute("contenteditable", "true");
    el.setAttribute("spellcheck", "true");
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    post({ type: "typing", on: true });
    refresh();
  };
  const finish = (save) => {
    const el = editingEl;
    if (!el) return;
    editingEl = null;
    el.removeAttribute("contenteditable");
    el.removeAttribute("spellcheck");
    const value = el.innerText.replace(/\s+/g, " ").trim();
    const before = original.replace(/\s+/g, " ").trim();
    if (!save || !value) el.textContent = original;
    else if (value !== before) post({ type: "text", id: el.getAttribute(ATTR), value: value });
    post({ type: "typing", on: false });
    refresh();
  };
  document.addEventListener("focusout", (event) => { if (editingEl && event.target === editingEl) finish(true); }, true);
  document.addEventListener("paste", (event) => {
    if (!editingEl) return;
    event.preventDefault();
    const text = (event.clipboardData && event.clipboardData.getData("text/plain")) || "";
    document.execCommand("insertText", false, text.replace(/\s+/g, " "));
  }, true);

  const act = (action) => {
    if (action === "edit-text") return startEdit();
    if (action === "parent") return post({ type: "action", action: "parent" });
    post({ type: "action", action: action });
  };

  document.addEventListener("mouseover", (event) => { if (testing || ours(event)) return; hovered = find(event.target); refresh(); }, true);
  document.addEventListener("mouseleave", () => { hovered = null; refresh(); });
  for (const type of ["click", "submit", "auxclick"]) {
    window.addEventListener(type, (event) => {
      if (testing || ours(event)) return;
      if (editingEl && editingEl.contains(event.target)) return;
      if (ignoreClick && type === "click") { event.preventDefault(); event.stopPropagation(); return; }
      event.preventDefault();
      event.stopPropagation();
      if (type !== "click") return;
      const el = find(event.target);
      if (!el) return select(null, true);
      const id = el.getAttribute(ATTR);
      // A second click on selected text starts typing, like in a slide editor.
      if (id === selectedId && texts.has(id)) return startEdit();
      select(id, true);
    }, true);
  }
  window.addEventListener("dblclick", (event) => {
    if (testing || ours(event) || editingEl) return;
    event.preventDefault();
    const el = find(event.target);
    if (!el) return;
    select(el.getAttribute(ATTR), true);
    startEdit();
  }, true);

  document.addEventListener("keydown", (event) => {
    if (testing) return;
    const mod = event.ctrlKey || event.metaKey;
    if (drag && drag.on && event.key === "Escape") { event.preventDefault(); return endDrag(false); }
    if (editingEl) {
      if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); finish(true); }
      else if (event.key === "Escape") { event.preventDefault(); finish(false); }
      return;
    }
    const key = event.key.toLowerCase();
    let action = null;
    if (mod && key === "z") action = event.shiftKey ? "redo" : "undo";
    else if (mod && key === "y") action = "redo";
    else if (mod && key === "s") action = "save";
    else if (!selectedId) return;
    else if (mod && key === "d") action = "duplicate";
    else if (event.altKey && event.key === "ArrowUp") action = "up";
    else if (event.altKey && event.key === "ArrowDown") action = "down";
    else if (event.key === "Delete" || event.key === "Backspace") action = "delete";
    else if (event.key === "Enter" && event.shiftKey) action = "parent";
    else if (event.key === "Enter") action = "edit-text";
    else if (event.key === "Escape") { event.preventDefault(); return select(null, true); }
    if (!action) return;
    event.preventDefault();
    act(action);
  }, true);

  // Drag a photo from the computer onto an image to use it.
  const imageAt = (node) => { const el = find(node); return el && el.tagName === "IMG" && caps.dropImages ? el : null; };
  const hasFiles = (event) => event.dataTransfer && Array.prototype.includes.call(event.dataTransfer.types || [], "Files");
  document.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dropTarget = imageAt(event.target);
    event.dataTransfer.dropEffect = dropTarget ? "copy" : "none";
    refresh();
  }, true);
  document.addEventListener("dragleave", (event) => { if (!event.relatedTarget) { dropTarget = null; refresh(); } }, true);
  document.addEventListener("drop", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    const img = imageAt(event.target);
    dropTarget = null;
    refresh();
    const file = event.dataTransfer.files[0];
    if (!img) return;
    if (!file || !/^image\//.test(file.type)) return post({ type: "action", action: "not-an-image" });
    select(img.getAttribute(ATTR), true);
    post({ type: "drop-image", id: img.getAttribute(ATTR), file: file });
  }, true);

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.source !== "v2c-editor") return;
    if (data.type === "select") {
      const changed = data.id !== selectedId;
      if (editingEl && changed) finish(true);
      selectedId = data.id;
      caps = data.caps || {};
      texts = new Set(data.texts || []);
      freeMode = Boolean(data.free);
      // A freshly built page: back to where the person was, and report popups again.
      if (typeof data.scroll === "number" && !restored) { restored = true; const want = data.scroll; let tries = 0; const go = () => { scrollTo(0, want); if (Math.abs(scrollY - want) > 2 && ++tries < 12) setTimeout(go, 40); }; go(); sentPopups = ""; setTimeout(scanPopups, 100); }
      if (data.drag) {
        room = data.drag.room || {};
        movable = new Set(data.drag.movable || []);
        free = new Set(data.drag.free || []);
        holders = new Set(data.drag.holders || []);
      }
      const nextShown = new Set(data.shownPopups || []);
      const nextTesting = Boolean(data.testing);
      if (nextTesting !== testing || [...nextShown].join() !== [...shownPopups].join()) {
        if (nextTesting && editingEl) finish(true);
        testing = nextTesting;
        shownPopups = nextShown;
        scanPopups();
      }
      renderBar(selected());
      if (changed && data.reveal) { const el = selected(); if (el) el.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
      refresh();
    }
    if (data.type === "edit-text") startEdit();
  });
  // Layout changes (fonts, images, late renders) move things: keep up.
  setInterval(() => { if (selectedId && bar.dataset.shown !== "1" && selected()) renderBar(selected()); refresh(); }, 300);
  addEventListener("scroll", refresh, true);
  addEventListener("resize", refresh);
})();
`.replace("ATTR_PLACEHOLDER", ID_ATTRIBUTE)}</script>`;

/** The preview page with the edit-mode script added. */
export function withEditMode(html: string): string {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${EDIT_MODE_SCRIPT}`) : `${EDIT_MODE_SCRIPT}${html}`;
}
