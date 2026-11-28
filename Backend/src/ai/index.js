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

// Base URL and whether image input is on by default. AI_VISION overrides the
// default, since each provider has both text-only and vision models.
const OPENAI_COMPATIBLE_PRESETS = {
  openai: { baseUrl: "https://api.openai.com/v1", vision: true },
  deepseek: { baseUrl: "https://api.deepseek.com", vision: false },
  kimi: { baseUrl: "https://api.moonshot.ai/v1", vision: false },
  gemini: { baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", vision: true },
  openrouter: { baseUrl: "https://openrouter.ai/api/v1", vision: true },
  "openai-compatible": { baseUrl: undefined, vision: false },
};

export function createProvider(config = env) {
  const common = {
    apiKey: config.aiApiKey,
    model: config.aiModel,
    maxOutputTokens: config.aiMaxOutputTokens,
    timeoutMs: config.aiTimeoutMs,
  };

  if (config.aiProvider === "mock") {
    return createMockProvider({ delayMs: config.mockGenerationDelayMs });
  }
  if (config.aiProvider === "anthropic") {
    return createAnthropicProvider(common);
  }

  const preset = OPENAI_COMPATIBLE_PRESETS[config.aiProvider];
  if (!preset) throw new Error(`Unknown AI provider "${config.aiProvider}"`);

  return createOpenAICompatibleProvider({
    ...common,
    name: config.aiProvider,
    baseUrl: config.aiBaseUrl ?? preset.baseUrl,
    supportsVision: config.aiVision ?? preset.vision,
  });
}

let provider;

export function getProvider() {
  provider ??= createProvider();
  return provider;
}
