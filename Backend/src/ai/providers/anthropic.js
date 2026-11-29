import Anthropic from "@anthropic-ai/sdk";
import { permanentProviderError, transientProviderError } from "../errors.js";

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

function mapError(error) {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return permanentProviderError("Anthropic rejected the API key (check AI_API_KEY)");
  }
  if (error instanceof Anthropic.NotFoundError) {
    return permanentProviderError("Anthropic model not found (check AI_MODEL)");
  }
  if (error instanceof Anthropic.BadRequestError) {
    return permanentProviderError(`Anthropic rejected the request: ${error.message}`);
  }
  if (error instanceof Anthropic.RateLimitError) {
    return transientProviderError("Anthropic rate limit reached");
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return transientProviderError("Could not reach the Anthropic API");
  }
  if (error instanceof Anthropic.APIError) {
    return transientProviderError(`Anthropic API error ${error.status ?? ""}`.trim());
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

    async generate({ system, content, maxTokens = maxOutputTokens }) {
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
        });
        message = await stream.finalMessage();
      } catch (error) {
        throw mapError(error);
      }

      if (message.stop_reason === "refusal") {
        throw permanentProviderError("The model declined to generate this project");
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
