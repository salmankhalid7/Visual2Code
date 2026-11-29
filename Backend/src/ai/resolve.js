import { createHash } from "node:crypto";
import { env } from "../env.js";
import { badRequest } from "../lib/httpError.js";
import { AI_PROVIDERS, catalogEntry, catalogModel, isValidModelId } from "./catalog.js";
import { createProviderClient } from "./index.js";

/**
 * Turns a requested { provider, model } (or nothing, for the default) into a
 * concrete choice, and builds the provider client for a job.
 *
 * Keys: each provider uses your platform key from AI_<PROVIDER>_API_KEY; the
 * provider named by AI_PROVIDER may use AI_API_KEY instead. Phase 2 adds
 * users' own keys, which take precedence.
 */

function includeMock(config) {
  return config.nodeEnv !== "production";
}

/** The platform key for a provider, or null. */
export function platformKey(provider, config = env) {
  if (provider === "mock") return null;
  return config.aiPlatformKeys?.[provider] ?? (provider === config.aiProvider ? config.aiApiKey ?? null : null);
}

/** Whether generations can use this provider right now. */
export function isProviderAvailable(provider, config = env) {
  if (provider === "mock") return includeMock(config);
  return Boolean(catalogEntry(provider) && platformKey(provider, config));
}

/** The provider and model used when the request names none. */
export function defaultChoice(config = env) {
  const provider = isProviderAvailable(config.aiProvider, config)
    ? config.aiProvider
    : Object.keys(AI_PROVIDERS).find((id) => isProviderAvailable(id, config)) ?? (includeMock(config) ? "mock" : null);
  if (!provider) return null;
  const model = provider === config.aiProvider && config.aiModel
    ? config.aiModel
    : catalogEntry(provider, { includeMock: true }).defaultModel;
  return { provider, model };
}

/**
 * Validates a requested AI choice for a generation. `hasImages` says whether
 * the run reads screenshots, which needs a model that can see them. Returns
 * { provider, model }; throws 400 with a message a non-technical user can act on.
 */
export function resolveAiChoice(requested, { hasImages = false, config = env } = {}) {
  let choice;
  if (!requested?.provider) {
    choice = defaultChoice(config);
    if (!choice) throw badRequest("No AI is connected yet. Add an AI provider's key to start generating.");
  } else {
    const entry = catalogEntry(requested.provider, { includeMock: includeMock(config) });
    if (!entry) throw badRequest(`Unknown AI provider "${String(requested.provider).slice(0, 40)}"`);
    if (!isProviderAvailable(requested.provider, config)) {
      throw badRequest(`${entry.label} isn't connected. Add a ${entry.company} API key to use it.`);
    }
    const model = requested.model ?? entry.defaultModel;
    if (!model) throw badRequest(`Pick a ${entry.label} model to use.`);
    if (!isValidModelId(model)) throw badRequest("That model name isn't valid");
    choice = { provider: requested.provider, model };
  }

  if (hasImages && catalogModel(choice.provider, choice.model, { includeMock: true })?.vision === false) {
    const entry = catalogEntry(choice.provider, { includeMock: true });
    const seeing = entry.models.filter((m) => m.vision).map((m) => m.label);
    throw badRequest(
      `${catalogModel(choice.provider, choice.model).label} can't read images. ` +
      (seeing.length ? `Choose ${seeing.join(" or ")}, or another AI, for screenshots.` : "Choose another AI for screenshots."),
    );
  }
  return choice;
}

const clients = new Map();

/**
 * The provider client for a job's stored choice (job.input.ai, absent on
 * older jobs: the default). Clients are reused per provider, model and key.
 */
export function providerForJob(input, { config = env } = {}) {
  const choice = input?.ai?.provider ? input.ai : defaultChoice(config);
  if (!choice) throw new Error("No AI provider is available");
  const apiKey = platformKey(choice.provider, config);
  const keyId = apiKey ? createHash("sha256").update(apiKey).digest("hex").slice(0, 16) : "none";
  const cacheKey = `${choice.provider}|${choice.model}|${keyId}`;
  if (!clients.has(cacheKey)) {
    // A model the catalogue knows says itself whether it reads images (e.g.
    // DeepSeek Flash does, DeepSeek V4 Pro doesn't); others use the preset.
    const knownVision = catalogModel(choice.provider, choice.model, { includeMock: true })?.vision;
    clients.set(cacheKey, createProviderClient({
      provider: choice.provider,
      model: choice.model,
      apiKey,
      // The env-configured provider keeps its custom base URL and vision setting.
      ...(choice.provider === config.aiProvider ? { baseUrl: config.aiBaseUrl, vision: config.aiVision } : {}),
      ...(knownVision !== undefined ? { vision: knownVision } : {}),
      timeoutMs: config.aiTimeoutMs,
      mockDelayMs: config.mockGenerationDelayMs,
    }));
  }
  return clients.get(cacheKey);
}

/** The catalogue as the UI needs it: what can be picked and what's connected. */
export function describeProviders(config = env) {
  const entries = Object.entries(AI_PROVIDERS);
  if (includeMock(config)) entries.push(["mock", catalogEntry("mock", { includeMock: true })]);
  return {
    default: defaultChoice(config),
    providers: entries.map(([id, entry]) => ({
      id,
      label: entry.label,
      company: entry.company,
      description: entry.description,
      keyUrl: entry.keyUrl,
      available: isProviderAvailable(id, config),
      defaultModel: entry.defaultModel,
      models: entry.models,
    })),
  };
}
