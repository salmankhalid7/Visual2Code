import { createHash } from "node:crypto";
import { env } from "../env.js";

/**
 * A small client for the parts of Vercel's REST API Visual2Code uses: who the
 * token belongs to, uploading files, creating a deployment from them (a
 * "direct" deploy, with no Git repository involved), reading its state and
 * build log, and finding the project's stable address. The address is
 * configurable so tests can use a fake Vercel.
 */

/**
 * The address to give people for a project, from Vercel's production
 * addresses: the owner's own domain if they added one, else
 * "<project>.vercel.app", else the shortest one. Never the long address of a
 * single build ("<project>-a1b2c3-team.vercel.app"): with Vercel's default
 * Deployment Protection only the production addresses are public, and the
 * "-<team>" one isn't either.
 */
export function siteAddress(domains, projectName) {
  const list = (domains ?? []).filter((d) => typeof d === "string" && d).map((d) => d.toLowerCase());
  if (!list.length) return null;
  const custom = list.find((d) => !d.endsWith(".vercel.app"));
  const own = list.find((d) => d === `${String(projectName).toLowerCase()}.vercel.app`);
  const shortest = [...list].sort((a, b) => a.length - b.length)[0];
  return `https://${custom ?? own ?? shortest}`;
}

function projectDomain(data) {
  return {
    name: String(data?.name ?? "").toLowerCase(),
    apexName: String(data?.apexName ?? data?.name ?? "").toLowerCase(),
    verified: data?.verified !== false,
    redirect: data?.redirect ?? null,
    verification: (Array.isArray(data?.verification) ? data.verification : [])
      .filter((v) => v && typeof v.value === "string")
      .map((v) => ({ type: String(v.type ?? "TXT"), domain: String(v.domain ?? ""), value: v.value })),
  };
}

export class VercelError extends Error {
  constructor(status, message, { code = "error" } = {}) {
    super(message);
    this.name = "VercelError";
    this.status = status;
    // "unauthorized", "forbidden", "rate_limited", "invalid", "payment",
    // "unavailable" or "error".
    this.code = code;
  }
}

const TIMEOUT_MS = 60_000;
const UPLOAD_PARALLEL = 5;

export const sha1 = (content) => createHash("sha1").update(Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8")).digest("hex");

function classify(status, body) {
  const detail = typeof body?.error?.message === "string" ? body.error.message.replace(/\.$/, "") : "";
  if (status === 401) return new VercelError(401, "Vercel didn't accept the saved connection. Connect Vercel again.", { code: "unauthorized" });
  if (status === 402) return new VercelError(402, "Vercel says this account needs attention (a limit or a payment) before it can publish.", { code: "payment" });
  if (status === 403) return new VercelError(403, detail ? `Vercel refused: ${detail}` : "Vercel refused this: the token may not be allowed to publish.", { code: "forbidden" });
  if (status === 429) return new VercelError(429, "Vercel is limiting requests right now. Try again in a few minutes.", { code: "rate_limited" });
  if (status >= 500) return new VercelError(502, "Vercel is having problems. Try again in a moment.", { code: "unavailable" });
  if (status === 400 || status === 404 || status === 409 || status === 422) return new VercelError(status === 404 ? 404 : 422, detail || "Vercel didn't accept that.", { code: "invalid" });
  return new VercelError(status, detail || `Vercel answered with status ${status}.`, { code: "error" });
}

/** @param {{ token: string, teamId?: string|null, apiUrl?: string, fetchImpl?: typeof fetch }} options */
export function createVercelApi({ token, teamId = null, apiUrl = env.vercelApiUrl, fetchImpl = fetch }) {
  async function request(method, path, { body, query, headers = {}, raw = false, retry = method === "GET" } = {}) {
    const url = new URL(`${apiUrl}${path}`);
    if (teamId) url.searchParams.set("teamId", teamId);
    for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) url.searchParams.set(key, String(value));
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body !== undefined && !raw ? { "Content-Type": "application/json" } : {}), ...headers },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      if (retry) return request(method, path, { body, query, headers, raw, retry: false });
      throw new VercelError(502, "Couldn't reach Vercel. Try again in a moment.", { code: "unavailable" });
    }
    if (response.status >= 500 && retry) return request(method, path, { body, query, headers, raw, retry: false });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!response.ok) throw classify(response.status, json);
    return json;
  }

  return {
    /** The account the token belongs to: { id, username, name }. */
    async getUser() {
      const data = (await request("GET", "/v2/user"))?.user ?? {};
      return { id: String(data.id ?? data.uid ?? ""), username: data.username ?? data.email ?? "", name: data.name ?? null };
    },

    /** Uploads one file so a deployment can refer to it by its SHA-1. */
    uploadFile(content) {
      const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
      return request("POST", "/v2/files", {
        body: bytes,
        raw: true,
        headers: { "Content-Type": "application/octet-stream", "x-vercel-digest": sha1(bytes), "Content-Length": String(bytes.length) },
      });
    },

    /** Uploads every file (a few at a time); returns the [{ file, sha, size }] a deployment takes. */
    async uploadFiles(entries) {
      const refs = entries.map(({ path, content }) => {
        const bytes = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
        return { file: path, sha: sha1(bytes), size: bytes.length, bytes };
      });
      // Identical files are uploaded once.
      const unique = [...new Map(refs.map((ref) => [ref.sha, ref])).values()];
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(UPLOAD_PARALLEL, unique.length) }, async () => {
        while (next < unique.length) await this.uploadFile(unique[next++].bytes);
      }));
      return refs.map(({ file, sha, size }) => ({ file, sha, size }));
    },

    /**
     * Starts a production deployment of `files` into the Vercel project
     * `name` (created on first use). Vercel builds it with its Vite preset.
     */
    async createDeployment({ name, files, projectSettings }) {
      const data = await request("POST", "/v13/deployments", {
        query: { skipAutoDetectionConfirmation: 1 },
        body: { name, project: name, target: "production", files, projectSettings },
      });
      return {
        id: data.id,
        url: data.url ? `https://${data.url}` : null,
        status: data.readyState ?? "QUEUED",
        inspectorUrl: data.inspectorUrl ?? null,
      };
    },

    async getDeployment(id) {
      const data = await request("GET", `/v13/deployments/${encodeURIComponent(id)}`);
      return {
        id: data.id,
        url: data.url ? `https://${data.url}` : null,
        status: data.readyState ?? "QUEUED",
        errorMessage: data.errorMessage ?? null,
        alias: Array.isArray(data.alias) ? data.alias : [],
        inspectorUrl: data.inspectorUrl ?? null,
      };
    },

    /** The last lines of the build log, newest last. */
    async getBuildLog(id, { limit = 400 } = {}) {
      const events = await request("GET", `/v3/deployments/${encodeURIComponent(id)}/events`, { query: { limit, direction: "forward" } });
      return (Array.isArray(events) ? events : [])
        .map((event) => ({ text: event.text ?? event.payload?.text ?? "", level: event.level ?? event.payload?.level ?? null, type: event.type }))
        .filter((line) => line.text && ["stdout", "stderr", "command", "fatal"].includes(line.type));
    },

    /** A Vercel project's production addresses; null when there is no such project. */
    async getProject(name) {
      let data;
      try {
        data = await request("GET", `/v9/projects/${encodeURIComponent(name)}`);
      } catch (error) {
        if (error instanceof VercelError && error.code === "invalid" && error.status === 404) return null;
        throw error;
      }
      const production = Array.isArray(data.targets?.production?.alias) ? data.targets.production.alias : [];
      const listed = (Array.isArray(data.alias) ? data.alias : []).filter((a) => a?.environment === "production").map((a) => a.domain);
      return { domains: [...new Set([...production, ...listed].filter((d) => typeof d === "string" && d))] };
    },

    /** A project's own domains: [{ name, apexName, verified, verification: [{ type, domain, value }] }]. */
    async listProjectDomains(name) {
      const data = await request("GET", `/v9/projects/${encodeURIComponent(name)}/domains`, { query: { limit: 50 } });
      return (Array.isArray(data?.domains) ? data.domains : []).map(projectDomain);
    },

    /** Adds a domain to a project (its production site answers on it once DNS points there). */
    async addProjectDomain(name, domain) {
      return projectDomain(await request("POST", `/v10/projects/${encodeURIComponent(name)}/domains`, { body: { name: domain } }));
    },

    /** Asks Vercel to check a domain's ownership record again; the domain as it now is. */
    async verifyProjectDomain(name, domain) {
      return projectDomain(await request("POST", `/v9/projects/${encodeURIComponent(name)}/domains/${encodeURIComponent(domain)}/verify`));
    },

    async removeProjectDomain(name, domain) {
      await request("DELETE", `/v9/projects/${encodeURIComponent(name)}/domains/${encodeURIComponent(domain)}`);
    },

    /**
     * Whether a domain's DNS points at Vercel, and the records it should have:
     * { misconfigured, ipv4: string|null, cname: string|null }.
     */
    async getDomainConfig(domain, projectName) {
      const data = await request("GET", `/v6/domains/${encodeURIComponent(domain)}/config`, { query: { projectIdOrName: projectName } });
      const best = (list) => (Array.isArray(list) ? [...list].sort((a, b) => (a?.rank ?? 99) - (b?.rank ?? 99))[0] : null);
      const ipv4 = best(data?.recommendedIPv4)?.value;
      const cname = best(data?.recommendedCNAME)?.value;
      return {
        misconfigured: data?.misconfigured !== false,
        ipv4: (Array.isArray(ipv4) ? ipv4[0] : ipv4) ?? null,
        cname: typeof cname === "string" ? cname.replace(/\.$/, "") : null,
      };
    },

    async deleteProject(name) {
      await request("DELETE", `/v9/projects/${encodeURIComponent(name)}`);
    },
  };
}

/**
 * "Connect with Vercel": a Vercel Integration. The user installs it from a
 * Vercel page, Vercel sends the browser back with a one-time code, and the
 * code is exchanged for an access token. The integration issues only
 * short-lived tokens (about an hour) and no refresh token: a new one is asked
 * for with the installation id (`clientCredentials`) whenever one is needed.
 */
export function createVercelOAuth({
  clientId = env.vercelClientId, clientSecret = env.vercelClientSecret, slug = env.vercelIntegrationSlug,
  webUrl = env.vercelWebUrl, apiUrl = env.vercelApiUrl, fetchImpl = fetch,
} = {}) {
  async function tokenRequest(form, { basic = false } = {}) {
    let response;
    try {
      response = await fetchImpl(`${apiUrl}/v2/oauth/access_token`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          ...(basic ? { Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}` } : {}),
        },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new VercelError(502, "Couldn't reach Vercel. Try again in a moment.", { code: "unavailable" });
    }
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.access_token) {
      const code = data?.error?.code ?? data?.error;
      const invalidClient = code === "invalid_client" || code === "unauthorized_client";
      throw new VercelError(invalidClient ? 502 : 400, invalidClient
        ? "Vercel doesn't recognise this site's integration. The site owner needs to check its settings."
        : "Vercel didn't accept the sign-in. Try connecting again.", { code: "grant_invalid" });
    }
    return {
      token: data.access_token,
      installationId: data.installation_id ?? null,
      userId: data.user_id ?? null,
      teamId: data.team_id ?? null,
      expiresAt: Number.isFinite(data.expires_in) ? new Date(Date.now() + data.expires_in * 1000) : null,
    };
  }

  return {
    enabled: Boolean(clientId && clientSecret && slug),

    /** Where to send the user to install the integration; Vercel sends them back with `state`. */
    installUrl({ state }) {
      const url = new URL(`${webUrl}/integrations/${encodeURIComponent(slug)}/new`);
      url.searchParams.set("state", state);
      return url.toString();
    },

    exchangeCode: ({ code, redirectUri }) => tokenRequest({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),

    /** A fresh short-lived token for an installation. */
    clientCredentials: ({ installationId }) => tokenRequest({ grant_type: "client_credentials", installation_id: installationId }, { basic: true }),
  };
}
