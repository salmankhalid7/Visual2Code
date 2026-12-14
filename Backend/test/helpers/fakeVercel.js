import http from "node:http";
import { createHash } from "node:crypto";

/**
 * A small stand-in for Vercel's REST API: accounts by token, file uploads
 * checked against their SHA-1, and deployments that move from QUEUED to
 * BUILDING to READY as they're asked about (or to ERROR when a file contains
 * the text FAIL_BUILD). Like Vercel, a project's clean addresses are listed in
 * `targets.production.alias` and on the ready deployment, not in the
 * project's `alias`. `requests` records every call.
 */
export async function startFakeVercel({ users = {}, port = 0, oauth = null } = {}) {
  // oauth: { clientId, clientSecret, codes: { code: { user, teamId, installationId } }, expiresInSeconds, userLookup: false }
  const expiries = new Map();
  const issued = [];
  const revoked = new Set();
  const exchanges = [];
  const uploaded = new Map();
  const deployments = new Map();
  const projects = new Map();
  const requests = [];
  let counter = 0;
  // Own domains: which are used by someone else on Vercel (need a TXT proof),
  // which have their TXT proof in place, and which have DNS pointing at Vercel.
  const domainControls = { taken: new Set(), provable: new Set(), configured: new Set() };
  const apexOf = (name) => name.split(".").slice(-2).join(".");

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
      if (req.method === "POST" && url.pathname === "/v2/oauth/access_token" && oauth) {
        const form = new URLSearchParams(body.toString("utf8"));
        const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? "");
        const [basicId, basicSecret] = basic ? Buffer.from(basic[1], "base64").toString().split(":") : [];
        const clientId = form.get("client_id") ?? basicId;
        const clientSecret = form.get("client_secret") ?? basicSecret;
        exchanges.push({ grant: form.get("grant_type") ?? "authorization_code", clientId });
        if (clientId !== oauth.clientId || clientSecret !== oauth.clientSecret) return send(401, { error: { code: "invalid_client", message: "bad client" } });
        let grant;
        if (form.get("grant_type") === "client_credentials") {
          grant = Object.values(oauth.codes).find((g) => g.installationId === form.get("installation_id") && !g.uninstalled);
          if (!grant) return send(400, { error: { code: "invalid_grant", message: "no such installation" } });
        } else {
          grant = oauth.codes[form.get("code")];
          if (!grant || grant.used || form.get("redirect_uri") !== oauth.redirectUri) return send(400, { error: { code: "invalid_grant", message: "bad code" } });
          grant.used = true;
        }
        const token = `oauth-${issued.length + 1}-${grant.installationId}`;
        issued.push(token);
        users[token] = grant.user;
        const seconds = oauth.expiresInSeconds ?? 3600;
        expiries.set(token, Date.now() + seconds * 1000);
        return send(200, { token_type: "Bearer", access_token: token, installation_id: grant.installationId, user_id: grant.user.id, team_id: grant.teamId ?? null, expires_in: seconds });
      }
      const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      // A token taken back (the integration was removed): Vercel says 403, not 401.
      if (revoked.has(bearer)) return send(403, { error: { code: "forbidden", message: "Not authorized" } });
      const user = expiries.has(bearer) && expiries.get(bearer) < Date.now() ? null : users[bearer];
      if (!user) return send(401, { error: { code: "forbidden", message: "Not authorized" } });
      const parts = url.pathname.split("/").filter(Boolean);

      if (req.method === "GET" && url.pathname === "/v2/user") {
        if (oauth && bearer.startsWith("oauth-") && oauth.userLookup === false) return send(403, { error: { code: "forbidden", message: "not allowed for integrations" } });
        return send(200, { user: { id: user.id, username: user.username, name: user.name ?? null } });
      }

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
        if (!projects.has(input.name)) {
          projects.set(input.name, { name: input.name, alias: [], targets: { production: { alias: [] } } });
        }
        return send(200, { id, url: `${input.name}-h${counter}-team.vercel.app`, readyState: "QUEUED", inspectorUrl: `https://vercel.com/inspect/${id}`, alias: [] });
      }

      if (parts[0] === "v13" && parts[1] === "deployments" && parts[2] && req.method === "GET") {
        const deployment = deployments.get(parts[2]);
        if (!deployment) return send(404, { error: { code: "not_found", message: "Deployment not found" } });
        deployment.polls += 1;
        deployment.state = deployment.polls < 2 ? "BUILDING" : deployment.fails ? "ERROR" : "READY";
        const clean = [`${deployment.name}.vercel.app`, `${deployment.name}-team.vercel.app`];
        if (deployment.state === "READY") projects.get(deployment.name).targets.production.alias = clean;
        return send(200, {
          id: deployment.id, url: `${deployment.name}-h${deployment.id.slice(4)}-team.vercel.app`, readyState: deployment.state, inspectorUrl: `https://vercel.com/inspect/${deployment.id}`,
          errorMessage: deployment.state === "ERROR" ? "Command \"npm run build\" exited with 1" : null, alias: deployment.state === "READY" ? clean : [],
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

      if (parts[1] === "projects" && parts[2] && parts[3] === "domains") {
        const project = projects.get(decodeURIComponent(parts[2]));
        if (!project) return send(404, { error: { code: "not_found", message: "Project not found" } });
        project.domains ??= [];
        const domainName = parts[4] ? decodeURIComponent(parts[4]) : null;
        if (req.method === "GET" && !domainName) return send(200, { domains: project.domains, pagination: {} });
        if (req.method === "POST" && !domainName) {
          const { name } = JSON.parse(body.toString("utf8"));
          if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(name ?? "")) return send(400, { error: { code: "invalid_domain", message: "Invalid domain name" } });
          if (project.domains.some((d) => d.name === name)) return send(409, { error: { code: "domain_already_in_use", message: "Domain already in use by this project" } });
          const taken = domainControls.taken.has(name);
          const domain = {
            name, apexName: apexOf(name), projectId: project.name, verified: !taken, redirect: null,
            ...(taken ? { verification: [{ type: "TXT", domain: `_vercel.${apexOf(name)}`, value: `vc-domain-verify=${name},abc123`, reason: "pending_domain_verification" }] } : {}),
          };
          project.domains.push(domain);
          return send(200, domain);
        }
        const domain = project.domains.find((d) => d.name === domainName);
        if (!domain) return send(404, { error: { code: "not_found", message: "Domain not found" } });
        if (req.method === "POST" && parts[5] === "verify") {
          if (!domainControls.provable.has(domainName)) return send(400, { error: { code: "missing_txt_record", message: "Domain _vercel TXT record not found" } });
          domain.verified = true;
          delete domain.verification;
          return send(200, domain);
        }
        if (req.method === "DELETE") {
          project.domains = project.domains.filter((d) => d !== domain);
          return send(200, {});
        }
      }

      if (req.method === "GET" && parts[0] === "v6" && parts[1] === "domains" && parts[3] === "config") {
        const domainName = decodeURIComponent(parts[2]);
        return send(200, {
          configuredBy: domainControls.configured.has(domainName) ? "CNAME" : null,
          misconfigured: !domainControls.configured.has(domainName),
          recommendedIPv4: [{ rank: 1, value: ["76.76.21.21"] }],
          recommendedCNAME: [{ rank: 2, value: "cname.vercel-dns.com." }, { rank: 1, value: "d1e2f3.vercel-dns-017.com." }],
        });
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
    requests, uploaded, deployments, projects, issued, domainControls, exchanges, oauthConfig: oauth, expire: (token) => expiries.set(token, 0), revoke: (token) => revoked.add(token),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
