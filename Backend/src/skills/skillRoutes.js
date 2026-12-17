import { Router } from "express";
import { accessFrom } from "../auth/currentUser.js";
import {
  addFromUrl,
  addPasted,
  addRecommended,
  downloadSkill,
  exportSkills,
  editSkill,
  getSkill,
  improveSkill,
  listSkills,
  previewFromUrl,
  removeSkill,
  searchSkills,
  updateSkill,
  usePack,
} from "./skillService.js";
import { skillFromWebsite } from "./skillAi.js";
import { getTask, startTask } from "../lib/backgroundTask.js";
import { learnTaste, saveTaste, tasteStatus } from "./tasteService.js";

/** Who may read a task's result: the person who started it. */
export const taskOwner = (access) => `u:${access.user.id}`;

/**
 * Mounted at /skills (signed in). Anyone in the workspace may look; changes
 * need skills:manage (personal owner or team admin). `fetchLimit` limits
 * what reaches GitHub or other websites.
 */
export function createSkillRouter({ fetchLimit = (req, res, next) => next(), improveLimit = (req, res, next) => next() } = {}) {
  const router = Router();

  router.get("/", async (req, res) => {
    res.json({ data: await listSkills(accessFrom(req)) });
  });

  // ?q=landing page: recommended matches and GitHub repositories.
  router.get("/search", fetchLimit, async (req, res) => {
    res.json({ data: await searchSkills(accessFrom(req), req.query.q) });
  });

  // { url }: read a link without saving it.
  router.post("/preview", fetchLimit, async (req, res) => {
    res.json({ data: await previewFromUrl(accessFrom(req), req.body) });
  });

  // { id } of a recommended skill, { url }, or { text } of a SKILL.md.
  router.post("/", fetchLimit, async (req, res) => {
    const access = accessFrom(req);
    const body = req.body ?? {};
    let skill;
    if (typeof body.id === "string") skill = await addRecommended(access, body);
    else if (typeof body.url === "string") skill = await addFromUrl(access, body);
    else skill = await addPasted(access, body);
    res.status(201).json({ data: skill });
  });

  // { text, ai? }: the AI rewrites a SKILL.md for this app (not saved).
  // Slow AI work runs in the background: 202 { taskId }, then GET /tasks/:taskId.
  router.post("/improve", improveLimit, async (req, res) => {
    const access = accessFrom(req);
    res.status(202).json({ data: await startTask(taskOwner(access), "skill_improve", () => improveSkill(access, req.body)) });
  });

  // { url, ai? }: the AI writes a skill from a website's look (not saved).
  router.post("/from-website", fetchLimit, improveLimit, async (req, res) => {
    const access = accessFrom(req);
    res.status(202).json({ data: await startTask(taskOwner(access), "skill_from_website", () => skillFromWebsite(access, req.body)) });
  });

  // A background task's state: { status: "running" | "done" | "failed", data?, error? }.
  router.get("/tasks/:taskId", async (req, res) => {
    res.json({ data: await getTask(taskOwner(accessFrom(req)), req.params.taskId) });
  });

  // { projectId? }: switch a pack's skills on (adding any the library lacks).
  router.post("/packs/:packId", async (req, res) => {
    res.json({ data: await usePack(accessFrom(req), req.params.packId, req.body) });
  });

  // "My taste": what could be learned now, learning it (background) and saving the reviewed skill.
  router.get("/my-taste", async (req, res) => {
    res.json({ data: await tasteStatus(accessFrom(req)) });
  });
  router.post("/my-taste", improveLimit, async (req, res) => {
    const access = accessFrom(req);
    res.status(202).json({ data: await startTask(taskOwner(access), "skill_my_taste", () => learnTaste(access, req.body)) });
  });
  router.put("/my-taste", async (req, res) => {
    const access = accessFrom(req);
    const { skill, created } = await saveTaste(access, req.body);
    res.status(created ? 201 : 200).json({ data: await getSkill(access, skill.id) });
  });

  // Every skill as a zip of <name>/SKILL.md (?ids=a,b for some).
  router.get("/export", async (req, res) => {
    const ids = typeof req.query.ids === "string" && req.query.ids ? req.query.ids.split(",") : undefined;
    const { filename, buffer } = await exportSkills(accessFrom(req), { ids });
    res.set({ "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" }).send(buffer);
  });

  // One skill as a SKILL.md file.
  router.get("/:skillId/download", async (req, res) => {
    const { filename, text } = await downloadSkill(accessFrom(req), req.params.skillId);
    res.set({ "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" }).send(text);
  });

  router.get("/:skillId", async (req, res) => {
    res.json({ data: await getSkill(accessFrom(req), req.params.skillId) });
  });

  // { enabled: true | false }
  router.patch("/:skillId", async (req, res) => {
    res.json({ data: await updateSkill(accessFrom(req), req.params.skillId, req.body) });
  });

  // { text }: a changed SKILL.md.
  router.put("/:skillId", async (req, res) => {
    res.json({ data: await editSkill(accessFrom(req), req.params.skillId, req.body) });
  });

  router.delete("/:skillId", async (req, res) => {
    await removeSkill(accessFrom(req), req.params.skillId);
    res.status(204).end();
  });

  return router;
}
