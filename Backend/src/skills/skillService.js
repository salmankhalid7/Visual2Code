import { prisma } from "../prisma.js";
import { badRequest, conflict, httpError, notFound } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { assertCan, can, Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { workspaceOf } from "../ai/credentials.js";
import { catalogEntry, publicCatalog, SKILL_CATALOG } from "./skillCatalog.js";
import { MAX_ENABLED_SKILLS, MAX_SKILL_CHARS, parseSkill, reviewSkill, SkillFormatError, skillsPromptText, titleOf, withExtraFiles } from "./skillFormat.js";
import { fetchSkillSource, searchGithubSkills, SkillSourceError } from "./skillSource.js";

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
    ...(full ? { instructions: row.instructions } : {}),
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

async function saveSkill(access, skill, { source, sourceUrl = null, catalogId = null }) {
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
      enabled: enabledCount < MAX_ENABLED_SKILLS && skill.warnings.every((w) => w.id === "scripts" || w.id === "long"),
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
    canManage: can(access, Permission.SKILLS_MANAGE),
    limits: { enabled: MAX_ENABLED_SKILLS, library: MAX_LIBRARY },
  };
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
  if (entry.kind === "builtin") {
    const skill = { ...entry.skill, warnings: [] };
    return saveSkill(access, skill, { source: "recommended", catalogId: entry.id });
  }
  let source;
  try {
    source = await fetchSkillSource(entry.url);
    if (source.kind !== "skill") throw new SkillSourceError("That skill has moved. Try again later.");
    return await saveSkill(access, buildSkill(source), { source: "recommended", sourceUrl: entry.url, catalogId: entry.id });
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
    const source = await fetchSkillSource(body?.url);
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
    source = await fetchSkillSource(body?.url);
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
  return saveSkill(access, skill, { source: "pasted" });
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
      github = await searchGithubSkills(q);
    } catch (error) {
      githubError = error instanceof SkillSourceError ? error.message : "GitHub search isn't available right now.";
      if (!(error instanceof SkillSourceError)) log.warn("GitHub skill search failed", { error: error?.message });
    }
  }
  return { recommended, github, githubError };
}

/** The switched-on skills of a workspace ("u:1" / "o:<uuid>"), for the AI. */
export async function enabledSkillsFor(workspace) {
  try {
    const rows = await prisma.skill.findMany({
      where: { workspace, enabled: true },
      orderBy: { createdAt: "asc" },
      take: MAX_ENABLED_SKILLS,
      select: { name: true, description: true, instructions: true },
    });
    return rows;
  } catch (error) {
    // Skills improve a build; they never stop one.
    log.warn("Couldn't load skills", { workspace, error: error?.message });
    return [];
  }
}

export { skillsPromptText };
