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

const cleanPath = (raw) => raw.trim().replace(/\\/g, "/").replace(/^\.\//, "");

/** A file block's code, without a Markdown fence some models add. */
function blockCode(raw) {
  const trimmed = raw.replace(/^\s*\n/, "").replace(/\s+$/, "");
  const fenced = trimmed.match(/^```[\w-]*\n([\s\S]*?)\n```$/);
  return `${fenced ? fenced[1] : trimmed}\n`;
}

export function createLiveTracker() {
  let stage = "generating";
  let text = "";
  let chars = 0;
  const finished = new Map(); // path -> true, from earlier calls
  // Finished files' code, newest last: earlier calls' and this one's.
  const drafts = new Map();
  let draftsCount = 0; // how many finished blocks were read from `text`
  let rev = 0; // goes up whenever a file is finished, so the page knows to redraw
  let sentRev = 0;
  let changed = true;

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
      text = "";
      draftsCount = 0;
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
      if (rev === sentRev) return null;
      sentRev = rev;
      return { rev, files: draftFiles() };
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
      return { stage, chars, files: [...files.values()].slice(0, MAX_FILES_SHOWN), rev };
    },
  };
}
