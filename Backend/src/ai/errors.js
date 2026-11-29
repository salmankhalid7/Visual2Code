import { UnrecoverableError } from "bullmq";

/**
 * A provider failure that retrying will not fix (bad key, unknown model,
 * request rejected, output refused). BullMQ fails these jobs immediately
 * instead of spending the remaining attempts.
 */
export function permanentProviderError(message) {
  return new UnrecoverableError(message);
}

/** A transient failure (rate limit, timeout, 5xx). BullMQ retries with backoff. */
export function transientProviderError(message) {
  const error = new Error(message);
  error.code = "PROVIDER_TRANSIENT";
  return error;
}

export function isPermanentStatus(status) {
  return status === 400 || status === 401 || status === 403 || status === 404 || status === 422;
}

/** The user cancelled the generation; the worker stops quietly. */
export class GenerationCancelledError extends Error {
  constructor() {
    super("The generation was cancelled");
    this.name = "GenerationCancelledError";
  }
}

/** True for an abort caused by our own AbortSignal (fetch or the Anthropic SDK). */
export function isAbortError(error, signal) {
  return Boolean(signal?.aborted) && (error?.name === "AbortError" || error?.name === "APIUserAbortError" || error instanceof GenerationCancelledError);
}
