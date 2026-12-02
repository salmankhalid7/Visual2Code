import { Router } from "express";
import { env } from "../env.js";
import { accessFrom } from "../auth/currentUser.js";
import { jsonBody } from "../lib/jsonBody.js";
import {
  backupProject,
  changeBranch,
  completeOAuth,
  connectWithToken,
  createRepositoryForProject,
  disconnectGithub,
  getGithubStatus,
  getProjectGithub,
  importRepository,
  linkRepository,
  listBranches,
  listOwners,
  listRepositories,
  pullProject,
  pushProject,
  setAutoPush,
  startOAuth,
  unlinkRepository,
} from "./githubService.js";

const pass = (req, res, next) => next();

/**
 * Where GitHub sends the browser after the user authorises Visual2Code. It
 * has no session of ours, so it's public: the signed state says who started
 * it (oauthState.js). It always ends by sending the browser back to the app
 * with the outcome in the address, never with an error page.
 */
export function createGithubCallbackRouter() {
  const router = Router();
  router.get("/", async (req, res) => {
    const { returnTo, result } = await completeOAuth({
      code: typeof req.query.code === "string" ? req.query.code : null,
      state: typeof req.query.state === "string" ? req.query.state : null,
      error: typeof req.query.error === "string" ? req.query.error : null,
    });
    const separator = returnTo.includes("?") ? "&" : "?";
    res.set("Cache-Control", "no-store").redirect(302, `${env.appUrl}${returnTo}${separator}github=${result}`);
  });
  return router;
}

/** The connected account, browsing GitHub, and importing: /github/… */
export function createGithubRouter({ githubLimit = pass } = {}) {
  const router = Router();
  router.use(jsonBody());

  router.get("/", async (req, res) => {
    res.json({ data: await getGithubStatus(accessFrom(req)) });
  });

  // { "returnTo": "/projects/…" }: the address to send the user to, to authorise.
  router.post("/connect", async (req, res) => {
    res.json({ data: startOAuth(accessFrom(req), { returnTo: req.body?.returnTo }) });
  });

  // { "token": "ghp_…" }: connect with a personal access token instead.
  router.put("/token", async (req, res) => {
    res.json({ data: await connectWithToken(accessFrom(req), req.body?.token) });
  });

  router.delete("/", async (req, res) => {
    await disconnectGithub(accessFrom(req));
    res.status(204).end();
  });

  router.get("/owners", async (req, res) => {
    res.json({ data: await listOwners(accessFrom(req)) });
  });

  router.get("/repos", async (req, res) => {
    res.json({ data: await listRepositories(accessFrom(req), { page: Number(req.query.page) || 1 }) });
  });

  router.get("/repos/:owner/:repo/branches", async (req, res) => {
    res.json({ data: await listBranches(accessFrom(req), req.params.owner, req.params.repo) });
  });

  // { "owner": "…", "repo": "…", "branch": "main", "name": "My site" }
  router.post("/import", githubLimit, async (req, res) => {
    res.status(201).json({ data: await importRepository(accessFrom(req), req.body) });
  });

  return router;
}

/** A project's repository: /projects/:projectId/github/… */
export function createProjectGithubRouter({ githubLimit = pass } = {}) {
  const router = Router({ mergeParams: true });

  router.get("/", async (req, res) => {
    res.json({ data: await getProjectGithub(accessFrom(req), req.params.projectId) });
  });

  // { "name": "my-site", "description": "…", "private": true, "owner": "an-org" }
  router.post("/create", githubLimit, async (req, res) => {
    res.status(201).json({ data: await createRepositoryForProject(accessFrom(req), req.params.projectId, req.body) });
  });

  // { "owner": "…", "repo": "…", "branch": "main", "createBranch": false }
  router.post("/link", githubLimit, async (req, res) => {
    res.status(201).json({ data: await linkRepository(accessFrom(req), req.params.projectId, req.body) });
  });

  // { "branch": "dev", "create": true }
  router.put("/branch", githubLimit, async (req, res) => {
    res.json({ data: await changeBranch(accessFrom(req), req.params.projectId, req.body) });
  });

  router.delete("/", async (req, res) => {
    await unlinkRepository(accessFrom(req), req.params.projectId);
    res.status(204).end();
  });

  // One click: a private repository named after the project, pushed, and kept up to date.
  router.post("/backup", githubLimit, async (req, res) => {
    res.json({ data: await backupProject(accessFrom(req), req.params.projectId, req.body) });
  });

  // { "enabled": true }: push every new version automatically.
  router.put("/auto", async (req, res) => {
    res.json({ data: await setAutoPush(accessFrom(req), req.params.projectId, req.body) });
  });

  // { "message": "…", "resolution": "overwrite" }
  router.post("/push", githubLimit, async (req, res) => {
    res.json({ data: await pushProject(accessFrom(req), req.params.projectId, req.body) });
  });

  // { "resolution": "github" }
  router.post("/pull", githubLimit, async (req, res) => {
    res.json({ data: await pullProject(accessFrom(req), req.params.projectId, req.body) });
  });

  return router;
}
