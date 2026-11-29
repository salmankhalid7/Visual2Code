import Anthropic from "@anthropic-ai/sdk";
import { GenerationCancelledError, isAbortError, permanentProviderError, transientProviderError } from "../errors.js";
import { explainProviderError } from "../providerErrors.js";

// Models that accept the server-side refusal fallback (opt in by default).
const FALLBACK_MODELS = new Set([
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-5",
]);
// Models that accept adaptive thinking and `output_config.effort`. Claude
// Haiku 5.5 does too, but has no server-side refusal fallback. Older models
// get a plain request.
const ADAPTIVE_MODELS = new Set([...FALLBACK_MODELS, "claude-haiku-5-5"]);

function toContentBlock(part) {
  if (part.type === "image") {
    return {
      type: "image",
      source: { type: "base64", media_type: part.mimeType, data: part.base64 },
    };
  }
  return { type: "text", text: part.text };
}

function mapError(error, model) {
  // The SDK has already retried 429/5xx/connection errors twice by now.
  if (error instanceof Anthropic.APIConnectionError) {
    return transientProviderError("Couldn't reach Claude. Retrying shortly.");
  }
  if (error instanceof Anthropic.APIError && typeof error.status === "number") {
    // error.error is the parsed body: { type: "error", error: { type, message } }.
    const body = error.error?.error ?? {};
    // Claude's "overloaded" is status 529.
    const status = error.status === 529 ? 503 : error.status;
    return explainProviderError("anthropic", { status, detail: body.message ?? error.message, code: body.type ?? "", model });
  }
  return error;
}

export function createAnthropicProvider({ apiKey, model, maxOutputTokens, timeoutMs }) {
  const client = new Anthropic({ apiKey, timeout: timeoutMs, maxRetries: 2 });
  const adaptive = ADAPTIVE_MODELS.has(model);
  const fallback = FALLBACK_MODELS.has(model);

  return {
    name: "anthropic",
    model,
    supportsVision: true,

    async generate({ system, content, maxTokens = maxOutputTokens, onText, signal }) {
      let message;
      try {
        // Streaming keeps long generations under HTTP timeouts.
        const stream = client.beta.messages.stream({
          model,
          max_tokens: maxTokens,
          system,
          messages: [{ role: "user", content: content.map(toContentBlock) }],
          ...(adaptive
            ? {
              thinking: { type: "adaptive" },
              // Set explicitly: Opus 5.5 and Haiku 5.5 default to "medium".
              output_config: { effort: "high" },
            }
            : {}),
          ...(fallback
            ? {
              // On a policy decline, the API retries on a suitable fallback model.
              betas: ["server-side-fallback-2026-07-01"],
              fallbacks: "default",
            }
            : {}),
        }, { signal });
        // Text arrives as it is written, for live progress.
        if (onText) stream.on("text", (delta) => onText(delta));
        message = await stream.finalMessage();
      } catch (error) {
        if (isAbortError(error, signal)) throw new GenerationCancelledError();
        throw mapError(error, model);
      }

      if (message.stop_reason === "refusal") {
        throw permanentProviderError("Claude declined to build this page. Try different screenshots or wording, or another AI.");
      }

      const text = message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");

      return {
        text,
        model: message.model,
        truncated: message.stop_reason === "max_tokens",
        usage: {
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
        },
      };
    },
  };
}
