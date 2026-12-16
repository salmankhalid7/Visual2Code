import { editModeScript } from "./editModeScript.ts";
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
  /** Just after the opening tag's ">" (where its content starts). */
  openEnd: number;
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


const decodeEntities = (value: string) =>
  value.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/* ------------------------------------------------------------------ */
/* Markup (Vue templates, HTML pages)                                  */
/* ------------------------------------------------------------------ */

type Partial = Omit<SourceElement, "id" | "file" | "line"> & { children: number };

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
// Parsed files by content: an edit re-parses only the file it changed.
const parseCache = new Map<string, { found: Partial[]; lines: number[] }>();
function parsed(stack: EditStack, src: string) {
  const key = `${stack}\u0000${src}`;
  let hit = parseCache.get(key);
  if (hit) {
    parseCache.delete(key);
    parseCache.set(key, hit);
    return hit;
  }
  const found = stack === "react" ? jsxElements(src) : stack === "vue" ? vueElements(src) : htmlElements(src);
  // Line numbers by binary search over line starts (not a scan per element).
  const lines = [0];
  for (let i = 0; i < src.length; i += 1) if (src.charCodeAt(i) === 10) lines.push(i + 1);
  hit = { found, lines };
  parseCache.set(key, hit);
  if (parseCache.size > 200) parseCache.delete(parseCache.keys().next().value as string);
  return hit;
}
function lineAt(lines: number[], offset: number) {
  let lo = 0, hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid] <= offset) lo = mid; else hi = mid - 1;
  }
  return lo + 1;
}

export function analyse(files: Record<string, string>, stack: EditStack): Analysis {
  const elements = new Map<string, SourceElement>();
  editableSourceFiles(files, stack).forEach((file, fileIndex) => {
    const src = files[file];
    const { found, lines } = parsed(stack, src);
    found.forEach((el, index) => {
      const id = `${fileIndex}.${index}`;
      elements.set(id, { id, file, tag: el.tag, line: lineAt(lines, el.start), start: el.start, end: el.end, nameEnd: el.nameEnd, openEnd: el.openEnd, attrs: el.attrs, text: el.text, removable: el.removable });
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
  /** Drag and drop: put it (and `others`) before, after or inside another element. */
  | { type: "moveTo"; target: string; position: DropPosition; others?: string[] }
  /** Add markup before, after or inside this element. */
  | { type: "insert"; markup: string; position: DropPosition }
  /** Replace its formatted text (bold, links, coloured words). */
  | { type: "rich"; nodes: RichNode[] };

export type DropPosition = "before" | "after" | "inside";

/** An applied edit: the file's new content, and where the edited element now starts (to keep it selected). */
/** The changed file (where the element now is), and a second one when it moved between files. */
export type EditResult = { file: string; content: string; selectStart: number | null; also?: Record<string, string> };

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
  if (el && edit.type === "moveTo") {
    const others = (edit.others ?? []).map((other) => analysis.elements.get(other)).filter((o): o is SourceElement => Boolean(o));
    return moveElementsTo(files, analysis, [el, ...others], edit.target, edit.position);
  }
  if (el && edit.type === "insert") return insertMarkup(files, el, edit.position, edit.markup);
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
    case "rich": {
      const range = richRange(files, analysis, el);
      if (!range) throw new Error("This text is worked out in code; edit it in the code or ask the AI.");
      const body = buildRich(edit.nodes, stack, el.tag === "a");
      if (!body) throw new Error("The text can't be empty. Delete the element instead.");
      return { file: el.file, content: replace(range.start, range.end, body) };
    }
    case "move":
    case "moveTo":
    case "insert":
      throw new Error("Moving and adding are handled separately.");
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
/** Re-indents the lines after the first from one indent to another (blank lines stay blank). */
function reindent(text: string, from: string, to: string) {
  if (from === to) return text;
  return text.split("\n").map((line, i) => (i === 0 || !line.trim() ? line : line.startsWith(from) ? to + line.slice(from.length) : to + line.trimStart())).join("\n");
}

/** Where new code goes, before/after an element or at the end of its content, and how it's laid out there. */
function spotFor(files: Record<string, string>, target: SourceElement, position: DropPosition) {
  const dest = files[target.file];
  if (position === "inside") {
    if (!canHoldChildren(files, target)) throw new Error("Nothing can go inside this one.");
    const closing = dest.lastIndexOf("</", target.end - 1);
    const closeLine = lineStartOf(dest, closing);
    if (!dest.slice(closeLine, closing).trim()) {
      const indent = `${indentAt(dest, closing)}  `;
      return { insertAt: closeLine, before: indent, after: "\n", indent, block: true };
    }
    // "<div>Text</div>" on one line: open it up so the new part gets its own line.
    if (!dest.slice(target.openEnd, closing).trim()) {
      const indent = `${indentAt(dest, target.start)}  `;
      return { insertAt: closing, before: `\n${indent}`, after: `\n${indentAt(dest, target.start)}`, indent, block: true };
    }
    return { insertAt: closing, before: "", after: "", indent: indentAt(dest, target.start), block: false };
  }
  if (!target.removable) throw new Error("It can't go next to that one: drop it inside it instead.");
  const indent = indentAt(dest, target.start);
  if (aloneOnLine(dest, target.start, target.end)) {
    return position === "before"
      ? { insertAt: lineStartOf(dest, target.start), before: indent, after: "\n", indent, block: true }
      : { insertAt: lineEndOf(dest, target.end), before: `\n${indent}`, after: "", indent, block: true };
  }
  return { insertAt: position === "before" ? target.start : target.end, before: "", after: "", indent, block: false };
}

type Replacement = { start: number; end: number; text: string };
/** Applies non-overlapping replacements from the end backwards (cuts before an insert at the same spot). */
function replaceAll(src: string, reps: Replacement[]) {
  const ordered = [...reps].sort((a, b) => b.start - a.start || (b.end - b.start) - (a.end - a.start));
  let out = src;
  for (const r of ordered) out = out.slice(0, r.start) + r.text + out.slice(r.end);
  return out;
}

/**
 * Drag and drop: cuts the elements out of the code and puts them, in page
 * order, before or after another element or at the end of one's content,
 * in the same file or another one (another section's component).
 */
function moveElementsTo(files: Record<string, string>, analysis: Analysis, picked: SourceElement[], targetId: string, position: DropPosition): EditResult {
  const target = analysis.elements.get(targetId);
  if (!target) throw new Error("That spot is no longer in the code. Try again.");
  const els = outermost(picked);
  for (const el of els) {
    if (!el.removable) throw new Error("This one holds a whole part of the site, so it can't be dragged. Drag what's inside it, or ask the AI.");
    if (target.id === el.id || (target.file === el.file && target.start >= el.start && target.end <= el.end)) throw new Error("It can't go inside itself.");
    if (!isSelfContained(files, analysis, el)) {
      if (target.file !== el.file) throw new Error("It shows data from its own part of the site, so it can't go to another part. Ask the AI to move it.");
      const newRoom = position === "inside" && !target.removable ? target.id : roomOf(analysis, target);
      if (newRoom !== roomOf(analysis, el)) throw new Error("It can't move out of its group (it shows data from there). Ask the AI to move it.");
    }
  }
  const spot = spotFor(files, target, position);
  const pieces = els.map((el) => reindent(files[el.file].slice(el.start, el.end), indentAt(files[el.file], el.start), spot.indent));
  const insertText = spot.before + pieces.join(spot.block ? `\n${spot.indent}` : "") + spot.after;

  const reps = new Map<string, Replacement[]>();
  const add = (file: string, r: Replacement) => reps.set(file, [...(reps.get(file) ?? []), r]);
  let insertAt = spot.insertAt;
  for (const el of els) {
    const src = files[el.file];
    let cutStart = el.start;
    let cutEnd = el.end;
    if (aloneOnLine(src, el.start, el.end)) {
      cutStart = lineStartOf(src, el.start);
      const end = src.indexOf("\n", el.end);
      cutEnd = end < 0 ? src.length : end + 1;
    }
    if (el.file === target.file && insertAt > cutStart && insertAt < cutEnd) insertAt = insertAt <= el.start ? cutStart : cutEnd;
    add(el.file, { start: cutStart, end: cutEnd, text: "" });
  }
  add(target.file, { start: insertAt, end: insertAt, text: insertText });
  const out: Record<string, string> = {};
  for (const [file, list] of reps) out[file] = replaceAll(files[file], list);
  // Where the moved code starts now (cuts before it shift it back).
  const shift = (reps.get(target.file) ?? []).filter((r) => r.text === "" && r.end <= insertAt).reduce((n, r) => n + (r.end - r.start), 0);
  const content = out[target.file];
  delete out[target.file];
  if (content === files[target.file] && Object.keys(out).every((f) => out[f] === files[f])) throw new Error("It's already there.");
  return { file: target.file, content, selectStart: insertAt - shift + spot.before.length, ...(Object.keys(out).length ? { also: out } : {}) };
}

/** Adds new markup (from the Add panel or the clipboard) before/after/inside an element. */
function insertMarkup(files: Record<string, string>, target: SourceElement, position: DropPosition, markup: string): EditResult {
  const spot = spotFor(files, target, position);
  const lines = markup.trim().split("\n");
  const text = spot.block
    ? lines.map((line, i) => (i === 0 || !line.trim() ? line : spot.indent + line)).join("\n")
    : lines.join(" ");
  const dest = files[target.file];
  const content = dest.slice(0, spot.insertAt) + spot.before + text + spot.after + dest.slice(spot.insertAt);
  return { file: target.file, content, selectStart: spot.insertAt + spot.before.length };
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
  spaceAbove: { label: "Space above", pattern: /^mt-(\d+(\.5)?|px|auto)$/, options: ["mt-0", "mt-2", "mt-4", "mt-6", "mt-8", "mt-12", "mt-16", "mt-24"] },
  borderWidth: { label: "Border", pattern: /^border(-(0|2|4|8))?$/, options: ["border-0", "border", "border-2", "border-4"] },
  borderColor: { label: "Border colour", pattern: new RegExp(`^border-${COLOR}$`), options: [] as string[] },
  direction: { label: "Direction", pattern: /^flex-(row|col)(-reverse)?$/, options: ["flex-row", "flex-col"] },
  gap: { label: "Gap", pattern: /^gap-(\d+(\.5)?|px)$/, options: ["gap-0", "gap-2", "gap-4", "gap-6", "gap-8", "gap-12", "gap-16"] },
  alignItems: { label: "Align items", pattern: /^items-(start|center|end|stretch|baseline)$/, options: ["items-start", "items-center", "items-end", "items-stretch"] },
  justify: { label: "Spread", pattern: /^justify-(start|center|end|between|around|evenly)$/, options: ["justify-start", "justify-center", "justify-end", "justify-between", "justify-around"] },
  columns: { label: "Columns", pattern: /^grid-cols-(\d+|none)$/, options: ["grid-cols-1", "grid-cols-2", "grid-cols-3", "grid-cols-4"] },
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
export const hexClass = (prefix: "text" | "bg" | "border", hex: string) => `${prefix}-[${hex.toLowerCase()}]`;

/** The CSS colour of a colour class, for showing it ("bg-[#1d4ed8]" → "#1d4ed8"; named ones from the swatches). */
export function colorOfClass(value: string): string | null {
  const hex = /\[(#[0-9a-fA-F]{3,8})\]$/.exec(value);
  if (hex) return hex[1];
  const suffix = value.replace(/^(text|bg|border)-/, "");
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


/* ------------------------------------------------------------------ */
/* Screens: every screen, or phones only                               */
/* ------------------------------------------------------------------ */

/** Where a style change applies: every screen, or phones only (Tailwind's max-md:). */
export type Scope = "all" | "phone";
const BREAKPOINT = /^(sm|md|lg|xl|2xl):/;
const PHONE = "max-md:";
const DISPLAY = /^(block|inline-block|inline|flex|inline-flex|grid|inline-grid|table|flow-root|contents)$/;
const uniq = (list: string[]) => [...new Set(list)];

/** The group's value on the screens being edited, and whether phones just follow computers. */
export function readGroup(classes: string[], group: ClassGroup, scope: Scope): { value: string; inherited: boolean } {
  const { pattern } = CLASS_GROUPS[group];
  const base = classes.find((c) => pattern.test(c)) ?? "";
  if (scope === "phone") {
    const phone = classes.find((c) => c.startsWith(PHONE) && pattern.test(c.slice(PHONE.length)));
    return phone ? { value: phone.slice(PHONE.length), inherited: false } : { value: base, inherited: true };
  }
  // On a computer the widest breakpoint wins (md:text-6xl over text-4xl).
  for (const bp of ["lg:", "md:"]) {
    const hit = classes.find((c) => c.startsWith(bp) && pattern.test(c.slice(bp.length)));
    if (hit) return { value: hit.slice(bp.length), inherited: false };
  }
  return { value: base, inherited: false };
}

/**
 * Sets the group for the screens being edited ("" removes it). On every
 * screen it replaces the base and computer-size values, so what you see is
 * what you get; if phones had their own size before, they keep it.
 */
export function writeGroup(classes: string[], group: ClassGroup, value: string, scope: Scope): string[] {
  const { pattern } = CLASS_GROUPS[group];
  const isPhone = (c: string) => c.startsWith(PHONE) && pattern.test(c.slice(PHONE.length));
  const base = classes.find((c) => pattern.test(c)) ?? "";
  if (scope === "phone") {
    const kept = classes.filter((c) => !isPhone(c));
    return value && value !== base ? uniq([...kept, PHONE + value]) : kept;
  }
  const responsive = classes.filter((c) => BREAKPOINT.test(c) && pattern.test(c.replace(BREAKPOINT, "")));
  const next = classes.filter((c) => !pattern.test(c) && !responsive.includes(c));
  if (value) next.push(value);
  if (responsive.length > 0 && base && base !== value && !classes.some(isPhone)) next.push(PHONE + base);
  return uniq(next);
}

/** Whether it shows on phones and on computers. */
export function shownOn(classes: string[]): { phone: boolean; computer: boolean } {
  const baseHidden = classes.includes("hidden");
  const wideDisplay = classes.some((c) => /^(md|lg):/.test(c) && DISPLAY.test(c.replace(/^(md|lg):/, "")));
  return {
    phone: !classes.includes("max-md:hidden") && !baseHidden,
    computer: !classes.includes("md:hidden") && !classes.includes("lg:hidden") && (!baseHidden || wideDisplay),
  };
}

/** Shows or hides it on phones or on computers. */
export function setShownOn(classes: string[], device: "phone" | "computer", show: boolean): string[] {
  let next = [...classes];
  const drop = (c: string) => { next = next.filter((x) => x !== c); };
  const wide = () => next.find((c) => /^(md|lg):/.test(c) && DISPLAY.test(c.replace(/^(md|lg):/, "")));
  if (device === "phone") {
    if (!show) return uniq([...next, "max-md:hidden"]);
    drop("max-md:hidden");
    if (next.includes("hidden")) {
      drop("hidden");
      const w = wide();
      if (w) { drop(w); next.push(w.replace(/^(md|lg):/, "")); } // "hidden md:flex" → "flex"
      else next.push("md:hidden"); // it was hidden everywhere: computers stay as they were
    }
    return uniq(next);
  }
  if (!show) return uniq([...next, "md:hidden"]);
  drop("md:hidden");
  drop("lg:hidden");
  if (next.includes("hidden") && !wide()) { drop("hidden"); next.push("max-md:hidden"); }
  return uniq(next);
}

/** A size from the resize handles: pixels, or the whole width of the box around it. */
export type SizeChange = { width?: number | "full"; height?: number; inline?: boolean; image?: boolean; current?: { width: number; height: number } };

/** The classes for a new size (on the screens being edited). Phones never get wider than the screen. */
export function sizeClasses(classes: string[], change: SizeChange, scope: Scope): string[] {
  const pre = scope === "phone" ? PHONE : "";
  const on = (c: string, re: RegExp) => scope === "phone"
    ? c.startsWith(PHONE) && re.test(c.slice(PHONE.length))
    : (BREAKPOINT.test(c) || !c.includes(":")) && re.test(c.replace(BREAKPOINT, ""));
  let next = [...classes];
  let { width, height } = change;
  if (next.some((c) => on(c, /^size-/))) {
    next = next.filter((c) => !on(c, /^size-/));
    if (width === undefined && change.current) width = change.current.width;
    if (height === undefined && change.current) height = change.current.height;
  }
  if (width !== undefined) {
    next = next.filter((c) => !on(c, /^(w|min-w|max-w)-/));
    if (width === "full") next.push(`${pre}w-full`);
    else next.push(`${pre}w-[${Math.max(1, Math.round(width))}px]`, `${pre}max-w-full`);
  }
  if (height !== undefined) {
    next = next.filter((c) => !on(c, /^(h|min-h|max-h)-/));
    next.push(`${pre}h-[${Math.max(1, Math.round(height))}px]`);
    if (change.image && !next.some((c) => /^object-/.test(c))) next.push("object-cover");
  }
  // Inline things (a link) only take a size as inline blocks.
  if (change.inline && !next.some((c) => DISPLAY.test(c) && c !== "inline")) next = [...next.filter((c) => c !== "inline"), "inline-block"];
  return uniq(next);
}

/** Free placement offsets: md: so phones keep the tidy layout. */
export const isOffsetClass = (c: string) => /^md:translate-[xy]-\[-?\d+(\.\d+)?px\]$/.test(c);

/** The classes that put it x/y pixels from its place (0, 0 puts it back). Null when its design already moves it. */
export function offsetClasses(classes: string[], x: number, y: number, inline: boolean): string[] | null {
  if (classes.some((c) => /(^|:)-?translate-/.test(c) && !isOffsetClass(c))) return null;
  const next = classes.filter((c) => !isOffsetClass(c));
  if (x) next.push(`md:translate-x-[${Math.round(x)}px]`);
  if (y) next.push(`md:translate-y-[${Math.round(y)}px]`);
  if ((x || y) && inline && !next.includes("md:inline-block")) next.push("md:inline-block");
  return next;
}

/** The look of an element, to copy onto others ("copy style"). */
export const STYLE_GROUPS: ClassGroup[] = ["fontSize", "fontWeight", "textAlign", "textColor", "background", "padding", "rounded", "shadow", "borderWidth", "borderColor"];
export function styleOf(classes: string[]): Record<string, string> {
  return Object.fromEntries(STYLE_GROUPS.map((group) => [group, readGroup(classes, group, "all").value]));
}
export function applyStyle(classes: string[], style: Record<string, string>): string[] {
  let next = classes;
  for (const group of STYLE_GROUPS) if (typeof style[group] === "string") next = writeGroup(next, group, style[group], "all");
  return next;
}

/* ------------------------------------------------------------------ */
/* Adding things                                                       */
/* ------------------------------------------------------------------ */

export type InsertKind = "heading" | "text" | "button" | "image" | "icon" | "divider" | "spacer" | "columns2" | "columns3" | "card" | "section" | "video" | "map";

/** What the Add panel offers, in plain words. */
export const INSERT_ITEMS: { kind: InsertKind; label: string; icon: string; hint: string }[] = [
  { kind: "heading", label: "Heading", icon: "H", hint: "A title for a part of the page" },
  { kind: "text", label: "Text", icon: "¶", hint: "A paragraph" },
  { kind: "button", label: "Button", icon: "▭", hint: "A button that goes somewhere" },
  { kind: "image", label: "Photo", icon: "🖼", hint: "A photo (replace it after adding)" },
  { kind: "icon", label: "Icon", icon: "★", hint: "A small star icon" },
  { kind: "card", label: "Card", icon: "▢", hint: "A box with a title and text" },
  { kind: "columns2", label: "2 columns", icon: "▥", hint: "Side by side on computers, stacked on phones" },
  { kind: "columns3", label: "3 columns", icon: "▦", hint: "Side by side on computers, stacked on phones" },
  { kind: "section", label: "Section", icon: "▤", hint: "A new part of the page" },
  { kind: "divider", label: "Divider", icon: "—", hint: "A thin line" },
  { kind: "spacer", label: "Space", icon: "↕", hint: "Empty space" },
  { kind: "video", label: "Video", icon: "▶", hint: "A YouTube video (paste its link after adding)" },
  { kind: "map", label: "Map", icon: "⌖", hint: "A Google map (type the address after adding)" },
];

const column = (title: string) => `  <div class="rounded-lg bg-zinc-50 p-6">
    <h3 class="text-lg font-semibold">${title}</h3>
    <p class="mt-2 text-zinc-600">Add your text here.</p>
  </div>`;

// Written as HTML (class=, self-closed empty tags) and converted per stack.
const SNIPPETS: Record<InsertKind, string> = {
  heading: `<h2 class="text-3xl font-bold">A new heading</h2>`,
  text: `<p class="leading-relaxed">Write something here. Double-click to type.</p>`,
  button: `<a href="#" class="inline-block rounded-lg bg-blue-600 px-5 py-2.5 font-medium text-white">Click here</a>`,
  image: `<img src="https://placehold.co/800x500?text=Your+photo" alt="" class="h-auto w-full max-w-xl rounded-lg object-cover" />`,
  icon: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" class="size-10 text-amber-500"><path d="M12 2l2.9 6.6 7.1.6-5.4 4.7 1.6 7-6.2-3.7-6.2 3.7 1.6-7L2 9.2l7.1-.6z" /></svg>`,
  card: `<div class="rounded-xl border border-zinc-200 p-6 shadow-sm">
  <h3 class="text-lg font-semibold">Card title</h3>
  <p class="mt-2 text-zinc-600">A short description.</p>
</div>`,
  columns2: `<div class="grid gap-6 md:grid-cols-2">
${column("First column")}
${column("Second column")}
</div>`,
  columns3: `<div class="grid gap-6 md:grid-cols-3">
${column("First column")}
${column("Second column")}
${column("Third column")}
</div>`,
  section: `<section class="px-6 py-16">
  <div class="mx-auto max-w-5xl">
    <h2 class="text-3xl font-bold">New section</h2>
    <p class="mt-4 text-zinc-600">Tell visitors more here.</p>
  </div>
</section>`,
  divider: `<hr class="my-8 border-zinc-200" />`,
  spacer: `<div class="h-12" aria-hidden="true"></div>`,
  video: `<iframe src="https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ" title="Video" class="aspect-video w-full max-w-3xl rounded-lg" allow="encrypted-media; picture-in-picture; fullscreen" loading="lazy"></iframe>`,
  map: `<iframe src="https://maps.google.com/maps?q=London&amp;output=embed" title="Map" class="h-80 w-full rounded-lg" loading="lazy"></iframe>`,
};

/** The markup to add for a kind, written for the project's stack. */
export function snippet(kind: InsertKind, stack: EditStack): string {
  return convertMarkup(SNIPPETS[kind], "html", stack) ?? SNIPPETS[kind];
}

/** A YouTube link (or embed link) as an embed address, or null. */
export function videoEmbed(url: string): string | null {
  const m = /(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{11})/.exec(url.trim());
  return m ? `https://www.youtube-nocookie.com/embed/${m[1]}` : null;
}
/** An address as a Google map embed. */
export const mapEmbed = (address: string) => `https://maps.google.com/maps?q=${encodeURIComponent(address.trim())}&output=embed`;
/** The address shown in a Google map embed, if it is one. */
export function mapAddress(src: string): string | null {
  const m = /^https:\/\/maps\.google\.com\/maps\?q=([^&]*)&(?:amp;)?output=embed$/.exec(src);
  if (!m) return null;
  try { return decodeURIComponent(m[1].replace(/\+/g, " ")); } catch { return null; }
}

const REACT_ATTRS: Record<string, string> = {
  class: "className", for: "htmlFor", tabindex: "tabIndex", readonly: "readOnly", maxlength: "maxLength", minlength: "minLength",
  autocomplete: "autoComplete", autofocus: "autoFocus", srcset: "srcSet", crossorigin: "crossOrigin", viewbox: "viewBox",
  "stroke-width": "strokeWidth", "stroke-linecap": "strokeLinecap", "stroke-linejoin": "strokeLinejoin", "fill-rule": "fillRule",
  "clip-rule": "clipRule", "stroke-miterlimit": "strokeMiterlimit", "fill-opacity": "fillOpacity", "stroke-opacity": "strokeOpacity",
  allowfullscreen: "allowFullScreen", frameborder: "frameBorder", colspan: "colSpan", rowspan: "rowSpan", enctype: "encType",
};
const HTML_ATTRS = Object.fromEntries(Object.entries(REACT_ATTRS).map(([a, b]) => [b, a]));
const TAG = /<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;

/**
 * Markup from one stack written for another (copy and paste between
 * projects): class ↔ className, for ↔ htmlFor, empty tags closed for JSX,
 * braces in text as entities. Null when it can't be (inline styles or
 * scripts in HTML going to React).
 */
export function convertMarkup(markup: string, from: EditStack, to: EditStack): string | null {
  const jsxFrom = from === "react";
  const jsxTo = to === "react";
  if (jsxFrom === jsxTo) return markup;
  let out = markup;
  if (jsxTo) {
    out = out.replace(/<!--[\s\S]*?-->/g, "");
    if (/<[^>]*\s(style|on[a-z]+)\s*=/i.test(out)) return null;
  }
  const parts: string[] = [];
  let last = 0;
  for (const m of out.matchAll(TAG)) {
    const text = out.slice(last, m.index);
    parts.push(jsxTo ? text.replace(/\{/g, "&#123;").replace(/\}/g, "&#125;") : text);
    const [, tag, attrs, slash] = m;
    const renamed = attrs.replace(/(\s+)([^\s=>/]+)((?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)/g, (all, space: string, name: string, value: string) => {
      const next = jsxTo ? REACT_ATTRS[name.toLowerCase()] : HTML_ATTRS[name];
      return next ? `${space}${next}${value}` : all;
    });
    const empty = VOID.has(tag.toLowerCase());
    parts.push(`<${tag}${renamed}${jsxTo && empty ? " /" : slash ? " /" : ""}>`);
    last = (m.index ?? 0) + m[0].length;
  }
  parts.push(out.slice(last));
  return parts.join("").replace(/ \/ \/>/g, " />");
}

/** The elements' code, ready to paste somewhere else (plain markup only). */
export function copyMarkup(files: Record<string, string>, analysis: Analysis, ids: string[]): string {
  const els = outermost(ids.map((id) => analysis.elements.get(id)).filter((el): el is SourceElement => Boolean(el)));
  if (els.length === 0) throw new Error("Select something to copy first.");
  for (const el of els) {
    if (!isSelfContained(files, analysis, el)) throw new Error("This one shows data from its part of the site, so it can't be copied. Duplicate it instead (Ctrl+D).");
  }
  return els.map((el) => reindent(files[el.file].slice(el.start, el.end), indentAt(files[el.file], el.start), "")).join("\n");
}

/** Drops elements inside others in the list, and sorts them in page order. */
function outermost(els: SourceElement[]): SourceElement[] {
  return els
    .filter((el) => !els.some((other) => other !== el && other.file === el.file && other.start <= el.start && other.end >= el.end))
    .sort((a, b) => (a.file === b.file ? a.start - b.start : a.file < b.file ? -1 : 1));
}

/* ------------------------------------------------------------------ */
/* Formatted text (bold, italic, links, colours)                       */
/* ------------------------------------------------------------------ */

/** Formatted text from the page: plain strings and inline tags. */
export type RichNode = string | { tag: string; cls?: string; href?: string; color?: string; children: RichNode[] };
const RICH_TAGS = new Set(["strong", "b", "em", "i", "u", "s", "a", "span", "br", "small", "mark", "sub", "sup", "code"]);
const RICH_ATTRS = new Set(["class", "classname", "href", "target", "rel", "title"]);
const SAFE_HREF = /^(https?:\/\/|mailto:|tel:|\/|#)/i;

/**
 * Where an element's formatted text is, when it's only text and inline
 * formatting (bold, links, coloured words) with no code: then it can be
 * typed into on the page, formatting and all.
 */
export function richRange(files: Record<string, string>, analysis: Analysis, el: SourceElement): { start: number; end: number } | null {
  if (VOID.has(el.tag) || /^(svg|textarea|select|ul|ol|table|tr|tbody|thead)$/.test(el.tag) || /^[A-Z]/.test(el.tag) || !el.openEnd) return null;
  const src = files[el.file];
  const close = src.lastIndexOf("</", el.end - 1);
  if (close < el.openEnd) return null;
  let inner = src.slice(el.openEnd, close);
  if (!inner.trim()) return null;
  if (analysis.stack === "react") {
    inner = inner.replace(/\{\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*\}/g, " ");
    if (/[{}]/.test(inner)) return null;
  } else if (/\{\{/.test(inner)) return null;
  // Only text and inline formatting tags with plain attributes.
  const ANY_TAG = /<\/?([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*\/?>/g;
  let last = 0;
  for (const m of inner.matchAll(ANY_TAG)) {
    if (inner.slice(last, m.index).includes("<")) return null;
    if (!RICH_TAGS.has(m[1].toLowerCase())) return null;
    for (const attr of m[2].matchAll(/\s+([^\s=>/]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'))?/g)) if (!RICH_ATTRS.has(attr[1].toLowerCase())) return null;
    last = (m.index ?? 0) + m[0].length;
  }
  if (inner.slice(last).includes("<")) return null;
  return { start: el.openEnd, end: close };
}

const escText = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\{/g, "&#123;").replace(/\}/g, "&#125;");
const escAttr = (t: string) => t.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** Formatted text as code: only safe inline tags, safe links, plain class names. */
export function buildRich(nodes: RichNode[], stack: EditStack, inLink = false): string {
  const classAttr = stack === "react" ? "className" : "class";
  const walk = (list: RichNode[], link: boolean, depth: number): string => list.map((node) => {
    if (typeof node === "string") return escText(node);
    if (!node || typeof node !== "object" || !Array.isArray(node.children) || depth > 12) return "";
    let tag = String(node.tag).toLowerCase();
    if (tag === "b") tag = "strong";
    if (tag === "i") tag = "em";
    if (tag === "br") return "<br />";
    const inner = () => walk(node.children, link || tag === "a", depth + 1);
    if (!RICH_TAGS.has(tag)) return inner();
    const classes: string[] = [];
    if (typeof node.cls === "string") classes.push(...node.cls.split(/\s+/).filter((c) => /^[\w:[\]#/.%-]+$/.test(c) && !c.startsWith("data-")));
    if (typeof node.color === "string" && /^#[0-9a-f]{3,8}$/i.test(node.color)) {
      const kept = classes.filter((c) => !new RegExp(`^text-${COLOR}$`).test(c));
      classes.length = 0;
      classes.push(...kept, `text-[${node.color.toLowerCase()}]`);
    }
    let attrs = "";
    if (tag === "a") {
      if (link || typeof node.href !== "string" || !SAFE_HREF.test(node.href.trim())) return inner();
      attrs += ` href="${escAttr(node.href.trim())}"`;
      if (/^https?:/i.test(node.href.trim())) attrs += ` target="_blank" rel="noopener noreferrer"`;
      if (!classes.some((c) => /underline/.test(c))) classes.push("underline");
    }
    if (tag === "span" && classes.length === 0) return inner();
    if (classes.length) attrs += ` ${classAttr}="${escAttr(uniq(classes).join(" "))}"`;
    const body = inner();
    return body ? `<${tag}${attrs}>${body}</${tag}>` : "";
  }).join("");
  return walk(nodes, inLink, 0).trim();
}

/* ------------------------------------------------------------------ */
/* Several elements at once                                            */
/* ------------------------------------------------------------------ */

/**
 * Simple edits (look, text, delete, duplicate) on several elements as one
 * change. Works from the end of each file backwards, so each element's
 * place in the code is still right when its turn comes.
 */
export function applyToMany(files: Record<string, string>, analysis: Analysis, items: { id: string; edit: Edit }[]): Record<string, string> {
  const structural = items.some((item) => item.edit.type === "delete" || item.edit.type === "duplicate");
  const els = items.map((item) => ({ el: analysis.elements.get(item.id), edit: item.edit }))
    .filter((x): x is { el: SourceElement; edit: Edit } => Boolean(x.el));
  const kept = structural ? new Set(outermost(els.map((x) => x.el))) : null;
  const ordered = els.filter((x) => !kept || kept.has(x.el)).sort((a, b) => (a.el.file === b.el.file ? b.el.start - a.el.start : a.el.file < b.el.file ? -1 : 1));
  let working = files;
  for (const { el, edit } of ordered) {
    if (!["classes", "attr", "text", "rich", "delete", "duplicate"].includes(edit.type)) throw new Error("That can't be done to several at once.");
    const result = applySimpleEdit(working, analysis, el.id, edit);
    working = { ...working, [result.file]: result.content };
  }
  const changed: Record<string, string> = {};
  for (const file of Object.keys(working)) if (working[file] !== files[file]) changed[file] = working[file];
  return changed;
}

/** Puts side-by-side elements (same box, next to each other in the code) into a new row or column. */
export function wrapElements(files: Record<string, string>, analysis: Analysis, ids: string[], kind: "row" | "column"): EditResult {
  const els = outermost(ids.map((id) => analysis.elements.get(id)).filter((el): el is SourceElement => Boolean(el)));
  if (els.length < 2) throw new Error("Select two or more things (Shift+click) to group them.");
  const file = els[0].file;
  const parent = parentOf(analysis, els[0].id)?.id ?? null;
  const src = files[file];
  for (const [index, el] of els.entries()) {
    if (el.file !== file || (parentOf(analysis, el.id)?.id ?? null) !== parent || !el.removable) {
      throw new Error("Only things next to each other in the same box can be grouped. Move them together first.");
    }
    if (index > 0 && src.slice(els[index - 1].end, el.start).trim()) throw new Error("Only things right next to each other can be grouped. Move them together first.");
  }
  const first = els[0];
  const last = els[els.length - 1];
  const attr = classAttribute(analysis.stack);
  const cls = kind === "row" ? "flex flex-wrap items-center gap-4" : "flex flex-col gap-4";
  const indent = indentAt(src, first.start);
  const block = src.slice(first.start, last.end);
  const multiLine = aloneOnLine(src, first.start, first.end) || block.includes("\n");
  const wrapped = multiLine
    ? `<div ${attr}="${cls}">\n${indent}  ${reindent(block, indent, `${indent}  `)}\n${indent}</div>`
    : `<div ${attr}="${cls}">${block}</div>`;
  return { file, content: src.slice(0, first.start) + wrapped + src.slice(last.end), selectStart: first.start };
}

/** The preview page with the edit-mode script added. */
export function withEditMode(html: string): string {
  const script = editModeScript(ID_ATTRIBUTE);
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${script}`) : `${script}${html}`;
}
