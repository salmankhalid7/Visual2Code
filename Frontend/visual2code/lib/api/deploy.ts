import { apiFetch } from "./client";

type Data<T> = { data: T };

export type VercelConnection = {
  username: string;
  team: boolean;
  connectedAt: string;
  lastUsedAt: string | null;
  /** Vercel stopped accepting the saved token: connect again. */
  needsReconnect: boolean;
};

export type VercelStatus = {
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

export const connectVercel = async (token: string, teamId?: string) =>
  (await apiFetch<Data<VercelConnection>>("/vercel/token", { method: "PUT", body: JSON.stringify({ token, teamId: teamId || undefined }) })).data;

export const disconnectVercel = () => apiFetch<void>("/vercel", { method: "DELETE" });

export const getProjectDeployments = async (projectId: string) =>
  (await apiFetch<Data<ProjectDeployments>>(`/projects/${projectId}/deployments`)).data;

export const publishProject = async (projectId: string) =>
  (await apiFetch<Data<Deployment>>(`/projects/${projectId}/deployments`, { method: "POST", body: "{}" })).data;

export const getDeploymentLog = async (projectId: string, deploymentId: string) =>
  (await apiFetch<Data<{ lines: string[] }>>(`/projects/${projectId}/deployments/${deploymentId}/log`)).data.lines;
