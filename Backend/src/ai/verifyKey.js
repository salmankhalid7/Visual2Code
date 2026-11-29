import Anthropic from "@anthropic-ai/sdk";
import { httpError } from "../lib/httpError.js";
import { catalogEntry } from "./catalog.js";
import { openAICompatibleBaseUrl } from "./index.js";

/**
 * Checks that an API key works, without spending anything: it lists the
 * provider's models (or, for OpenRouter, reads the key's own info). Throws
 * 400 with advice a non-technical user can act on. The key is never put in
 * a message or log.
 */
export async function verifyProviderKey(provider, apiKey, { fetchImpl = fetch } = {}) {
  const entry = catalogEntry(provider);
  if (!entry) throw httpError(400, "Unknown AI provider");
  const name = entry.label;

  let status;
  let detail = {};
  try {
    if (provider === "anthropic") {
      status = await anthropicStatus(apiKey);
    } else if (provider === "openrouter") {
      const response = await fetchImpl("https://openrouter.ai/api/v1/key", {
        headers: { authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(15_000),
      });
      status = response.status;
      if (response.ok) {
        const body = await response.json().catch(() => ({}));
        detail = { creditLeft: body?.data?.limit_remaining ?? null };
      }
    } else {
      const response = await fetchImpl(`${openAICompatibleBaseUrl(provider).replace(/\/+$/, "")}/models`, {
        headers: { authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(15_000),
      });
      status = response.status;
    }
  } catch {
    throw httpError(503, `Couldn't reach ${name} to check the key. Check your connection and try again.`);
  }

  if (status >= 200 && status < 300) {
    if (detail.creditLeft === 0) {
      throw httpError(400, `${name} accepted the key, but it has no credit left. Add credit at ${entry.keyUrl}.`);
    }
    return { ok: true };
  }
  if (status === 401 || status === 403) {
    throw httpError(400, `${name} rejected this key. Check you copied the whole key and that it hasn't been deleted.`);
  }
  if (status === 402) {
    throw httpError(400, `This ${name} account has no credit left. Add billing at ${entry.keyUrl}, then try again.`);
  }
  if (status === 429) {
    throw httpError(429, `${name} is busy right now. Wait a minute and try again.`);
  }
  throw httpError(503, `${name} couldn't check the key right now (error ${status}). Try again shortly.`);
}

async function anthropicStatus(apiKey) {
  const client = new Anthropic({ apiKey, maxRetries: 0, timeout: 15_000 });
  try {
    await client.models.list({ limit: 1 });
    return 200;
  } catch (error) {
    if (error instanceof Anthropic.APIError && typeof error.status === "number") return error.status;
    throw error;
  }
}
