import { apiFetch } from "./client";
import type { Project } from "./projects";

type Data<T> = { data: T };

export type GithubConnection = {
  login: string;
  avatarUrl: string | null;
  scopes: string[];
  method: "oauth" | "token";
  connectedAt: string;
  lastUsedAt: string | null;
  /** GitHub stopped accepting the saved connection: connect again. */
  needsReconnect: boolean;
};

export type GithubStatus = {
  /** Whether "Connect with GitHub" is set up on this server (else only a token works). */
  oauth: boolean;
  /** False until the server has its encryption key; nothing can be connected before. */
  canStoreToken: boolean;
  connection: GithubConnection | null;
};

export type GithubOwner = { login: string; type: "user" | "org"; avatarUrl: string | null };

export type GithubRepo = {
  id: string;
  owner: string;
  name: string;
  fullName: string;
  description: string | null;
  isPrivate: boolean;
  htmlUrl: string;
  defaultBranch: string;
  canPush: boolean;
  updatedAt: string | null;
};

export type SyncState = "not_pushed" | "in_sync" | "ahead" | "behind" | "diverged" | "branch_missing";

export type RemoteChange = { path: string; kind: "added" | "changed" | "removed" };

export type ProjectRepository = {
  owner: string;
  name: string;
  fullName: string;
  htmlUrl: string;
  branchUrl: string;
  isPrivate: boolean;
  branch: string;
  defaultBranch: string;
  lastSyncedAt: string | null;
  syncedCommit: string | null;
  syncing: boolean;
};

export type ProjectGithub = {
  connected: boolean;
  needsReconnect: boolean;
  account: string | null;
  canSync: boolean;
  repository: ProjectRepository | null;
  /** Null when not linked, not connected, or GitHub couldn't be reached (see `problem`). */
  status: {
    state: SyncState;
    localChanged: boolean;
    latestVersion: number | null;
    syncedVersion: number | null;
    remoteChangeCount: number;
    remoteChanges: RemoteChange[];
    remoteCommit: string | null;
  } | null;
  problem: string | null;
};

export type PushResult = {
  pushed: boolean;
  commit: { sha: string; url: string | null } | null;
  changedFiles: number;
  version: number;
  repository: ProjectRepository;
};

export type PullResult = {
  upToDate: boolean;
  version: number | null;
  warnings: string[];
  skipped: string[];
  repository: ProjectRepository;
};

export const getGithubStatus = async () => (await apiFetch<Data<GithubStatus>>("/github")).data;

/** The GitHub address to send the browser to, to authorise Visual2Code. */
export const startGithubConnect = async (returnTo: string) =>
  (await apiFetch<Data<{ url: string }>>("/github/connect", { method: "POST", body: JSON.stringify({ returnTo }) })).data.url;

export const connectGithubWithToken = async (token: string) =>
  (await apiFetch<Data<GithubConnection>>("/github/token", { method: "PUT", body: JSON.stringify({ token }) })).data;

export const disconnectGithub = () => apiFetch<void>("/github", { method: "DELETE" });

export const listGithubOwners = async () => (await apiFetch<Data<GithubOwner[]>>("/github/owners")).data;

export const listGithubRepos = async (page = 1) =>
  (await apiFetch<Data<{ repos: GithubRepo[]; hasMore: boolean; page: number }>>(`/github/repos?page=${page}`)).data;

export const listGithubBranches = async (owner: string, repo: string) =>
  (await apiFetch<Data<{ defaultBranch: string; branches: string[] }>>(`/github/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches`)).data;

export const importGithubRepo = async (input: { owner: string; repo: string; branch?: string; name?: string }) =>
  (await apiFetch<Data<{ project: Project; skipped: string[]; stackLabel: string }>>("/github/import", { method: "POST", body: JSON.stringify(input) })).data;

const base = (projectId: string) => `/projects/${projectId}/github`;
const post = <T>(path: string, body: unknown = {}) => apiFetch<Data<T>>(path, { method: "POST", body: JSON.stringify(body) }).then((r) => r.data);

export const getProjectGithub = async (projectId: string) => (await apiFetch<Data<ProjectGithub>>(base(projectId))).data;

export const createGithubRepo = (projectId: string, input: { name: string; description?: string; private: boolean; owner?: string }) =>
  post<PushResult>(`${base(projectId)}/create`, input);

export const linkGithubRepo = (projectId: string, input: { owner: string; repo: string; branch?: string; createBranch?: boolean }) =>
  post<ProjectGithub>(`${base(projectId)}/link`, input);

export const changeGithubBranch = async (projectId: string, input: { branch: string; create?: boolean }) =>
  (await apiFetch<Data<ProjectGithub>>(`${base(projectId)}/branch`, { method: "PUT", body: JSON.stringify(input) })).data;

export const unlinkGithubRepo = (projectId: string) => apiFetch<void>(base(projectId), { method: "DELETE" });

export const pushToGithub = (projectId: string, input: { message?: string; resolution?: "overwrite" } = {}) =>
  post<PushResult>(`${base(projectId)}/push`, input);

export const pullFromGithub = (projectId: string, input: { resolution?: "github" } = {}) =>
  post<PullResult>(`${base(projectId)}/pull`, input);
