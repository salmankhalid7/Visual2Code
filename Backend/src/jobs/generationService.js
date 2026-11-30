import { randomUUID } from "node:crypto";
import { GenerationJobStatus } from "../generated/prisma/client.ts";
import { env } from "../env.js";
import { prisma } from "../prisma.js";
import { enqueueGenerationRecord, getGenerationQueue } from "../queues/generationQueue.js";
import { badRequest, conflict, notFound, serviceUnavailable } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { redactSecrets, truncate } from "../lib/redact.js";
import { withTimeout } from "../lib/async.js";
import { validateGenerationRequest } from "./generationValidation.js";

const log = logger.child({ component: "generation-service" });

export function toPublicJob(job) {
  return {
    id: job.id,
    projectId: job.projectId,
    type: job.type,
    status: job.status.toLowerCase(),
    progress: job.progress,
    error: job.error,
    // What the AI is doing right now (stage, files being written).
    live: job.live ?? null,
    cancelRequested: Boolean(job.cancelRequestedAt),
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
  };
}

/**
 * Persists a generation job, then queues it. `context` ties the job to a
 * user and project; reference images (assetIds) are only accepted with a
 * project, and `beforeCreate` lets the caller check them first.
 */
export async function submitGenerationJob(body, idempotencyKey, context = {}) {
  const { input, priority, delayMs, idempotencyKey: key } =
    validateGenerationRequest(body, idempotencyKey);
  if ((input.assetIds || input.baseVersionId) && !context.projectId) {
    throw badRequest("assetIds and baseVersionId can only be used when generating for a project");
  }
  // Fields the server decides (e.g. which AI key a job uses) are added after
  // validation, so a request body can never set them itself.
  if (context.inputOverrides) Object.assign(input, context.inputOverrides);
  await context.beforeCreate?.(input);
  const id = randomUUID();

  let record;
  try {
    record = await prisma.generationJob.create({
      data: {
        id,
        idempotencyKey: key,
        priority,
        delayMs,
        input,
        userId: context.userId,
        projectId: context.projectId,
        // "comparison" runs belong to an AI comparison (src/compare/).
        ...(context.type ? { type: context.type } : {}),
        ...(context.comparisonId ? { comparisonId: context.comparisonId } : {}),
      },
    });
  } catch (error) {
    if (error?.code === "P2002" && key) {
      const existing = await prisma.generationJob.findUnique({ where: { idempotencyKey: key } });
      if (existing && (
        existing.userId !== (context.userId ?? null) ||
        existing.projectId !== (context.projectId ?? null)
      )) {
        throw conflict("Idempotency-Key was already used for a different request");
      }
      if (existing) {
        if ([GenerationJobStatus.QUEUED, GenerationJobStatus.RETRYING].includes(existing.status)) {
          try {
            await enqueueGenerationRecord(existing);
          } catch (queueError) {
            log.error("Failed to ensure idempotent generation job is queued", {
              jobId: existing.id,
              error: queueError,
            });
            throw serviceUnavailable("Job queue is temporarily unavailable");
          }
        }
        return { job: toPublicJob(existing), created: false };
      }
    }
    throw error;
  }

  try {
    await enqueueGenerationRecord(record);
  } catch (error) {
    log.error("Failed to submit generation job to queue; it remains recoverable in PostgreSQL", {
      jobId: id,
      error: truncate(redactSecrets(error?.message || "Queue submission failed"), 1_000),
    });
    throw serviceUnavailable("Job queue is temporarily unavailable");
  }

  return { job: toPublicJob(record), created: true };
}

/**
 * Job reads and cancellation are scoped to the signed-in user: another
 * user's job ID answers 404, the same as an ID that doesn't exist.
 */
function findOwnedJob(id, userId) {
  // Prisma ignores `undefined` filters, which would match any user's job.
  if (!Number.isInteger(userId)) throw new Error("findOwnedJob requires a user ID");
  return prisma.generationJob.findFirst({ where: { id, userId } });
}

export async function getGenerationJob(id, userId) {
  const job = await findOwnedJob(id, userId);
  if (!job) throw notFound("Generation job not found");
  return toPublicJob(job);
}

export async function getGenerationResult(id, userId) {
  const job = await findOwnedJob(id, userId);
  if (!job) throw notFound("Generation job not found");
  if (job.status !== GenerationJobStatus.COMPLETED) {
    throw conflict("Generation job has not completed");
  }
  return { jobId: job.id, result: job.result };
}

export async function cancelGenerationJob(id, userId) {
  const record = await findOwnedJob(id, userId);
  if (!record) throw notFound("Generation job not found");
  if ([GenerationJobStatus.COMPLETED, GenerationJobStatus.FAILED, GenerationJobStatus.CANCELLED]
    .includes(record.status)) {
    throw conflict(`Generation job cannot be cancelled in ${record.status.toLowerCase()} state`);
  }

  let queuedJob;
  try {
    queuedJob = await withTimeout(
      getGenerationQueue().getJob(id),
      env.queueOperationTimeoutMs,
      "Generation queue lookup timed out",
    );
    if (queuedJob) {
      const state = await withTimeout(
        queuedJob.getState(),
        env.queueOperationTimeoutMs,
        "Generation queue state lookup timed out",
      );
      if (!["waiting", "delayed", "prioritized", "paused"].includes(state)) {
        throw conflict("Generation job can only be cancelled before processing starts");
      }
    }
  } catch (error) {
    if (error.status === 409) throw error;
    log.warn("Could not confirm queued job state; cancellation will be persisted in PostgreSQL", {
      jobId: id,
      error,
    });
  }

  const cancelled = await prisma.generationJob.updateMany({
    where: {
      id,
      status: { in: [GenerationJobStatus.QUEUED, GenerationJobStatus.RETRYING] },
    },
    data: {
      status: GenerationJobStatus.CANCELLED,
      completedAt: new Date(),
    },
  });
  if (cancelled.count !== 1) {
    throw conflict("Generation job changed state before it could be cancelled");
  }

  if (queuedJob) {
    try {
      await withTimeout(
        queuedJob.remove(),
        env.queueOperationTimeoutMs,
        "Generation job removal timed out",
      );
    } catch (error) {
      log.warn("Cancelled job could not be removed from Redis; the worker will skip it", {
        jobId: id,
        error,
      });
    }
  }

  return toPublicJob(await prisma.generationJob.findUniqueOrThrow({ where: { id } }));
}
