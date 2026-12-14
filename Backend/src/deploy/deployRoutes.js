import { Router } from "express";
import { accessFrom } from "../auth/currentUser.js";
import { jsonBody } from "../lib/jsonBody.js";
import { env } from "../env.js";
import { completeVercelOAuth, connectVercel, disconnectVercel, getDeploymentLog, getProjectDeployments, getVercelStatus, publishProject, startVercelOAuth } from "./deployService.js";
import { addDomain, checkDomain, listDomains, removeDomain } from "./domainService.js";

const pass = (req, res, next) => next();

const STATE_COOKIE = "v2c_vercel_state";

function cookieValue(req, name) {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

/**
 * Where Vercel sends the browser after the user installs the integration. It
 * has no session of ours, so it's public: the signed state (from the address,
 * or from the cookie set when the flow started) says who began it. It always
 * ends by sending the browser back to the app with the outcome in the address.
 */
export function createVercelCallbackRouter() {
  const router = Router();
  router.get("/", async (req, res) => {
    const query = (name) => (typeof req.query[name] === "string" ? req.query[name] : null);
    const { returnTo, result } = await completeVercelOAuth({
      code: query("code"),
      state: query("state") ?? cookieValue(req, STATE_COOKIE),
      error: query("error"),
    });
    const separator = returnTo.includes("?") ? "&" : "?";
    res
      .set("Cache-Control", "no-store")
      .append("Set-Cookie", `${STATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`)
      .redirect(302, `${env.appUrl}${returnTo}${separator}vercel=${result}`);
  });
  return router;
}

/** The connected Vercel account: /vercel/… */
export function createVercelRouter() {
  const router = Router();
  router.use(jsonBody());

  router.get("/", async (req, res) => {
    res.json({ data: await getVercelStatus(accessFrom(req)) });
  });

  // { "returnTo": "/projects/…" }: the Vercel address to send the user to, to install the integration.
  router.post("/connect", async (req, res) => {
    const { url, state } = startVercelOAuth(accessFrom(req), { returnTo: req.body?.returnTo });
    const secure = env.appUrl.startsWith("https:") ? "; Secure" : "";
    res.append("Set-Cookie", `${STATE_COOKIE}=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);
    res.json({ data: { url } });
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

  // The site's own domains (www.mybakery.com).
  router.get("/domains", async (req, res) => {
    res.json({ data: await listDomains(accessFrom(req), req.params.projectId) });
  });
  router.post("/domains", async (req, res) => {
    res.status(201).json({ data: await addDomain(accessFrom(req), req.params.projectId, req.body) });
  });
  router.post("/domains/:domain/check", async (req, res) => {
    res.json({ data: await checkDomain(accessFrom(req), req.params.projectId, req.params.domain) });
  });
  router.delete("/domains/:domain", async (req, res) => {
    await removeDomain(accessFrom(req), req.params.projectId, req.params.domain);
    res.status(204).end();
  });

  router.get("/:deploymentId/log", async (req, res) => {
    res.json({ data: await getDeploymentLog(accessFrom(req), req.params.projectId, req.params.deploymentId) });
  });

  return router;
}
