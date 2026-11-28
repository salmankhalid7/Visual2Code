import { GenerationJobStatus, ProjectStatus, ProjectVersionSource } from "../generated/prisma/client.ts";
import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { sleep } from "../lib/async.js";
import { logger } from "../lib/logger.js";
import { redactSecrets } from "../lib/redact.js";
import { getProvider } from "../ai/index.js";
import { permanentProviderError } from "../ai/errors.js";
import { REACT_SYSTEM_PROMPT, buildGenerationContent } from "../generation/prompt.js";
import { parseGeneratedFiles } from "../generation/parseFiles.js";
import { REACT_SCAFFOLD } from "../generation/scaffold.js";
import { readStoredFile } from "../storage/assetStorage.js";

const log = logger.child({ component: "generation-processor" });
const LEGACY_PROGRESS_STEPS = [10, 35, 65, 90];

async function setProgress(job, recordId, progress) {
  await prisma.generationJob.update({ where: { id: recordId }, data: { progress } });
  await job.updateProgress(progress);
}

async function completeJob(job, recordId, result) {
  await prisma.generationJob.update({
    where: { id: recordId },
    data: {
      status: GenerationJobStatus.COMPLETED,
      progress: 100,
      result,
      error: null,
      completedAt: new Date(),
    },
  });
  await job.updateProgress(100);
  return result;
}

/**
 * Jobs created through POST /jobs/generation have no project. They keep the
 * original mock behaviour so that endpoint and its tests still work.
 */
async function processLegacyJob(job, record) {
  for (const progress of LEGACY_PROGRESS_STEPS) {
    if (env.mockGenerationDelayMs > 0) await sleep(env.mockGenerationDelayMs);
    await setProgress(job, record.id, progress);
  }
  return completeJob(job, record.id, {
    message: "Mock generation completed",
    promptLength: record.input.prompt?.length ?? 0,
    generatedAt: new Date().toISOString(),
  });
}

/** Loads reference images in the order the request listed them. */
async function loadImages(record) {
  const assetIds = record.input.assetIds ?? [];
  if (assetIds.length === 0) return [];

  const assets = await prisma.asset.findMany({
    where: { id: { in: assetIds }, projectId: record.projectId },
  });
  const byId = new Map(assets.map((asset) => [asset.id, asset]));

  return Promise.all(assetIds.map(async (id) => {
    const asset = byId.get(id);
    if (!asset) throw permanentProviderError(`Reference image ${id} no longer exists`);
    const buffer = await readStoredFile(asset.storageKey);
    return { mimeType: asset.mimeType, label: asset.label, base64: buffer.toString("base64") };
  }));
}

/**
 * Saves the files as the project's next version. Safe to repeat: a job that
 * already produced a version (e.g. it crashed after saving) reuses it.
 */
async function saveVersion(record, files, meta) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.projectVersion.findUnique({ where: { generationJobId: record.id } });
        if (existing) return existing;

        const latest = await tx.projectVersion.findFirst({
          where: { projectId: record.projectId },
          orderBy: { number: "desc" },
          select: { id: true, number: true },
        });

        const version = await tx.projectVersion.create({
          data: {
            projectId: record.projectId,
            number: (latest?.number ?? 0) + 1,
            parentId: latest?.id,
            source: ProjectVersionSource.GENERATION,
            prompt: record.input.prompt ?? null,
            generationJobId: record.id,
            createdById: record.userId,
            meta,
            files: {
              create: Object.entries(files).map(([path, content]) => ({ path, content })),
            },
          },
        });

        await tx.project.update({
          where: { id: record.projectId },
          data: { status: ProjectStatus.READY },
        });
        return version;
      });
    } catch (error) {
      // Two jobs for the same project raced for the same version number.
      if (error?.code === "P2002" && attempt < 3) continue;
      throw error;
    }
  }
}

async function processProjectJob(job, record, provider) {
  await setProgress(job, record.id, 10);
  const images = await loadImages(record);

  await setProgress(job, record.id, 25);
  const startedAt = Date.now();
  const output = await provider.generate({
    system: REACT_SYSTEM_PROMPT,
    content: buildGenerationContent({ images, instructions: record.input.prompt }),
  });
  log.info("Model call finished", {
    jobId: record.id,
    provider: provider.name,
    model: output.model,
    durationMs: Date.now() - startedAt,
    usage: output.usage,
  });

  if (output.truncated) {
    throw permanentProviderError(
      "The model hit its output limit before finishing. Increase AI_MAX_OUTPUT_TOKENS or simplify the request.",
    );
  }

  await setProgress(job, record.id, 80);
  // A malformed answer is thrown as a normal error, so BullMQ retries it.
  const generated = parseGeneratedFiles(output.text);
  const files = { ...REACT_SCAFFOLD, ...generated };

  await setProgress(job, record.id, 90);
  const meta = {
    provider: provider.name,
    model: output.model,
    usage: output.usage,
    imageCount: images.length,
  };
  const version = await saveVersion(record, files, meta);

  return completeJob(job, record.id, {
    projectId: record.projectId,
    versionId: version.id,
    versionNumber: version.number,
    fileCount: Object.keys(files).length,
    generatedFiles: Object.keys(generated).sort(),
    ...meta,
  });
}

/**
 * Builds the BullMQ processor. Tests pass a fake `provider`; the worker uses
 * the one configured by AI_PROVIDER.
 */
export function createGenerationProcessor({ provider } = {}) {
  return (job) => runGenerationJob(job, provider);
}

export const processGenerationJob = createGenerationProcessor();

async function runGenerationJob(job, provider) {
  const record = await prisma.generationJob.findUnique({ where: { id: job.data.jobId } });
  if (!record) throw new Error("Persisted generation job record is missing");
  if (record.status === GenerationJobStatus.CANCELLED) return { cancelled: true };

  await prisma.generationJob.update({
    where: { id: record.id },
    data: {
      status: GenerationJobStatus.ACTIVE,
      progress: 0,
      error: null,
      startedAt: record.startedAt ?? new Date(),
    },
  });
  await job.updateProgress(0);

  if (!record.projectId) return processLegacyJob(job, record);
  return processProjectJob(job, record, provider ?? getProvider());
}

export function safeJobFailureMessage(error) {
  return redactSecrets(error?.message || "Generation job failed").slice(0, 1_000);
}
