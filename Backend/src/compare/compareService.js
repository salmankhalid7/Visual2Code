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
import { findAccessibleProject, rejectWhileGenerating, startGeneration } from "../projects/projectService.js";
import { loadVersionFiles } from "../projects/versionStore.js";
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
    // "3 options": which design direction this run took.
    option: job.input?.option ?? null,
    optionLabel: OPTION_DIRECTIONS.find((d) => d.id === job.input?.option)?.label ?? null,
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
    // "models": several AIs; "options": one AI, three design directions.
    kind: comparison.input?.kind === "options" ? "options" : "models",
    baseVersionId: comparison.input?.baseVersionId ?? null,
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
  // An option made from the current site is an AI change on top of it.
  const baseVersionId = typeof run.input?.baseVersionId === "string" ? run.input.baseVersionId : null;
  const version = await createProjectVersion({
    projectId,
    parentId: baseVersionId,
    source: baseVersionId ? ProjectVersionSource.CHAT_EDIT : ProjectVersionSource.GENERATION,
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

// ---------------------------------------------------------------------------
// "3 options": one AI, the same request, three design directions side by side.

export const OPTION_DIRECTIONS = [
  { id: "refined", label: "Refined", text: "Design direction for this option: clean and refined. Polish spacing, alignment and hierarchy; calm, classic and easy to read." },
  { id: "bold", label: "Bold", text: "Design direction for this option: bold and striking. Stronger contrast, bigger type, more personality, while staying easy to read." },
  { id: "fresh", label: "Fresh layout", text: "Design direction for this option: a clearly different layout and composition (arrangement, image placement, section structure), with the same content and purpose." },
];
const MAX_OPTION_PROMPT = 9_500;
const MAX_MIX_CHARS = 40_000;

/**
 * Starts three options: { prompt, baseVersionId?, assetIds?, ai? }. With a
 * base version they're edits of it (a section, or the whole site); without,
 * new sites. Nothing is saved until one is picked (useRun) or two are mixed.
 */
export async function startOptions(access, projectId, body) {
  const project = await findProject(access, projectId, Permission.PROJECT_EDIT);
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw badRequest("Send the request as a JSON object");
  const { prompt, baseVersionId, assetIds } = body;
  if (typeof prompt !== "string" || !prompt.trim()) throw badRequest("Say what the options should be, e.g. \"a new hero section\".");
  if (prompt.length > MAX_OPTION_PROMPT) throw badRequest(`Keep the request under ${MAX_OPTION_PROMPT} characters.`);
  const hasImages = Array.isArray(assetIds) && assetIds.length > 0;
  const request = { prompt: prompt.trim(), ...(baseVersionId ? { baseVersionId } : {}), ...(hasImages ? { assetIds } : {}) };
  validateGenerationRequest(request);
  if (baseVersionId && await prisma.projectVersion.count({ where: { projectId, id: baseVersionId } }) !== 1) {
    throw badRequest("That version isn't part of this project.");
  }
  const requested = body.ai !== null && typeof body.ai === "object" ? body.ai : undefined;
  const ai = resolveAiChoice(requested, { hasImages, connected: await workspaceCredentialIds(access) });
  const running = await prisma.generationJob.count({
    where: { projectId, type: "comparison", status: { in: [GenerationJobStatus.QUEUED, GenerationJobStatus.ACTIVE, GenerationJobStatus.RETRYING] } },
  });
  if (running > 0) throw conflict("Options or a comparison are already being made for this project. Wait for them to finish.");
  await assertWithinBudget(access, ai);
  if (hasImages) {
    const problem = await referenceProblem(projectId, assetIds, env.maxReferenceImages);
    if (problem) throw badRequest(problem);
  }

  const comparison = await prisma.aiComparison.create({
    data: { projectId: project.id, createdById: access.user.id, input: { ...request, kind: "options" } },
  });
  for (const direction of OPTION_DIRECTIONS) {
    const run = { ...request, prompt: `${request.prompt}\n\n${direction.text}` };
    try {
      await submitGenerationJob(run, `options:${comparison.id}:${direction.id}`, {
        userId: access.user.id,
        projectId: project.id,
        type: "comparison",
        comparisonId: comparison.id,
        inputOverrides: { ai, option: direction.id },
      });
    } catch (error) {
      if (error.status && error.status < 500) throw error;
      await prisma.generationJob.create({
        data: {
          id: randomUUID(), userId: access.user.id, projectId: project.id, type: "comparison", comparisonId: comparison.id,
          input: { ...run, ai, option: direction.id }, status: GenerationJobStatus.FAILED, error: "Couldn't start this option. Try again.", completedAt: new Date(),
        },
      });
    }
  }
  await recordAudit(access, AuditAction.COMPARISON_STARTED, {
    projectId, targetType: "comparison", targetId: comparison.id,
    metadata: { kind: "options", models: [`${ai.provider}/${ai.model}`], edit: Boolean(baseVersionId) },
  });
  return getComparison(access, projectId, comparison.id);
}

/** The files a run changed or added compared with `base` (all of them without one). */
export function changedFiles(files, base) {
  return Object.fromEntries(Object.entries(files).filter(([path, content]) => !base || base[path] !== content));
}

/**
 * Mixes two options: { keepJobId, fromJobId, prompt? }. The kept one becomes
 * the newest version, then the AI brings in what the person asks for from
 * the other (as a normal AI change, followed like any build).
 */
export async function mixRuns(access, projectId, comparisonId, body = {}) {
  const keep = await findRun(access, projectId, comparisonId, body?.keepJobId, Permission.PROJECT_EDIT);
  const from = await findRun(access, projectId, comparisonId, body?.fromJobId, Permission.PROJECT_EDIT);
  if (keep.id === from.id) throw badRequest("Pick two different options to mix.");
  if (from.status !== GenerationJobStatus.COMPLETED || !from.result?.files) throw conflict("That option hasn't finished");
  const words = typeof body?.prompt === "string" && body.prompt.trim()
    ? body.prompt.trim().slice(0, 2000)
    : "Combine the two designs: keep this one, and bring in the best parts of the other design.";
  const { versionId } = await useRun(access, projectId, comparisonId, keep.id);
  const baseId = typeof keep.input?.baseVersionId === "string" ? keep.input.baseVersionId : null;
  const base = baseId ? await loadVersionFiles(projectId, baseId) : null;
  // The other option's own changes, small files first, within the AI's reading budget.
  const files = {};
  let total = 0;
  for (const [path, content] of Object.entries(changedFiles(from.result.files, base)).sort((a, b) => a[1].length - b[1].length)) {
    if (!/\.(html?|css|jsx?|tsx?|vue)$/i.test(path) || total + content.length > MAX_MIX_CHARS) continue;
    files[path] = content;
    total += content.length;
  }
  const label = OPTION_DIRECTIONS.find((d) => d.id === from.input?.option)?.label ?? "the other option";
  const ai = from.input?.ai ? { provider: from.input.ai.provider, ...(from.input.ai.model ? { model: from.input.ai.model } : {}) } : undefined;
  const { job } = await startGeneration(access, projectId, {
    prompt: words,
    baseVersionId: versionId,
    ...(ai ? { ai } : {}),
    metadata: { label: `Mixed in: ${label}` },
  }, `mix:${randomUUID()}`, { extraInput: { mixFrom: { label, files } } });
  return { versionId, job };
}
