/**
 * Follows the AI's answer as it streams in, so the workspace can show what
 * is happening: the stage, and each <file> as it is started and finished.
 *
 * Files finished in an earlier call (e.g. before a continuation) stay in
 * the list as done.
 */
const FILE_OPEN = /<file\s+path\s*=\s*["']([^"']+)["']\s*>/g;
const FILE_BLOCK = /<file\s+path\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)<\/file>/g;
const MAX_FILES_SHOWN = 60;
// The finished files' code, for the live preview: at most this much in all.
const MAX_DRAFT_CHARS = 400_000;

const CONTINUE_OPEN = /<continue\s+path\s*=\s*["']([^"']+)["']\s*>/;
// A page being written is shown at most this often (it is redrawn each time).
const PARTIAL_EVERY_MS = 1000;
// The last bit of code being written, shown on the build screen as it types.
const TAIL_CHARS = 1400;

const cleanPath = (raw) => raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");

/** A file block's code, without a Markdown fence some models add. */
function blockCode(raw) {
  const trimmed = raw.replace(/^\s*\n/, "").replace(/\s+$/, "");
  const fenced = trimmed.match(/^```[\w-]*\n([\s\S]*?)\n```$/);
  return `${fenced ? fenced[1] : trimmed}\n`;
}

/**
 * The part of a half-written HTML page that is safe to show: up to the last
 * complete tag, and never inside an unfinished <script> or <style> (whose
 * text would otherwise show as page text). Browsers close the rest.
 */
export function showablePage(raw) {
  let html = String(raw ?? "").replace(/^\s*```[\w-]*\n/, "");
  html = html.slice(0, html.lastIndexOf(">") + 1);
  for (const tag of ["script", "style"]) {
    const opened = html.toLowerCase().lastIndexOf(`<${tag}`);
    if (opened > html.toLowerCase().lastIndexOf(`</${tag}>`)) html = html.slice(0, opened);
  }
  return html;
}

const isPage = (path) => /\.html?$/i.test(path);

const SECTION_TAG = /<(\/?)(header|nav|section|footer)\b([^>]*)>/gi;
const MAX_SECTIONS_SHOWN = 30;

const titleCase = (text) => text.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim().replace(/\b\w/g, (c) => c.toUpperCase());

/** A readable name for a page section: its id, label or first heading. */
function sectionName(tag, attrs, inner, index) {
  if (tag === "header" || tag === "nav") return "Top bar";
  if (tag === "footer") return "Footer";
  const id = /\bid\s*=\s*["']([^"']{2,40})["']/i.exec(attrs)?.[1];
  if (id) return titleCase(id);
  const label = /\baria-label\s*=\s*["']([^"']{2,40})["']/i.exec(attrs)?.[1];
  if (label) return titleCase(label);
  const heading = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(inner)?.[1]?.replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ").trim();
  if (heading) return heading.replace(/\s+/g, " ").slice(0, 36);
  return `Section ${index + 1}`;
}

/**
 * The page's top-level sections (header, nav, section, footer, not ones
 * inside another) as the AI writes them: { sections: [{ name, done }], end }
 * where `end` is where the last finished one closes (0: none yet).
 */
export function pageSections(raw) {
  const html = String(raw ?? "");
  const bodyAt = html.search(/<body[\s>]/i);
  if (bodyAt === -1) return { sections: [], end: 0 };
  const sections = [];
  let depth = 0;
  let open = null;
  let end = 0;
  SECTION_TAG.lastIndex = bodyAt;
  for (let match; (match = SECTION_TAG.exec(html));) {
    const [, closing, rawTag, attrs] = match;
    const tag = rawTag.toLowerCase();
    if (!closing) {
      if (depth === 0) open = { tag, attrs, start: match.index + match[0].length };
      depth += 1;
    } else if (depth > 0) {
      depth -= 1;
      if (depth === 0 && open) {
        sections.push({ name: sectionName(open.tag, open.attrs, html.slice(open.start, match.index), sections.length), done: true });
        end = match.index + match[0].length;
        open = null;
      }
    }
  }
  if (open) sections.push({ name: sectionName(open.tag, open.attrs, html.slice(open.start), sections.length), done: false });
  return { sections: sections.slice(0, MAX_SECTIONS_SHOWN), end };
}

/**
 * The part of a half-written page to show: up to the end of its last
 * finished section, so each section appears whole, one after another. A page
 * built without section tags is shown up to its last complete tag instead.
 */
export function showableSections(raw) {
  const { sections, end } = pageSections(raw);
  if (!sections.length) return showablePage(raw);
  return end ? showablePage(String(raw).slice(0, end)) : "";
}

/** Joins a carried-on part onto the text so far, dropping a repeated seam. */
function joinParts(before, after) {
  const max = Math.min(400, before.length, after.length);
  for (let size = max; size >= 12; size -= 1) {
    if (before.endsWith(after.slice(0, size))) return before + after.slice(size);
  }
  return before + after;
}

export function createLiveTracker({ now = () => Date.now() } = {}) {
  let stage = "generating";
  let stackId = null;
  // The design the site is built from ({ title, sourceLabel, … }), false when none was found.
  let design = null;
  let lastSections = [];
  let text = "";
  let chars = 0;
  const finished = new Map(); // path -> true, from earlier calls
  // Finished files' code, newest last: earlier calls' and this one's.
  const drafts = new Map();
  let draftsCount = 0; // how many finished blocks were read from `text`
  let rev = 0; // goes up whenever a file is finished, so the page knows to redraw
  let sentRev = 0;
  let changed = true;
  // A file cut off at the end of an earlier answer, carried on with <continue>.
  let carried = null;
  let partialSentAt = 0;
  let partialSent = "";

  /** The file being written right now: { path, text } (text so far), or null. */
  function writing() {
    const cont = CONTINUE_OPEN.exec(text);
    if (cont && carried && cleanPath(cont[1]) === carried.path) {
      const after = text.slice(cont.index + cont[0].length).replace(/^\r?\n/, "");
      const end = after.search(/<\/continue>|<\/file>/);
      return { path: carried.path, text: joinParts(carried.text, end === -1 ? after : after.slice(0, end)), done: end !== -1 };
    }
    const rest = text.replace(FILE_BLOCK, "");
    const opened = [...rest.matchAll(FILE_OPEN)].at(-1);
    if (!opened) return null;
    return { path: cleanPath(opened[1]), text: rest.slice(opened.index + opened[0].length), done: false };
  }

  function readDrafts() {
    const blocks = [...text.matchAll(FILE_BLOCK)];
    if (blocks.length === draftsCount) return;
    for (const [, rawPath, code] of blocks.slice(draftsCount)) {
      const path = cleanPath(rawPath);
      drafts.delete(path);
      drafts.set(path, blockCode(code));
    }
    draftsCount = blocks.length;
    rev += 1;
  }

  /** The finished files' code, newest first kept when over the size limit. */
  function draftFiles() {
    const out = {};
    let total = 0;
    for (const [path, code] of [...drafts].reverse()) {
      if (total + code.length > MAX_DRAFT_CHARS) continue;
      out[path] = code;
      total += code.length;
    }
    return out;
  }

  function filesInText() {
    const files = [];
    const opens = [...text.matchAll(FILE_OPEN)];
    opens.forEach((match, index) => {
      const start = match.index + match[0].length;
      const end = index + 1 < opens.length ? opens[index + 1].index : text.length;
      files.push({ path: match[1].trim().replace(/^\.\//, ""), done: text.slice(start, end).includes("</file>") });
    });
    return files;
  }

  return {
    /** A new AI call starts (first answer, continuation or repair). */
    beginCall() {
      for (const file of filesInText()) if (file.done) finished.set(file.path, true);
      // A file left half-written is carried on by the next answer.
      const open = writing();
      carried = open && !open.done ? { path: open.path, text: open.text } : null;
      if (open?.done) {
        drafts.delete(open.path);
        drafts.set(open.path, blockCode(open.text));
        rev += 1;
      }
      text = "";
      draftsCount = 0;
      changed = true;
    },
    /** A file finished by a call that wasn't streamed (pages written side by side). */
    addFinishedFile(path, code) {
      if (!path || typeof code !== "string") return;
      finished.set(path, true);
      drafts.delete(path);
      drafts.set(path, code);
      chars += code.length;
      rev += 1;
      changed = true;
    },
    /** The stack the site is written in, so the page draws the live preview right. */
    setStack(id) {
      if (id && id !== stackId) {
        stackId = id;
        changed = true;
      }
    },
    setDesign(next) {
      design = next ?? null;
      changed = true;
    },
    setStage(next) {
      if (next !== stage) {
        stage = next;
        changed = true;
      }
    },
    addText(delta) {
      if (!delta) return;
      text += delta;
      chars += delta.length;
      if (delta.includes(">")) readDrafts();
      changed = true;
    },
    /** The finished files' code ({ rev, files }) if a file was finished since the last call, else null. */
    takeDraftsIfChanged() {
      // A page being written is shown as it grows (every PARTIAL_EVERY_MS),
      // so a one-file site isn't blank until the very end.
      const open = writing();
      let page = null;
      if (open && isPage(open.path)) {
        if (open.done) {
          drafts.delete(open.path);
          drafts.set(open.path, blockCode(open.text));
          rev += 1;
        } else {
          const shown = showableSections(open.text);
          if (/<body[\s>]/i.test(shown) && shown !== partialSent && now() - partialSentAt >= PARTIAL_EVERY_MS) {
            page = { path: open.path, code: shown };
            partialSent = shown;
            partialSentAt = now();
            rev += 1;
          }
        }
      }
      if (rev === sentRev) return null;
      sentRev = rev;
      changed = true;
      const files = draftFiles();
      if (page) files[page.path] = page.code;
      else if (open && isPage(open.path) && !open.done && partialSent) files[open.path] = partialSent;
      return { rev, files };
    },
    /** Returns the current state if it changed since the last call, else null. */
    takeIfChanged() {
      if (!changed) return null;
      changed = false;
      return this.snapshot();
    },
    snapshot() {
      const files = new Map([...finished].map(([path]) => [path, { path, done: true }]));
      for (const file of filesInText()) files.set(file.path, file.done || finished.has(file.path) ? { ...file, done: true } : file);
      // The newest code, so the page can show it being typed (the file being
      // written, or the answer's end between files).
      const open = writing();
      const source = open && !open.done ? open.text : text.replace(/<\/?(file|continue)[^>]*>/g, "");
      const tail = source.slice(-TAIL_CHARS);
      // The sections of the page being written (or the last page finished).
      if (open && isPage(open.path)) lastSections = pageSections(open.text).sections;
      else if (lastSections.some((section) => !section.done)) {
        // The page was finished: its sections as written.
        const page = [...drafts].reverse().find(([path]) => isPage(path));
        if (page) lastSections = pageSections(page[1]).sections;
      }
      return {
        stage,
        chars,
        files: [...files.values()].slice(0, MAX_FILES_SHOWN),
        rev,
        ...(tail.trim() ? { tail, tailPath: open && !open.done ? open.path : null } : {}),
        ...(stackId ? { stack: stackId } : {}),
        ...(design !== null ? { design } : {}),
        ...(lastSections.length ? { sections: lastSections } : {}),
      };
    },
  };
}
