/**
 * The AI providers and models users can pick, in plain words for the UI.
 *
 * Model IDs and prices change often. Checked against each provider's docs on
 * 2026-11-29; to update, edit this file (and see GET /ai/providers/:id/models,
 * which lists a provider's models live). `vision` says whether the model can
 * read the reference screenshots; text-only models are offered for edits
 * without new images. Prices are USD per million tokens, for cost estimates.
 */
export const AI_PROVIDERS = Object.freeze({
  anthropic: {
    label: "Claude",
    company: "Anthropic",
    description: "Best design quality and the most faithful copies of a screenshot.",
    keyUrl: "https://console.anthropic.com/settings/keys",
    defaultModel: "claude-opus-5-5",
    models: [
      { id: "claude-opus-5-5", label: "Claude Opus 5.5", tier: "best", vision: true, price: { input: 4, output: 20 } },
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", tier: "balanced", vision: true, price: { input: 2, output: 10 } },
      // Haiku costs more for prompts over 100K tokens.
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", tier: "fast", vision: true, price: { input: 0.1, output: 0.5, above: { tokens: 100_000, input: 0.5, output: 2.5 } } },
    ],
  },
  openai: {
    label: "OpenAI",
    company: "OpenAI",
    description: "GPT models: strong all-rounders.",
    keyUrl: "https://platform.openai.com/api-keys",
    defaultModel: "gpt-6.2-sol",
    models: [
      { id: "gpt-6.2-astra", label: "GPT-6.2 Astra", tier: "best", vision: true, price: { input: 8, output: 40 } },
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", tier: "balanced", vision: true, price: { input: 2, output: 10 } },
      { id: "gpt-6-luna", label: "GPT-6 Luna", tier: "fast", vision: true, price: { input: 0.1, output: 0.5 } },
    ],
  },
  gemini: {
    label: "Gemini",
    company: "Google",
    description: "Fast and affordable, with a generous free tier to start.",
    keyUrl: "https://aistudio.google.com/apikey",
    defaultModel: "gemini-4-hydrogen",
    models: [
      { id: "gemini-4-carbon", label: "Gemini 4 Carbon", tier: "best", vision: true },
      { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", tier: "balanced", vision: true },
      { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite", tier: "fast", vision: true },
    ],
  },
  deepseek: {
    label: "DeepSeek",
    company: "DeepSeek",
    description: "Very low cost. Only DeepSeek Flash can read screenshots.",
    keyUrl: "https://platform.deepseek.com/api_keys",
    defaultModel: "deepseek-flash",
    models: [
      { id: "deepseek-flash", label: "DeepSeek Flash", tier: "fast", vision: true, price: { input: 0.3, output: 1.2 } },
      { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro (text only)", tier: "best", vision: false, price: { input: 1.32, output: 3.96 } },
    ],
  },
  openrouter: {
    label: "OpenRouter",
    company: "OpenRouter",
    description: "One key for hundreds of models from many companies.",
    keyUrl: "https://openrouter.ai/keys",
    // Its catalogue is huge and changes daily: models come from the live list.
    defaultModel: null,
    models: [],
  },
});

/**
 * The person's own ChatGPT plan ("Connect ChatGPT", src/ai/chatgpt/): no
 * key; the models come from their account. Shown only when the app has a
 * Sign in with ChatGPT client id.
 */
export const CHATGPT_PROVIDER = Object.freeze({
  label: "ChatGPT plan",
  company: "OpenAI",
  description: "Use your own ChatGPT Plus or Pro plan: sign in with ChatGPT, no API key needed.",
  keyUrl: null,
  defaultModel: null,
  models: [],
});

/** Development only: the built-in sample generator that needs no key. */
export const MOCK_PROVIDER = Object.freeze({
  label: "Demo",
  company: "Visual2Code",
  description: "A fixed sample page, for trying the app without an AI key.",
  keyUrl: null,
  defaultModel: "mock",
  models: [
    { id: "mock", label: "Demo (no AI)", tier: "fast", vision: true },
    { id: "mock-dark", label: "Demo, dark (no AI)", tier: "fast", vision: true },
  ],
});

// Model IDs as providers write them: letters, digits and . _ - / : only.
const MODEL_ID = /^[A-Za-z0-9._\-/:]{1,120}$/;

export function isValidModelId(id) {
  return typeof id === "string" && MODEL_ID.test(id);
}

export function catalogEntry(providerId, { includeMock = false } = {}) {
  if (providerId === "mock") return includeMock ? MOCK_PROVIDER : null;
  if (providerId === "chatgpt") return CHATGPT_PROVIDER;
  return Object.hasOwn(AI_PROVIDERS, providerId) ? AI_PROVIDERS[providerId] : null;
}

/** A model's catalogue entry, or null for a model the catalogue doesn't list. */
export function catalogModel(providerId, modelId, options) {
  return catalogEntry(providerId, options)?.models.find((model) => model.id === modelId) ?? null;
}
