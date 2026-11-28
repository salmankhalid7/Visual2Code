import path from "node:path";
import { PROTECTED_PATHS } from "./scaffold.js";

export const LIMITS = Object.freeze({
  maxFiles: 40,
  maxFileBytes: 200 * 1024,
  maxTotalBytes: 1024 * 1024,
});

const FILE_BLOCK = /<file\s+path\s*=\s*"([^"]+)"\s*>([\s\S]*?)<\/file>/g;
const ALLOWED_EXTENSIONS = new Set([".jsx", ".js", ".css"]);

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
 * names on disk and in ZIP exports, so anything outside src/ is refused.
 */
export function normaliseGeneratedPath(rawPath) {
  const cleaned = rawPath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const normalised = path.posix.normalize(cleaned);

  if (
    normalised.startsWith("/") ||
    normalised.startsWith("..") ||
    normalised.split("/").includes("..") ||
    !normalised.startsWith("src/") ||
    /[\0<>:"|?*]/.test(normalised)
  ) {
    throw new GeneratedOutputError(`Generated file path is not allowed: ${rawPath.slice(0, 120)}`);
  }
  if (!ALLOWED_EXTENSIONS.has(path.posix.extname(normalised))) {
    throw new GeneratedOutputError(`Generated file type is not allowed: ${normalised}`);
  }
  return normalised;
}

const DELETE_TAG = /<delete\s+path\s*=\s*"([^"]+)"\s*\/?>/g;

/** src/main.jsx imports both, so a project can never lose them. */
export const REQUIRED_SOURCE_FILES = Object.freeze(["src/App.jsx", "src/index.css"]);

function isProtected(rawPath) {
  return PROTECTED_PATHS.has(path.posix.normalize(rawPath.trim().replace(/^\.\//, "")));
}

/**
 * Extracts <file path="...">...</file> blocks and <delete path="..."/> tags
 * from model output. Returns { files: { path: contents }, deletes: [paths] }.
 * Paths are validated; scaffold files the model was told not to touch are
 * ignored rather than failing the whole generation.
 */
export function parseModelOutput(text) {
  const files = {};
  for (const [, rawPath, rawContent] of text.matchAll(FILE_BLOCK)) {
    if (isProtected(rawPath)) continue;
    files[normaliseGeneratedPath(rawPath)] = stripCodeFence(rawContent);
  }

  // Only tags outside <file> blocks count: generated code may contain the
  // text "<delete path=...>" without meaning it as an instruction.
  const deletes = [];
  for (const [, rawPath] of text.replace(FILE_BLOCK, "").matchAll(DELETE_TAG)) {
    if (isProtected(rawPath)) continue;
    const filePath = normaliseGeneratedPath(rawPath);
    if (!REQUIRED_SOURCE_FILES.includes(filePath) && !(filePath in files) && !deletes.includes(filePath)) {
      deletes.push(filePath);
    }
  }

  return { files, deletes };
}

/**
 * Checks a project's complete set of src/ files (sizes, count, entry point)
 * and keeps the Tailwind import in src/index.css. Returns the files, fixed.
 * Scaffold files such as src/main.jsx are refused: they are never edited.
 * With `complete`, every REQUIRED_SOURCE_FILES entry must be present; a
 * fresh generation leaves that off because the scaffold supplies index.css.
 */
export function validateSourceFiles(files, { complete = false } = {}) {
  const result = { ...files };
  let totalBytes = 0;

  for (const [filePath, content] of Object.entries(result)) {
    if (PROTECTED_PATHS.has(filePath)) throw new GeneratedOutputError(`${filePath} cannot be changed`);
    if (typeof content !== "string") throw new GeneratedOutputError(`File contents must be text: ${filePath}`);
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > LIMITS.maxFileBytes) throw new GeneratedOutputError(`File is too large: ${filePath}`);
    totalBytes += bytes;
  }

  const count = Object.keys(result).length;
  if (count > LIMITS.maxFiles) throw new GeneratedOutputError(`The project has too many files (${count})`);
  if (totalBytes > LIMITS.maxTotalBytes) throw new GeneratedOutputError("The project is too large");
  const required = complete ? REQUIRED_SOURCE_FILES : ["src/App.jsx"];
  for (const filePath of required) {
    if (typeof result[filePath] !== "string") throw new GeneratedOutputError(`The project must contain ${filePath}`);
  }

  if (result["src/index.css"] && !/@import\s+["']tailwindcss["']/.test(result["src/index.css"])) {
    result["src/index.css"] = `@import "tailwindcss";\n\n${result["src/index.css"]}`;
  }
  return result;
}

/** Parses a fresh generation: the output must be a whole project. */
export function parseGeneratedFiles(text) {
  const { files } = parseModelOutput(text);
  if (Object.keys(files).length === 0) throw new GeneratedOutputError("The model returned no files");
  if (!files["src/App.jsx"]) throw new GeneratedOutputError("The model did not return src/App.jsx");
  return validateSourceFiles(files);
}

/**
 * Applies an edit's output to the current files: changed and new files
 * replace, deleted files are removed. Returns the new src/ file set.
 */
export function applyModelEdit(currentFiles, text) {
  const { files, deletes } = parseModelOutput(text);
  // Report only real changes: rewrites of identical content and deletes of
  // files the project never had are dropped.
  const changed = Object.keys(files).filter((filePath) => currentFiles[filePath] !== files[filePath]).sort();
  const deleted = deletes.filter((filePath) => filePath in currentFiles).sort();
  if (changed.length === 0 && deleted.length === 0) {
    throw new GeneratedOutputError("The model returned no changes");
  }
  const next = { ...currentFiles, ...files };
  for (const filePath of deleted) delete next[filePath];
  return { files: validateSourceFiles(next), changed, deleted };
}

/** Splits a version's files into editable src/ files and fixed scaffold files. */
export function splitSourceFiles(allFiles) {
  const source = {};
  const scaffold = {};
  for (const [filePath, content] of Object.entries(allFiles)) {
    if (filePath.startsWith("src/") && !PROTECTED_PATHS.has(filePath)) source[filePath] = content;
    else scaffold[filePath] = content;
  }
  return { source, scaffold };
}
