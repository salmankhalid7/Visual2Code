import express, { Router } from "express";
import { checkDesign } from "../compare/designCheckService.js";
import { addBlock, listBlocks } from "../forms/blocks.js";
import { businessOptions, startFromBusiness } from "./businessSite.js";
import { startTranslation, translationLanguages } from "./translate.js";
import { getStats, setStatsEnabled } from "../stats/statsService.js";
import { suggestDesign } from "../suggest/suggestService.js";
import { listTimelapse, versionFrame } from "../timelapse/timelapseService.js";
import { heartbeat, leave } from "../live/presenceService.js";
import { forgetFigmaToken, figmaStatus, importFigma } from "../figma/figmaService.js";
import { applyBrand, brandFromLogo, getBrand, removeBrand, saveBrand } from "../brand/brandService.js";
import { projectSkills, setProjectSkill } from "../skills/skillService.js";
import { checkSkills } from "../skills/skillAi.js";
import { startTask } from "../lib/backgroundTask.js";
import { taskOwner } from "../skills/skillRoutes.js";
import { fillPlaceholders, listImages, recordPhotoUse, replaceImage, searchProjectPhotos } from "../photos/photoService.js";
import { dribbbleReferencesForProject } from "../dribbble/dribbbleService.js";
import { deleteSubmission, listSubmissions, markSubmission, setFormEmails } from "../forms/formService.js";
import { addPayButton, addProduct, connectStripe, disconnectStripe, getPayments, listOrders, refreshStripe, removeProduct, updateProduct } from "../payments/paymentService.js";
import { deleteComment, listComments, setCommentResolved, setLinkComments } from "./feedbackService.js";
import { env } from "../env.js";
import { accessFrom } from "../auth/currentUser.js";
import { jsonBody } from "../lib/jsonBody.js";
import {
  archiveProject,
  captureWebsiteReferences,
  cancelProjectGeneration,
  createProject,
  exportVersion,
  getAssetContent,
  getPdfPage,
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
  updateAsset,
  deleteAsset,
} from "./projectService.js";
import {
  createShareLink,
  duplicateProject,
  getShareLink,
  listDeletedProjects,
  restoreProject,
  revokeShareLink,
} from "./lifecycleService.js";
import { createProjectGithubRouter } from "../github/githubRoutes.js";
import { createProjectDeployRouter } from "../deploy/deployRoutes.js";
import { getComparison, getRunFiles, listComparisons, mixRuns, startComparison, startOptions, useRun } from "../compare/compareService.js";

const pass = (req, res, next) => next();

/**
 * Project routes. `limits` holds the stricter rate limits for the expensive
 * actions (see app.js); each defaults to no extra limit.
 */
export function createProjectRouter({ generationLimit = pass, uploadLimit = pass, exportLimit = pass, githubLimit = pass, publishLimit = pass, photoLimit = pass } = {}) {
  const router = Router();

  // Save hand-edited code: { "baseVersionId": "...", "files": { "src/App.jsx": "..." } }
  // A whole project's code is bigger than the default body limit, so this route
  // parses its own body and is registered before the router-wide parser.
  router.post("/:projectId/versions", jsonBody("2mb"), async (req, res) => {
    res.status(201).json({ data: await saveManualVersion(accessFrom(req), req.params.projectId, req.body) });
  });

  router.use(jsonBody());

  // GitHub: link a repository, push, pull (src/github/).
  router.use("/:projectId/github", createProjectGithubRouter({ githubLimit }));
  // Publishing as a live website on Vercel (src/deploy/).
  router.use("/:projectId/deployments", createProjectDeployRouter({ publishLimit }));

  router.post("/", async (req, res) => {
    res.status(201).json({ data: await createProject(accessFrom(req), req.body) });
  });

  router.get("/", async (req, res) => {
    res.json({ data: await listProjects(accessFrom(req)) });
  });

  // Deleted projects the caller may bring back (before /:projectId, which would match "deleted").
  // The ready-made blocks a site can get (before /:projectId, like /deleted).
  router.get("/blocks", (req, res) => {
    res.json({ data: listBlocks() });
  });
  // One-click translations: the languages to pick from.
  // Whether Figma is connected for this workspace (src/figma/).
  router.get("/figma", async (req, res) => {
    res.json({ data: await figmaStatus(accessFrom(req)) });
  });
  router.delete("/figma", async (req, res) => {
    await forgetFigmaToken(accessFrom(req));
    res.status(204).end();
  });
  router.get("/languages", (req, res) => {
    res.json({ data: translationLanguages() });
  });
  // "Start from your business": the kinds of business and styles to pick from.
  router.get("/business-options", (req, res) => {
    res.json({ data: businessOptions() });
  });

  router.get("/deleted", async (req, res) => {
    res.json({ data: await listDeletedProjects(accessFrom(req)) });
  });

  router.post("/:projectId/restore", async (req, res) => {
    res.json({ data: await restoreProject(accessFrom(req), req.params.projectId) });
  });

  // A copy in the same workspace: { "name": "optional" }.
  router.post("/:projectId/duplicate", uploadLimit, async (req, res) => {
    res.status(201).json({ data: await duplicateProject(accessFrom(req), req.params.projectId, req.body ?? {}) });
  });

  // The read-only share link: see it, turn it on ({ "renew": true } for a new one), turn it off.
  router.get("/:projectId/share", async (req, res) => {
    res.json({ data: await getShareLink(accessFrom(req), req.params.projectId) });
  });
  router.post("/:projectId/share", async (req, res) => {
    res.json({ data: await createShareLink(accessFrom(req), req.params.projectId, req.body ?? {}) });
  });
  router.delete("/:projectId/share", async (req, res) => {
    await revokeShareLink(accessFrom(req), req.params.projectId);
    res.status(204).end();
  });

  router.get("/:projectId", async (req, res) => {
    res.json({ data: await getProject(accessFrom(req), req.params.projectId) });
  });

  // Delete a project (soft delete). In a team: admins and the creator only.
  router.delete("/:projectId", async (req, res) => {
    await archiveProject(accessFrom(req), req.params.projectId);
    res.status(204).end();
  });

  // Upload one file as the raw request body, e.g. a reference image:
  //   curl -X POST --data-binary @shot.png -H "Content-Type: image/png" \
  //        -H "X-File-Name: shot.png" ".../projects/<id>/assets?label=desktop"
  // or, with ?purpose=site, an image, font or file for the site itself
  // (served at /assets/<fileName>). The type is read from the bytes.
  router.post(
    "/:projectId/assets",
    uploadLimit,
    express.raw({ type: () => true, limit: Math.max(env.maxUploadBytes, env.maxSiteFileBytes) }),
    async (req, res) => {
      const asset = await uploadAsset(accessFrom(req), req.params.projectId, {
        buffer: req.body,
        originalName: req.get("X-File-Name"),
        label: req.query.label,
        purpose: req.query.purpose ?? "reference",
      });
      res.status(201).json({ data: asset });
    },
  );

  // Ready-made blocks (contact form, booking, menu…), added by an AI edit.
  // Real photos instead of placeholders (src/photos/).
  router.get("/:projectId/photos", async (req, res) => {
    res.json({ data: await listImages(accessFrom(req), req.params.projectId, req.query.versionId) });
  });
  router.get("/:projectId/photos/search", photoLimit, async (req, res) => {
    res.json({ data: await searchProjectPhotos(accessFrom(req), req.params.projectId, req.query) });
  });
  router.post("/:projectId/photos/fill", photoLimit, async (req, res) => {
    res.status(201).json({ data: await fillPlaceholders(accessFrom(req), req.params.projectId, req.body) });
  });
  router.post("/:projectId/photos/used", async (req, res) => {
    res.status(201).json({ data: await recordPhotoUse(accessFrom(req), req.params.projectId, req.body) });
  });
  router.post("/:projectId/photos/replace", async (req, res) => {
    res.status(201).json({ data: await replaceImage(accessFrom(req), req.params.projectId, req.body) });
  });
  // Version time-lapse (src/timelapse/): every version as a picture, played in order.
  router.get("/:projectId/timelapse", async (req, res) => {
    res.json({ data: await listTimelapse(accessFrom(req), req.params.projectId) });
  });
  router.get("/:projectId/versions/:versionId/frame", async (req, res) => {
    const { buffer, mimeType } = await versionFrame(accessFrom(req), req.params.projectId, req.params.versionId);
    res.set({ "Content-Type": mimeType, "Cache-Control": "private, max-age=86400" }).send(buffer);
  });
  // Live collaboration (src/live/): heartbeats from open workspaces.
  router.post("/:projectId/presence", async (req, res) => {
    res.json({ data: await heartbeat(accessFrom(req), req.params.projectId, req.body) });
  });
  router.post("/:projectId/presence/leave", async (req, res) => {
    await leave(accessFrom(req), req.params.projectId, req.body);
    res.status(204).end();
  });
  // Skills for this project (src/skills/): the workspace's library, each
  // used, not used, or following the workspace. PUT { skillId, use }.
  router.get("/:projectId/skills", async (req, res) => {
    res.json({ data: await projectSkills(accessFrom(req), req.params.projectId) });
  });
  router.put("/:projectId/skills", async (req, res) => {
    res.json({ data: await setProjectSkill(accessFrom(req), req.params.projectId, req.body) });
  });
  // { versionId?, ai?, refresh? }: does the version follow its skills?
  // In the background (202 { taskId }; the result at GET /skills/tasks/:taskId).
  router.post("/:projectId/skill-check", generationLimit, async (req, res) => {
    const access = accessFrom(req);
    res.status(202).json({ data: await startTask(taskOwner(access), "skill_check", () => checkSkills(access, req.params.projectId, req.body)) });
  });

  // Brand kit (src/brand/): colours and fonts from a logo, used by the AI from then on.
  router.get("/:projectId/brand", async (req, res) => {
    res.json({ data: await getBrand(accessFrom(req), req.params.projectId) });
  });
  router.post("/:projectId/brand/from-logo", exportLimit, async (req, res) => {
    res.json({ data: await brandFromLogo(accessFrom(req), req.params.projectId, req.body) });
  });
  router.put("/:projectId/brand", async (req, res) => {
    res.json({ data: await saveBrand(accessFrom(req), req.params.projectId, req.body) });
  });
  router.delete("/:projectId/brand", async (req, res) => {
    await removeBrand(accessFrom(req), req.params.projectId);
    res.status(204).end();
  });
  router.post("/:projectId/brand/apply", generationLimit, async (req, res) => {
    const { job, created } = await applyBrand(accessFrom(req), req.params.projectId, req.body);
    res.status(created ? 202 : 200).json({ data: job });
  });
  // AI design suggestions for a version (src/suggest/): one short AI call.
  router.post("/:projectId/suggestions", generationLimit, async (req, res) => {
    res.json({ data: await suggestDesign(accessFrom(req), req.params.projectId, req.body) });
  });
  // Visitor stats of the published site (src/stats/).
  router.get("/:projectId/stats", async (req, res) => {
    res.json({ data: await getStats(accessFrom(req), req.params.projectId, req.query) });
  });
  router.put("/:projectId/stats", async (req, res) => {
    res.json({ data: await setStatsEnabled(accessFrom(req), req.params.projectId, req.body) });
  });
  router.post("/:projectId/translate", generationLimit, async (req, res) => {
    const { job, created } = await startTranslation(accessFrom(req), req.params.projectId, req.body);
    res.status(created ? 202 : 200).json({ data: job });
  });
  router.post("/:projectId/from-business", generationLimit, async (req, res) => {
    const { job, created } = await startFromBusiness(accessFrom(req), req.params.projectId, req.body);
    res.status(created ? 202 : 200).json({ data: job });
  });
  router.post("/:projectId/blocks", generationLimit, async (req, res) => {
    const { job, created } = await addBlock(accessFrom(req), req.params.projectId, req.body);
    res.status(created ? 202 : 200).json({ data: job });
  });

  // Messages from the site's forms (the Inbox).
  router.get("/:projectId/submissions", async (req, res) => {
    res.json({ data: await listSubmissions(accessFrom(req), req.params.projectId, { form: req.query.form, before: req.query.before }) });
  });
  router.patch("/:projectId/submissions/:submissionId", async (req, res) => {
    res.json({ data: await markSubmission(accessFrom(req), req.params.projectId, req.params.submissionId, req.body) });
  });
  router.delete("/:projectId/submissions/:submissionId", async (req, res) => {
    await deleteSubmission(accessFrom(req), req.params.projectId, req.params.submissionId);
    res.status(204).end();
  });
  router.put("/:projectId/forms/email", async (req, res) => {
    res.json({ data: await setFormEmails(accessFrom(req), req.params.projectId, req.body) });
  });

  // Feedback left on the share link.
  router.get("/:projectId/comments", async (req, res) => {
    res.json({ data: await listComments(accessFrom(req), req.params.projectId, { status: req.query.status }) });
  });
  router.patch("/:projectId/comments/:commentId", async (req, res) => {
    res.json({ data: await setCommentResolved(accessFrom(req), req.params.projectId, req.params.commentId, req.body) });
  });
  router.delete("/:projectId/comments/:commentId", async (req, res) => {
    await deleteComment(accessFrom(req), req.params.projectId, req.params.commentId);
    res.status(204).end();
  });
  router.patch("/:projectId/share", async (req, res) => {
    await setLinkComments(accessFrom(req), req.params.projectId, req.body);
    res.status(204).end();
  });

  // Start from a website: { "url": "example.com" } -> screenshots (desktop, mobile) as references.
  // Figma import (src/figma/): frames as reference pictures with their exact text, colours and fonts.
  router.post("/:projectId/assets/from-figma", uploadLimit, async (req, res) => {
    res.status(201).json({ data: await importFigma(accessFrom(req), req.params.projectId, req.body) });
  });

  // "From Dribbble" (src/dribbble/): the best matching designs as reference pictures, for "Borrow the feel".
  router.post("/:projectId/assets/from-dribbble", uploadLimit, async (req, res) => {
    res.status(201).json({ data: await dribbbleReferencesForProject(accessFrom(req), req.params.projectId, req.body) });
  });

  router.post("/:projectId/assets/from-website", uploadLimit, async (req, res) => {
    res.status(201).json({ data: await captureWebsiteReferences(accessFrom(req), req.params.projectId, req.body) });
  });

  // Change a file's description, or a font's family, weight and style:
  //   { "label": "Brand Sans", "weight": 700, "style": "normal" }
  router.patch("/:projectId/assets/:assetId", async (req, res) => {
    const asset = await updateAsset(accessFrom(req), req.params.projectId, req.params.assetId, req.body);
    res.json({ data: asset });
  });

  router.delete("/:projectId/assets/:assetId", async (req, res) => {
    await deleteAsset(accessFrom(req), req.params.projectId, req.params.assetId);
    res.status(204).end();
  });

  // A picture of one page of a reference PDF.
  router.get("/:projectId/assets/:assetId/pages/:number", async (req, res) => {
    const buffer = await getPdfPage(accessFrom(req), req.params.projectId, req.params.assetId, req.params.number);
    res.set({ "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" });
    res.send(buffer);
  });

  router.get("/:projectId/assets/:assetId/content", async (req, res) => {
    const { asset, buffer } = await getAssetContent(accessFrom(req), req.params.projectId, req.params.assetId);
    res.set({
      "Content-Type": asset.mimeType,
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
      // Opened directly, a file (an SVG, say) can't run anything here.
      "Content-Security-Policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; sandbox",
      "Content-Disposition": `inline; filename="${(asset.fileName ?? "file").replace(/[^\w.-]/g, "_")}"`,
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
  // Payments on the site (src/payments/): Stripe Connect, what's for sale, orders.
  router.get("/:projectId/payments", async (req, res) => {
    res.json({ data: await getPayments(accessFrom(req), req.params.projectId) });
  });
  router.post("/:projectId/payments/connect", async (req, res) => {
    res.json({ data: await connectStripe(accessFrom(req), req.params.projectId) });
  });
  router.post("/:projectId/payments/refresh", async (req, res) => {
    res.json({ data: await refreshStripe(accessFrom(req), req.params.projectId) });
  });
  router.delete("/:projectId/payments/connect", async (req, res) => {
    res.json({ data: await disconnectStripe(accessFrom(req), req.params.projectId) });
  });
  router.post("/:projectId/payments/products", async (req, res) => {
    res.status(201).json({ data: await addProduct(accessFrom(req), req.params.projectId, req.body) });
  });
  router.patch("/:projectId/payments/products/:productId", async (req, res) => {
    res.json({ data: await updateProduct(accessFrom(req), req.params.projectId, req.params.productId, req.body) });
  });
  router.delete("/:projectId/payments/products/:productId", async (req, res) => {
    await removeProduct(accessFrom(req), req.params.projectId, req.params.productId);
    res.status(204).end();
  });
  router.post("/:projectId/payments/products/:productId/button", generationLimit, async (req, res) => {
    res.status(202).json({ data: await addPayButton(accessFrom(req), req.params.projectId, req.params.productId, req.body) });
  });
  router.get("/:projectId/payments/orders", async (req, res) => {
    res.json({ data: await listOrders(accessFrom(req), req.params.projectId, { all: req.query.all === "1" }) });
  });

  // "3 options": { prompt, baseVersionId?, assetIds?, ai? }; then use one, or mix two.
  router.post("/:projectId/options", generationLimit, async (req, res) => {
    res.status(202).json({ data: await startOptions(accessFrom(req), req.params.projectId, req.body) });
  });
  router.post("/:projectId/comparisons/:comparisonId/mix", generationLimit, async (req, res) => {
    res.status(202).json({ data: await mixRuns(accessFrom(req), req.params.projectId, req.params.comparisonId, req.body) });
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
  // "Does it match?": the version next to its design, a score and where they differ.
  router.post("/:projectId/versions/:versionId/design-check", exportLimit, async (req, res) => {
    res.json({ data: await checkDesign(accessFrom(req), req.params.projectId, req.params.versionId, req.body) });
  });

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
