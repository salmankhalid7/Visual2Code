import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { badRequest } from "../lib/httpError.js";
import { getRedisClient } from "../redis/connection.js";
import { findAccessibleProject } from "../projects/projectService.js";

/**
 * Live collaboration: who has a project open right now, what each person is
 * doing (looking, editing code in a file, asking the AI), and the newest
 * version and running AI change, so everyone sees others' work as it lands.
 *
 * Each open workspace sends a heartbeat every few seconds; presence lives in
 * Redis (one hash per project) and fades out when the heartbeats stop.
 */

export const STALE_MS = 25_000;
const KEY_TTL_MS = 60_000;
export const ACTIVITIES = ["viewing", "editing", "asking"];
const COLORS = ["#2563eb", "#db2777", "#16a34a", "#ea580c", "#7c3aed", "#0891b2", "#ca8a04", "#dc2626"];

/** A steady colour per person, so the same teammate always has the same dot. */
export function colorFor(userId) {
  return COLORS[Math.abs(Number(userId) || 0) % COLORS.length];
}

export function initialsOf(name, email) {
  const words = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return String(email ?? "?").slice(0, 1).toUpperCase();
}

/** Checks a heartbeat: { sessionId, activity, file?, dirty? }. */
export function readHeartbeat(body) {
  const sessionId = String(body?.sessionId ?? "");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(sessionId)) throw badRequest("A session id is needed");
  const activity = ACTIVITIES.includes(body?.activity) ? body.activity : "viewing";
  const file = typeof body?.file === "string" && body.file.length <= 300 ? body.file : null;
  return { sessionId, activity, file: activity === "editing" ? file : null, dirty: body?.dirty === true };
}

/** The people in a presence hash still sending heartbeats (one entry per person, most active tab). */
export function livePeople(entries, { now = Date.now(), you } = {}) {
  const rank = { editing: 3, asking: 2, viewing: 1 };
  const byUser = new Map();
  for (const raw of Object.values(entries ?? {})) {
    let entry;
    try {
      entry = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!entry || now - entry.at > STALE_MS) continue;
    const seen = byUser.get(entry.userId);
    if (!seen || rank[entry.activity] > rank[seen.activity] || (rank[entry.activity] === rank[seen.activity] && entry.at > seen.at)) {
      byUser.set(entry.userId, entry);
    }
  }
  return [...byUser.values()]
    .map((entry) => ({ ...entry, you: entry.userId === you }))
    .sort((a, b) => Number(b.you) - Number(a.you) || a.since - b.since);
}

const presenceKey = (projectId) => `${env.redisKeyPrefix}:presence:${projectId}`;

/** A heartbeat from an open workspace; answers with everything live about the project. */
export async function heartbeat(access, projectId, body, { redis = getRedisClient(), now = Date.now() } = {}) {
  await findAccessibleProject(access, projectId);
  const beat = readHeartbeat(body);
  const key = presenceKey(projectId);
  const field = `${access.user.id}:${beat.sessionId}`;
  const previous = await redis.hget(key, field);
  let since = now;
  try {
    since = previous ? JSON.parse(previous).since ?? now : now;
  } catch {
    // a broken entry is replaced below
  }
  const user = access.user;
  const entry = {
    userId: user.id,
    name: user.name || String(user.email ?? "").split("@")[0] || "Someone",
    initials: initialsOf(user.name, user.email),
    imageUrl: user.imageUrl ?? null,
    color: colorFor(user.id),
    activity: beat.activity,
    file: beat.file,
    dirty: beat.dirty,
    at: now,
    since,
  };
  const [, , [, entries]] = await redis.multi()
    .hset(key, field, JSON.stringify(entry))
    .pexpire(key, KEY_TTL_MS)
    .hgetall(key)
    .exec();
  // Tidy away tabs that closed.
  const stale = Object.entries(entries ?? {}).filter(([, raw]) => {
    try {
      return now - JSON.parse(raw).at > STALE_MS;
    } catch {
      return true;
    }
  }).map(([name]) => name);
  if (stale.length) await redis.hdel(key, ...stale).catch(() => {});

  const [latest, job] = await Promise.all([
    prisma.projectVersion.findFirst({
      where: { projectId },
      orderBy: { number: "desc" },
      select: { id: true, number: true, createdAt: true, source: true, createdBy: { select: { id: true, name: true, email: true } } },
    }),
    prisma.generationJob.findFirst({
      where: { projectId, status: { in: ["QUEUED", "ACTIVE", "RETRYING"] } },
      orderBy: { createdAt: "desc" },
      select: { id: true, status: true, createdAt: true, user: { select: { id: true, name: true, email: true } } },
    }),
  ]);
  const who = (person) => (person ? { userId: person.id, name: person.name || person.email.split("@")[0], you: person.id === user.id } : null);
  return {
    people: livePeople(entries, { now, you: user.id }).map(({ at: _at, ...person }) => person),
    latestVersion: latest ? { id: latest.id, number: latest.number, createdAt: latest.createdAt, source: latest.source, by: who(latest.createdBy) } : null,
    job: job ? { id: job.id, status: job.status, startedAt: job.createdAt, by: who(job.user) } : null,
    heartbeatMs: 5_000,
  };
}

/** A closed tab says goodbye, so it disappears at once. */
export async function leave(access, projectId, body, { redis = getRedisClient() } = {}) {
  const sessionId = String(body?.sessionId ?? "");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(sessionId)) return;
  await redis.hdel(presenceKey(projectId), `${access.user.id}:${sessionId}`);
}
