import { env } from "../env.js";
import { catalogModel } from "./catalog.js";
import { listLiveModels } from "./liveModels.js";

/**
 * What an AI call cost, in micro-dollars (1 USD = 1,000,000), from the
 * tokens it used and the model's price per million tokens. Prices come from:
 *   1. AI_PRICES (env), to fill gaps or correct the catalogue;
 *   2. the catalogue (src/ai/catalog.js);
 *   3. for OpenRouter, its public live model list.
 * Unknown price -> null: the call is still recorded, without a cost.
 * These are estimates; the provider's bill is what counts.
 */

export async function priceFor(provider, model, { config = env, liveModels = listLiveModels } = {}) {
  const override = config.aiPriceOverrides?.[`${provider}/${model}`];
  if (override) return override;
  // The demo, and the person's own ChatGPT plan, cost this app nothing.
  if (provider === "mock" || provider === "chatgpt") return { input: 0, output: 0 };
  const known = catalogModel(provider, model)?.price;
  if (known) return known;
  if (provider === "openrouter") {
    try {
      return (await liveModels("openrouter", { config })).find((entry) => entry.id === model)?.price ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Micro-dollars for one call, or null without a price. */
export function costMicros(price, { inputTokens = 0, outputTokens = 0 } = {}) {
  if (!price) return null;
  // Tiered prices (e.g. Haiku above 100K prompt tokens) apply to the whole call.
  const rate = price.above && inputTokens > price.above.tokens ? price.above : price;
  return Math.round(inputTokens * rate.input + outputTokens * rate.output);
}

/** "$0.04", "<$0.01", "$12.30" for people. */
export function formatUsd(micros) {
  if (micros === null || micros === undefined) return "unknown";
  const usd = micros / 1_000_000;
  if (usd > 0 && usd < 0.01) return "<$0.01";
  return `$${usd.toFixed(2)}`;
}
