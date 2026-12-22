/**
 * Follows the AI's answer as it streams in, so the workspace can show what
 * is happening: the stage, and each <file> as it is started and finished.
 *
 * Files finished in an earlier call (e.g. before a continuation) stay in
 * the list as done.
 */
const FILE_OPEN = /<file\s+path\s*=\s*"([^"]+)"\s*>/g;
const FILE_BLOCK = /<file\s+path\s*=\s*"([^"]+)"\s*>([\s\S]*?)<\/file>/g;
const MAX_FILES_SHOWN = 60;
// The finished files' code, for the live preview: at most this much in all.
const MAX_DRAFT_CHARS = 400_000;

const CONTINUE_OPEN = /<continue\s+path\s*=\s*"([^"]+)"\s*>/;
// A page being written is shown at most this often (it is redrawn each time).
const PARTIAL_EVERY_MS = 1500;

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
    /** The stack the site is written in, so the page draws the live preview right. */
    setStack(id) {
      if (id && id !== stackId) {
        stackId = id;
        changed = true;
      }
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
          const shown = showablePage(open.text);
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
      return { stage, chars, files: [...files.values()].slice(0, MAX_FILES_SHOWN), rev, ...(stackId ? { stack: stackId } : {}) };
    },
  };
}
