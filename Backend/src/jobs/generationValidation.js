import { badRequest } from "../lib/httpError.js";
import { env } from "../env.js";

const SENSITIVE_KEY = /password|passwd|secret|api.?key|access.?token|authorization|credential/i;
const SENSITIVE_VALUE =
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/-]{16,}|\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|sk-[A-Za-z0-9_-]{20,})\b|\b(?:password|passwd|secret|token|api.?key|access.?token)\s*[:=]\s*["']?[A-Za-z0-9._~+/-]{8,}/i;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,128}$/;
export const MAX_ONE_BUILD_SKILLS = 3;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateMetadata(value, depth = 0) {
  if (depth > 8) throw badRequest("metadata is nested too deeply");

  if (typeof value === "string" && SENSITIVE_VALUE.test(value)) {
    throw badRequest("job input must not contain credentials or secrets");
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) {
    for (const item of value) validateMetadata(item, depth + 1);
    return;
  }
  if (!isPlainObject(value)) throw badRequest("metadata must contain only JSON values");

  for (const [key, nestedValue] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) {
      throw badRequest("metadata must not contain credentials or secrets");
    }
    validateMetadata(nestedValue, depth + 1);
  }
}

export function validateGenerationRequest(body, idempotencyKey) {
  if (!isPlainObject(body)) throw badRequest("Request body must be a JSON object");

  const allowedFields = new Set(["prompt", "assetIds", "baseVersionId", "ai", "metadata", "priority", "delayMs", "skillIds", "referenceUse"]);
  const unknownFields = Object.keys(body).filter((key) => !allowedFields.has(key));
  if (unknownFields.length > 0) {
    throw badRequest(`Unsupported request field: ${unknownFields[0]}`);
  }

  let assetIds;
  if (body.assetIds !== undefined) {
    if (
      !Array.isArray(body.assetIds) ||
      body.assetIds.length === 0 ||
      body.assetIds.length > env.maxAssetsPerGeneration ||
      !body.assetIds.every(isValidJobId)
    ) {
      throw badRequest(`assetIds must be a list of 1 to ${env.maxAssetsPerGeneration} asset IDs`);
    }
    assetIds = [...new Set(body.assetIds.map((id) => id.toLowerCase()))];
  }

  if (body.baseVersionId !== undefined && !isValidJobId(body.baseVersionId)) {
    throw badRequest("baseVersionId must be a version ID");
  }

  // A prompt is optional for a fresh generation from reference images, but
  // an edit of an existing version always needs instructions.
  if (body.prompt !== undefined || !assetIds || body.baseVersionId !== undefined) {
    if (typeof body.prompt !== "string" || body.prompt.trim().length === 0 || body.prompt.length > 10_000) {
      throw badRequest("prompt must be a non-empty string of at most 10000 characters");
    }
    if (SENSITIVE_VALUE.test(body.prompt)) {
      throw badRequest("job input must not contain credentials or secrets");
    }
  }

  // What the pictures are for: "copy" the design (default) or only borrow
  // its "feel" (mood, colours, type, space) for this business's own site.
  if (body.referenceUse !== undefined && body.referenceUse !== "copy" && body.referenceUse !== "feel") {
    throw badRequest('referenceUse must be "copy" or "feel"');
  }
  const feel = body.referenceUse === "feel" && Boolean(assetIds);

  // Which AI to use: { provider, model? }. Checked against the catalogue and
  // the connected keys by src/ai/resolve.js; here only the shape.
  let ai;
  if (body.ai !== undefined) {
    if (
      !isPlainObject(body.ai) ||
      Object.keys(body.ai).some((key) => key !== "provider" && key !== "model") ||
      typeof body.ai.provider !== "string" ||
      (body.ai.model !== undefined && typeof body.ai.model !== "string")
    ) {
      throw badRequest('ai must look like { "provider": "anthropic", "model": "claude-opus-5-5" }');
    }
    ai = { provider: body.ai.provider, ...(body.ai.model === undefined ? {} : { model: body.ai.model }) };
  }

  // Skills from the workspace's library for this build only (src/skills/).
  let skillIds;
  if (body.skillIds !== undefined) {
    if (!Array.isArray(body.skillIds) || body.skillIds.length > MAX_ONE_BUILD_SKILLS || !body.skillIds.every(isValidJobId)) {
      throw badRequest(`skillIds must be a list of up to ${MAX_ONE_BUILD_SKILLS} skill IDs`);
    }
    if (body.skillIds.length) skillIds = [...new Set(body.skillIds.map((id) => id.toLowerCase()))];
  }

  if (body.metadata !== undefined) {
    if (!isPlainObject(body.metadata)) throw badRequest("metadata must be a JSON object");
    validateMetadata(body.metadata);
  }

  const priority = body.priority === undefined ? env.jobDefaultPriority : body.priority;
  if (!Number.isInteger(priority) || priority < 1 || priority > 2_147_483_647) {
    throw badRequest("priority must be an integer from 1 to 2147483647");
  }

  const delayMs = body.delayMs === undefined ? 0 : body.delayMs;
  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 7 * 24 * 60 * 60 * 1_000) {
    throw badRequest("delayMs must be an integer from 0 to 604800000");
  }

  if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY.test(idempotencyKey)) {
    throw badRequest("Idempotency-Key must be 1-128 letters, digits, or . _ : - characters");
  }

  if (Buffer.byteLength(JSON.stringify(body), "utf8") > env.jobMaxInputBytes) {
    throw badRequest(`Request body exceeds the ${env.jobMaxInputBytes} byte limit`);
  }

  return {
    input: {
      ...(body.prompt === undefined ? {} : { prompt: body.prompt.trim() }),
      ...(assetIds ? { assetIds } : {}),
      ...(body.baseVersionId === undefined ? {} : { baseVersionId: body.baseVersionId.toLowerCase() }),
      ...(ai ? { ai } : {}),
      ...(skillIds ? { skillIds } : {}),
      ...(feel ? { referenceUse: "feel" } : {}),
      ...(body.metadata === undefined ? {} : { metadata: body.metadata }),
    },
    priority,
    delayMs,
    idempotencyKey,
  };
}

export function isValidJobId(id) {
  return typeof id === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}
