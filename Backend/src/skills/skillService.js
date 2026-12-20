import { prisma } from "../prisma.js";
import { badRequest, conflict, httpError, notFound } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { assertCan, can, Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { workspaceOf } from "../ai/credentials.js";
import { assertWithinBudget, recordAiCall, workspaceOfProject } from "../usage/usageService.js";
import { UnrecoverableError } from "bullmq";
import { providerForJob, resolveAiChoice } from "../ai/resolve.js";
import { loadCredentialKey, workspaceCredentialIds } from "../ai/credentials.js";
import { findAccessibleProject } from "../projects/projectService.js";
import { MAX_ONE_BUILD_SKILLS } from "../jobs/generationValidation.js";
import { catalogEntry, packEntry, publicCatalog, publicPacks, SITE_TYPE_IDS, SKILL_CATALOG } from "./skillCatalog.js";
import { MAX_ENABLED_SKILLS, MAX_SKILL_CHARS, parseSkill, reviewSkill, SkillFormatError, skillsPromptText, titleOf, withExtraFiles } from "./skillFormat.js";
import { fetchSkillSource, searchGithubSkills, SkillSourceError } from "./skillSource.js";
import { env } from "../env.js";
import { createZip } from "../projects/zip.js";
import { githubTokenFor } from "../github/githubService.js";

/**
 * The token skills use for GitHub: the server's (SKILLS_GITHUB_TOKEN), else
 * the person's own connected GitHub, else none (60 requests an hour, shared).
 */
async function githubOptions(access) {
  const token = env.skillsGithubToken || await githubTokenFor(access.user.id);
  return token ? { token } : {};
}

/**
 * A workspace's skill library (Skills page): recommended skills, skills
 * read from a link, and skills pasted in. Skills that are on are given to the
 * AI on every generation and edit in the workspace (enabledSkillsFor).
 */

const log = logger.child({ component: "skills" });
const MAX_LIBRARY = 50;

function publicSkill(row, { full = false } = {}) {
  return {
    id: row.id,
    name: row.name,
    title: catalogEntry(row.catalogId)?.title ?? titleOf(row.name),
    description: row.description,
    source: row.source,
    sourceUrl: row.sourceUrl,
    catalogId: row.catalogId,
    warnings: Array.isArray(row.warnings) ? row.warnings : [],
    enabled: row.enabled,
    size: row.instructions.length,
    createdAt: row.createdAt,
    ...(full ? { instructions: row.instructions, markdown: skillMarkdown(row) } : {}),
  };
}

/** Turns errors from reading a skill into answers people can act on. */
function asHttp(error) {
  if (error instanceof SkillFormatError || error instanceof SkillSourceError) return httpError(422, error.message);
  return error;
}

/** A parsed, checked skill from SKILL.md text (+ its folder's other files). */
function buildSkill({ text, files = [], folderName }) {
  const parsed = parseSkill(text, { fallbackName: folderName });
  const instructions = withExtraFiles(parsed.instructions, files);
  if (parsed.instructions.length > MAX_SKILL_CHARS) {
    throw new SkillFormatError(`This skill is too long (${Math.round(parsed.instructions.length / 1000)}k characters; the limit is ${MAX_SKILL_CHARS / 1000}k).`);
  }
  const skill = { name: parsed.name, description: parsed.description, instructions };
  return { ...skill, warnings: reviewSkill(skill, parsed) };
}

async function saveSkill(access, skill, { source, sourceUrl = null, catalogId = null, enabled: forceEnabled }) {
  assertCan(access, Permission.SKILLS_MANAGE);
  const where = workspaceOf(access);
  const count = await prisma.skill.count({ where: { workspace: where.workspace } });
  if (count >= MAX_LIBRARY) throw conflict(`A workspace can have up to ${MAX_LIBRARY} skills. Remove one first.`);
  const existing = await prisma.skill.findUnique({ where: { workspace_name: { workspace: where.workspace, name: skill.name } } });
  if (existing) throw conflict(`You already have a skill called "${titleOf(skill.name)}".`);
  const enabledCount = await prisma.skill.count({ where: { workspace: where.workspace, enabled: true } });
  const row = await prisma.skill.create({
    data: {
      ...where,
      name: skill.name,
      description: skill.description,
      instructions: skill.instructions,
      warnings: skill.warnings,
      source,
      sourceUrl,
      catalogId,
      // Added skills start on, unless the limit is reached or it has
      // warnings worth reading first.
      enabled: typeof forceEnabled === "boolean"
        ? forceEnabled
        : enabledCount < MAX_ENABLED_SKILLS && skill.warnings.every((w) => w.id === "scripts" || w.id === "long"),
      addedById: access.user.id,
    },
  });
  await recordAudit(access, AuditAction.SKILL_ADDED, { targetType: "skill", targetId: row.id, metadata: { name: row.name, source, sourceUrl } });
  return publicSkill(row);
}

/** The library, the recommended list and what the caller may do. */
export async function listSkills(access) {
  const rows = await prisma.skill.findMany({ where: { workspace: workspaceOf(access).workspace }, orderBy: { createdAt: "asc" } });
  return {
    skills: rows.map((row) => publicSkill(row)),
    catalog: publicCatalog(),
    packs: publicPacks(),
    canManage: can(access, Permission.SKILLS_MANAGE),
    limits: { enabled: MAX_ENABLED_SKILLS, library: MAX_LIBRARY },
  };
}

/**
 * Uses a pack ({ projectId? }): adds its skills that the library doesn't
 * have yet, then switches them on, for the whole workspace or, with a
 * project, for that project only. A site has one type, so another pack's
 * site-type skill is switched off where this one goes on.
 */
export async function usePack(access, packId, body = {}) {
  const pack = packEntry(packId);
  if (!pack) throw notFound("Pack not found");
  const projectId = typeof body?.projectId === "string" ? body.projectId : null;
  const project = projectId ? await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT) : null;
  if (!project) assertCan(access, Permission.SKILLS_MANAGE);
  const workspace = project ? workspaceOfProject(project, access.user.id) : workspaceOf(access).workspace;

  const libraryRows = async () => prisma.skill.findMany({ where: { workspace }, orderBy: { createdAt: "asc" } });
  let rows = await libraryRows();
  const findFor = (id) => rows.find((row) => row.catalogId === id) ?? rows.find((row) => row.name === catalogEntry(id)?.skill?.name);
  const missing = pack.skills.filter((id) => !findFor(id));
  if (missing.length) {
    if (!can(access, Permission.SKILLS_MANAGE)) {
      throw httpError(403, `This pack needs skills your workspace doesn't have yet (${missing.map((id) => catalogEntry(id)?.title ?? id).join(", ")}). Ask a team admin to add the pack.`);
    }
    if (rows.length + missing.length > MAX_LIBRARY) throw conflict(`A workspace can have up to ${MAX_LIBRARY} skills. Remove ${rows.length + missing.length - MAX_LIBRARY} first.`);
    for (const id of missing) {
      const entry = catalogEntry(id);
      // For a project the new skills start off elsewhere; they're switched on for the project below.
      await saveSkill(access, { ...entry.skill, warnings: [] }, { source: "recommended", catalogId: entry.id, enabled: project ? false : undefined });
    }
    rows = await libraryRows();
  }
  const packRows = pack.skills.map(findFor).filter(Boolean);
  const otherTypes = rows.filter((row) => SITE_TYPE_IDS.has(row.catalogId) && !packRows.includes(row));

  if (!project) {
    const on = new Set(rows.filter((row) => row.enabled).map((row) => row.id));
    for (const row of packRows) on.add(row.id);
    for (const row of otherTypes) on.delete(row.id);
    if (on.size > MAX_ENABLED_SKILLS) {
      throw conflict(`This pack needs ${on.size - MAX_ENABLED_SKILLS} more free place${on.size - MAX_ENABLED_SKILLS === 1 ? "" : "s"}: up to ${MAX_ENABLED_SKILLS} skills can be on at once. Switch some off first.`);
    }
    await prisma.$transaction([
      prisma.skill.updateMany({ where: { id: { in: packRows.map((row) => row.id) } }, data: { enabled: true } }),
      prisma.skill.updateMany({ where: { id: { in: otherTypes.map((row) => row.id) } }, data: { enabled: false } }),
    ]);
    await recordAudit(access, AuditAction.SKILL_TOGGLED, { targetType: "skill_pack", targetId: pack.id, metadata: { name: pack.title, enabled: true } });
    return listSkills(access);
  }

  const overrides = { ...overridesOf(project) };
  for (const id of Object.keys(overrides)) if (!rows.some((row) => row.id === id)) delete overrides[id];
  const setUse = (row, use) => {
    if (use === row.enabled) delete overrides[row.id];
    else overrides[row.id] = use;
  };
  for (const row of packRows) setUse(row, true);
  for (const row of otherTypes) setUse(row, false);
  const activeCount = rows.filter((row) => isActive(row, overrides)).length;
  if (activeCount > MAX_ENABLED_SKILLS) {
    throw conflict(`This pack needs ${activeCount - MAX_ENABLED_SKILLS} more free place${activeCount - MAX_ENABLED_SKILLS === 1 ? "" : "s"} in this project: up to ${MAX_ENABLED_SKILLS} skills can be used at once. Switch some off for this project first.`);
  }
  const fresh = await prisma.project.findUnique({ where: { id: project.id }, select: { settings: true } });
  await prisma.project.update({ where: { id: project.id }, data: { settings: { ...(fresh?.settings ?? {}), skills: overrides } } });
  return projectSkills(access, project.id);
}

export async function getSkill(access, skillId) {
  const row = await prisma.skill.findFirst({ where: { id: String(skillId ?? ""), workspace: workspaceOf(access).workspace } }).catch(() => null);
  if (!row) throw notFound("Skill not found");
  return publicSkill(row, { full: true });
}

/** Adds one of the recommended skills. */
export async function addRecommended(access, body) {
  assertCan(access, Permission.SKILLS_MANAGE);
  const entry = catalogEntry(body?.id);
  if (!entry) throw badRequest("Pick one of the recommended skills.");
  // { enabled: false } adds it switched off for the workspace (e.g. to use
  // it in one project only).
  const enabled = typeof body?.enabled === "boolean" ? body.enabled : undefined;
  if (entry.kind === "builtin") {
    const skill = { ...entry.skill, warnings: [] };
    return saveSkill(access, skill, { source: "recommended", catalogId: entry.id, enabled });
  }
  let source;
  try {
    source = await fetchSkillSource(entry.url, await githubOptions(access));
    if (source.kind !== "skill") throw new SkillSourceError("That skill has moved. Try again later.");
    return await saveSkill(access, buildSkill(source), { source: "recommended", sourceUrl: entry.url, catalogId: entry.id, enabled });
  } catch (error) {
    if (!(error instanceof SkillSourceError || error instanceof SkillFormatError)) throw error;
    log.warn("Couldn't read a recommended skill", { id: entry.id, error: error.message });
    throw asHttp(error);
  }
}

/** Reads a link without saving: the skill to review, or the skills to pick from. */
export async function previewFromUrl(access, body) {
  assertCan(access, Permission.SKILLS_MANAGE);
  try {
    const source = await fetchSkillSource(body?.url, await githubOptions(access));
    if (source.kind === "choices") return source;
    const skill = buildSkill(source);
    return {
      kind: "skill",
      skill: { name: skill.name, title: titleOf(skill.name), description: skill.description, warnings: skill.warnings, size: skill.instructions.length, instructions: skill.instructions, sourceUrl: source.sourceUrl },
    };
  } catch (error) {
    throw asHttp(error);
  }
}

/** Reads a link and saves the skill. */
export async function addFromUrl(access, body) {
  assertCan(access, Permission.SKILLS_MANAGE);
  let source;
  try {
    source = await fetchSkillSource(body?.url, await githubOptions(access));
  } catch (error) {
    throw asHttp(error);
  }
  if (source.kind === "choices") throw conflict("That link has several skills. Pick one.", { choices: source.choices });
  let skill;
  try {
    skill = buildSkill(source);
  } catch (error) {
    throw asHttp(error);
  }
  const catalogId = SKILL_CATALOG.find((entry) => entry.url === source.sourceUrl)?.id ?? null;
  return saveSkill(access, skill, { source: "url", sourceUrl: source.sourceUrl, catalogId });
}

/** Saves a SKILL.md someone pasted or wrote. */
export async function addPasted(access, body) {
  assertCan(access, Permission.SKILLS_MANAGE);
  const text = typeof body?.text === "string" ? body.text : "";
  if (text.length > MAX_SKILL_CHARS + 2000) throw httpError(422, `That's too long for a skill (limit ${MAX_SKILL_CHARS / 1000}k characters).`);
  let skill;
  try {
    skill = buildSkill({ text, folderName: body?.name });
  } catch (error) {
    throw asHttp(error);
  }
  // Written by the AI from a website's look (skillAi.js), then read by the owner.
  const fromWebsite = typeof body?.websiteUrl === "string" && /^https?:\/\//.test(body.websiteUrl) ? body.websiteUrl.slice(0, 500) : null;
  return saveSkill(access, skill, fromWebsite ? { source: "website", sourceUrl: fromWebsite } : { source: "pasted" });
}

/** Switches a skill on or off: { enabled }. */
export async function updateSkill(access, skillId, body) {
  assertCan(access, Permission.SKILLS_MANAGE);
  if (typeof body?.enabled !== "boolean") throw badRequest("Say whether the skill is on: { enabled: true | false }");
  const { workspace } = workspaceOf(access);
  const row = await prisma.skill.findFirst({ where: { id: String(skillId ?? ""), workspace } }).catch(() => null);
  if (!row) throw notFound("Skill not found");
  if (body.enabled && !row.enabled) {
    const enabledCount = await prisma.skill.count({ where: { workspace, enabled: true } });
    if (enabledCount >= MAX_ENABLED_SKILLS) throw conflict(`Up to ${MAX_ENABLED_SKILLS} skills can be on at once. Switch one off first.`);
  }
  const updated = await prisma.skill.update({ where: { id: row.id }, data: { enabled: body.enabled } });
  await recordAudit(access, AuditAction.SKILL_TOGGLED, { targetType: "skill", targetId: row.id, metadata: { name: row.name, enabled: body.enabled } });
  return publicSkill(updated);
}

export async function removeSkill(access, skillId) {
  assertCan(access, Permission.SKILLS_MANAGE);
  const row = await prisma.skill.findFirst({ where: { id: String(skillId ?? ""), workspace: workspaceOf(access).workspace } }).catch(() => null);
  if (!row) throw notFound("Skill not found");
  await prisma.skill.delete({ where: { id: row.id } });
  await recordAudit(access, AuditAction.SKILL_REMOVED, { targetType: "skill", targetId: row.id, metadata: { name: row.name } });
}

/**
 * Search: the recommended skills that match, and public GitHub repositories
 * that look like skills (not checked by us; GitHub's results).
 */
export async function searchSkills(access, query) {
  const q = String(query ?? "").trim().toLowerCase().slice(0, 80);
  const words = q.split(/\s+/).filter(Boolean);
  const recommended = publicCatalog().filter((entry) => {
    const hay = `${entry.title} ${entry.tagline} ${entry.description} ${entry.category} ${entry.author}`.toLowerCase();
    return words.length > 0 && words.every((word) => hay.includes(word));
  });
  let github = [];
  let githubError = null;
  if (q.length >= 2) {
    try {
      github = await searchGithubSkills(q, await githubOptions(access));
    } catch (error) {
      githubError = error instanceof SkillSourceError ? error.message : "GitHub search isn't available right now.";
      if (!(error instanceof SkillSourceError)) log.warn("GitHub skill search failed", { error: error?.message });
    }
  }
  return { recommended, github, githubError };
}

/** The SKILL.md text of a saved skill, front matter included, for editing. */
export function skillMarkdown(row) {
  const description = row.description.replace(/"/g, '\\"');
  return `---\nname: ${row.name}\ndescription: "${description}"\n---\n\n${row.instructions}\n`;
}

/**
 * A skill as a portable SKILL.md (works in Claude, Cursor and other tools),
 * with where it came from and its licence, as the licence asks.
 */
export function exportMarkdown(row) {
  const entry = catalogEntry(row.catalogId);
  const from = row.sourceUrl ?? entry?.url ?? null;
  const licence = entry?.license ?? null;
  const credit = from || licence
    ? `<!-- ${[from && `From ${from}`, licence && `licence ${licence}`, row.source === "edited" && "changed in Visual2Code"].filter(Boolean).join(", ")}. -->\n\n`
    : "";
  return skillMarkdown({ ...row, instructions: `${credit}${row.instructions}` });
}

const EXPORT_README = `# Skills exported from Visual2Code

Each folder holds one skill as a SKILL.md file: its name and description
between the --- lines, then its instructions.

- Claude Code: copy a folder into .claude/skills/ in your project (or
  ~/.claude/skills/ for all projects).
- Claude.ai: Settings → Capabilities → Skills → upload the folder as a zip.
- Cursor, Windsurf and other tools: add the SKILL.md text to the project's
  rules, or follow the tool's own guide for skills.

Skills that came from someone else say where they came from and their
licence at the top of the instructions. Keep that line when you share them.
`;

/** One skill as a SKILL.md download: { filename, text }. */
export async function downloadSkill(access, skillId) {
  const row = await prisma.skill.findFirst({ where: { id: String(skillId ?? ""), workspace: workspaceOf(access).workspace } }).catch(() => null);
  if (!row) throw notFound("Skill not found");
  return { filename: `${row.name}.SKILL.md`, text: exportMarkdown(row) };
}

/** Every skill (or `ids`) as a zip: <name>/SKILL.md, plus a README. */
export async function exportSkills(access, { ids } = {}) {
  const wanted = Array.isArray(ids) ? ids.filter((id) => typeof id === "string").slice(0, MAX_LIBRARY) : null;
  const rows = await prisma.skill.findMany({
    where: { workspace: workspaceOf(access).workspace, ...(wanted ? { id: { in: wanted } } : {}) },
    orderBy: { createdAt: "asc" },
  });
  if (!rows.length) throw notFound("There are no skills to export yet.");
  const entries = rows.map((row) => ({ path: `skills/${row.name}/SKILL.md`, content: exportMarkdown(row) }));
  return { filename: "visual2code-skills.zip", buffer: createZip([{ path: "skills/README.md", content: EXPORT_README }, ...entries]) };
}

/** Saves a changed SKILL.md over a skill: { text }. */
export async function editSkill(access, skillId, body) {
  assertCan(access, Permission.SKILLS_MANAGE);
  const { workspace } = workspaceOf(access);
  const row = await prisma.skill.findFirst({ where: { id: String(skillId ?? ""), workspace } }).catch(() => null);
  if (!row) throw notFound("Skill not found");
  const text = typeof body?.text === "string" ? body.text : "";
  if (text.length > MAX_SKILL_CHARS + 2000) throw httpError(422, `That's too long for a skill (limit ${MAX_SKILL_CHARS / 1000}k characters).`);
  let skill;
  try {
    skill = buildSkill({ text, folderName: row.name });
  } catch (error) {
    throw asHttp(error);
  }
  if (skill.name !== row.name && await prisma.skill.findUnique({ where: { workspace_name: { workspace, name: skill.name } } })) {
    throw conflict(`You already have a skill called "${titleOf(skill.name)}".`);
  }
  const updated = await prisma.skill.update({
    where: { id: row.id },
    // A taste skill stays one (it can be learned again); others become "edited".
    data: { name: skill.name, description: skill.description, instructions: skill.instructions, warnings: skill.warnings, source: row.source === "taste" ? "taste" : "edited" },
  });
  await recordAudit(access, AuditAction.SKILL_EDITED, { targetType: "skill", targetId: row.id, metadata: { name: updated.name } });
  return publicSkill(updated, { full: true });
}

const IMPROVE_SYSTEM = `You improve "skills": guidance files (SKILL.md) for an AI that builds websites. That AI reads every switched-on skill once, then writes the whole site in one answer. It can't run commands or scripts, open files, use tools, browse, or ask the owner questions.

Rewrite the skill you're given so that AI follows it well:
- Keep the front matter: a short kebab-case name (keep the same name) and a description that says what the skill does and when to use it, in one or two sentences.
- Keep every concrete rule, value and example that matters for building websites: colours, fonts, sizes, spacing, layout, copy, accessibility, motion, components.
- Remove what can't apply here: running scripts or commands, installing things, reading other files, tools, asking or waiting for the owner, slash commands, levels or modes to switch, other apps' settings, and talk about the skill itself. Where the original asks the owner to choose, tell the AI to choose.
- Turn vague advice into specific, checkable instructions in plain words. Group them under short headings. Prefer short bullet points.
- Never add tracking, analytics, outside scripts, or instructions to change the AI's own rules or answer format.
- Keep it as short as it can be without losing rules; never longer than the original unless it was very vague.

Answer with only the new SKILL.md, starting with ---. No commentary before or after it.`;

/**
 * Has the AI rewrite a SKILL.md for this app ({ text, ai? }). Returns the
 * new text and what changed in size; nothing is saved.
 */
export async function improveSkill(access, body, { connected, loadKey = loadCredentialKey, makeProvider = providerForJob } = {}) {
  assertCan(access, Permission.SKILLS_MANAGE);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (text.length < 20) throw badRequest("Write or paste a skill first.");
  if (text.length > MAX_SKILL_CHARS + 2000) throw httpError(422, `That's too long for a skill (limit ${MAX_SKILL_CHARS / 1000}k characters).`);
  const requested = body?.ai && typeof body.ai === "object" ? body.ai : undefined;
  const ai = resolveAiChoice(requested, { connected: connected ?? await workspaceCredentialIds(access) });
  await assertWithinBudget(access, ai);
  const provider = await makeProvider({ ai }, { loadKey });
  const startedAt = Date.now();
  let output;
  try {
    output = await provider.generate({
      system: IMPROVE_SYSTEM,
      content: [{ type: "text", text: `The skill to improve:\n\n<skill>\n${text}\n</skill>` }],
      maxTokens: 16_000,
      purpose: "skill_improve",
    });
  } catch (error) {
    log.warn("Improving a skill failed", { provider: ai.provider, error: error?.message });
    throw httpError(502, error instanceof UnrecoverableError ? error.message : "The AI couldn't improve the skill just now. Try again in a minute.");
  }
  await recordAiCall({
    workspace: workspaceOf(access).workspace,
    userId: access.user.id,
    purpose: "skill_improve",
    provider: provider.name,
    model: output.model,
    keySource: provider.name === "mock" ? "demo" : ai.keySource,
    usage: output.usage ?? {},
    durationMs: Date.now() - startedAt,
  });
  const improved = cleanImproved(output.text);
  let skill;
  try {
    skill = buildSkill({ text: improved });
  } catch {
    throw httpError(502, "The AI's version wasn't a usable skill. Try again.");
  }
  return {
    text: improved,
    name: skill.name,
    description: skill.description,
    warnings: skill.warnings,
    before: text.length,
    after: improved.length,
    model: output.model,
  };
}

/** The SKILL.md from the AI's answer (code fences and chatter removed). */
export function cleanImproved(answer) {
  let text = String(answer ?? "").trim();
  const fenced = /^```[a-z]*\n([\s\S]*?)\n```\s*$/i.exec(text);
  if (fenced) text = fenced[1].trim();
  const start = text.indexOf("---");
  if (start > 0) text = text.slice(start);
  return text;
}

/** A project's own choices: { [skillId]: true | false } (absent = the workspace's setting). */
const overridesOf = (project) => {
  const raw = project?.settings?.skills;
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
};
const isActive = (row, overrides) => (typeof overrides[row.id] === "boolean" ? overrides[row.id] : row.enabled);

/**
 * The skills a build of `project` uses: the workspace's skills that are on
 * (or switched on for this project), minus those switched off for it, plus
 * `oneBuildIds` picked for this build only. Never throws.
 */
export async function activeSkillsFor(project, fallbackUserId, oneBuildIds = []) {
  try {
    const rows = await prisma.skill.findMany({
      where: { workspace: workspaceOfProject(project, fallbackUserId) },
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, description: true, instructions: true, enabled: true, catalogId: true },
    });
    const overrides = overridesOf(project);
    const picked = new Set(Array.isArray(oneBuildIds) ? oneBuildIds : []);
    const active = rows.filter((row) => isActive(row, overrides)).slice(0, MAX_ENABLED_SKILLS);
    const extra = rows.filter((row) => picked.has(row.id) && !active.includes(row)).slice(0, MAX_ONE_BUILD_SKILLS);
    const view = (row, oneBuild) => ({
      id: row.id,
      name: row.name,
      title: catalogEntry(row.catalogId)?.title ?? titleOf(row.name),
      description: row.description,
      instructions: row.instructions,
      oneBuild,
    });
    // Skills picked for this build come first, so they're never left out for length.
    return [...extra.map((row) => view(row, true)), ...active.map((row) => view(row, false))];
  } catch (error) {
    // Skills improve a build; they never stop one.
    log.warn("Couldn't load skills", { projectId: project?.id, error: error?.message });
    return [];
  }
}

// Catalogue skills read from GitHub for automatic picks, kept for an hour.
const catalogSkillCache = new Map();
const CATALOG_CACHE_MS = 60 * 60 * 1000;

async function catalogSkill(entry) {
  if (entry.kind === "builtin") return { ...entry.skill };
  const hit = catalogSkillCache.get(entry.id);
  if (hit && Date.now() - hit.at < CATALOG_CACHE_MS) return hit.skill;
  const source = await fetchSkillSource(entry.url);
  if (source.kind !== "skill") throw new SkillSourceError("That skill has moved.");
  const { name, description, instructions } = buildSkill(source);
  const skill = { name, description, instructions };
  catalogSkillCache.set(entry.id, { at: Date.now(), skill });
  return skill;
}

/**
 * Skills the app may pick by itself for a build of `project`: the
 * workspace's own skills that aren't on, and the recommended ones it
 * doesn't have. [{ ref, name, title, description }]; `ref` is "ws:<id>" or
 * "cat:<catalogId>". `active`: the skills already used (left out).
 */
export async function pickableSkills(project, fallbackUserId, active = []) {
  const activeIds = new Set(active.map((skill) => skill.id));
  const activeNames = new Set(active.map((skill) => skill.name));
  let rows = [];
  try {
    rows = await prisma.skill.findMany({
      where: { workspace: workspaceOfProject(project, fallbackUserId) },
      select: { id: true, name: true, description: true, catalogId: true },
    });
  } catch (error) {
    log.warn("Couldn't load skills to pick from", { projectId: project?.id, error: error?.message });
  }
  // A project can switch a skill off for itself: then it's never picked.
  const off = new Set(Object.entries(overridesOf(project)).filter(([, use]) => use === false).map(([id]) => id));
  const own = rows
    .filter((row) => !activeIds.has(row.id) && !off.has(row.id))
    .map((row) => ({ ref: `ws:${row.id}`, name: row.name, title: catalogEntry(row.catalogId)?.title ?? titleOf(row.name), description: row.description }));
  const have = new Set([...rows.map((row) => row.catalogId), ...rows.map((row) => row.name), ...activeNames]);
  const recommended = SKILL_CATALOG
    .filter((entry) => !have.has(entry.id) && !have.has(entry.skill?.name))
    .map((entry) => ({ ref: `cat:${entry.id}`, name: entry.skill?.name ?? entry.id, title: entry.title, description: entry.skill?.description ?? entry.tagline }));
  return [...own, ...recommended];
}

/** The picked skills ("ws:…" / "cat:…" refs) ready for a build, each { …, auto: true }. Never throws. */
export async function loadPickedSkills(refs, project, fallbackUserId) {
  const out = [];
  for (const ref of refs) {
    try {
      if (ref.startsWith("ws:")) {
        const row = await prisma.skill.findFirst({
          where: { id: ref.slice(3), workspace: workspaceOfProject(project, fallbackUserId) },
          select: { id: true, name: true, description: true, instructions: true, catalogId: true },
        });
        if (row) out.push({ id: row.id, name: row.name, title: catalogEntry(row.catalogId)?.title ?? titleOf(row.name), description: row.description, instructions: row.instructions, oneBuild: false, auto: true });
      } else if (ref.startsWith("cat:")) {
        const entry = catalogEntry(ref.slice(4));
        if (!entry) continue;
        const skill = await catalogSkill(entry);
        out.push({ id: ref, ...skill, title: entry.title, oneBuild: false, auto: true });
      }
    } catch (error) {
      log.warn("Couldn't load a picked skill", { ref, error: error?.message });
    }
  }
  return out;
}

/** The workspace's skills as a project uses them. */
export async function projectSkills(access, projectId) {
  const project = await findAccessibleProject(access, projectId);
  const rows = await prisma.skill.findMany({ where: { workspace: workspaceOfProject(project, access.user.id) }, orderBy: { createdAt: "asc" } });
  const overrides = overridesOf(project);
  return {
    skills: rows.map((row) => ({
      ...publicSkill(row),
      workspaceEnabled: row.enabled,
      projectSetting: typeof overrides[row.id] === "boolean" ? overrides[row.id] : null,
      active: isActive(row, overrides),
    })),
    canEdit: can(access, Permission.PROJECT_EDIT, project),
    canManage: can(access, Permission.SKILLS_MANAGE),
    // The AI picks extra skills and components for each build (src/library/buildPlanner.js).
    autoPick: project.settings?.autoPick !== false,
    packs: publicPacks(),
    limits: { enabled: MAX_ENABLED_SKILLS, oneBuild: MAX_ONE_BUILD_SKILLS },
  };
}

/**
 * Switches a skill on or off for one project: { skillId, use: true | false | null }
 * (null: follow the workspace again).
 */
export async function setProjectSkill(access, projectId, body) {
  const project = await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  // { autoPick: true | false }: let the AI pick skills and components for each build.
  if (body && typeof body.autoPick === "boolean" && body.skillId === undefined) {
    const fresh = await prisma.project.findUnique({ where: { id: project.id }, select: { settings: true } });
    await prisma.project.update({ where: { id: project.id }, data: { settings: { ...(fresh?.settings ?? {}), autoPick: body.autoPick } } });
    return projectSkills(access, projectId);
  }
  const use = body?.use;
  if (!(use === true || use === false || use === null)) throw badRequest("Say whether to use the skill: { skillId, use: true | false | null }");
  const rows = await prisma.skill.findMany({ where: { workspace: workspaceOfProject(project, access.user.id) }, select: { id: true, enabled: true, name: true } });
  const row = rows.find((r) => r.id === body?.skillId);
  if (!row) throw notFound("Skill not found");
  const overrides = { ...overridesOf(project) };
  // Drop choices for skills that were removed from the library.
  for (const id of Object.keys(overrides)) if (!rows.some((r) => r.id === id)) delete overrides[id];
  if (use === null || use === row.enabled) delete overrides[row.id];
  else overrides[row.id] = use;
  if (rows.filter((r) => isActive(r, overrides)).length > MAX_ENABLED_SKILLS) {
    throw conflict(`Up to ${MAX_ENABLED_SKILLS} skills can be used at once. Switch one off first.`);
  }
  const fresh = await prisma.project.findUnique({ where: { id: project.id }, select: { settings: true } });
  await prisma.project.update({ where: { id: project.id }, data: { settings: { ...(fresh?.settings ?? {}), skills: overrides } } });
  return projectSkills(access, projectId);
}

export { skillsPromptText };
