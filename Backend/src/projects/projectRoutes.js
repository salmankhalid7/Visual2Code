import express, { Router } from "express";
import { env } from "../env.js";
import { requireUser } from "../auth/currentUser.js";
import { jsonBody } from "../lib/jsonBody.js";
import {
  createProject,
  getAssetContent,
  getProject,
  getVersion,
  listProjects,
  listVersions,
  saveManualVersion,
  startGeneration,
  uploadAsset,
} from "./projectService.js";

const router = Router();

router.use(requireUser);

// Save hand-edited code: { "baseVersionId": "...", "files": { "src/App.jsx": "..." } }
// A whole project's code is bigger than the default body limit, so this route
// parses its own body and is registered before the router-wide parser.
router.post("/:projectId/versions", jsonBody("2mb"), async (req, res) => {
  res.status(201).json({ data: await saveManualVersion(req.user, req.params.projectId, req.body) });
});

router.use(jsonBody());

router.post("/", async (req, res) => {
  res.status(201).json({ data: await createProject(req.user, req.body) });
});

router.get("/", async (req, res) => {
  res.json({ data: await listProjects(req.user) });
});

router.get("/:projectId", async (req, res) => {
  res.json({ data: await getProject(req.user, req.params.projectId) });
});

// Upload one reference image as the raw request body, e.g.
//   curl -X POST --data-binary @shot.png -H "Content-Type: image/png" \
//        -H "X-File-Name: shot.png" ".../projects/<id>/assets?label=desktop"
router.post(
  "/:projectId/assets",
  express.raw({ type: ["image/*", "application/octet-stream"], limit: env.maxUploadBytes }),
  async (req, res) => {
    const asset = await uploadAsset(req.user, req.params.projectId, {
      buffer: req.body,
      originalName: req.get("X-File-Name"),
      label: req.query.label,
    });
    res.status(201).json({ data: asset });
  },
);

router.get("/:projectId/assets/:assetId/content", async (req, res) => {
  const { asset, buffer } = await getAssetContent(req.user, req.params.projectId, req.params.assetId);
  res.set({
    "Content-Type": asset.mimeType,
    "Cache-Control": "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
  });
  res.send(buffer);
});

// Start a generation from uploaded images and/or a prompt:
//   { "assetIds": ["<asset id>"], "prompt": "optional instructions" }
router.post("/:projectId/generations", async (req, res) => {
  const { job, created } = await startGeneration(
    req.user,
    req.params.projectId,
    req.body,
    req.get("Idempotency-Key"),
  );
  res.status(created ? 202 : 200).json({ data: job });
});

router.get("/:projectId/versions", async (req, res) => {
  res.json({ data: await listVersions(req.user, req.params.projectId) });
});

// `latest` or a version ID; includes every file's contents.
router.get("/:projectId/versions/:versionId", async (req, res) => {
  res.json({ data: await getVersion(req.user, req.params.projectId, req.params.versionId) });
});

export default router;
