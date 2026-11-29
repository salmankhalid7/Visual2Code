import { catalogEntry } from "./catalog.js";
import { permanentProviderError, transientProviderError } from "./errors.js";

/**
 * Turns a provider's error into a message a non-technical user can act on,
 * and decides whether retrying can help. These messages are what the
 * workspace shows when a generation fails.
 *
 * `status`: HTTP status; `detail`: the provider's own short message (used
 * only to recognise the cause, never shown raw except for context-size hints).
 */
export function providerLabel(provider) {
  return catalogEntry(provider)?.label ?? provider;
}

export function explainProviderError(provider, { status, detail = "", code = "", model }) {
  const name = providerLabel(provider);
  const text = `${code} ${detail}`.toLowerCase();

  if (status === 401 || status === 403) {
    return permanentProviderError(`${name} rejected the API key. Reconnect it in AI settings, or pick another AI.`);
  }
  if (status === 402 || /insufficient_quota|credit balance|out of credit|billing|payment required/.test(text)) {
    return permanentProviderError(`Your ${name} account is out of credit. Add credit with ${name}, then try again.`);
  }
  if (status === 429 && /quota|resource_exhausted|per day|daily/.test(text)) {
    return permanentProviderError(`Your ${name} usage limit has been reached. Wait for it to reset, raise the limit with ${name}, or pick another AI.`);
  }
  if (status === 404 || /model.*(not found|does not exist)|unknown model/.test(text)) {
    return permanentProviderError(`${name} doesn't offer the model "${model}" (any more). Pick another model.`);
  }
  if (status === 413 || /context.?length|too many tokens|prompt is too long|request too large|maximum context/.test(text)) {
    return permanentProviderError(`That was too much for ${name} to read at once. Try fewer or smaller screenshots, or a model with a larger context.`);
  }
  if (status === 429) return transientProviderError(`${name} is busy right now. Retrying shortly.`);
  if (status >= 500 || status === 408) return transientProviderError(`${name} had a temporary problem (error ${status}). Retrying shortly.`);
  if (status === 400 || status === 422) {
    return permanentProviderError(`${name} couldn't accept this request${detail ? `: ${String(detail).slice(0, 200)}` : "."}`);
  }
  return transientProviderError(`${name} returned an unexpected error (${status}). Retrying shortly.`);
}
