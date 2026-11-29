/**
 * Follows the AI's answer as it streams in, so the workspace can show what
 * is happening: the stage, and each <file> as it is started and finished.
 *
 * Files finished in an earlier call (e.g. before a continuation) stay in
 * the list as done.
 */
const FILE_OPEN = /<file\s+path\s*=\s*"([^"]+)"\s*>/g;
const MAX_FILES_SHOWN = 60;

export function createLiveTracker() {
  let stage = "generating";
  let text = "";
  let chars = 0;
  const finished = new Map(); // path -> true, from earlier calls
  let changed = true;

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
      changed = true;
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
      return { stage, chars, files: [...files.values()].slice(0, MAX_FILES_SHOWN) };
    },
  };
}
