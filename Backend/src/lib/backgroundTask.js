import { randomUUID } from "node:crypto";
import { env } from "../env.js";
import { getRedisClient } from "../redis/connection.js";
import { httpError, notFound } from "./httpError.js";
import { logger } from "./logger.js";

/**
 * Short AI tasks that can take longer than a host lets one request run (many
 * cut requests at 60 seconds): the request starts the work and answers at
 * once with a task id; the page asks for the result every few seconds.
 *
 * State lives in Redis for 15 minutes, so any API instance can answer.
 * The work itself runs in the process that started it: if that process
 * stops, the task stays "running" until it expires and the page gives up.
 */

const log = logger.child({ component: "background-task" });
const TTL_SECONDS = 15 * 60;
/** Tasks one person may have running at once (per API process). */
export const MAX_RUNNING_PER_OWNER = 3;
const running = new Map();

const keyOf = (owner, id) => `${env.redisKeyPrefix}:task:${owner}:${id}`;

/** What the page sees of a failure: the app's own message, never internals. */
export function publicFailure(error) {
  // Errors made with httpError() carry a status and a message for people; anything else is internal.
  const known = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600;
  return {
    status: known ? error.status : 500,
    message: known ? String(error.message ?? "").slice(0, 500) : "Something went wrong. Try again.",
    ...(error?.details && typeof error.details === "object" ? { details: error.details } : {}),
  };
}

/**
 * Starts `work()` for `owner` ("u:<userId>"). Returns { taskId, status }
 * right away; the result is read with getTask.
 */
export async function startTask(owner, kind, work, { redis = getRedisClient() } = {}) {
  const count = running.get(owner) ?? 0;
  if (count >= MAX_RUNNING_PER_OWNER) throw httpError(429, "A few AI tasks are already running for you. Wait for them to finish.");
  const taskId = randomUUID();
  const key = keyOf(owner, taskId);
  try {
    await redis.set(key, JSON.stringify({ kind, status: "running", startedAt: new Date().toISOString() }), "EX", TTL_SECONDS);
  } catch (error) {
    log.error("Couldn't save a task", { kind, error: error?.message });
    throw httpError(503, "The server is busy. Try again in a moment.");
  }
  running.set(owner, count + 1);
  const save = (state) => redis.set(key, JSON.stringify({ kind, ...state, finishedAt: new Date().toISOString() }), "EX", TTL_SECONDS)
    .catch((error) => log.error("Couldn't save a task's result", { kind, error: error?.message }));
  // Not awaited: the request answers now.
  Promise.resolve()
    .then(work)
    .then(
      (data) => save({ status: "done", data }),
      (error) => {
        const failure = publicFailure(error);
        if (failure.status >= 500) log.warn("A task failed", { kind, status: failure.status, error: error?.message });
        return save({ status: "failed", error: failure });
      },
    )
    .finally(() => {
      const left = (running.get(owner) ?? 1) - 1;
      if (left > 0) running.set(owner, left);
      else running.delete(owner);
    });
  return { taskId, status: "running" };
}

/** A task's state: { status: "running" | "done" | "failed", data?, error? }. Only its owner can read it. */
export async function getTask(owner, taskId, { redis = getRedisClient() } = {}) {
  if (typeof taskId !== "string" || !/^[0-9a-f-]{36}$/i.test(taskId)) throw notFound("Task not found");
  const raw = await redis.get(keyOf(owner, taskId.toLowerCase()));
  if (!raw) throw notFound("That task has expired. Start it again.");
  const { kind, status, data, error } = JSON.parse(raw);
  return { taskId, kind, status, ...(status === "done" ? { data } : {}), ...(status === "failed" ? { error } : {}) };
}
