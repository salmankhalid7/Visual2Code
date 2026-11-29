import { GenerationCancelledError, isAbortError, permanentProviderError, transientProviderError } from "../errors.js";
import { explainProviderError, providerLabel } from "../providerErrors.js";

const backoffMs = (attempt) => 1_000 * 3 ** attempt; // 1s, 3s
/** Retry-After in seconds (or an HTTP date), capped at 30s; null if absent. */
function retryAfterMs(header) {
  if (!header) return null;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1_000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 30_000) : null;
}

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
  retries = 2,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // Whether to ask for token usage in streamed answers (stream_options);
  // only for servers known to accept it.
  streamUsage = false,
}) {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;

  return {
    name,
    model,
    supportsVision,

    async generate({ system, content, maxTokens = maxOutputTokens, onText, signal }) {
      const hasImages = content.some((part) => part.type === "image");
      if (hasImages && !supportsVision) {
        throw permanentProviderError(
          `${providerLabel(name)}'s model "${model}" can't read images. Pick a model that can read screenshots.`,
        );
      }

      // Text-only models get a plain string, which every compatible server accepts.
      const userContent = hasImages
        ? content.map(toContentPart)
        : content.map((part) => part.text).join("\n\n");

      const request = {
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
          // Streaming when someone is watching (live progress), so text
          // arrives as it is written. Usage then comes in the last chunk.
          ...(onText ? { stream: true, ...(streamUsage ? { stream_options: { include_usage: true } } : {}) } : {}),
        }),
      };
      // Our own timeout, plus the user's Cancel.
      const requestSignal = () => (signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs));

      // Busy (429 without a quota problem), 5xx and network failures are
      // retried here a couple of times, honouring Retry-After, before the job
      // itself is retried (which would redo all the work).
      let response;
      for (let attempt = 0; ; attempt += 1) {
        try {
          response = await fetchImpl(endpoint, { ...request, signal: requestSignal() });
        } catch (error) {
          if (isAbortError(error, signal)) throw new GenerationCancelledError();
          if (attempt < retries && error?.name !== "TimeoutError") {
            await sleep(backoffMs(attempt));
            continue;
          }
          throw transientProviderError(
            error?.name === "TimeoutError"
              ? `${providerLabel(name)} took too long to answer. Retrying shortly.`
              : `Couldn't reach ${providerLabel(name)}. Retrying shortly.`,
          );
        }
        if (response.ok) break;

        // Error bodies can be large or echo request data; keep only a short summary.
        let detail = "";
        let code = "";
        try {
          const body = await response.json();
          const error = Array.isArray(body) ? body[0]?.error : body?.error;
          detail = String(error?.message ?? "").slice(0, 300);
          code = String(error?.code ?? error?.status ?? error?.type ?? "");
        } catch {
          // Body was not JSON; the status code is enough.
        }
        const explained = explainProviderError(name, { status: response.status, detail, code, model });
        const retryable = explained.code === "PROVIDER_TRANSIENT";
        if (retryable && attempt < retries) {
          await sleep(retryAfterMs(response.headers.get("retry-after")) ?? backoffMs(attempt));
          continue;
        }
        throw explained;
      }

      if (onText) {
        try {
          return await readStream(response, { name, model, onText });
        } catch (error) {
          if (isAbortError(error, signal)) throw new GenerationCancelledError();
          throw error;
        }
      }

      const body = await response.json();
      const choice = body?.choices?.[0];
      if (!choice) throw transientProviderError(`${providerLabel(name)} returned an empty answer. Retrying shortly.`);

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

/**
 * Reads a Chat Completions server-sent-event stream: "data: {json}" lines,
 * ending with "data: [DONE]". Calls onText for each piece of text.
 */
async function readStream(response, { name, model, onText }) {
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let finishReason = null;
  let usage = null;
  let servedModel = model;

  const handle = (line) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      return; // A keep-alive or malformed line; skip it.
    }
    if (chunk.error) {
      throw transientProviderError(`${providerLabel(name)} stopped while answering. Retrying shortly.`);
    }
    servedModel = chunk.model ?? servedModel;
    if (chunk.usage) usage = chunk.usage;
    const choice = chunk.choices?.[0];
    if (!choice) return;
    const delta = choice.delta?.content;
    const piece = typeof delta === "string" ? delta : Array.isArray(delta) ? delta.map((p) => p?.text ?? "").join("") : "";
    if (piece) {
      text += piece;
      onText(piece);
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  };

  for await (const bytes of response.body) {
    buffer += decoder.decode(bytes, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      handle(buffer.slice(0, newline).replace(/\r$/, ""));
      buffer = buffer.slice(newline + 1);
    }
  }
  handle(buffer.trim());

  if (!finishReason && !text) throw transientProviderError(`${providerLabel(name)} returned an empty answer. Retrying shortly.`);
  return {
    text,
    model: servedModel,
    truncated: finishReason === "length",
    usage: { inputTokens: usage?.prompt_tokens, outputTokens: usage?.completion_tokens },
  };
}
