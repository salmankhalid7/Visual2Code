import { badRequest } from "../lib/httpError.js";
import { ProjectFramework, ProjectSourceType } from "../generated/prisma/client.ts";

// Generation currently produces React + Tailwind only; other frameworks are planned.
const SUPPORTED_FRAMEWORKS = new Set([ProjectFramework.REACT]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateCreateProject(body) {
  if (!isPlainObject(body)) throw badRequest("Request body must be a JSON object");

  const allowed = new Set(["name", "description", "framework", "sourceType"]);
  const unknown = Object.keys(body).find((key) => !allowed.has(key));
  if (unknown) throw badRequest(`Unsupported request field: ${unknown}`);

  if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 120) {
    throw badRequest("name must be a non-empty string of at most 120 characters");
  }
  if (body.description !== undefined && body.description !== null &&
    (typeof body.description !== "string" || body.description.length > 2_000)) {
    throw badRequest("description must be a string of at most 2000 characters");
  }

  const framework = body.framework ?? ProjectFramework.REACT;
  if (!SUPPORTED_FRAMEWORKS.has(framework)) {
    throw badRequest(`framework must be one of: ${[...SUPPORTED_FRAMEWORKS].join(", ")}`);
  }

  const sourceType = body.sourceType ?? ProjectSourceType.SCREENSHOT;
  if (!Object.values(ProjectSourceType).includes(sourceType)) {
    throw badRequest(`sourceType must be one of: ${Object.values(ProjectSourceType).join(", ")}`);
  }

  return {
    name: body.name.trim(),
    description: body.description?.trim() || null,
    framework,
    sourceType,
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
