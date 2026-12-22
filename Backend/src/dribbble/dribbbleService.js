import { env } from "../env.js";
import { badRequest, conflict, httpError } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { providerForJob, resolveAiChoice } from "../ai/resolve.js";
import { loadCredentialKey, workspaceCredentialIds, workspaceOf } from "../ai/credentials.js";
import { assertWithinBudget, recordAiCall } from "../usage/usageService.js";
import { UnrecoverableError } from "bullmq";
import { searchReferences, referenceQuery } from "./dribbbleSearch.js";
import { DESIGN_SOURCES, searchDesigns, SOURCE_LABEL } from "./designSearch.js";
import { captureReference } from "./dribbbleCapture.js";
import { buildExtractContent, DESIGN_EXTRACT_SYSTEM, parseDesignSystem } from "./designExtract.js";
import { generateSite, resolveStack } from "./rebuild.js";
import { prisma } from "../prisma.js";
import { findAccessibleProject, MAX_ASSETS_PER_PROJECT, toPublicAsset } from "../projects/projectService.js";
import { Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { deleteStoredFile, saveImage } from "../storage/assetStorage.js";

/**
 * The Dribbble pipeline, end to end:
 *
 *   prompt -> reference search (dribbbleSearch.js)
 *          -> capture (dribbbleCapture.js)
 *          -> design-system extraction (designExtract.js)
 *          -> original website build (rebuild.js)
 *
 * One signed-in user drives it; AI calls are resolved like any other
 * generation and billed to the workspace (usageService.js).
 */

const log = logger.child({ component: "dribbble" });
const MAX_REFERENCES = 3;

/** Resolves the AI for a Dribbble run (vision is required) and checks the budget. */
async function resolveAi(access, requestedAi) {
  const connected = await workspaceCredentialIds(access);
  const ai = resolveAiChoice(requestedAi, { hasImages: true, connected });
  await assertWithinBudget(access, ai);
  const provider = await providerForJob({ ai }, { loadKey: loadCredentialKey });
  return { ai, provider };
}

/** A billing helper bound to this workspace, safe for both the extract and build calls. */
function billing(access, ai, provider) {
  const { workspace, userId } = workspaceOf(access);
  const keySource = provider.name === "mock" ? "demo" : ai.keySource;
  return ({ purpose, model, usage, durationMs }) => recordAiCall({
    workspace,
    userId,
    purpose,
    provider: provider.name,
    model,
    keySource,
    usage,
    durationMs,
  }).catch((error) => log.warn("Couldn't record Dribbble AI cost", { error: error?.message }));
}

/**
 * "Find designs" in the chat box: finds the best designs for the site
 * described (Awwwards, Dribbble, Behance and live-site galleries) and saves
 * their pictures in the project as reference pictures, to build from in
 * "Borrow the feel" mode. Returns { query, references, assets }. One
 * reference by default (at most 3), so two designs are never mixed.
 */
export async function dribbbleReferencesForProject(access, projectId, body = {}) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const count = Math.max(1, Math.min(MAX_REFERENCES, Number(body.count) || 1));
  const existing = await prisma.asset.count({ where: { projectId } });
  if (existing + count > MAX_ASSETS_PER_PROJECT) {
    throw conflict(`A project can hold at most ${MAX_ASSETS_PER_PROJECT} files. Delete some you no longer need first.`);
  }
  const query = referenceQuery(body.prompt);
  // Designs this person already used in any project: skipped, so new sites start from new designs.
  const usedAssets = await prisma.asset.findMany({
    where: { userId: access.user.id, kind: "REFERENCE_IMAGE", OR: DESIGN_SOURCES.map((source) => ({ details: { path: ["source"], equals: source } })) },
    select: { details: true },
  });
  const used = new Set(usedAssets.map((asset) => asset.details?.url).filter(Boolean));
  const found = await searchDesigns(query, { max: count + 2, used, executablePath: env.chromiumPath });
  if (!found.length) {
    throw httpError(422, `No designs about \"${query.replace(/ website$/, "")}\" were found on Awwwards, Made in Webflow, Aura, Lapa Ninja, v0, Lovable, SaaS Landing Page, Dribbble, Behance, One Page Love or Land-book. Try another word for it (e.g. \"academy\" instead of \"school\").`, { code: "dribbble_none" });
  }

  const saved = [];
  const created = [];
  try {
    // A few spares: a shot can be a video or fail to download.
    for (const shot of found) {
      if (created.length >= count) break;
      let picture;
      try {
        picture = await captureReference(shot, { executablePath: env.chromiumPath });
      } catch (error) {
        log.warn("A design couldn't be used", { url: shot.url, source: shot.source, error: error?.message });
        continue;
      }
      const stored = await saveImage({ projectId, buffer: picture.buffer });
      if (!stored) continue;
      saved.push(stored.storageKey);
      created.push(await prisma.asset.create({
        data: {
          ...stored,
          kind: "REFERENCE_IMAGE",
          projectId,
          userId: access.user.id,
          originalName: `${shot.source ?? "dribbble"}-${created.length + 1}.${picture.ext}`,
          label: "desktop",
          details: { source: shot.source ?? "dribbble", url: picture.url, title: picture.title, query, capturedAt: new Date().toISOString() },
        },
      }));
    }
    if (!created.length) throw httpError(422, "The designs couldn't be downloaded just now. Try again in a minute.", { code: "dribbble_failed" });
    await recordAudit(access, AuditAction.ASSET_UPLOADED, {
      projectId, targetType: "asset", targetId: created[0].id, metadata: { kind: "DRIBBBLE", query, pictures: created.length },
    });
    return {
      query,
      references: created.map((asset) => ({ url: asset.details.url, title: asset.details.title, source: asset.details.source, sourceLabel: SOURCE_LABEL[asset.details.source] ?? "Design" })),
      assets: created.map(toPublicAsset),
    };
  } catch (error) {
    await prisma.asset.deleteMany({ where: { storageKey: { in: saved } } }).catch(() => {});
    await Promise.all(saved.map((key) => deleteStoredFile(key).catch(() => {})));
    throw error;
  }
}

/** A reference summary the client sees (never the full screenshot). */
function publicReference(reference) {
  return { url: reference.url, title: reference.title, width: reference.width, height: reference.height };
}

/**
 * Step 2: search Dribbble for the user's niche and return the strongest
 * references (cheap, no AI). `prompt` is the user's website request.
 */
export async function findReferences(access, prompt) {
  const query = referenceQuery(prompt);
  const references = await searchReferences(query, { max: MAX_REFERENCES });
  return { query, references };
}

/**
 * Step 3: capture one shot and ask the AI to write down its design system.
 * Returns { reference, designSystem }.
 */
export async function extractDesign(access, { url, prompt, ai: requestedAi }, { executablePath = env.chromiumPath } = {}) {
  if (!url) throw badRequest("Give me a Dribbble shot to use as a reference (url).");
  const reference = await captureReference({ url }, { executablePath });
  const { ai, provider } = await resolveAi(access, requestedAi);

  const startedAt = Date.now();
  let output;
  try {
    output = await provider.generate({
      system: DESIGN_EXTRACT_SYSTEM,
      content: buildExtractContent([{ mimeType: reference.mimeType, label: reference.title, base64: reference.base64 }]),
      purpose: "dribbble_design_extract",
    });
  } catch (error) {
    log.warn("Dribbble design extraction failed", { provider: ai.provider, error: error?.message });
    throw httpError(502, error instanceof UnrecoverableError ? error.message : "The AI couldn't read the reference just now. Try again in a minute.");
  }
  await billing(access, ai, provider)({ purpose: "dribbble_design_extract", model: output.model, usage: output.usage, durationMs: Date.now() - startedAt });

  const designSystem = parseDesignSystem(output.text);
  if (!designSystem) throw httpError(502, "The AI's design notes couldn't be read. Try again.");

  return { reference: publicReference(reference), designSystem, model: output.model };
}

/**
 * The whole pipeline: prompt -> search -> capture -> extract -> build. Returns
 * the generated site's files plus the extracted design system and reference.
 */
export async function generateFromPrompt(access, {
  prompt,
  stack,
  ai: requestedAi,
  maxReferences = 1,
  signal,
  executablePath = env.chromiumPath,
} = {}) {
  const request = String(prompt ?? "").trim();
  if (!request) throw badRequest('Describe the website you want, e.g. { "prompt": "a bakery website" }.');

  const { query, references } = await findReferences(access, request);
  if (!references.length) {
    throw httpError(422, "No Dribbble reference found for that. Try wording it differently (fewer words, the main thing first).");
  }

  const count = Math.max(1, Math.min(MAX_REFERENCES, Number(maxReferences) || 1));
  const chosen = references.slice(0, count);
  const captured = [];
  for (const shot of chosen) {
    captured.push(await captureReference(shot, { executablePath }));
  }

  const { ai, provider } = await resolveAi(access, requestedAi);
  const onCall = billing(access, ai, provider);
  const images = captured.map((reference) => ({ mimeType: reference.mimeType, label: reference.title, base64: reference.base64 }));

  const designSystem = await (async () => {
    const startedAt = Date.now();
    const output = await provider.generate({
      system: DESIGN_EXTRACT_SYSTEM,
      content: buildExtractContent(images),
      purpose: "dribbble_design_extract",
    });
    await onCall({ purpose: "dribbble_design_extract", model: output.model, usage: output.usage, durationMs: Date.now() - startedAt });
    const parsed = parseDesignSystem(output.text);
    if (!parsed) throw httpError(502, "The AI's design notes couldn't be read. Try again.");
    return parsed;
  })();

  const result = await generateSite({
    prompt: request,
    designSystem,
    images,
    provider,
    stack: resolveStack(stack),
    onCall,
    signal,
  });

  return {
    query,
    references: captured.map(publicReference),
    designSystem,
    files: result.files,
    model: result.model,
    pipeline: result.pipeline,
    seo: result.seo,
  };
}
