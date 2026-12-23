import path from "node:path";
import { REACT_FILE_RULES } from "./scaffold.js";

export const LIMITS = Object.freeze({
  maxFiles: 40,
  maxFileBytes: 200 * 1024,
  maxTotalBytes: 1024 * 1024,
});

const FILE_BLOCK = /<file\s+path\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)<\/file>/g;

// Every function takes the stack's file rules (which files the AI may
// write, which are fixed or required); React's are the default.
// See REACT_FILE_RULES in scaffold.js and src/stacks/.

export class GeneratedOutputError extends Error {
  constructor(message) {
    super(message);
    this.name = "GeneratedOutputError";
  }
}

/** Some models wrap a file's contents in a Markdown code fence; remove it. */
function stripCodeFence(text) {
  const trimmed = text.replace(/^\s*\n/, "").replace(/\s+$/, "");
  const fenced = trimmed.match(/^```[\w-]*\n([\s\S]*?)\n```$/);
  return `${fenced ? fenced[1] : trimmed}\n`;
}

/**
 * Returns a safe, normalised path or throws. Generated paths end up as file
 * names on disk and in ZIP exports, so only the places the stack allows
 * (e.g. src/ for React) are accepted.
 */
export function normaliseGeneratedPath(rawPath, rules = REACT_FILE_RULES) {
  const cleaned = rawPath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const normalised = path.posix.normalize(cleaned);

  if (
    normalised.startsWith("/") ||
    normalised.startsWith("..") ||
    normalised.split("/").includes("..") ||
    /[\0<>:"|?*]/.test(normalised)
  ) {
    throw new GeneratedOutputError(`Generated file path is not allowed: ${rawPath.slice(0, 120)}`);
  }
  const problem = rules.pathProblem(normalised);
  if (problem) throw new GeneratedOutputError(`Generated file ${problem}: ${normalised.slice(0, 120)}`);
  return normalised;
}

const DELETE_TAG = /<delete\s+path\s*=\s*["']([^"']+)["']\s*\/?>/g;

/** React's required files (kept for existing callers). */
export const REQUIRED_SOURCE_FILES = REACT_FILE_RULES.required;

function isProtected(rawPath, rules) {
  return rules.protectedPaths.has(path.posix.normalize(rawPath.trim().replace(/^\.\//, "")));
}

/**
 * Extracts <file path="...">...</file> blocks and <delete path="..."/> tags
 * from model output. Returns { files: { path: contents }, deletes: [paths] }.
 * Paths are validated; scaffold files the model was told not to touch are
 * ignored rather than failing the whole generation.
 */
const OPEN_FILE = /<file\s+path\s*=\s*["']([^"']+)["']\s*>/g;
const CONTINUE_BLOCK = /<continue\s+path\s*=\s*["']([^"']+)["']\s*>([\s\S]*?)(<\/continue>|<\/file>|$)/;

/**
 * The file an answer was cut off in the middle of: { path, text } with the
 * text written so far, or null when every opened file was closed.
 */
export function unfinishedFile(text, rules = REACT_FILE_RULES) {
  const rest = String(text ?? "").replace(FILE_BLOCK, "");
  const opened = [...rest.matchAll(OPEN_FILE)].at(-1);
  if (!opened || isProtected(opened[1], rules)) return null;
  return { path: normaliseGeneratedPath(opened[1], rules), text: rest.slice(opened.index + opened[0].length) };
}

/**
 * Joins the next part of a cut-off file onto what was written so far,
 * dropping text the AI repeated at the seam.
 */
export function joinParts(before, after) {
  const max = Math.min(400, before.length, after.length);
  for (let size = max; size >= 12; size -= 1) {
    if (before.endsWith(after.slice(0, size))) return before + after.slice(size);
  }
  return before + after;
}

/**
 * Reads a continuation answer: { part, closed, rest } where `part` carries on
 * the cut-off file (null when the answer has no <continue> block), `closed`
 * says it reached the file's end, and `rest` is everything else (more files).
 */
export function readContinuation(text) {
  const match = CONTINUE_BLOCK.exec(String(text ?? ""));
  if (!match) return { part: null, closed: false, rest: String(text ?? "") };
  // The first line break after the tag is the tag's own.
  const part = match[2].replace(/^\r?\n/, "");
  return { part, closed: match[3] !== "", rest: text.slice(0, match.index) + text.slice(match.index + match[0].length) };
}

/** A cut-off file's finished text: its code fence (if any) removed. */
export function finishFileText(text) {
  return stripCodeFence(text);
}

export function parseModelOutput(text, rules = REACT_FILE_RULES) {
  const files = {};
  for (const [, rawPath, rawContent] of text.matchAll(FILE_BLOCK)) {
    if (isProtected(rawPath, rules)) continue;
    files[normaliseGeneratedPath(rawPath, rules)] = stripCodeFence(rawContent);
  }

  // Only tags outside <file> blocks count: generated code may contain the
  // text "<delete path=...>" without meaning it as an instruction.
  const deletes = [];
  for (const [, rawPath] of text.replace(FILE_BLOCK, "").matchAll(DELETE_TAG)) {
    if (isProtected(rawPath, rules)) continue;
    const filePath = normaliseGeneratedPath(rawPath, rules);
    if (!rules.required.includes(filePath) && !(filePath in files) && !deletes.includes(filePath)) {
      deletes.push(filePath);
    }
  }

  return { files, deletes };
}

/**
 * Checks a project's complete set of editable files (sizes, count, entry
 * point) and applies the stack's fixups (e.g. keeps the Tailwind import).
 * Returns the files, fixed. Scaffold files such as src/main.jsx are
 * refused: they are never edited. With `complete`, every required file must
 * be present; otherwise only the app file.
 */
export function validateSourceFiles(files, { complete = false, rules = REACT_FILE_RULES } = {}) {
  const result = { ...files };
  let totalBytes = 0;

  for (const [filePath, content] of Object.entries(result)) {
    if (rules.protectedPaths.has(filePath)) throw new GeneratedOutputError(`${filePath} cannot be changed`);
    if (typeof content !== "string") throw new GeneratedOutputError(`File contents must be text: ${filePath}`);
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > LIMITS.maxFileBytes) throw new GeneratedOutputError(`File is too large: ${filePath}`);
    totalBytes += bytes;
  }

  const count = Object.keys(result).length;
  if (count > LIMITS.maxFiles) throw new GeneratedOutputError(`The project has too many files (${count})`);
  if (totalBytes > LIMITS.maxTotalBytes) throw new GeneratedOutputError("The project is too large");
  // Fixups first: they may add what older projects lack (e.g. Vue's
  // src/router.js), which the required-files check then accepts.
  rules.fixup(result);
  const required = complete ? rules.required : [rules.appFile].filter(Boolean);
  for (const filePath of required) {
    if (typeof result[filePath] !== "string") throw new GeneratedOutputError(`The project must contain ${filePath}`);
  }
  return result;
}

/** Parses a fresh generation: the output must be a whole project. */
export function parseGeneratedFiles(text, rules = REACT_FILE_RULES) {
  const parsed = parseModelOutput(text, rules).files;
  if (Object.keys(parsed).length === 0) throw new GeneratedOutputError("The model returned no files");
  // The stack's fixups first (e.g. a main page named home.html becomes index.html).
  const files = rules.fixup({ ...parsed }) ?? parsed;
  if (!files[rules.appFile]) throw new GeneratedOutputError(`The model did not return ${rules.appFile}`);
  return validateSourceFiles(files, { rules });
}

/**
 * Applies an edit's output to the current files: changed and new files
 * replace, deleted files are removed. Returns the new src/ file set.
 */
export function applyModelEdit(currentFiles, text, rules = REACT_FILE_RULES) {
  const { files, deletes } = parseModelOutput(text, rules);
  // Report only real changes: rewrites of identical content and deletes of
  // files the project never had are dropped.
  const changed = Object.keys(files).filter((filePath) => currentFiles[filePath] !== files[filePath]).sort();
  const deleted = deletes.filter((filePath) => filePath in currentFiles).sort();
  if (changed.length === 0 && deleted.length === 0) {
    throw new GeneratedOutputError("The model returned no changes");
  }
  const next = { ...currentFiles, ...files };
  for (const filePath of deleted) delete next[filePath];
  return { files: validateSourceFiles(next, { rules }), changed, deleted };
}

/** Splits a version's files into editable files and fixed scaffold files. */
export function splitSourceFiles(allFiles, rules = REACT_FILE_RULES) {
  const source = {};
  const scaffold = {};
  for (const [filePath, content] of Object.entries(allFiles)) {
    if (rules.isSource(filePath)) source[filePath] = content;
    else scaffold[filePath] = content;
  }
  return { source, scaffold };
}
