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

/**
 * Extracts <file path="...">...</file> blocks from model output into a
 * { path: contents } map, validating paths and sizes.
 */
export function parseGeneratedFiles(text) {
  const files = {};
  let totalBytes = 0;

  for (const [, rawPath, rawContent] of text.matchAll(FILE_BLOCK)) {
    // Models sometimes rewrite scaffold files despite the prompt; ignore those.
    if (PROTECTED_PATHS.has(path.posix.normalize(rawPath.trim().replace(/^\.\//, "")))) continue;
    const filePath = normaliseGeneratedPath(rawPath);

    const content = stripCodeFence(rawContent);
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > LIMITS.maxFileBytes) {
      throw new GeneratedOutputError(`Generated file is too large: ${filePath}`);
    }

    totalBytes += bytes - (files[filePath] ? Buffer.byteLength(files[filePath], "utf8") : 0);
    files[filePath] = content;
  }

  const count = Object.keys(files).length;
  if (count === 0) throw new GeneratedOutputError("The model returned no files");
  if (count > LIMITS.maxFiles) throw new GeneratedOutputError(`The model returned too many files (${count})`);
  if (totalBytes > LIMITS.maxTotalBytes) throw new GeneratedOutputError("The generated project is too large");
  if (!files["src/App.jsx"]) throw new GeneratedOutputError("The model did not return src/App.jsx");

  // Tailwind only works if the stylesheet still imports it.
  if (files["src/index.css"] && !/@import\s+["']tailwindcss["']/.test(files["src/index.css"])) {
    files["src/index.css"] = `@import "tailwindcss";\n\n${files["src/index.css"]}`;
  }

  return files;
}
