import { apiFetch } from "./client";

type Data<T> = { data: T };

export type VercelConnection = {
  username: string;
  method: "oauth" | "token";
  team: boolean;
  connectedAt: string;
  lastUsedAt: string | null;
  /** Vercel stopped accepting the saved token: connect again. */
  needsReconnect: boolean;
};

export type VercelStatus = {
  /** Whether "Continue with Vercel" is set up on this server (else only a token works). */
  oauth: boolean;
  /** False until the server has its encryption key; nothing can be connected before. */
  canStoreToken: boolean;
  connection: VercelConnection | null;
};

export type DeploymentStatus = "queued" | "building" | "ready" | "error" | "canceled";

export type Deployment = {
  id: string;
  status: DeploymentStatus;
  /** The site's address (the project's stable one once it's live). */
  url: string;
  inspectorUrl: string | null;
  /** Why the build failed, in the build's own words. */
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
  version: number | null;
};

export type ProjectDeployments = {
  /** False for projects with their own server and database. */
  supported: boolean;
  unsupportedReason: string | null;
  hasCode: boolean;
  building: boolean;
  /** The latest publish that worked. */
  live: Deployment | null;
  /** The live site was built from an older version than the project's latest. */
  outOfDate: boolean;
  latest: Deployment | null;
  history: Deployment[];
};

export const getVercelStatus = async () => (await apiFetch<Data<VercelStatus>>("/vercel")).data;

/** The Vercel address to send the browser to, to connect the account. */
export const startVercelConnect = async (returnTo: string) =>
  (await apiFetch<Data<{ url: string }>>("/vercel/connect", { method: "POST", body: JSON.stringify({ returnTo }) })).data.url;

export const connectVercel = async (token: string, teamId?: string) =>
  (await apiFetch<Data<VercelConnection>>("/vercel/token", { method: "PUT", body: JSON.stringify({ token, teamId: teamId || undefined }) })).data;

export const disconnectVercel = () => apiFetch<void>("/vercel", { method: "DELETE" });

export const getProjectDeployments = async (projectId: string) =>
  (await apiFetch<Data<ProjectDeployments>>(`/projects/${projectId}/deployments`)).data;

export const publishProject = async (projectId: string) =>
  (await apiFetch<Data<Deployment>>(`/projects/${projectId}/deployments`, { method: "POST", body: "{}" })).data;

export const getDeploymentLog = async (projectId: string, deploymentId: string) =>
  (await apiFetch<Data<{ lines: string[] }>>(`/projects/${projectId}/deployments/${deploymentId}/log`)).data.lines;

/** A DNS record to add where the domain was bought. `purpose: "verify"`: proves the domain is theirs. */
export type DnsRecord = { type: string; name: string; value: string; purpose?: "verify" };

/** A site's own domain: "ready" works; "dns" needs its record; "verify" needs its proof record. */
export type SiteDomain = {
  name: string;
  apex: boolean;
  status: "ready" | "dns" | "verify";
  url: string;
  redirect: string | null;
  records: DnsRecord[];
};

const domainsPath = (projectId: string) => `/projects/${projectId}/deployments/domains`;

export const listSiteDomains = async (projectId: string) =>
  (await apiFetch<Data<{ domains: SiteDomain[]; liveUrl: string }>>(domainsPath(projectId))).data;

export const addSiteDomain = async (projectId: string, domain: string) =>
  (await apiFetch<Data<SiteDomain>>(domainsPath(projectId), { method: "POST", body: JSON.stringify({ domain }) })).data;

export const checkSiteDomain = async (projectId: string, domain: string) =>
  (await apiFetch<Data<SiteDomain>>(`${domainsPath(projectId)}/${encodeURIComponent(domain)}/check`, { method: "POST", body: "{}" })).data;

export const removeSiteDomain = (projectId: string, domain: string) =>
  apiFetch<void>(`${domainsPath(projectId)}/${encodeURIComponent(domain)}`, { method: "DELETE" });
