import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { env } from "../env.js";
import { httpError } from "../lib/httpError.js";
import { catalogEntry, catalogModel } from "./catalog.js";
import { openAICompatibleBaseUrl } from "./index.js";
import { platformKey } from "./resolve.js";

/**
 * A provider's models, fetched live, so the picker isn't limited to the
 * catalogue (which goes stale as providers release models). Cached for ten
 * minutes per provider. OpenRouter's list is public; the others need the key.
 *
 * Each model: { id, label, vision: true | false | null (unknown) }.
 */
const TTL_MS = 10 * 60 * 1000;
const cache = new Map();

export async function listLiveModels(provider, { config = env, apiKey, fetchImpl = fetch, now = Date.now } = {}) {
  const entry = catalogEntry(provider);
  if (!entry) throw httpError(404, "Unknown AI provider");

  // `apiKey`: the workspace's own key, which may see other models than ours.
  const key = apiKey ?? platformKey(provider, config);
  const cacheKey = `${provider}|${key ? createHash("sha256").update(key).digest("hex").slice(0, 16) : "public"}`;
  const cached = cache.get(cacheKey);
  if (cached && now() - cached.at < TTL_MS) return cached.models;

  if (provider !== "openrouter" && !key) {
    throw httpError(409, `${entry.label} isn't connected, so its models can't be listed`);
  }

  let models;
  try {
    models = provider === "anthropic"
      ? await anthropicModels(key)
      : provider === "openrouter"
        ? await openRouterModels(fetchImpl)
        : await openAICompatibleModels(provider, key, fetchImpl);
  } catch (error) {
    if (error.status) throw error;
    throw httpError(502, `Couldn't load ${entry.label}'s model list. Try again shortly.`);
  }

  // The catalogue knows labels and image support for the models it lists.
  models = models.map((model) => {
    const known = catalogModel(provider, model.id);
    return known ? { ...model, label: known.label, vision: known.vision } : model;
  });
  cache.set(cacheKey, { at: now(), models });
  return models;
}

async function anthropicModels(apiKey) {
  const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 15_000 });
  const models = [];
  for await (const model of client.models.list()) {
    // Every current Claude model reads images.
    models.push({ id: model.id, label: model.display_name ?? model.id, vision: true });
  }
  return models;
}

async function openRouterModels(fetchImpl) {
  const response = await fetchImpl("https://openrouter.ai/api/v1/models", { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`OpenRouter models: ${response.status}`);
  const body = await response.json();
  return (body.data ?? []).map((model) => {
    const inputs = model.architecture?.input_modalities;
    // OpenRouter prices are USD per token, as strings; ours are per million.
    const perMillion = (value) => (value === undefined || value === null || Number.isNaN(Number(value)) ? null : Number(value) * 1_000_000);
    const input = perMillion(model.pricing?.prompt);
    const output = perMillion(model.pricing?.completion);
    return {
      id: model.id,
      label: model.name ?? model.id,
      vision: Array.isArray(inputs) ? inputs.includes("image") : null,
      ...(input !== null && output !== null ? { price: { input, output } } : {}),
    };
  });
}

async function openAICompatibleModels(provider, apiKey, fetchImpl) {
  const response = await fetchImpl(`${openAICompatibleBaseUrl(provider).replace(/\/+$/, "")}/models`, {
    headers: { authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401 || response.status === 403) {
    throw httpError(409, "The provider rejected the configured key");
  }
  if (!response.ok) throw new Error(`${provider} models: ${response.status}`);
  const body = await response.json();
  // Gemini's OpenAI-compatible endpoint names models "models/<id>".
  return (body.data ?? []).map((model) => {
    const id = String(model.id).replace(/^models\//, "");
    return { id, label: id, vision: null };
  });
}

/** Test helper. */
export function clearLiveModelCache() {
  cache.clear();
}
