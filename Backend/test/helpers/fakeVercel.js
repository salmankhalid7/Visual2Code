import http from "node:http";
import { createHash } from "node:crypto";

/**
 * A small stand-in for Vercel's REST API: accounts by token, file uploads
 * checked against their SHA-1, and deployments that move from QUEUED to
 * BUILDING to READY as they're asked about (or to ERROR when a file contains
 * the text FAIL_BUILD). `requests` records every call.
 */
export async function startFakeVercel({ users = {}, port = 0 } = {}) {
  const uploaded = new Map();
  const deployments = new Map();
  const projects = new Map();
  const requests = [];
  let counter = 0;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url, "http://fake");
      const body = Buffer.concat(chunks);
      requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams) });
      const send = (status, json) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(json === undefined ? "" : JSON.stringify(json));
      };
      const user = users[(req.headers.authorization ?? "").replace(/^Bearer /, "")];
      if (!user) return send(401, { error: { code: "forbidden", message: "Not authorized" } });
      const parts = url.pathname.split("/").filter(Boolean);

      if (req.method === "GET" && url.pathname === "/v2/user") return send(200, { user: { id: user.id, username: user.username, name: user.name ?? null } });

      if (req.method === "POST" && url.pathname === "/v2/files") {
        const digest = req.headers["x-vercel-digest"];
        if (createHash("sha1").update(body).digest("hex") !== digest) return send(400, { error: { code: "bad_request", message: "Digest is not valid" } });
        uploaded.set(digest, body);
        return send(200, {});
      }

      if (req.method === "POST" && url.pathname === "/v13/deployments") {
        const input = JSON.parse(body.toString("utf8"));
        const missing = (input.files ?? []).filter((file) => !uploaded.has(file.sha));
        if (missing.length) return send(400, { error: { code: "missing_files", message: `Missing files: ${missing.map((f) => f.file).join(", ")}` } });
        if (!input.projectSettings?.framework) return send(400, { error: { code: "bad_request", message: "projectSettings is required" } });
        const id = `dpl_${++counter}`;
        const fails = input.files.some((file) => uploaded.get(file.sha).toString("utf8").includes("FAIL_BUILD"));
        const deployment = { id, name: input.name, input, polls: 0, fails, state: "QUEUED" };
        deployments.set(id, deployment);
        projects.set(input.name, { name: input.name, alias: [] });
        return send(200, { id, url: `${input.name}-${counter}.vercel.app`, readyState: "QUEUED", inspectorUrl: `https://vercel.com/inspect/${id}`, alias: [] });
      }

      if (parts[0] === "v13" && parts[1] === "deployments" && parts[2] && req.method === "GET") {
        const deployment = deployments.get(parts[2]);
        if (!deployment) return send(404, { error: { code: "not_found", message: "Deployment not found" } });
        deployment.polls += 1;
        deployment.state = deployment.polls < 2 ? "BUILDING" : deployment.fails ? "ERROR" : "READY";
        if (deployment.state === "READY") projects.get(deployment.name).alias = [{ domain: `${deployment.name}.vercel.app`, environment: "production" }];
        return send(200, {
          id: deployment.id, url: `${deployment.name}-1.vercel.app`, readyState: deployment.state, inspectorUrl: `https://vercel.com/inspect/${deployment.id}`,
          errorMessage: deployment.state === "ERROR" ? "Command \"npm run build\" exited with 1" : null, alias: [],
        });
      }

      if (parts[0] === "v3" && parts[2] && parts[3] === "events") {
        const deployment = deployments.get(parts[2]);
        if (!deployment) return send(404, { error: { code: "not_found", message: "Deployment not found" } });
        return send(200, [
          { type: "command", text: "npm run build" },
          { type: "stdout", text: "vite v7 building for production" },
          ...(deployment.fails ? [{ type: "stderr", text: "\u001b[31mError: Could not resolve ./Missing.jsx\u001b[39m", level: "error" }] : [{ type: "stdout", text: "built in 1.2s" }]),
          { type: "deployment-state", text: "ignored" },
        ]);
      }

      if (req.method === "GET" && parts[0] === "v9" && parts[1] === "projects" && parts[2]) {
        const project = projects.get(decodeURIComponent(parts[2]));
        return project ? send(200, project) : send(404, { error: { code: "not_found", message: "Project not found" } });
      }
      return send(404, { error: { code: "not_found", message: "Unknown route" } });
    });
  });
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests, uploaded, deployments, projects,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
