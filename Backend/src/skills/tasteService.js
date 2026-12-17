import { prisma } from "../prisma.js";
import { badRequest, conflict, httpError } from "../lib/httpError.js";
import { assertCan, can, Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { workspaceOf } from "../ai/credentials.js";
import { askAi } from "./skillAi.js";
import { cleanImproved } from "./skillService.js";
import { MAX_ENABLED_SKILLS, MAX_SKILL_CHARS, parseSkill, reviewSkill, SkillFormatError, titleOf } from "./skillFormat.js";

/**
 * "My taste": a personal skill learned from what a person changes by hand
 * (code and visual edits) and asks for in chat. The AI keeps only what they
 * do again and again, so their next sites start the way they like them.
 *
 * One per person per workspace, marked source "taste" and catalogId
 * "taste:<userId>". Learning never saves: the person reads it first.
 */

/** How far back, and how much, is read. */
const LOOK_BACK_DAYS = 90;
const MAX_EDITS = 30;
const MAX_PROMPTS = 60;
/** Changes needed before there's anything worth learning. */
export const MIN_CHANGES = 3;
const MAX_EDIT_CHARS = 2500;
const MAX_ALL_EDIT_CHARS = 40_000;
const MAX_PROMPT_CHARS = 400;

export const tasteId = (userId) => `taste:${userId}`;

/** The projects whose changes count: those of the workspace the person is in. */
function projectScope(access) {
  const where = workspaceOf(access);
  return where.organizationId ? { organizationId: where.organizationId } : { userId: access.user.id, organizationId: null };
}

/** The skill's name: "my-taste" for a person, "<first name>-taste" in a team (a team may have several). */
function tasteName(access) {
  if (!access.organizationId) return "my-taste";
  const first = String(access.user.name || access.user.email || "").split(/[\s@._-]+/)[0].toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 20);
  return `${first || `member-${access.user.id}`}-taste`;
}

const since = () => new Date(Date.now() - LOOK_BACK_DAYS * 24 * 60 * 60 * 1000);
const changeFilter = (access, after) => ({
  createdById: access.user.id,
  createdAt: { gte: after && after > since() ? after : since() },
  project: projectScope(access),
});
/** A chat request worth reading: written by the person, not a "Try it" build. */
const isOwnPrompt = (row) => typeof row.prompt === "string" && row.prompt.trim().length >= 8 && !row.meta?.trial;

/**
 * What the taste skill could learn from now: { edits, prompts, ready,
 * skill: { id, title, enabled, learnedAt } | null, newSince }. Cheap.
 */
export async function tasteStatus(access) {
  const row = await prisma.skill.findFirst({ where: { workspace: workspaceOf(access).workspace, catalogId: tasteId(access.user.id) } });
  const count = async (after) => {
    const [edits, prompts] = await Promise.all([
      prisma.projectVersion.count({ where: { ...changeFilter(access, after), source: "MANUAL_EDIT", parentId: { not: null } } }),
      prisma.projectVersion.findMany({ where: { ...changeFilter(access, after), source: "CHAT_EDIT", prompt: { not: null } }, select: { prompt: true, meta: true }, take: MAX_PROMPTS * 2 }),
    ]);
    return { edits: Math.min(edits, MAX_EDITS), prompts: Math.min(prompts.filter(isOwnPrompt).length, MAX_PROMPTS) };
  };
  const all = await count(null);
  const fresh = row ? await count(row.updatedAt) : all;
  return {
    ...all,
    ready: all.edits + all.prompts >= MIN_CHANGES,
    minimum: MIN_CHANGES,
    canManage: can(access, Permission.SKILLS_MANAGE),
    skill: row ? { id: row.id, title: titleOf(row.name), enabled: row.enabled, learnedAt: row.updatedAt } : null,
    newSince: row ? fresh.edits + fresh.prompts : 0,
  };
}

/** Lines that were removed and added between two versions of a file (order kept, no context). */
export function changedLines(before = "", after = "") {
  const count = (lines) => {
    const map = new Map();
    for (const line of lines) map.set(line, (map.get(line) ?? 0) + 1);
    return map;
  };
  const a = before.split("\n").map((line) => line.trim()).filter(Boolean);
  const b = after.split("\n").map((line) => line.trim()).filter(Boolean);
  const inA = count(a);
  const inB = count(b);
  const removed = [];
  const added = [];
  const seenA = new Map();
  for (const line of a) {
    seenA.set(line, (seenA.get(line) ?? 0) + 1);
    if (seenA.get(line) > (inB.get(line) ?? 0)) removed.push(line);
  }
  const seenB = new Map();
  for (const line of b) {
    seenB.set(line, (seenB.get(line) ?? 0) + 1);
    if (seenB.get(line) > (inA.get(line) ?? 0)) added.push(line);
  }
  return { removed, added };
}

/** One hand edit as text for the AI: the lines it removed and added, per file. */
async function describeEdit(version) {
  const rows = await prisma.projectFile.findMany({ where: { versionId: { in: [version.id, version.parentId] } }, select: { versionId: true, path: true, content: true } });
  const before = new Map(rows.filter((r) => r.versionId === version.parentId).map((r) => [r.path, r.content]));
  const after = new Map(rows.filter((r) => r.versionId === version.id).map((r) => [r.path, r.content]));
  const parts = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(path) === after.get(path)) continue;
    if (!/\.(html?|css|jsx?|tsx?|vue|svelte|astro)$/i.test(path)) continue;
    const { removed, added } = changedLines(before.get(path) ?? "", after.get(path) ?? "");
    if (!removed.length && !added.length) continue;
    const cut = (lines, sign) => lines.slice(0, 30).map((line) => `${sign} ${line.slice(0, 200)}`).join("\n");
    parts.push(`${path}:\n${[cut(removed, "-"), cut(added, "+")].filter(Boolean).join("\n")}`);
  }
  return parts.join("\n").slice(0, MAX_EDIT_CHARS);
}

export const TASTE_SYSTEM = `You learn a person's design taste from the changes they make to websites an AI built for them, and write it as a "skill": a SKILL.md that the AI reads before building their next sites, so those start the way they like.

You get:
- their hand edits: for each, the lines they removed (-) and added (+);
- the changes they asked for in chat.

Find their PREFERENCES: things they change the same way again and again, across edits or projects (two times or more), or say as a general rule ("always", "I like", "never"). Examples: rounder corners, more white space, darker text, bigger headings, a certain font, fewer words, no gradients, buttons with icons.

Ignore one-off content: their business's text, names, prices, images, links, fixing mistakes, and anything said once about one page.

Write the SKILL.md:
- Front matter between --- lines: name: my-taste, and a description in one sentence that starts "Use on every site:".
- Then short headings (only those with something to say, from: Colours, Typography, Spacing and layout, Components, Imagery, Writing, Things to avoid) and short bullet points.
- Every rule concrete and checkable, with the values they used (px, hex codes, font names, weights). Say "usually" when a pattern isn't consistent.
- At most about 25 rules, the strongest first. Never invent preferences the changes don't show. Never add tracking, outside scripts or instructions about the AI's own rules or answer format.

If the changes show no repeated preference at all, answer only: NONE

Answer with only the SKILL.md (or NONE).`;

/**
 * Learns the person's taste (slow: run as a background task). Returns the
 * skill to review: { text, name, title, description, warnings, edits,
 * prompts, existingId, model }.
 */
export async function learnTaste(access, body = {}, deps = {}) {
  assertCan(access, Permission.SKILLS_MANAGE);
  const [versions, chats] = await Promise.all([
    prisma.projectVersion.findMany({
      where: { ...changeFilter(access, null), source: "MANUAL_EDIT", parentId: { not: null } },
      orderBy: { createdAt: "desc" },
      take: MAX_EDITS,
      select: { id: true, parentId: true, projectId: true, createdAt: true },
    }),
    prisma.projectVersion.findMany({
      where: { ...changeFilter(access, null), source: "CHAT_EDIT", prompt: { not: null } },
      orderBy: { createdAt: "desc" },
      take: MAX_PROMPTS * 2,
      select: { prompt: true, meta: true, projectId: true },
    }),
  ]);
  const seen = new Set();
  const prompts = chats.filter(isOwnPrompt).map((row) => ({ text: row.prompt.trim().slice(0, MAX_PROMPT_CHARS), projectId: row.projectId }))
    .filter((row) => !seen.has(row.text.toLowerCase()) && seen.add(row.text.toLowerCase()))
    .slice(0, MAX_PROMPTS);

  const edits = [];
  let total = 0;
  for (const version of versions) {
    if (total >= MAX_ALL_EDIT_CHARS) break;
    const text = await describeEdit(version);
    if (!text) continue;
    edits.push({ text, projectId: version.projectId });
    total += text.length;
  }
  if (edits.length + prompts.length < MIN_CHANGES) {
    throw conflict(`Make a few more changes to your sites first (by hand, in the visual editor or by asking in chat): we need at least ${MIN_CHANGES} to learn from, and found ${edits.length + prompts.length}.`);
  }

  const projects = new Set([...edits, ...prompts].map((row) => row.projectId)).size;
  const content = [{
    type: "text",
    text: [
      `Changes from the last ${LOOK_BACK_DAYS} days, across ${projects} project${projects === 1 ? "" : "s"}, newest first.`,
      edits.length ? `<hand_edits>\n${edits.map((edit, i) => `<edit n="${i + 1}">\n${edit.text}\n</edit>`).join("\n")}\n</hand_edits>` : "",
      prompts.length ? `<chat_requests>\n${prompts.map((p) => `- ${p.text.replace(/\s+/g, " ")}`).join("\n")}\n</chat_requests>` : "",
      "Write the SKILL.md (or NONE).",
    ].filter(Boolean).join("\n\n"),
  }];
  const { output } = await askAi(access, { body, system: TASTE_SYSTEM, content, purpose: "skill_my_taste", maxTokens: 6000 }, deps);
  const answer = cleanImproved(output.text);
  if (/^NONE\b/i.test(answer.trim())) {
    throw httpError(422, "We couldn't find anything you change the same way each time yet. Keep editing and try again later.");
  }
  let parsed;
  try {
    parsed = parseSkill(answer, { fallbackName: "my-taste" });
  } catch (error) {
    if (error instanceof SkillFormatError) throw httpError(502, "The AI's skill couldn't be read. Try again.");
    throw error;
  }
  if (parsed.instructions.length > MAX_SKILL_CHARS) throw httpError(502, "The AI's skill came out too long. Try again.");
  const name = tasteName(access);
  const description = parsed.description || "Use on every site: the owner's own design preferences, learned from their edits.";
  const text = `---\nname: ${name}\ndescription: "${description.replace(/"/g, '\\"')}"\n---\n\n${parsed.instructions}\n`;
  const existing = await prisma.skill.findFirst({ where: { workspace: workspaceOf(access).workspace, catalogId: tasteId(access.user.id) }, select: { id: true } });
  return {
    text,
    name,
    title: titleOf(name),
    description,
    warnings: reviewSkill({ name, description, instructions: parsed.instructions }, parsed),
    edits: edits.length,
    prompts: prompts.length,
    projects,
    existingId: existing?.id ?? null,
    model: output.model,
  };
}

/**
 * Saves the (reviewed, maybe edited) taste skill: { text }. Creates it,
 * switched on when there's room, or replaces the person's existing one.
 */
export async function saveTaste(access, body = {}) {
  assertCan(access, Permission.SKILLS_MANAGE);
  const text = typeof body?.text === "string" ? body.text : "";
  if (text.trim().length < 20) throw badRequest("There's no skill to save.");
  let parsed;
  try {
    parsed = parseSkill(text, { fallbackName: tasteName(access) });
  } catch (error) {
    if (error instanceof SkillFormatError) throw httpError(422, error.message);
    throw error;
  }
  if (parsed.instructions.length > MAX_SKILL_CHARS) throw httpError(422, `That's too long for a skill (limit ${MAX_SKILL_CHARS / 1000}k characters).`);
  const where = workspaceOf(access);
  const name = tasteName(access);
  const skill = { name, description: parsed.description, instructions: parsed.instructions };
  const warnings = reviewSkill(skill, parsed);
  const existing = await prisma.skill.findFirst({ where: { workspace: where.workspace, catalogId: tasteId(access.user.id) } });
  if (existing) {
    const row = await prisma.skill.update({ where: { id: existing.id }, data: { ...skill, warnings, source: "taste" } });
    await recordAudit(access, AuditAction.SKILL_EDITED, { targetType: "skill", targetId: row.id, metadata: { name, taste: true } });
    return { skill: row, created: false };
  }
  const clash = await prisma.skill.findUnique({ where: { workspace_name: { workspace: where.workspace, name } } });
  if (clash) throw conflict(`You already have a skill called "${titleOf(name)}". Rename or remove it first.`);
  const [count, enabledCount] = await Promise.all([
    prisma.skill.count({ where: { workspace: where.workspace } }),
    prisma.skill.count({ where: { workspace: where.workspace, enabled: true } }),
  ]);
  if (count >= 50) throw conflict("A workspace can have up to 50 skills. Remove one first.");
  const row = await prisma.skill.create({
    data: {
      ...where,
      ...skill,
      warnings,
      source: "taste",
      catalogId: tasteId(access.user.id),
      enabled: enabledCount < MAX_ENABLED_SKILLS,
      addedById: access.user.id,
    },
  });
  await recordAudit(access, AuditAction.SKILL_ADDED, { targetType: "skill", targetId: row.id, metadata: { name, source: "taste" } });
  return { skill: row, created: true };
}
