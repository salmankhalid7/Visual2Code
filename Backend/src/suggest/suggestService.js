import { UnrecoverableError } from "bullmq";
import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { httpError, notFound } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { Permission } from "../auth/permissions.js";
import { findBrowser, withRenderedProject } from "../generation/renderPreview.js";
import { splitSourceFiles } from "../generation/parseFiles.js";
import { stackOfProject } from "../stacks/index.js";
import { loadSiteAssets } from "../assets/assetStore.js";
import { loadVersionFiles } from "../projects/versionStore.js";
import { findAccessibleProject, requireId } from "../projects/projectService.js";
import { providerForJob, resolveAiChoice } from "../ai/resolve.js";
import { loadCredentialKey, workspaceCredentialIds } from "../ai/credentials.js";
import { assertWithinBudget, recordAiCall, workspaceOfProject } from "../usage/usageService.js";

/**
 * AI design suggestions: the AI looks at the site (a computer and a phone
 * screenshot, plus its code) like a professional designer would, and lists
 * a few concrete improvements in plain words. Each comes with the exact
 * request for the AI editor, so the owner can apply it with one click.
 * One short AI call, billed like any other; the answer is kept on the
 * version so opening the panel again costs nothing.
 */

const log = logger.child({ component: "design-suggestions" });
const MAX_CODE_CHARS = 60_000;
const MAX_SHOT_HEIGHT = 3_000;
const AREAS = new Set(["layout", "colours", "text", "images", "mobile", "trust", "conversion", "accessibility", "speed"]);
const IMPACT = new Set(["high", "medium", "low"]);

export const SUGGEST_SYSTEM = `You are a senior web designer and conversion expert reviewing a website for its owner, who is not technical (often a small business).
You get screenshots of the site on a computer and on a phone, and its code.
Find the 4 to 6 improvements that would help this site most: clearer message, stronger calls to action, better visual hierarchy and spacing, colours and contrast, typography, images, trust (reviews, contact details, guarantees), mobile layout, accessibility. Only suggest what you can actually see is missing or weak in THIS site; no generic advice, nothing it already does well.
Answer with JSON only, no other text:
{"summary": "one friendly sentence on how the site looks overall", "suggestions": [{"title": "short, plain words (max 8 words)", "why": "one or two sentences in plain words: what's wrong now and how the change helps visitors or sales", "area": one of "layout"|"colours"|"text"|"images"|"mobile"|"trust"|"conversion"|"accessibility", "impact": "high"|"medium"|"low", "prompt": "the exact change request for an AI that edits the code: specific (which section, what to change, to what), one change only"}]}
Order the suggestions from biggest impact to smallest. Write title, why and summary in the same language as the site's text.`;

const clean = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Reads the AI's answer; tolerates text around the JSON. Returns null if there's nothing usable. */
export function parseSuggestions(text) {
  const raw = String(text ?? "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let data;
  try {
    data = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  const items = (Array.isArray(data?.suggestions) ? data.suggestions : [])
    .map((s) => ({
      title: clean(s?.title, 80),
      why: clean(s?.why, 400),
      area: AREAS.has(s?.area) ? s.area : "layout",
      impact: IMPACT.has(s?.impact) ? s.impact : "medium",
      prompt: clean(s?.prompt, 1500),
    }))
    .filter((s) => s.title && s.prompt)
    .slice(0, 8);
  if (!items.length) return null;
  return { summary: clean(data.summary, 300), suggestions: items };
}

export async function screenshots(files, project, assets) {
  const browser = findBrowser(env.chromiumPath);
  if (!browser) return [];
  const stack = stackOfProject(project);
  try {
    const { results } = await withRenderedProject(
      files,
      { executablePath: browser, widths: [{ label: "computer", width: 1280 }, { label: "phone", width: 390 }], html: await stack.previewPage(files), assets },
      async (page, { label, width }) => {
        const height = Math.min(await page.evaluate(() => document.documentElement.scrollHeight), MAX_SHOT_HEIGHT);
        const buffer = await page.screenshot({ type: "jpeg", quality: 65, clip: { x: 0, y: 0, width, height: Math.max(height, 200) } });
        return { label, mimeType: "image/jpeg", base64: buffer.toString("base64") };
      },
    );
    return results.filter(Boolean);
  } catch (error) {
    log.warn("Suggestions without screenshots: the page couldn't be rendered", { projectId: project.id, error: error?.message });
    return [];
  }
}

export function codeListing(source) {
  let total = 0;
  const parts = [];
  for (const [path, content] of Object.entries(source).sort(([a], [b]) => a.localeCompare(b))) {
    if (typeof content !== "string" || total > MAX_CODE_CHARS) continue;
    const text = content.slice(0, MAX_CODE_CHARS - total);
    total += text.length;
    parts.push(`<file path="${path}">\n${text}</file>`);
  }
  return parts.join("\n\n");
}

/**
 * Suggestions for a version ({ versionId?, ai?, refresh? }). Kept answers are
 * returned unless `refresh`.
 */
export async function suggestDesign(access, projectId, body = {}, { connected, loadKey = loadCredentialKey } = {}) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const versionId = typeof body?.versionId === "string" ? body.versionId : "latest";
  if (versionId !== "latest") requireId(versionId, "version");
  const version = await prisma.projectVersion.findFirst({
    where: versionId === "latest" ? { projectId } : { id: versionId, projectId },
    orderBy: { number: "desc" },
  });
  if (!version) throw notFound("Version not found");
  const kept = version.meta?.suggestions;
  if (kept && body?.refresh !== true) return { versionId: version.id, versionNumber: version.number, ...kept, cached: true };

  const requested = body?.ai && typeof body.ai === "object" ? body.ai : undefined;
  const ai = resolveAiChoice(requested, { hasImages: true, connected: connected ?? await workspaceCredentialIds(access) });
  await assertWithinBudget(access, ai);
  const provider = await providerForJob({ ai }, { loadKey });

  const all = await loadVersionFiles(projectId, version.id);
  const source = splitSourceFiles(all, stackOfProject(project).rules).source;
  const shots = provider.supportsVision === false ? [] : await screenshots(all, project, await loadSiteAssets(projectId, { withContent: true }));
  const content = [];
  for (const shot of shots) {
    content.push({ type: "text", text: `The site on a ${shot.label}:` });
    content.push({ type: "image", mimeType: shot.mimeType, base64: shot.base64 });
  }
  content.push({ type: "text", text: `The site's code:\n\n${codeListing(source)}\n\nList the improvements as JSON.` });

  const startedAt = Date.now();
  let output;
  try {
    output = await provider.generate({ system: SUGGEST_SYSTEM, content, purpose: "design_suggestions" });
  } catch (error) {
    log.warn("Design suggestions failed", { projectId, provider: ai.provider, error: error?.message });
    // A permanent failure (bad key, unknown model…) says why; anything else is worth a retry.
    throw httpError(502, error instanceof UnrecoverableError ? error.message : "The AI couldn't look at the site just now. Try again in a minute.");
  }
  await recordAiCall({
    workspace: workspaceOfProject(project, access.user.id),
    userId: access.user.id,
    projectId,
    purpose: "design_suggestions",
    provider: provider.name,
    model: output.model,
    keySource: provider.name === "mock" ? "demo" : ai.keySource,
    usage: output.usage ?? {},
    durationMs: Date.now() - startedAt,
  }).catch((error) => log.warn("Couldn't record the suggestions' cost", { projectId, error: error?.message }));

  const parsed = parseSuggestions(output.text);
  if (!parsed) throw httpError(502, "The AI's answer couldn't be read. Try again.");
  const result = { ...parsed, model: output.model, createdAt: new Date().toISOString(), sawScreenshots: shots.length > 0 };
  await prisma.projectVersion.update({ where: { id: version.id }, data: { meta: { ...(version.meta ?? {}), suggestions: result } } }).catch(() => {});
  return { versionId: version.id, versionNumber: version.number, ...result, cached: false };
}
