import express, { Router } from "express";
import { env } from "../env.js";
import { accessFrom } from "../auth/currentUser.js";
import { jsonBody } from "../lib/jsonBody.js";
import {
  archiveProject,
  cancelProjectGeneration,
  createProject,
  exportVersion,
  getAssetContent,
  getProject,
  getSeoSettings,
  getVersionAudit,
  getVersion,
  listProjects,
  listVersions,
  restoreVersion,
  saveManualVersion,
  saveSeoSettings,
  setProjectStack,
  startGeneration,
  uploadAsset,
} from "./projectService.js";
import { getComparison, getRunFiles, listComparisons, startComparison, useRun } from "../compare/compareService.js";

const pass = (req, res, next) => next();

/**
 * Project routes. `limits` holds the stricter rate limits for the expensive
 * actions (see app.js); each defaults to no extra limit.
 */
export function createProjectRouter({ generationLimit = pass, uploadLimit = pass, exportLimit = pass } = {}) {
  const router = Router();

  // Save hand-edited code: { "baseVersionId": "...", "files": { "src/App.jsx": "..." } }
  // A whole project's code is bigger than the default body limit, so this route
  // parses its own body and is registered before the router-wide parser.
  router.post("/:projectId/versions", jsonBody("2mb"), async (req, res) => {
    res.status(201).json({ data: await saveManualVersion(accessFrom(req), req.params.projectId, req.body) });
  });

  router.use(jsonBody());

  router.post("/", async (req, res) => {
    res.status(201).json({ data: await createProject(accessFrom(req), req.body) });
  });

  router.get("/", async (req, res) => {
    res.json({ data: await listProjects(accessFrom(req)) });
  });

  router.get("/:projectId", async (req, res) => {
    res.json({ data: await getProject(accessFrom(req), req.params.projectId) });
  });

  // Delete a project (soft delete). In a team: admins and the creator only.
  router.delete("/:projectId", async (req, res) => {
    await archiveProject(accessFrom(req), req.params.projectId);
    res.status(204).end();
  });

  // Upload one reference image as the raw request body, e.g.
  //   curl -X POST --data-binary @shot.png -H "Content-Type: image/png" \
  //        -H "X-File-Name: shot.png" ".../projects/<id>/assets?label=desktop"
  router.post(
    "/:projectId/assets",
    uploadLimit,
    express.raw({ type: ["image/*", "application/octet-stream"], limit: env.maxUploadBytes }),
    async (req, res) => {
      const asset = await uploadAsset(accessFrom(req), req.params.projectId, {
        buffer: req.body,
        originalName: req.get("X-File-Name"),
        label: req.query.label,
      });
      res.status(201).json({ data: asset });
    },
  );

  router.get("/:projectId/assets/:assetId/content", async (req, res) => {
    const { asset, buffer } = await getAssetContent(accessFrom(req), req.params.projectId, req.params.assetId);
    res.set({
      "Content-Type": asset.mimeType,
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    });
    res.send(buffer);
  });

  // Start a generation from uploaded images and/or a prompt:
  //   { "assetIds": ["<asset id>"], "prompt": "optional instructions" }
  router.post("/:projectId/generations", generationLimit, async (req, res) => {
    const { job, created } = await startGeneration(
      accessFrom(req),
      req.params.projectId,
      req.body,
      req.get("Idempotency-Key"),
    );
    res.status(created ? 202 : 200).json({ data: job });
  });

  // Change the stack of a project with no version yet: { "stack": "html" } ("auto", "react"…).
  router.put("/:projectId/stack", async (req, res) => {
    res.json({ data: await setProjectStack(accessFrom(req), req.params.projectId, req.body) });
  });

  // SEO settings: { siteName, title, description, url, language,
  // businessType, socialImageUrl, themeColor, phone, address }.
  router.get("/:projectId/seo", async (req, res) => {
    res.json({ data: await getSeoSettings(accessFrom(req), req.params.projectId) });
  });
  router.put("/:projectId/seo", async (req, res) => {
    res.json({ data: await saveSeoSettings(accessFrom(req), req.params.projectId, req.body) });
  });

  // AI comparisons: the same request to 2-4 AIs side by side.
  //   { "assetIds": [...], "prompt": "...", "models": [{ "provider": "anthropic", "model": "claude-opus-5-5" }, ...] }
  router.post("/:projectId/comparisons", generationLimit, async (req, res) => {
    res.status(202).json({ data: await startComparison(accessFrom(req), req.params.projectId, req.body) });
  });
  router.get("/:projectId/comparisons", async (req, res) => {
    res.json({ data: await listComparisons(accessFrom(req), req.params.projectId) });
  });
  router.get("/:projectId/comparisons/:comparisonId", async (req, res) => {
    res.json({ data: await getComparison(accessFrom(req), req.params.projectId, req.params.comparisonId) });
  });
  router.get("/:projectId/comparisons/:comparisonId/runs/:jobId/files", async (req, res) => {
    res.json({ data: await getRunFiles(accessFrom(req), req.params.projectId, req.params.comparisonId, req.params.jobId) });
  });
  // Make a finished run the project's newest version.
  router.post("/:projectId/comparisons/:comparisonId/runs/:jobId/use", async (req, res) => {
    res.status(201).json({ data: await useRun(accessFrom(req), req.params.projectId, req.params.comparisonId, req.params.jobId) });
  });

  // Stop a generation that is waiting or running.
  router.post("/:projectId/generations/:jobId/cancel", async (req, res) => {
    res.json({ data: await cancelProjectGeneration(accessFrom(req), req.params.projectId, req.params.jobId) });
  });

  router.get("/:projectId/versions", async (req, res) => {
    res.json({ data: await listVersions(accessFrom(req), req.params.projectId) });
  });

  // `latest` or a version ID; includes every file's contents.
  router.get("/:projectId/versions/:versionId", async (req, res) => {
    res.json({ data: await getVersion(accessFrom(req), req.params.projectId, req.params.versionId) });
  });

  // SEO / accessibility / speed score of a version (or `latest`). May render
  // the page once, so it shares the export limit.
  router.get("/:projectId/versions/:versionId/audit", exportLimit, async (req, res) => {
    res.json({ data: await getVersionAudit(accessFrom(req), req.params.projectId, req.params.versionId) });
  });

  // Make an older version current again; creates a new ROLLBACK version.
  router.post("/:projectId/versions/:versionId/restore", async (req, res) => {
    res.status(201).json({ data: await restoreVersion(accessFrom(req), req.params.projectId, req.params.versionId) });
  });

  // Download a version (or `latest`) as a runnable Vite project ZIP.
  router.get("/:projectId/versions/:versionId/export", exportLimit, async (req, res) => {
    const { filename, buffer } = await exportVersion(accessFrom(req), req.params.projectId, req.params.versionId);
    res.set({
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    });
    res.send(buffer);
  });

  return router;
}
