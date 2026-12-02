import { Router } from "express";
import { accessFrom } from "../auth/currentUser.js";
import { jsonBody } from "../lib/jsonBody.js";
import { connectVercel, disconnectVercel, getDeploymentLog, getProjectDeployments, getVercelStatus, publishProject } from "./deployService.js";

const pass = (req, res, next) => next();

/** The connected Vercel account: /vercel/… */
export function createVercelRouter() {
  const router = Router();
  router.use(jsonBody());

  router.get("/", async (req, res) => {
    res.json({ data: await getVercelStatus(accessFrom(req)) });
  });

  // { "token": "…", "teamId": "team_…" (optional) }
  router.put("/token", async (req, res) => {
    res.json({ data: await connectVercel(accessFrom(req), req.body) });
  });

  router.delete("/", async (req, res) => {
    await disconnectVercel(accessFrom(req));
    res.status(204).end();
  });

  return router;
}

/** A project's website: /projects/:projectId/deployments/… */
export function createProjectDeployRouter({ publishLimit = pass } = {}) {
  const router = Router({ mergeParams: true });

  router.get("/", async (req, res) => {
    res.json({ data: await getProjectDeployments(accessFrom(req), req.params.projectId) });
  });

  // Publish the latest version; returns the new deployment, which is then followed with GET /.
  router.post("/", publishLimit, async (req, res) => {
    res.status(202).json({ data: await publishProject(accessFrom(req), req.params.projectId) });
  });

  router.get("/:deploymentId/log", async (req, res) => {
    res.json({ data: await getDeploymentLog(accessFrom(req), req.params.projectId, req.params.deploymentId) });
  });

  return router;
}
