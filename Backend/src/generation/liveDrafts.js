import { env } from "../env.js";
import { getRedisClient } from "../redis/connection.js";

/**
 * The code of the files the AI has finished so far in a running build, for
 * the workspace's live preview. Kept in Redis (fast, and gone after an
 * hour), not the database: it changes every few seconds while a build runs.
 */

const TTL_SECONDS = 60 * 60;
const keyOf = (jobId) => `${env.redisKeyPrefix}:live-drafts:${jobId}`;

/** Saves { rev, files } for a job. */
export async function saveLiveDrafts(jobId, drafts, client = getRedisClient()) {
  await client.set(keyOf(jobId), JSON.stringify(drafts), "EX", TTL_SECONDS);
}

/** { rev, files } for a job; { rev: 0, files: {} } when there's nothing yet. */
export async function readLiveDrafts(jobId, client = getRedisClient()) {
  const raw = await client.get(keyOf(jobId));
  if (!raw) return { rev: 0, files: {} };
  try {
    const parsed = JSON.parse(raw);
    return { rev: Number(parsed.rev) || 0, files: parsed.files && typeof parsed.files === "object" ? parsed.files : {} };
  } catch {
    return { rev: 0, files: {} };
  }
}
