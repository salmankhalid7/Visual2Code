import { GenerationJobStatus, ProjectStatus, ProjectVersionSource } from "../generated/prisma/client.ts";
import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { sleep } from "../lib/async.js";
import { logger } from "../lib/logger.js";
import { redactSecrets } from "../lib/redact.js";
import { providerForJob } from "../ai/resolve.js";
import { loadCredentialKey } from "../ai/credentials.js";
import { GenerationCancelledError, permanentProviderError } from "../ai/errors.js";
import { createLiveTracker } from "../generation/liveTracker.js";
import { saveLiveDrafts } from "../generation/liveDrafts.js";
import { fillPlaceholderFiles, projectPhotoCopier, savePhotoCredits } from "../photos/photoService.js";
import { findBrowser, renderProject } from "../generation/renderPreview.js";
import { cleanAiSuggestion, seoSettingsOf } from "../seo/seoSettings.js";
import { collectPageFacts, scoreAudit } from "../seo/audit.js";
import { designMatch } from "../compare/designMatch.js";
import { backendPending, baseStackOfProject, stackOfProject, stackPending } from "../stacks/index.js";
import { withBackend } from "../stacks/backend.js";
import { chooseStack } from "../stacks/choose.js";
import { DESIGN_SOURCES } from "../dribbble/designSearch.js";
import { designSummary, findDesignsForProject } from "../dribbble/autoDesign.js";
import { readDesignTopic } from "../dribbble/designTopic.js";
import { judgeDesigns } from "../dribbble/designJudge.js";
import { recordAiCall, workspaceOfProject } from "../usage/usageService.js";
import { activeSkillsFor, loadPickedSkills, pickableSkills } from "../skills/skillService.js";
import { planBuild } from "../library/buildPlanner.js";
import { componentMenu, installComponents } from "../library/componentLibrary.js";
import { runGeneration } from "../generation/pipeline.js";
import { splitSourceFiles } from "../generation/parseFiles.js";
import { createProjectVersion, loadVersionFiles } from "../projects/versionStore.js";
import { readStoredFile } from "../storage/assetStorage.js";
import { loadSiteAssets, REFERENCE_KINDS } from "../assets/assetStore.js";
// Loaded so this process backs up the versions it makes (see versionHooks.js).
import "../github/githubService.js";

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

/**
 * Loads the reference pictures in the order the request listed them: an
 * image is one picture, a PDF its rendered pages. A PDF's text comes back
 * in `documents` for the AI to use word for word.
 */
async function loadReferences(record) {
  const assetIds = record.input.assetIds ?? [];
  if (assetIds.length === 0) return { images: [], documents: [], dribbble: null };

  const assets = await prisma.asset.findMany({
    where: { id: { in: assetIds }, projectId: record.projectId, kind: { in: REFERENCE_KINDS } },
  });
  const byId = new Map(assets.map((asset) => [asset.id, asset]));
  const images = [];
  const documents = [];
  // Dribbble designs are someone else's work: always only their feel.
  let dribbble = null;
  for (const id of assetIds) {
    const asset = byId.get(id);
    if (!asset) throw permanentProviderError(`Reference ${id} no longer exists`);
    if (asset.kind === "REFERENCE_PDF") {
      const name = asset.originalName ?? asset.label ?? "document.pdf";
      const pages = asset.details?.pages ?? [];
      for (const page of pages) {
        const buffer = await readStoredFile(page.storageKey);
        images.push({ mimeType: "image/jpeg", label: `${asset.label ? `${asset.label}, ` : ""}PDF page ${page.number}`, base64: buffer.toString("base64") });
      }
      documents.push({ name, pageCount: asset.details?.pageCount ?? pages.length, shownPages: pages.length, text: asset.details?.text ?? "" });
    } else {
      const buffer = await readStoredFile(asset.storageKey);
      images.push({ mimeType: asset.mimeType, label: asset.label, base64: buffer.toString("base64") });
      // A captured website: its words come along once (with the desktop picture).
      if (asset.details?.source === "website" && asset.details.text) {
        documents.push({ kind: "website", url: asset.details.url, title: asset.details.title ?? "", text: asset.details.text, textTruncated: Boolean(asset.details.textTruncated) });
      }
      if (DESIGN_SOURCES.includes(asset.details?.source)) dribbble = { query: asset.details.query ?? "" };
      // How the site moves (read while it was captured, src/assets/motionReader.js).
      if (asset.details?.motion) documents.push({ kind: "motion", url: asset.details.url, motion: asset.details.motion });
      // A Figma frame: its exact words, colours and fonts (src/figma/).
      if (asset.details?.source === "figma" && asset.details.text) {
        documents.push({ kind: "figma", text: asset.details.text });
      }
    }
  }
  return { images, documents, dribbble };
}

/**
 * Fills the project's SEO settings with the AI's suggestions, unless the
 * user has saved the SEO form (then theirs win). Never fails the job.
 */
async function applySeoSuggestion(projectId, suggestion) {
  if (!suggestion) return;
  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    const current = seoSettingsOf(project);
    if (current.source === "user") return;
    const cleaned = cleanAiSuggestion(suggestion, current);
    if (!cleaned) return;
    await prisma.project.update({
      where: { id: projectId },
      data: { settings: { ...(project.settings ?? {}), seo: { ...cleaned, source: "ai", updatedAt: new Date().toISOString() } } },
    });
  } catch (error) {
    log.warn("Could not save the AI's SEO suggestions", { projectId, error: error?.message });
  }
}

const MONITOR_INTERVAL_MS = 750;

/**
 * While a job runs: saves the live view (stage, files being written) for
 * the workspace, and watches for the user's Cancel, aborting the AI call
 * when it appears. One small database write/read per interval.
 */
function startJobMonitor(recordId, live, controller) {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      // The files' code for the live preview (Redis, not the database), saved
      // before the new rev is announced, so the page finds it when it asks.
      const drafts = live.takeDraftsIfChanged();
      if (drafts) await saveLiveDrafts(recordId, drafts).catch((error) => log.warn("Could not save the live preview", { jobId: recordId, error: error?.message }));
      const snapshot = live.takeIfChanged();
      const row = snapshot
        ? await prisma.generationJob.update({ where: { id: recordId }, data: { live: snapshot }, select: { cancelRequestedAt: true } })
        : await prisma.generationJob.findUnique({ where: { id: recordId }, select: { cancelRequestedAt: true } });
      if (row?.cancelRequestedAt && !controller.signal.aborted) {
        log.info("Cancel requested; stopping the AI call", { jobId: recordId });
        controller.abort();
      }
    } catch (error) {
      log.warn("Could not update live progress", { jobId: recordId, error: error?.message });
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, MONITOR_INTERVAL_MS);
  let stopped = null;
  return {
    stop() {
      stopped ??= (async () => {
        clearInterval(timer);
        const drafts = live.takeDraftsIfChanged();
        if (drafts) await saveLiveDrafts(recordId, drafts).catch(() => {});
        const snapshot = live.takeIfChanged();
        if (snapshot) {
          await prisma.generationJob.update({ where: { id: recordId }, data: { live: snapshot } }).catch(() => {});
        }
      })();
      return stopped;
    },
  };
}

/**
 * Ends a job the user cancelled: no version is saved, the job shows as
 * cancelled, and the project goes back to ready (or draft if it has no
 * version yet). Returned normally, so the queue doesn't retry it.
 */
async function markCancelled(record) {
  await prisma.generationJob.update({
    where: { id: record.id },
    data: { status: GenerationJobStatus.CANCELLED, completedAt: new Date() },
  });
  if (record.projectId && record.type !== "comparison") {
    const hasVersion = await prisma.projectVersion.count({ where: { projectId: record.projectId } });
    await prisma.project.update({
      where: { id: record.projectId },
      data: { status: hasVersion ? ProjectStatus.READY : ProjectStatus.DRAFT },
    });
  }
  log.info("Generation cancelled", { jobId: record.id });
  return { cancelled: true };
}

// Job progress per pipeline stage; the UI turns these into words (ChatPanel stageFor).
const STAGE_PROGRESS = { designs: 12, choosing: 15, planning: 20, generating: 25, continuing: 55, pages: 65, checking: 80, repairing: 83, polishing: 84, comparing: 86, photos: 88 };

// Real photos for placeholders: at most this long, then the rest stay placeholders.
const PHOTO_TIME_MS = 45_000;

let browserPath;
/**
 * The visual check for a job, or undefined when it's off or no browser is
 * installed. Renders at desktop width, plus phone width when a reference
 * image is labelled "mobile".
 */
function browser() {
  browserPath ??= findBrowser(env.chromiumPath) ?? false;
  return browserPath;
}

function visualCheckFor(images, stack, assets) {
  if (!env.aiVisualCheck || !browser()) return undefined;
  const widths = [{ label: "desktop", width: 1280 }];
  if (images.some((image) => image.label === "mobile")) widths.push({ label: "mobile", width: 390 });
  return {
    rounds: env.aiVisualCheckRounds,
    render: async (files) => renderProject(files, { executablePath: browserPath, widths, html: await stack.previewPage(files), assets }),
  };
}

async function pageFactsFor(files, jobId, stack, assets) {
  if (!browser()) return null;
  try {
    return await collectPageFacts(files, { executablePath: browser(), stack, assets });
  } catch (error) {
    log.warn("Could not check the page for the score", { jobId, error: error?.message });
    return null;
  }
}

/**
 * A run of an AI comparison: no version is saved. The files and how the run
 * did (design match, scores, time, cost) stay on the job until the user
 * picks one (src/compare/compareService.js).
 */
async function completeComparisonRun(job, record, { files, meta, pageFacts, images, durationMs, stack, assets }) {
  const project = await prisma.project.findUnique({ where: { id: record.projectId } });
  let match = null;
  if (browser() && images[0]) {
    try {
      match = await designMatch(files, images[0], { executablePath: browser(), stack, assets });
    } catch (error) {
      log.warn("Could not measure the design match", { jobId: record.id, error: error?.message });
    }
  }
  const audit = pageFacts && project ? scoreAudit(pageFacts, seoSettingsOf(project)) : null;
  await completeJob(job, record.id, {
    comparison: true,
    ...meta,
    durationMs,
    match,
    scores: audit?.scores ?? null,
    fileCount: Object.keys(files).length,
    files,
    // Kept for the version this run may become (its score needs no re-render).
    ...(pageFacts ? { pageFacts } : {}),
  });
  // The queue keeps only a small summary; the files live in the database.
  return { comparison: true, comparisonId: record.comparisonId };
}

/**
 * The request as the AI reads it: for a mix ("3 options"), the other
 * option's code follows the person's words, so the AI can bring parts of it in.
 */
export function promptWithMix(input) {
  const mix = input.mixFrom;
  if (!mix || typeof mix !== "object" || !mix.files || typeof mix.files !== "object") return input.prompt;
  const listing = Object.entries(mix.files).map(([path, content]) => `<file path="${path}">\n${content}</file>`).join("\n\n");
  return `${input.prompt}

Another design was made for this site ("${String(mix.label ?? "the other option").slice(0, 40)}"). Its code is below, for reference only: take from it what the request asks for (its layout, look or parts), and keep everything else as the current files have it.
<other_design>
${listing}
</other_design>`;
}

/** The last thing typed for this project's builds, for a build sent with an empty message. */
async function earlierPrompt(record) {
  const jobs = await prisma.generationJob.findMany({
    where: { projectId: record.projectId, id: { not: record.id } },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { input: true },
  });
  const typed = jobs.map((j) => String(j.input?.prompt ?? "").trim()).find(Boolean);
  return typed ? typed.slice(0, 4000) : "";
}

// How long the design search may take before the build goes on without one.
const DESIGN_SEARCH_MS = 140_000;

/** Whether to look for a design before this build: a project's first build, from words alone. */
export function wantsDesignSearch({ record, project, provider, images, base, prompt }) {
  return !base
    && images.length === 0
    && Boolean(String(prompt ?? "").trim())
    && record.type !== "comparison"
    && !record.input.metadata?.trySkillId
    && record.input.designSearch !== false
    && project?.settings?.autoDesigns !== false
    && provider.name !== "mock"
    && env.designSearch !== false;
}

/**
 * Looks for one design for the site described. Returns { query, asset }, or
 * false when none was found (or the search failed or took too long): the
 * build then goes on without one. The page sees the step as stage "designs".
 */
async function searchDesignFirst(job, record, prompt, { find = findDesignsForProject, provider = null, onCall } = {}) {
  await setProgress(job, record.id, STAGE_PROGRESS.designs);
  await prisma.generationJob.update({ where: { id: record.id }, data: { live: { stage: "designs", chars: 0, files: [] } } }).catch(() => {});
  // A retry of this job keeps the design its first try found.
  const earlier = await prisma.asset.findFirst({
    where: { projectId: record.projectId, kind: "REFERENCE_IMAGE", details: { path: ["jobId"], equals: record.id } },
    orderBy: { createdAt: "desc" },
  }).catch(() => null);
  if (earlier) {
    log.info("Retry: using the design found before", { jobId: record.id, url: earlier.details?.url });
    return { query: earlier.details?.query ?? "", asset: earlier };
  }
  // The AI reads the description and says what kind of site it is.
  const topic = await readDesignTopic({ provider, prompt, onCall });
  log.info("Design topic", { jobId: record.id, by: topic.by, queries: topic.queries });
  if (topic.topic) {
    await prisma.generationJob.update({ where: { id: record.id }, data: { live: { stage: "designs", chars: 0, files: [], designTopic: topic.topic } } }).catch(() => {});
  }
  let timer;
  try {
    const result = await Promise.race([
      find({
        projectId: record.projectId, userId: record.userId, prompt, count: 1, jobId: record.id, queries: topic.queries,
        // The AI reads each visited site and keeps only the same kind of business.
        judge: (candidates) => judgeDesigns({ provider, prompt, candidates, onCall }),
      }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), DESIGN_SEARCH_MS); }),
    ]);
    const asset = result?.assets?.[0];
    if (!asset) {
      log.info("No design found; building without one", { jobId: record.id, query: result?.query ?? null, timedOut: result === null });
      return false;
    }
    log.info("Design found for the new site", { jobId: record.id, query: result.query, source: asset.details?.source, url: asset.details?.url, business: asset.details?.business ?? null });
    return { query: result.query, asset };
  } catch (error) {
    log.warn("The design search failed; building without one", { jobId: record.id, error: error?.message });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function processProjectJob(job, record, provider) {
  const { baseVersionId } = record.input;
  const prompt = promptWithMix(record.input);

  await setProgress(job, record.id, 10);
  const { images, documents, dribbble: attachedDesign } = await loadReferences(record);
  let dribbble = attachedDesign;
  // What the chat box chose: Copy (the default) or Borrow.
  const referenceUse = record.input.referenceUse === "feel" ? "feel" : "copy";
  // Dribbble pictures with nothing typed: the search says what the site is for.
  // Nothing typed this time: the business described earlier in this project
  // (PhoneHub in Lahore), else what the search was for.
  const earlier = !prompt?.trim() && dribbble && referenceUse === "feel" ? await earlierPrompt(record) : "";
  const request = prompt?.trim()
    ? prompt
    : earlier
      ? `Build the website for this business, as described before:\n${earlier}`
      : dribbble?.query && referenceUse === "feel"
        ? `Build an original ${dribbble.query}, under a new business name of your own.`
        : prompt;
  // The user's images, fonts and files for the site: the AI is told about
  // them, and renders (visual check, score) serve them at /assets/<name>.
  // Their bytes are only read when a browser will render the page.
  const siteAssets = await loadSiteAssets(record.projectId, { withContent: Boolean(browser()) });
  const project = await prisma.project.findUnique({
    where: { id: record.projectId },
    select: { id: true, name: true, userId: true, organizationId: true, framework: true, settings: true },
  });
  // The technology to generate in (src/stacks/). A beginner's project may
  // leave it to the AI ("auto"): it's picked below, before the first answer.
  let stack = stackOfProject(project);

  // An edit starts from an existing version; a fresh generation from the template.
  let base = null;
  if (baseVersionId) {
    const allFiles = await loadVersionFiles(record.projectId, baseVersionId);
    if (!allFiles) throw permanentProviderError("The version to edit no longer exists");
    base = splitSourceFiles(allFiles, stack.rules);
  }

  // Every AI call is recorded with its cost as it happens (src/usage/), so
  // calls of a run that fails or is cancelled later are counted too.
  const billing = {
    workspace: workspaceOfProject(project, record.userId),
    userId: record.userId,
    projectId: record.projectId,
    jobId: record.id,
    provider: provider.name,
    keySource: provider.name === "mock" ? "demo" : record.input.ai?.keySource ?? "platform",
  };
  let costMicros = 0;
  let unpricedCalls = 0;
  const onCall = async ({ purpose, model, usage, durationMs }) => {
    const cost = await recordAiCall({ ...billing, purpose, model, usage, durationMs });
    if (cost === null) unpricedCalls += 1;
    else costMicros += cost;
  };

  // A new site with no pictures: look for a real design to build from first
  // (11 galleries, src/dribbble/). Found: it's built from that design, like a
  // picture the user attached. Not found: the AI designs it on its own with
  // the project's skills, as before. Later edits never search (a change
  // like "make the button red" shouldn't become a new design).
  let autoDesign = null;
  if (wantsDesignSearch({ record, project, provider, images, base, prompt })) {
    autoDesign = await searchDesignFirst(job, record, prompt, { provider, onCall });
    if (autoDesign) {
      const buffer = await readStoredFile(autoDesign.asset.storageKey);
      images.push({ mimeType: autoDesign.asset.mimeType, label: autoDesign.asset.label, base64: buffer.toString("base64") });
      dribbble = { query: autoDesign.query };
      if (autoDesign.asset.details?.motion) documents.push({ kind: "motion", url: autoDesign.asset.details.url, motion: autoDesign.asset.details.motion });
    }
  }

  // Beginner mode: the AI picks the stack and/or decides whether the site
  // needs a backend, for whatever the user left to it. A normal generation
  // saves the choice on the project; a comparison run keeps it to itself
  // until the user picks that run (compareService.useRun).
  const startedAt = Date.now();
  let stackChoice = null;
  let backendChoice = null;
  // The stack the page should draw the live preview in (the AI may pick it just below).
  let pickedStackId = baseStackOfProject(project).id;
  const needStack = stackPending(project);
  const needBackend = backendPending(project);
  if (!base && (needStack || needBackend)) {
    await setProgress(job, record.id, STAGE_PROGRESS.choosing);
    const choice = await chooseStack({ provider, images, prompt, onCall, decide: { stack: needStack, backend: needBackend } });
    if (needStack) stackChoice = choice;
    if (needBackend) backendChoice = choice;
    const picked = choice.stack ?? baseStackOfProject(project);
    pickedStackId = picked.id;
    const hasBackend = needBackend ? choice.backend === true : project.settings?.backend?.enabled === true;
    stack = hasBackend ? withBackend(picked) : picked;
    if (record.type !== "comparison") {
      const settings = project.settings ?? {};
      await prisma.project.update({
        where: { id: record.projectId },
        data: {
          ...(needStack ? { framework: picked.framework } : {}),
          settings: {
            ...settings,
            ...(needStack ? { stack: { ...(settings.stack ?? {}), mode: "auto", chosenBy: "ai", reason: choice.reason } } : {}),
            ...(needBackend ? { backend: { enabled: choice.backend === true, mode: "auto", chosenBy: "ai", reason: choice.reason } } : {}),
          },
        },
      });
    }
    log.info("Stack chosen", { jobId: record.id, stack: stack.id, backend: Boolean(stack.backend), reason: choice.reason });
  }

  // Generate, continue cut-off answers, check the code builds and repair it
  // if needed (src/generation/pipeline.js). Progress: see STAGE_PROGRESS.
  const live = createLiveTracker();
  live.setStack(pickedStackId);
  live.setDesign(autoDesign ? designSummary(autoDesign.asset) : autoDesign === false ? false : null);
  const controller = new AbortController();
  const monitor = startJobMonitor(record.id, live, controller);
  // The project's skills, plus any picked for this build only.
  const skills = await activeSkillsFor(project, record.userId, record.input.skillIds);
  const tried = typeof record.input.metadata?.trySkillId === "string" ? skills.find((skill) => skill.id === record.input.metadata.trySkillId) : null;

  // Automatic picks (src/library/buildPlanner.js): skills and, for React
  // sites, real components that suit this build, so the owner doesn't have
  // to choose. Off for a project that turned it off, and for "try a skill"
  // builds (they compare one skill alone).
  let plan = { skills: [], components: [], why: null };
  let components = { files: {}, installed: [], failed: [] };
  // Borrow builds follow the picked design, so no extra design skills are added for them.
  const borrowing = record.input.referenceUse === "feel";
  if (project.settings?.autoPick !== false && !tried && !borrowing) {
    await setProgress(job, record.id, STAGE_PROGRESS.planning);
    live.setStage("planning");
    try {
      const [pickable, menu] = await Promise.all([
        pickableSkills(project, record.userId, skills),
        // The test AI never picks components: don't fetch the libraries for it.
        stack.id === "react" && provider.name !== "mock" ? componentMenu() : [],
      ]);
      plan = await planBuild({
        provider,
        prompt: record.input.prompt ?? "",
        edit: Boolean(base),
        siteInfo: [project.name, project.settings?.seo?.businessType, project.settings?.seo?.description].filter((v) => typeof v === "string" && v && v !== "website").join(". "),
        skills: pickable,
        components: menu,
        signal: controller.signal,
        onCall,
      });
      skills.push(...await loadPickedSkills(plan.skills, project, record.userId));
      if (plan.components.length) {
        const current = base ? { ...base.scaffold, ...base.source } : stack.scaffold;
        components = await installComponents(plan.components, current);
      }
      log.info("Build planned", { jobId: record.id, skills: plan.skills, components: components.installed.map((c) => c.id), failed: components.failed, why: plan.why });
    } catch (error) {
      if (controller.signal.aborted || error instanceof GenerationCancelledError) {
        await monitor.stop();
        return markCancelled(record);
      }
      // Picks improve a build; they never stop one.
      log.warn("Couldn't plan the build", { jobId: record.id, error: error?.message });
    }
  }

  let result;
  try {
    result = await runGeneration({
      provider,
      stack,
      base,
      images,
      prompt: request,
      live,
      signal: controller.signal,
      assets: siteAssets,
      documents,
      brand: project.settings?.brand ?? null,
      skills,
      components,
      visual: visualCheckFor(images, stack, siteAssets),
      referenceUse,
      onCall,
      onStage: (stage) => setProgress(job, record.id, STAGE_PROGRESS[stage]),
    });
  } catch (error) {
    if (controller.signal.aborted || error instanceof GenerationCancelledError) {
      await monitor.stop();
      return markCancelled(record);
    }
    throw error;
  } finally {
    await monitor.stop();
  }
  log.info("Generation finished", {
    jobId: record.id,
    provider: provider.name,
    model: result.model,
    edit: Boolean(base),
    durationMs: Date.now() - startedAt,
    usage: result.usage,
    ...result.pipeline,
  });
  let files = result.files;
  const changes = result.changes;

  // Real photos instead of placeholder boxes (src/photos/photoService.js),
  // so the site shows pictures straight away. Off for projects that turned
  // it off, for side-by-side comparisons and for the test AI (no network).
  let photos = null;
  if (record.type !== "comparison" && provider.name !== "mock" && project.settings?.autoPhotos !== false) {
    try {
      await setProgress(job, record.id, STAGE_PROGRESS.photos);
      // What the site is about ("fine dining restaurant"), for spots nothing specific was found for.
      // An edit has no new design: the design this project was built from says it.
      const designQuery = autoDesign?.query ?? (await prisma.asset.findMany({
        where: { projectId: record.projectId, kind: "REFERENCE_IMAGE" },
        orderBy: { createdAt: "desc" },
        select: { details: true },
        take: 10,
      }).catch(() => [])).find((asset) => asset.details?.query)?.details?.query;
      const topic = String(designQuery ?? "").replace(/\bwebsite\b/gi, "").trim() || null;
      const filled = await fillPlaceholderFiles(files, { deadline: Date.now() + PHOTO_TIME_MS, copy: projectPhotoCopier(record.projectId, record.userId), topic });
      if (filled.replaced) files = filled.files;
      photos = { added: filled.replaced, left: filled.skipped.length, credits: filled.credits };
      if (filled.replaced || filled.skipped.length) log.info("Photos added", { jobId: record.id, added: filled.replaced, left: filled.skipped.length });
    } catch (error) {
      log.warn("Couldn't add photos", { jobId: record.id, error: error?.message });
    }
  }

  await setProgress(job, record.id, 90);
  const meta = {
    provider: provider.name,
    model: result.model,
    usage: result.usage,
    imageCount: images.length,
    ...(documents.some((doc) => !doc.kind) ? { pdfCount: documents.filter((doc) => !doc.kind).length } : {}),
    ...(documents.some((doc) => doc.kind === "figma") ? { figmaCount: documents.filter((doc) => doc.kind === "figma").length } : {}),
    ...(documents.some((doc) => doc.kind === "website") ? { websiteCount: documents.filter((doc) => doc.kind === "website").length } : {}),
    ...changes,
    // The design found for this new site (null: none was looked for or found).
    ...(autoDesign ? { design: designSummary(autoDesign.asset), designAssetId: autoDesign.asset.id } : {}),
    // How many AI calls it took, and whether answers were continued or repaired.
    pipeline: result.pipeline,
    // Estimated cost of all its AI calls, in micro-dollars (null: price unknown).
    costMicros: unpricedCalls > 0 && costMicros === 0 ? null : costMicros,
    keySource: billing.keySource,
    stack: stack.id,
    backend: Boolean(stack.backend),
    ...(skills.length ? { skills: skills.map((skill) => ({ name: skill.name, title: skill.title, oneBuild: skill.oneBuild, ...(skill.auto ? { auto: true } : {}) })) } : {}),
    ...(components.installed.length ? { components: components.installed.map((c) => ({ id: c.id, title: c.title, library: c.library })) } : {}),
    ...(plan.why ? { planned: plan.why } : {}),
    ...(photos && (photos.added || photos.left) ? { photos: { added: photos.added, left: photos.left } } : {}),
    // "Try it": a build that applies one skill, to compare with the version before.
    ...(tried ? { trial: { skillId: tried.id, name: tried.name, title: tried.title, beforeVersionId: baseVersionId ?? null } } : {}),
    ...(stackChoice ? { stackChosenBy: "ai" } : {}),
    ...(backendChoice ? { backendChosenBy: "ai" } : {}),
  };
  if (record.type === "comparison") {
    // A comparison shows its scores right away, so it checks the page first.
    const pageFacts = await pageFactsFor(files, record.id, stack, siteAssets);
    return completeComparisonRun(job, record, { files, meta, pageFacts, images, durationMs: Date.now() - startedAt, stack, assets: siteAssets });
  }
  await applySeoSuggestion(record.projectId, result.seo);
  const version = await createProjectVersion({
    projectId: record.projectId,
    parentId: baseVersionId ?? null,
    source: base ? ProjectVersionSource.CHAT_EDIT : ProjectVersionSource.GENERATION,
    // A short caption (e.g. "Added: Contact form") when the request was a built-in one with long instructions.
    prompt: (typeof record.input.metadata?.label === "string" ? record.input.metadata.label.slice(0, 200) : null) ?? prompt ?? null,
    generationJobId: record.id,
    createdById: record.userId,
    meta,
    files,
  });

  if (photos?.credits.length) await savePhotoCredits(record.projectId, photos.credits).catch((error) => log.warn("Couldn't save photo credits", { jobId: record.id, error: error?.message }));

  const completed = await completeJob(job, record.id, {
    projectId: record.projectId,
    versionId: version.id,
    versionNumber: version.number,
    fileCount: Object.keys(files).length,
    ...meta,
  });
  // What's on the rendered page, for the SEO / accessibility / speed score
  // (src/seo/audit.js), checked after the version is shown so it doesn't
  // slow the generation down. If this is lost, the score endpoint checks
  // the page itself when first asked.
  await attachPageFacts(version.id, files, record.id, stack, siteAssets);
  return completed;
}

async function attachPageFacts(versionId, files, jobId, stack, assets) {
  const pageFacts = await pageFactsFor(files, jobId, stack, assets);
  if (!pageFacts) return;
  try {
    const version = await prisma.projectVersion.findUnique({ where: { id: versionId }, select: { meta: true } });
    if (version && !version.meta?.pageFacts) {
      await prisma.projectVersion.update({ where: { id: versionId }, data: { meta: { ...(version.meta ?? {}), pageFacts } } });
    }
  } catch (error) {
    log.warn("Could not save the page check", { jobId, error: error?.message });
  }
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
  // Cancelled while it waited in the queue.
  if (record.cancelRequestedAt) return markCancelled(record);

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
  // Each job runs on the AI chosen when it was started (job.input.ai).
  return processProjectJob(job, record, provider ?? await providerForJob(record.input, { loadKey: loadCredentialKey }));
}

export function safeJobFailureMessage(error) {
  return redactSecrets(error?.message || "Generation job failed").slice(0, 1_000);
}
