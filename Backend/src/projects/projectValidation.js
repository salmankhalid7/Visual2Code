import { badRequest } from "../lib/httpError.js";
import { ProjectSourceType } from "../generated/prisma/client.ts";
import { DEFAULT_STACK, STACKS, stackById } from "../stacks/index.js";

/**
 * The stack a project is created with: "auto" (the AI picks at the first
 * generation; for beginners) or a stack id ("react", "html"…). The old
 * `framework` field ("REACT", "VANILLA") is still accepted.
 * Returns { framework, stackSettings } for Project.framework and
 * Project.settings.stack.
 */
export function validateStackChoice(value, { field = "stack" } = {}) {
  if (value === "auto") {
    return { framework: DEFAULT_STACK.framework, stackSettings: { mode: "auto", chosenBy: null } };
  }
  const stack = typeof value === "string"
    ? stackById(value) ?? Object.values(STACKS).find((s) => s.framework === value)
    : null;
  const choices = ["auto", ...Object.values(STACKS).filter((s) => s.available).map((s) => s.id)];
  if (!stack) throw badRequest(`${field} must be one of: ${choices.join(", ")}`);
  if (!stack.available) throw badRequest(`${stack.label} isn't available yet. Pick one of: ${choices.join(", ")}`);
  return { framework: stack.framework, stackSettings: { mode: "user", chosenBy: "user" } };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Whether a project has a backend (an Express server with a SQLite
 * database): "none", "express" or "auto" (the AI decides at the first
 * generation; for beginners). Returns the value for Project.settings.backend.
 * Left out, it follows the stack: a beginner who lets the AI pick the stack
 * lets it decide this too.
 */
export function validateBackendChoice(value, { stackIsAuto = false } = {}) {
  const choice = value === undefined || value === null ? (stackIsAuto ? "auto" : "none") : value === true ? "express" : value === false ? "none" : value;
  if (choice === "auto") return { enabled: null, mode: "auto", chosenBy: null };
  if (choice === "express") return { enabled: true, mode: "user", chosenBy: "user" };
  if (choice === "none") return { enabled: false, mode: "user", chosenBy: "user" };
  throw badRequest("backend must be one of: none, express, auto");
}

export function validateCreateProject(body) {
  if (!isPlainObject(body)) throw badRequest("Request body must be a JSON object");

  const allowed = new Set(["name", "description", "stack", "framework", "sourceType", "backend"]);
  const unknown = Object.keys(body).find((key) => !allowed.has(key));
  if (unknown) throw badRequest(`Unsupported request field: ${unknown}`);

  if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 120) {
    throw badRequest("name must be a non-empty string of at most 120 characters");
  }
  if (body.description !== undefined && body.description !== null &&
    (typeof body.description !== "string" || body.description.length > 2_000)) {
    throw badRequest("description must be a string of at most 2000 characters");
  }

  const { framework, stackSettings } = validateStackChoice(body.stack ?? body.framework ?? DEFAULT_STACK.id, { field: body.stack === undefined && body.framework !== undefined ? "framework" : "stack" });

  const sourceType = body.sourceType ?? ProjectSourceType.SCREENSHOT;
  if (!Object.values(ProjectSourceType).includes(sourceType)) {
    throw badRequest(`sourceType must be one of: ${Object.values(ProjectSourceType).join(", ")}`);
  }

  return {
    name: body.name.trim(),
    description: body.description?.trim() || null,
    framework,
    sourceType,
    settings: { stack: stackSettings, backend: validateBackendChoice(body.backend, { stackIsAuto: stackSettings.mode === "auto" }) },
  };
}

export function validateAssetLabel(label) {
  if (label === undefined || label === "") return null;
  if (typeof label !== "string" || label.length > 60 || /[\r\n]/.test(label)) {
    throw badRequest("label must be a single line of at most 60 characters");
  }
  return label.trim() || null;
}

export function validateOriginalName(name) {
  if (typeof name !== "string" || !name.trim()) return null;
  // Keep only the base name, without control characters.
  return name.replace(/[\u0000-\u001f\u007f]/g, "").split(/[\\/]/).pop().slice(0, 200) || null;
}
