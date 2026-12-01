import { env } from "../env.js";
import { referenceProblem } from "../assets/assetStore.js";
import { randomUUID } from "node:crypto";
import { GenerationJobStatus, ProjectVersionSource } from "../generated/prisma/client.ts";
import { prisma } from "../prisma.js";
import { badRequest, conflict, notFound } from "../lib/httpError.js";
import { Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { catalogEntry, catalogModel } from "../ai/catalog.js";
import { resolveAiChoice } from "../ai/resolve.js";
import { workspaceCredentialIds } from "../ai/credentials.js";
import { submitGenerationJob, toPublicJob } from "../jobs/generationService.js";
import { createProjectVersion } from "../projects/versionStore.js";
import { findAccessibleProject, rejectWhileGenerating } from "../projects/projectService.js";
import { validateGenerationRequest } from "../jobs/generationValidation.js";
import { assertWithinBudget } from "../usage/usageService.js";
import { backendPending, baseStackOfProject, stackById, stackPending } from "../stacks/index.js";

/**
 * AI comparisons: the same screenshots and instructions sent to 2-4 AIs at
 * once. Each run is a generation job of type "comparison" that keeps its
 * result on the job (no version). The user compares design match, SEO /
 * accessibility / speed scores, time and cost, then turns one into a
 * version with "Use this one".
 */

const MIN_MODELS = 2;
const MAX_MODELS = 4;
const RECENT_COMPARISONS = 10;

const findProject = (access, projectId, permission) => findAccessibleProject(access, projectId, permission);

function publicRun(job) {
  const result = job.result ?? {};
  const ai = job.input?.ai ?? {};
  return {
    jobId: job.id,
    provider: ai.provider ?? null,
    providerLabel: catalogEntry(ai.provider, { includeMock: true })?.label ?? ai.provider ?? "AI",
    model: result.model ?? ai.model ?? null,
    modelLabel: catalogModel(ai.provider, ai.model, { includeMock: true })?.label ?? ai.model ?? null,
    keySource: ai.keySource ?? null,
    job: toPublicJob(job),
    // Filled in once the run has finished.
    match: result.match?.score ?? null,
    scores: result.scores ?? null,
    costMicros: result.costMicros ?? null,
    durationMs: result.durationMs ?? null,
    repairs: result.pipeline?.repairs ?? null,
    fileCount: result.fileCount ?? null,
    // The run's technology (a beginner's project may differ per run).
    stack: result.stack ?? null,
    backend: result.backend === true,
  };
}

function publicComparison(comparison) {
  return {
    id: comparison.id,
    createdAt: comparison.createdAt,
    prompt: comparison.input?.prompt ?? null,
    imageCount: comparison.input?.assetIds?.length ?? 0,
    chosenJobId: comparison.chosenJobId,
    runs: [...comparison.jobs].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)).map(publicRun),
  };
}

/**
 * Starts a comparison: { assetIds, prompt, models: [{ provider, model }] }.
 * Each AI must be usable by the workspace (its own key or the platform's)
 * and within the monthly limits.
 */
export async function startComparison(access, projectId, body) {
  const project = await findProject(access, projectId, Permission.PROJECT_EDIT);
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw badRequest("Send the comparison as a JSON object");
  const { assetIds, prompt, models } = body;
  if (!Array.isArray(models) || models.length < MIN_MODELS || models.length > MAX_MODELS) {
    throw badRequest(`Pick ${MIN_MODELS} to ${MAX_MODELS} AIs to compare`);
  }
  const hasImages = Array.isArray(assetIds) && assetIds.length > 0;
  const connected = await workspaceCredentialIds(access);
  const choices = models.map((requested) => {
    if (requested === null || typeof requested !== "object") throw badRequest('Each AI looks like { "provider": "anthropic", "model": "claude-opus-5-5" }');
    return resolveAiChoice({ provider: requested.provider, ...(requested.model ? { model: requested.model } : {}) }, { hasImages, connected });
  });
  const keys = new Set(choices.map((choice) => `${choice.provider}/${choice.model}`));
  if (keys.size !== choices.length) throw badRequest("Pick different AIs to compare");
  // Check the request the runs will be sent with before creating anything,
  // so a bad request can't leave an empty comparison behind.
  validateGenerationRequest({ ...(prompt ? { prompt } : {}), ...(hasImages ? { assetIds } : {}) });
  // One comparison at a time per project: each runs up to four AIs at once.
  const running = await prisma.generationJob.count({
    where: { projectId, type: "comparison", status: { in: [GenerationJobStatus.QUEUED, GenerationJobStatus.ACTIVE, GenerationJobStatus.RETRYING] } },
  });
  if (running > 0) throw conflict("A comparison is already running for this project. Wait for it to finish, then try again.");
  for (const choice of choices) await assertWithinBudget(access, choice);
  if (hasImages) {
    const problem = await referenceProblem(projectId, assetIds, env.maxReferenceImages);
    if (problem) throw badRequest(problem);
  }

  const comparison = await prisma.aiComparison.create({
    data: {
      projectId: project.id,
      createdById: access.user.id,
      input: { ...(prompt ? { prompt: String(prompt).slice(0, 8_000) } : {}), ...(hasImages ? { assetIds } : {}) },
    },
  });
  // One job per AI. If queueing one fails, the others still run; the
  // comparison shows that run as failed.
  const request = { ...(prompt ? { prompt } : {}), ...(hasImages ? { assetIds } : {}) };
  for (const ai of choices) {
    try {
      await submitGenerationJob(request, `compare:${comparison.id}:${randomUUID()}`, {
        userId: access.user.id,
        projectId: project.id,
        type: "comparison",
        comparisonId: comparison.id,
        inputOverrides: { ai },
      });
    } catch (error) {
      if (error.status && error.status < 500) throw error;
      await prisma.generationJob.create({
        data: {
          id: randomUUID(), userId: access.user.id, projectId: project.id, type: "comparison", comparisonId: comparison.id,
          input: { ...request, ai }, status: GenerationJobStatus.FAILED, error: "Couldn't start this run. Try again.", completedAt: new Date(),
        },
      });
    }
  }
  await recordAudit(access, AuditAction.COMPARISON_STARTED, {
    projectId,
    targetType: "comparison",
    targetId: comparison.id,
    metadata: { models: choices.map((c) => `${c.provider}/${c.model}`), imageCount: hasImages ? assetIds.length : 0 },
  });
  return getComparison(access, projectId, comparison.id);
}

export async function getComparison(access, projectId, comparisonId) {
  await findProject(access, projectId, Permission.PROJECT_READ);
  if (!/^[0-9a-f-]{36}$/i.test(String(comparisonId))) throw notFound("Comparison not found");
  const comparison = await prisma.aiComparison.findFirst({ where: { id: comparisonId, projectId }, include: { jobs: true } });
  if (!comparison) throw notFound("Comparison not found");
  return publicComparison(comparison);
}

/** The project's latest comparisons, newest first. */
export async function listComparisons(access, projectId) {
  await findProject(access, projectId, Permission.PROJECT_READ);
  const comparisons = await prisma.aiComparison.findMany({
    where: { projectId },
    orderBy: { createdAt: "desc" },
    take: RECENT_COMPARISONS,
    include: { jobs: true },
  });
  return comparisons.map(publicComparison);
}

async function findRun(access, projectId, comparisonId, jobId, permission) {
  await findProject(access, projectId, permission);
  if (![comparisonId, jobId].every((id) => /^[0-9a-f-]{36}$/i.test(String(id)))) throw notFound("Run not found");
  const run = await prisma.generationJob.findFirst({
    where: { id: jobId, comparisonId, projectId, type: "comparison" },
    include: { comparison: true },
  });
  if (!run) throw notFound("Run not found");
  return run;
}

/** A finished run's files, for its live preview. */
export async function getRunFiles(access, projectId, comparisonId, jobId) {
  const run = await findRun(access, projectId, comparisonId, jobId, Permission.PROJECT_READ);
  if (run.status !== GenerationJobStatus.COMPLETED || !run.result?.files) throw conflict("This run hasn't finished");
  return { files: Object.entries(run.result.files).map(([path, content]) => ({ path, content })) };
}

/** Turns a finished run into the project's newest version. */
export async function useRun(access, projectId, comparisonId, jobId) {
  const run = await findRun(access, projectId, comparisonId, jobId, Permission.PROJECT_EDIT);
  if (run.status !== GenerationJobStatus.COMPLETED || !run.result?.files) throw conflict("This run hasn't finished");
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  rejectWhileGenerating(project, "using a comparison result");
  // A beginner's project gets the stack and backend the AI picked for this
  // run; whatever the project already has must match it (it can't change
  // once chosen).
  const base = baseStackOfProject(project);
  const runStack = stackById(run.result.stack) ?? base;
  const runBackend = run.result.backend === true;
  const settings = project.settings ?? {};
  const pendingStack = stackPending(project);
  const pendingBackend = backendPending(project);
  if (!pendingStack && runStack.id !== base.id) {
    throw conflict(`This result is ${runStack.label} code, but the project is ${base.label}.`);
  }
  if (!pendingBackend && runBackend !== (settings.backend?.enabled === true)) {
    throw conflict(runBackend ? "This result has a server and database, but the project doesn't." : "This result has no server, but the project has one.");
  }
  if (pendingStack || pendingBackend) {
    await prisma.project.update({
      where: { id: projectId },
      data: {
        ...(pendingStack ? { framework: runStack.framework } : {}),
        settings: {
          ...settings,
          ...(pendingStack ? { stack: { ...(settings.stack ?? {}), mode: "auto", chosenBy: "ai", reason: "comparison" } } : {}),
          ...(pendingBackend ? { backend: { enabled: runBackend, mode: "auto", chosenBy: "ai", reason: "comparison" } } : {}),
        },
      },
    });
  }
  const { files, match, ...rest } = run.result;
  // Not version meta: the comparison flag and the run's own figures.
  const meta = Object.fromEntries(Object.entries(rest).filter(([key]) => !["comparison", "scores", "durationMs", "fileCount"].includes(key)));
  const version = await createProjectVersion({
    projectId,
    source: ProjectVersionSource.GENERATION,
    prompt: run.comparison.input?.prompt ?? null,
    // Links the version to the run; using the same run twice returns that version.
    generationJobId: run.id,
    endsGeneration: false,
    createdById: access.user.id,
    meta: { ...meta, comparisonId, designMatch: match?.score ?? null },
    files,
  });
  await prisma.aiComparison.update({ where: { id: comparisonId }, data: { chosenJobId: run.id } });
  await recordAudit(access, AuditAction.VERSION_SAVED, {
    projectId, targetType: "version", targetId: version.id, metadata: { number: version.number, fromComparison: true, model: meta.model },
  });
  return { versionId: version.id, versionNumber: version.number };
}
