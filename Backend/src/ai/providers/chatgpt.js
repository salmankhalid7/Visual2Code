import { GenerationCancelledError, isAbortError, permanentProviderError, transientProviderError } from "../errors.js";

/**
 * The person's own ChatGPT plan (Sign in with ChatGPT, plan usage), through
 * OpenAI's Responses API. OpenAI requires `store: false` and streaming on
 * every request, and rejects some fields (no max_output_tokens, temperature,
 * system-role items), so the system prompt goes in `instructions`.
 *
 * `getToken({ force })` returns a valid access token (src/ai/chatgpt/);
 * `report(status)` records "active", "limited" or "not_eligible" so the app
 * can show it.
 */

const backoffMs = (attempt) => 1_000 * 3 ** attempt;
const LIMIT_MESSAGE = "Your ChatGPT plan's limit for this app is reached. Open Manage usage in ChatGPT, pick another AI, or try again later.";

function toInput(content) {
  return content.map((part) => (part.type === "image"
    ? { type: "input_image", image_url: `data:${part.mimeType};base64,${part.base64}` }
    : { type: "input_text", text: part.text }));
}

/** What a ChatGPT plan error means for us: { kind, message, status? }. */
export function explainChatgptError({ httpStatus, code, message, param }) {
  switch (code) {
    case "subscription_sharing_usage_limit_exceeded":
      return { kind: "permanent", status: "limited", message: LIMIT_MESSAGE };
    case "subscription_sharing_user_not_eligible":
      return { kind: "permanent", status: "not_eligible", message: "This ChatGPT account can't use its plan in other apps (a work account's admin may have turned it off). Pick another AI." };
    case "subscription_sharing_usage_unavailable":
    case "subscription_sharing_user_unavailable":
      return { kind: "transient", message: "ChatGPT is busy right now. Retrying shortly." };
    case "subscription_sharing_unsupported_capability":
      return { kind: "permanent", message: `Your ChatGPT plan can't do part of this request${param ? ` (${String(param).slice(0, 60)})` : ""}. Try another AI for it.` };
    case "subscription_sharing_invalid_user":
      return { kind: "auth", message: "ChatGPT didn't accept the sign-in. Try again, or reconnect ChatGPT in AI settings." };
    case "subscription_sharing_route_not_supported":
    case "chatpass_v2_scope_not_authorized":
    case "chatpass_v2_invalid_authorization_context":
      return { kind: "permanent", message: "ChatGPT plan use isn't set up correctly for this app. Pick another AI and tell support." };
    default:
      break;
  }
  if (httpStatus === 401) return { kind: "auth", message: "ChatGPT didn't accept the sign-in. Try again, or reconnect ChatGPT in AI settings." };
  if (httpStatus === 429 || (httpStatus && httpStatus >= 500)) return { kind: "transient", message: "ChatGPT is busy right now. Retrying shortly." };
  if (httpStatus === 403) return { kind: "permanent", message: "ChatGPT refused this request (your account or region may not allow it). Pick another AI." };
  return { kind: "permanent", message: `ChatGPT couldn't do this: ${String(message ?? "unknown error").slice(0, 200)}` };
}

export function createChatgptProvider({
  model,
  baseUrl,
  getToken,
  report = async () => {},
  timeoutMs = 600_000,
  fetchImpl = fetch,
  retries = 2,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const endpoint = `${baseUrl.replace(/\/+$/, "")}/responses`;
  const fail = async (explained) => {
    if (explained.status) await report(explained.status);
    if (explained.kind === "transient") throw transientProviderError(explained.message);
    throw permanentProviderError(explained.message);
  };

  return {
    name: "chatgpt",
    model,
    supportsVision: true,

    async generate({ system, content, onText, signal }) {
      const body = JSON.stringify({
        model,
        instructions: system,
        input: [{ role: "user", content: toInput(content) }],
        store: false,
        stream: true,
      });
      const requestSignal = () => (signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs));

      let token;
      try {
        token = await getToken({});
      } catch (error) {
        if (error?.code === "chatgpt_signin") throw permanentProviderError(error.message);
        throw transientProviderError("Couldn't refresh the ChatGPT sign-in. Retrying shortly.");
      }

      let response;
      let refreshed = false;
      for (let attempt = 0; ; attempt += 1) {
        try {
          response = await fetchImpl(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
            body,
            signal: requestSignal(),
          });
        } catch (error) {
          if (isAbortError(error, signal)) throw new GenerationCancelledError();
          if (attempt < retries && error?.name !== "TimeoutError") {
            await sleep(backoffMs(attempt));
            continue;
          }
          throw transientProviderError(error?.name === "TimeoutError" ? "ChatGPT took too long to answer. Retrying shortly." : "Couldn't reach ChatGPT. Retrying shortly.");
        }
        if (response.ok) break;

        // Before the stream opens the body is { error: { code, message, param } } or { detail }.
        let parsed = {};
        try {
          parsed = await response.json();
        } catch {
          // the status is enough
        }
        const explained = explainChatgptError({
          httpStatus: response.status,
          code: parsed?.error?.code,
          message: parsed?.error?.message ?? parsed?.detail,
          param: parsed?.error?.param,
        });
        // A turned-down token: refresh once and try again.
        if (explained.kind === "auth" && !refreshed) {
          refreshed = true;
          try {
            token = await getToken({ force: true });
          } catch (error) {
            if (error?.code === "chatgpt_signin") throw permanentProviderError(error.message);
            throw transientProviderError("Couldn't refresh the ChatGPT sign-in. Retrying shortly.");
          }
          continue;
        }
        if (explained.kind === "transient" && attempt < retries) {
          await sleep(backoffMs(attempt));
          continue;
        }
        await fail(explained.kind === "auth" ? { ...explained, kind: "permanent" } : explained);
      }

      let result;
      try {
        result = await readResponsesStream(response, { model, onText });
      } catch (error) {
        if (isAbortError(error, signal)) throw new GenerationCancelledError();
        if (error?.chatgpt) await fail(error.chatgpt);
        throw error;
      }
      await report("active");
      return result;
    },
  };
}

/**
 * Reads a Responses API event stream. Text comes in
 * response.output_text.delta; success needs response.completed. A plan
 * limit can still arrive as response.failed after the stream opened.
 */
export async function readResponsesStream(response, { model, onText }) {
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let done = null;
  let data = "";

  const failWith = (explained) => {
    throw Object.assign(new Error(explained.message), { chatgpt: explained });
  };
  const handle = (payload) => {
    if (!payload || payload === "[DONE]") return;
    let event;
    try {
      event = JSON.parse(payload);
    } catch {
      return;
    }
    switch (event.type) {
      case "response.output_text.delta":
        if (typeof event.delta === "string" && event.delta) {
          text += event.delta;
          onText?.(event.delta);
        }
        break;
      case "response.completed":
        done = { response: event.response, truncated: false };
        break;
      case "response.incomplete": {
        const reason = event.response?.incomplete_details?.reason;
        // Cut off by length: the pipeline asks it to continue.
        if (reason === "max_output_tokens" && text) done = { response: event.response, truncated: true };
        else failWith({ kind: "transient", message: "ChatGPT stopped before finishing. Retrying shortly." });
        break;
      }
      case "response.failed": {
        const error = event.response?.error ?? {};
        failWith(explainChatgptError({ code: error.code, message: error.message, param: error.param, httpStatus: error.code ? undefined : 500 }));
        break;
      }
      case "error":
        failWith(explainChatgptError({ code: event.code ?? event.error?.code, message: event.message ?? event.error?.message, param: event.param ?? event.error?.param, httpStatus: 500 }));
        break;
      default:
        break;
    }
  };
  const line = (raw) => {
    const value = raw.replace(/\r$/, "");
    if (value === "") {
      handle(data.trim());
      data = "";
    } else if (value.startsWith("data:")) {
      data += `${value.slice(5).trimStart()}\n`;
    }
  };

  for await (const bytes of response.body) {
    buffer += decoder.decode(bytes, { stream: true });
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      line(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
    }
    if (done) break;
  }
  if (buffer) line(buffer);
  if (data) handle(data.trim());
  if (!done) failWith({ kind: "transient", message: "ChatGPT's answer was cut off. Retrying shortly." });

  const usage = done.response?.usage ?? {};
  return {
    text,
    model: done.response?.model ?? model,
    truncated: done.truncated,
    usage: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens },
  };
}
