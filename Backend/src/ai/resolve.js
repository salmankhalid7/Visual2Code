import { createHash } from "node:crypto";
import { env } from "../env.js";
import { badRequest, httpError } from "../lib/httpError.js";
import { permanentProviderError } from "./errors.js";
import { AI_PROVIDERS, catalogEntry, catalogModel, isValidModelId } from "./catalog.js";
import { createProviderClient } from "./index.js";

/**
 * Turns a requested { provider, model } (or nothing, for the default) into a
 * concrete choice, and builds the provider client for a job.
 *
 * Keys, in order of precedence:
 *   1. the workspace's own key for that provider (bring your own key), and
 *   2. your platform key: AI_<PROVIDER>_API_KEY, or AI_API_KEY for the
 *      provider named by AI_PROVIDER.
 *
 * `connected` is a Map provider -> { credentialId, keyHint } of the
 * workspace's own keys (credentials.js workspaceCredentialIds). Functions
 * that take it work without it too (platform keys only).
 */

function includeMock(config) {
  return config.nodeEnv !== "production";
}

/** The platform key for a provider, or null. */
export function platformKey(provider, config = env) {
  if (provider === "mock") return null;
  return config.aiPlatformKeys?.[provider] ?? (provider === config.aiProvider ? config.aiApiKey ?? null : null);
}

/** Where a provider's key would come from: "workspace", "platform" or null. */
export function keySource(provider, { config = env, connected } = {}) {
  if (provider === "mock") return includeMock(config) ? "demo" : null;
  // The person's own ChatGPT plan, signed in with ChatGPT (src/ai/chatgpt/).
  if (provider === "chatgpt") return config.chatgpt?.clientId && connected?.has("chatgpt") ? "chatgpt_plan" : null;
  if (!catalogEntry(provider)) return null;
  if (connected?.has(provider)) return "workspace";
  return platformKey(provider, config) ? "platform" : null;
}

/** Whether generations can use this provider right now. */
export function isProviderAvailable(provider, options = {}) {
  return keySource(provider, options) !== null;
}

/**
 * The provider and model used when the request names none: the workspace's
 * own key first, then AI_PROVIDER, then any provider with a platform key,
 * then (outside production) the demo.
 */
export function defaultChoice({ config = env, connected } = {}) {
  const ids = Object.keys(AI_PROVIDERS);
  const plan = connected?.get("chatgpt");
  const usePlan = isProviderAvailable("chatgpt", { config, connected }) && plan.status === "active" && plan.defaultModel;
  const provider = ids.find((id) => connected?.has(id))
    // Then the person's own ChatGPT plan (free for this app), unless it's paused.
    ?? (usePlan ? "chatgpt" : null)
    ?? (isProviderAvailable(config.aiProvider, { config, connected }) ? config.aiProvider : null)
    ?? ids.find((id) => isProviderAvailable(id, { config, connected }))
    ?? (includeMock(config) ? "mock" : null);
  if (!provider) return null;
  if (provider === "chatgpt") return { provider, model: plan.defaultModel };
  const model = provider === config.aiProvider && config.aiModel && !connected?.has(provider)
    ? config.aiModel
    : catalogEntry(provider, { includeMock: true }).defaultModel;
  return { provider, model };
}

/**
 * Validates a requested AI choice for a generation. `hasImages` says whether
 * the run reads screenshots, which needs a model that can see them. Returns
 * { provider, model, keySource, credentialId? }; throws 400 with a message a
 * non-technical user can act on.
 */
export function resolveAiChoice(requested, { hasImages = false, config = env, connected } = {}) {
  let choice;
  if (!requested?.provider) {
    choice = defaultChoice({ config, connected });
    if (!choice?.model) throw badRequest("No AI is connected yet. Connect an AI provider to start generating.");
  } else {
    const entry = catalogEntry(requested.provider, { includeMock: includeMock(config) });
    if (!entry) throw badRequest(`Unknown AI provider "${String(requested.provider).slice(0, 40)}"`);
    if (!isProviderAvailable(requested.provider, { config, connected })) {
      throw badRequest(requested.provider === "chatgpt"
        ? "ChatGPT isn't connected. Connect ChatGPT in AI settings to use your plan."
        : `${entry.label} isn't connected. Connect a ${entry.company} API key to use it.`);
    }
    const plan = requested.provider === "chatgpt" ? connected.get("chatgpt") : null;
    if (plan && plan.status !== "active") {
      throw httpError(409, plan.statusMessage ?? "Your ChatGPT plan can't be used right now.", { code: `chatgpt_${plan.status}` });
    }
    const model = requested.model ?? plan?.defaultModel ?? entry.defaultModel;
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

  const source = keySource(choice.provider, { config, connected });
  return {
    ...choice,
    keySource: source,
    ...(source === "workspace" ? { credentialId: connected.get(choice.provider).credentialId } : {}),
    ...(source === "chatgpt_plan" ? { connectionId: connected.get("chatgpt").connectionId } : {}),
  };
}

const clients = new Map();

/**
 * The provider client for a job's stored choice (job.input.ai; older jobs
 * without one use the default). `loadKey(credentialId)` returns the
 * workspace's decrypted key (credentials.js loadCredentialKey). Clients are
 * reused per provider, model and key.
 */
export async function providerForJob(input, { config = env, loadKey } = {}) {
  const choice = input?.ai?.provider ? input.ai : defaultChoice({ config });
  if (!choice) throw permanentProviderError("No AI provider is available");

  // The person's own ChatGPT plan: a fresh client each run (tokens refresh).
  if (choice.keySource === "chatgpt_plan") {
    const { chatgptAccessToken, chatgptFetch, markChatgptStatus } = await import("./chatgpt/chatgptService.js");
    const { createChatgptProvider } = await import("./providers/chatgpt.js");
    if (!config.chatgpt?.clientId || !choice.connectionId) throw permanentProviderError("Using a ChatGPT plan is switched off. Pick another AI.");
    return createChatgptProvider({
      model: choice.model,
      baseUrl: config.chatgpt.apiBaseUrl,
      timeoutMs: config.aiTimeoutMs,
      getToken: ({ force } = {}) => chatgptAccessToken(choice.connectionId, { config, force }),
      report: (status) => markChatgptStatus(choice.connectionId, status),
      fetchImpl: chatgptFetch,
    });
  }

  let apiKey = null;
  if (choice.keySource === "workspace") {
    const loaded = await loadKey?.(choice.credentialId);
    if (!loaded || loaded.provider !== choice.provider) {
      throw permanentProviderError("The AI key this generation was started with has been removed. Connect it again and retry.");
    }
    apiKey = loaded.apiKey;
  } else if (choice.provider !== "mock") {
    apiKey = platformKey(choice.provider, config);
    if (!apiKey) throw permanentProviderError(`${catalogEntry(choice.provider)?.label ?? choice.provider} is no longer connected`);
  }

  const keyId = apiKey ? createHash("sha256").update(apiKey).digest("hex").slice(0, 16) : "none";
  const cacheKey = `${choice.provider}|${choice.model}|${keyId}`;
  if (!clients.has(cacheKey)) {
    // A model the catalogue knows says itself whether it reads images (e.g.
    // DeepSeek Flash does, DeepSeek V4 Pro doesn't); others use the preset.
    const knownVision = catalogModel(choice.provider, choice.model, { includeMock: true })?.vision;
    const envProvider = choice.provider === config.aiProvider && choice.keySource !== "workspace";
    clients.set(cacheKey, createProviderClient({
      provider: choice.provider,
      model: choice.model,
      apiKey,
      // The env-configured provider keeps its custom base URL and vision setting.
      ...(envProvider ? { baseUrl: config.aiBaseUrl, vision: config.aiVision } : {}),
      ...(knownVision !== undefined ? { vision: knownVision } : {}),
      timeoutMs: config.aiTimeoutMs,
      mockDelayMs: config.mockGenerationDelayMs,
    }));
  }
  return clients.get(cacheKey);
}

/**
 * The catalogue as the UI needs it: what can be picked, and for each
 * provider whether it's connected and with whose key. Never includes keys.
 */
export function describeProviders({ config = env, connected } = {}) {
  const entries = Object.entries(AI_PROVIDERS);
  if (config.chatgpt?.clientId) entries.push(["chatgpt", catalogEntry("chatgpt")]);
  if (includeMock(config)) entries.push(["mock", catalogEntry("mock", { includeMock: true })]);
  return {
    default: defaultChoice({ config, connected }),
    providers: entries.map(([id, entry]) => {
      const source = keySource(id, { config, connected });
      return {
        id,
        label: entry.label,
        company: entry.company,
        description: entry.description,
        keyUrl: entry.keyUrl,
        available: source !== null,
        // "workspace": your own key; "platform": provided by Visual2Code; "demo".
        keySource: source,
        keyHint: source === "workspace" || source === "chatgpt_plan" ? connected.get(id).keyHint : null,
        defaultModel: id === "chatgpt" ? connected?.get("chatgpt")?.defaultModel ?? null : entry.defaultModel,
        models: id === "chatgpt" ? connected?.get("chatgpt")?.models ?? [] : entry.models,
        // "Connect ChatGPT" signs in instead of taking a key.
        ...(id === "chatgpt" ? {
          connectWith: "chatgpt",
          status: connected?.get("chatgpt")?.status ?? null,
          statusMessage: connected?.get("chatgpt")?.statusMessage ?? null,
        } : {}),
      };
    }),
  };
}
