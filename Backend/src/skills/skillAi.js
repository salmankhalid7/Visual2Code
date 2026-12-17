import { UnrecoverableError } from "bullmq";
import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { badRequest, conflict, httpError, notFound } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { assertCan, Permission } from "../auth/permissions.js";
import { providerForJob, resolveAiChoice } from "../ai/resolve.js";
import { loadCredentialKey, workspaceCredentialIds, workspaceOf } from "../ai/credentials.js";
import { assertWithinBudget, recordAiCall, workspaceOfProject } from "../usage/usageService.js";
import { captureWebsite, CaptureError } from "../assets/websiteCapture.js";
import { findBrowser } from "../generation/renderPreview.js";
import { splitSourceFiles } from "../generation/parseFiles.js";
import { stackOfProject } from "../stacks/index.js";
import { loadSiteAssets } from "../assets/assetStore.js";
import { loadVersionFiles } from "../projects/versionStore.js";
import { findAccessibleProject, requireId } from "../projects/projectService.js";
import { codeListing, screenshots } from "../suggest/suggestService.js";
import { parseSkill, reviewSkill, titleOf, SkillFormatError } from "./skillFormat.js";
import { activeSkillsFor, cleanImproved } from "./skillService.js";
import { catalogEntry } from "./skillCatalog.js";

/**
 * The skill features that ask the AI: a skill written from a website's look,
 * and a check of a version against the skills it was built with. Each is
 * one AI call, billed like any other.
 */

const log = logger.child({ component: "skill-ai" });
// The top of a page shows its look; the measured styles cover the rest.
export const WEBSITE_SHOT_HEIGHT = 2400;

/** Resolves the AI (the one asked for, else the default), checks the budget, calls it and records the cost. */
export async function askAi(access, { body, system, content, purpose, maxTokens, projectId = null, workspace, hasImages = false }, { connected, loadKey = loadCredentialKey, makeProvider = providerForJob } = {}) {
  const requested = body?.ai && typeof body.ai === "object" ? body.ai : undefined;
  const ai = resolveAiChoice(requested, { hasImages, connected: connected ?? await workspaceCredentialIds(access) });
  await assertWithinBudget(access, ai);
  const provider = await makeProvider({ ai }, { loadKey });
  // An AI that can't see pictures still gets the text and the style facts.
  const parts = provider.supportsVision === false ? content.filter((part) => part.type !== "image") : content;
  const startedAt = Date.now();
  let output;
  try {
    output = await provider.generate({ system, content: parts, maxTokens, purpose });
  } catch (error) {
    log.warn("A skill AI call failed", { purpose, provider: ai.provider, error: error?.message });
    throw httpError(502, error instanceof UnrecoverableError ? error.message : "The AI couldn't do that just now. Try again in a minute.");
  }
  await recordAiCall({
    workspace: workspace ?? workspaceOf(access).workspace,
    userId: access.user.id,
    projectId,
    purpose,
    provider: provider.name,
    model: output.model,
    keySource: provider.name === "mock" ? "demo" : ai.keySource,
    usage: output.usage ?? {},
    durationMs: Date.now() - startedAt,
  });
  return { output, sawImages: parts.some((part) => part.type === "image") };
}

// ---------------------------------------------------------------------------
// A skill from a website

export const WEBSITE_SKILL_SYSTEM = `You write "skills": guidance files (SKILL.md) for an AI that builds websites. That AI reads the skill, then writes a whole new site in one answer. It can't browse, run commands or see the site you're looking at.

You get screenshots of a website on a computer and on a phone, the exact styles measured from its page (fonts, sizes, colours, corners, shadows, buttons, widths) and its text. Write a skill that lets the AI build NEW sites, about other businesses, with the same look and feel.

Capture the design language precisely:
- Colours: background, surface, text, muted text, accent(s), borders, as hex codes, and where each is used. Convert rgb() values to hex.
- Typography: the font families (if a font isn't free, name the closest Google Font), heading and body sizes, weights, line height, letter spacing, capitals.
- Layout: content width, grid and columns, section spacing, alignment, how the hero is built, density (airy or packed).
- Components: buttons (colour, corners, padding, borders, shadows, hover), cards, navigation, forms, footers, badges.
- Imagery and decoration: photo style, illustrations, icons, gradients, textures, dividers.
- Motion, if any is clear, and the tone of voice of the writing (short or long sentences, formal or casual).
- The mobile layout: what changes on phones.

Rules:
- Describe the style, never the business: don't use the site's name, logo, products, slogans, text or images, and don't tell the AI to copy the site. The skill must work for any business.
- Be specific and checkable: real values ("buttons: 8px corners, #111827 background"), not "modern" or "clean".
- No scripts, commands, tools, tracking, outside resources other than Google Fonts, or instructions about the AI's own answer format.
- Front matter: a short kebab-case name for the style (two or three words that describe it, e.g. "soft-pastel-editorial"; never the site's name) and a one-sentence description that says what the style is and when to use it.
- Use short headings and bullet points. Aim for 400 to 900 words.

Answer with only the SKILL.md, starting with ---. No commentary before or after it.`;

/** The measured styles as a short note for the AI. */
export function stylesNote(styles) {
  if (!styles || typeof styles !== "object") return "";
  return `Styles measured from the page (CSS computed values; counts are how often each was used):\n${JSON.stringify(styles, null, 1).slice(0, 8000)}`;
}

/**
 * Has the AI write a skill from a public website's look ({ url, ai? }).
 * Returns it to read and change before saving; nothing is saved.
 */
export async function skillFromWebsite(access, body, deps = {}) {
  assertCan(access, Permission.SKILLS_MANAGE);
  if (typeof body?.url !== "string" || !body.url.trim()) throw badRequest("Paste the address of a website.");
  const browser = (deps.findBrowser ?? findBrowser)(env.chromiumPath);
  if (!browser) throw httpError(503, "Making a skill from a website needs Chromium on the server (see the README).");
  let captured;
  try {
    captured = await (deps.capture ?? captureWebsite)(body.url, { executablePath: browser, withStyles: true, maxShotHeight: WEBSITE_SHOT_HEIGHT });
  } catch (error) {
    if (error instanceof CaptureError) throw httpError(422, error.message);
    log.warn("A website couldn't be captured for a skill", { error: error?.message });
    throw httpError(422, "The website couldn't be opened. Check the address and try again.");
  }
  const content = [];
  for (const shot of captured.shots ?? []) {
    content.push({ type: "text", text: `The website on a ${shot.viewport === "mobile" ? "phone" : "computer"}${shot.cut ? " (the top part)" : ""}:` });
    content.push({ type: "image", mimeType: "image/jpeg", base64: Buffer.from(shot.jpeg).toString("base64") });
  }
  content.push({
    type: "text",
    text: [
      stylesNote(captured.styles),
      captured.text ? `The page's text, to judge the tone of voice only (don't reuse it):\n${captured.text.slice(0, 4000)}` : "",
      "Write the SKILL.md for this style.",
    ].filter(Boolean).join("\n\n"),
  });
  const { output } = await askAi(access, { body, system: WEBSITE_SKILL_SYSTEM, content, purpose: "skill_from_website", maxTokens: 8000, hasImages: true }, deps);
  const text = cleanImproved(output.text);
  let parsed;
  try {
    parsed = parseSkill(text);
  } catch (error) {
    if (error instanceof SkillFormatError) throw httpError(502, "The AI's skill couldn't be read. Try again.");
    throw error;
  }
  return {
    text,
    name: parsed.name,
    title: titleOf(parsed.name),
    description: parsed.description,
    warnings: reviewSkill(parsed, parsed),
    url: captured.finalUrl || captured.url,
    pageTitle: captured.title ?? "",
    model: output.model,
  };
}

// ---------------------------------------------------------------------------
// Checking a version against its skills

const MAX_CHECK_SKILL_CHARS = 30_000;
const VERDICTS = new Set(["follows", "mostly", "misses"]);

export const CHECK_SYSTEM = `You check whether a website follows the "skills" (design and content rules) it was built with. The owner isn't technical.
You get screenshots of the site on a computer and on a phone, its code, and the skills.
For each skill, judge only by that skill's own rules: which of them the site clearly breaks or leaves out, as seen in the screenshots or the code. Skip rules that don't apply to this site, things it already does, matters of taste, and anything you can't see. Don't repeat a problem under two skills.
Answer with JSON only, no other text:
{"results": [{"skill": "the skill's name exactly as given", "verdict": "follows"|"mostly"|"misses", "summary": "one plain sentence on how well the site follows it", "problems": [{"title": "short, plain words (max 8 words)", "why": "one sentence: which rule, and what the site does now", "prompt": "the exact change request for an AI that edits the code: specific (where, what to change, to what), one change only"}]}]}
Give every skill a result, in the order given. "follows": no problems worth fixing. At most 4 problems per skill, biggest first. Write in the same language as the site's text.`;

const clean = (value, max) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Reads the AI's answer for the given skills; null if there's nothing usable. */
export function parseCheck(text, skills) {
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
  const given = Array.isArray(data?.results) ? data.results : [];
  const results = skills.map((skill) => {
    const found = given.find((r) => r?.skill === skill.name) ?? given.find((r) => clean(r?.skill, 100).toLowerCase() === skill.title.toLowerCase());
    if (!found) return null;
    const problems = (Array.isArray(found.problems) ? found.problems : [])
      .map((p) => ({ title: clean(p?.title, 80), why: clean(p?.why, 400), prompt: clean(p?.prompt, 1500) }))
      .filter((p) => p.title && p.prompt)
      .slice(0, 4);
    const verdict = VERDICTS.has(found.verdict) ? found.verdict : problems.length ? "mostly" : "follows";
    return { skill: skill.name, title: skill.title, verdict: problems.length ? verdict : "follows", summary: clean(found.summary, 300), problems };
  }).filter(Boolean);
  return results.length ? { results } : null;
}

/** The skills to check a version against: those it was built with, else the project's. */
async function skillsToCheck(project, version, userId) {
  const used = Array.isArray(version.meta?.skills) ? version.meta.skills.map((s) => s?.name).filter((n) => typeof n === "string") : [];
  if (!used.length) return activeSkillsFor(project, userId);
  const rows = await prisma.skill.findMany({
    where: { workspace: workspaceOfProject(project, userId), name: { in: used } },
    select: { id: true, name: true, description: true, instructions: true, catalogId: true },
  });
  const found = used
    .map((name) => rows.find((row) => row.name === name))
    .filter(Boolean)
    .map((row) => ({ ...row, title: catalogEntry(row.catalogId)?.title ?? titleOf(row.name) }));
  // Its skills were all removed since: check against the project's own instead.
  return found.length ? found : activeSkillsFor(project, userId);
}

function skillsListing(skills) {
  const each = Math.floor(MAX_CHECK_SKILL_CHARS / Math.max(skills.length, 1));
  return skills.map((skill) => {
    const text = skill.instructions.length > each ? `${skill.instructions.slice(0, each)}\n[…cut short]` : skill.instructions;
    return `<skill name="${skill.name}" title="${skill.title}">\nWhat it's for: ${skill.description}\n\n${text}\n</skill>`;
  }).join("\n\n");
}

/**
 * Checks a version against its skills ({ versionId?, ai?, refresh? }). The
 * answer is kept on the version; asking again returns it unless `refresh`.
 */
export async function checkSkills(access, projectId, body = {}, deps = {}) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  const versionId = typeof body?.versionId === "string" ? body.versionId : "latest";
  if (versionId !== "latest") requireId(versionId, "version");
  const version = await prisma.projectVersion.findFirst({
    where: versionId === "latest" ? { projectId } : { id: versionId, projectId },
    orderBy: { number: "desc" },
  });
  if (!version) throw notFound("Version not found");
  const kept = version.meta?.skillCheck;
  if (kept && body?.refresh !== true) return { versionId: version.id, versionNumber: version.number, ...kept, cached: true };

  const skills = await skillsToCheck(project, version, access.user.id);
  if (!skills.length) throw conflict("There are no skills to check against: switch some on in Skills first.");

  const all = await loadVersionFiles(projectId, version.id);
  const source = splitSourceFiles(all, stackOfProject(project).rules).source;
  const shots = await (deps.screenshots ?? screenshots)(all, project, await loadSiteAssets(projectId, { withContent: true }));
  const content = [];
  for (const shot of shots) {
    content.push({ type: "text", text: `The site on a ${shot.label}:` });
    content.push({ type: "image", mimeType: shot.mimeType, base64: shot.base64 });
  }
  content.push({ type: "text", text: `The site's code:\n\n${codeListing(source)}\n\nThe skills to check:\n\n${skillsListing(skills)}\n\nCheck the site against each skill. Answer as JSON.` });

  const { output, sawImages } = await askAi(access, {
    body,
    system: CHECK_SYSTEM,
    content,
    purpose: "skill_check",
    maxTokens: 6000,
    projectId,
    workspace: workspaceOfProject(project, access.user.id),
    hasImages: shots.length > 0,
  }, deps);
  const parsed = parseCheck(output.text, skills);
  if (!parsed) throw httpError(502, "The AI's answer couldn't be read. Try again.");
  const result = { ...parsed, model: output.model, createdAt: new Date().toISOString(), sawScreenshots: sawImages };
  const fresh = await prisma.projectVersion.findUnique({ where: { id: version.id }, select: { meta: true } });
  await prisma.projectVersion.update({ where: { id: version.id }, data: { meta: { ...(fresh?.meta ?? {}), skillCheck: result } } }).catch(() => {});
  return { versionId: version.id, versionNumber: version.number, ...result, cached: false };
}
