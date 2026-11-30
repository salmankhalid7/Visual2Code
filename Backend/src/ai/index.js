import { env } from "../env.js";
import { createAnthropicProvider } from "./providers/anthropic.js";
import { createMockProvider } from "./providers/mock.js";
import { createOpenAICompatibleProvider } from "./providers/openaiCompatible.js";

/**
 * Model abstraction layer. Every provider exposes the same shape:
 *
 *   { name, model, supportsVision,
 *     generate({ system, content, maxTokens }) -> { text, model, truncated, usage } }
 *
 * where `content` is a list of { type: "text", text } and
 * { type: "image", mimeType, base64 } parts. The generation pipeline only
 * talks to this interface, so switching provider is configuration.
 */

// How to reach each provider that speaks the OpenAI Chat Completions format,
// and its defaults. `vision` is the default for models the catalogue doesn't
// list; AI_VISION overrides it for the env-configured provider.
const OPENAI_COMPATIBLE_PRESETS = {
  // OpenAI's current models reject max_tokens in favour of max_completion_tokens.
  openai: { baseUrl: "https://api.openai.com/v1", vision: true, maxTokensParam: "max_completion_tokens", maxOutputTokens: 32_000, streamUsage: true },
  deepseek: { baseUrl: "https://api.deepseek.com", vision: false, maxOutputTokens: 32_000, streamUsage: true },
  kimi: { baseUrl: "https://api.moonshot.ai/v1", vision: false, maxOutputTokens: 16_000 },
  gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", vision: true, maxOutputTokens: 32_000 },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", vision: true, maxOutputTokens: 16_000, streamUsage: true },
  "openai-compatible": { baseUrl: undefined, vision: false, maxOutputTokens: 8_192 },
};

const ANTHROPIC_MAX_OUTPUT_TOKENS = 64_000;

export function openAICompatibleBaseUrl(provider) {
  return OPENAI_COMPATIBLE_PRESETS[provider]?.baseUrl;
}

/**
 * Builds a provider client for one provider + model + key. `vision` and
 * `maxOutputTokens` default per provider.
 */
export function createProviderClient({
  provider,
  model,
  apiKey,
  baseUrl,
  vision,
  maxOutputTokens,
  timeoutMs = env.aiTimeoutMs,
  mockDelayMs = env.mockGenerationDelayMs,
  fetchImpl,
}) {
  if (provider === "mock") return createMockProvider({ delayMs: mockDelayMs, model });
  if (provider === "anthropic") {
    return createAnthropicProvider({ apiKey, model, maxOutputTokens: maxOutputTokens ?? ANTHROPIC_MAX_OUTPUT_TOKENS, timeoutMs });
  }

  const preset = OPENAI_COMPATIBLE_PRESETS[provider];
  if (!preset) throw new Error(`Unknown AI provider "${provider}"`);
  return createOpenAICompatibleProvider({
    name: provider,
    baseUrl: baseUrl ?? preset.baseUrl,
    apiKey,
    model,
    supportsVision: vision ?? preset.vision,
    maxOutputTokens: maxOutputTokens ?? preset.maxOutputTokens,
    maxTokensParam: preset.maxTokensParam,
    streamUsage: preset.streamUsage ?? false,
    timeoutMs,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
}

/** The provider configured by AI_PROVIDER / AI_API_KEY / AI_MODEL (env-shaped config). */
export function createProvider(config = env) {
  return createProviderClient({
    provider: config.aiProvider,
    model: config.aiModel,
    apiKey: config.aiApiKey,
    baseUrl: config.aiBaseUrl,
    vision: config.aiVision,
    maxOutputTokens: config.aiMaxOutputTokens,
    timeoutMs: config.aiTimeoutMs,
    mockDelayMs: config.mockGenerationDelayMs,
  });
}
