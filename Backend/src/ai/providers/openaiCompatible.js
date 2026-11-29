import { isPermanentStatus, permanentProviderError, transientProviderError } from "../errors.js";

/**
 * One adapter for every provider that speaks the OpenAI Chat Completions
 * format: OpenAI, DeepSeek, Kimi (Moonshot), Gemini's OpenAI endpoint,
 * OpenRouter, or any self-hosted compatible server.
 */
function toContentPart(part) {
  if (part.type === "image") {
    return { type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.base64}` } };
  }
  return { type: "text", text: part.text };
}

function messageText(message) {
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).join("");
  }
  return "";
}

export function createOpenAICompatibleProvider({
  name,
  baseUrl,
  apiKey,
  model,
  supportsVision,
  maxOutputTokens,
  // OpenAI's current models want max_completion_tokens; most others max_tokens.
  maxTokensParam = "max_tokens",
  timeoutMs,
  fetchImpl = fetch,
}) {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;

  return {
    name,
    model,
    supportsVision,

    async generate({ system, content, maxTokens = maxOutputTokens }) {
      const hasImages = content.some((part) => part.type === "image");
      if (hasImages && !supportsVision) {
        throw permanentProviderError(
          `${name} model "${model}" is configured without image input. ` +
          "Pick a vision model and set AI_VISION=true, or use another provider.",
        );
      }

      // Text-only models get a plain string, which every compatible server accepts.
      const userContent = hasImages
        ? content.map(toContentPart)
        : content.map((part) => part.text).join("\n\n");

      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            [maxTokensParam]: maxTokens,
            messages: [
              { role: "system", content: system },
              { role: "user", content: userContent },
            ],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        throw transientProviderError(
          error?.name === "TimeoutError" ? `${name} request timed out` : `Could not reach the ${name} API`,
        );
      }

      if (!response.ok) {
        // Error bodies can be large or echo request data; keep only a short summary.
        let detail = "";
        try {
          const body = await response.json();
          detail = String(body?.error?.message ?? "").slice(0, 300);
        } catch {
          // Body was not JSON; the status code is enough.
        }
        const message = `${name} API error ${response.status}${detail ? `: ${detail}` : ""}`;
        throw isPermanentStatus(response.status)
          ? permanentProviderError(message)
          : transientProviderError(message);
      }

      const body = await response.json();
      const choice = body?.choices?.[0];
      if (!choice) throw transientProviderError(`${name} returned no choices`);

      return {
        text: messageText(choice.message),
        model: body.model ?? model,
        truncated: choice.finish_reason === "length",
        usage: {
          inputTokens: body.usage?.prompt_tokens,
          outputTokens: body.usage?.completion_tokens,
        },
      };
    },
  };
}
