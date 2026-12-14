import { apiDownload, apiFetch } from "./client";
import type { Asset, BackendChoice, ProjectListItem } from "./projects";
import type { ProjectStack } from "../stacks";

type Data<T> = { data: T };

/** Makes a copy of a project in the same workspace (its newest code, settings and files). */
export const duplicateProject = async (projectId: string, name?: string) =>
  (await apiFetch<Data<ProjectListItem>>(`/projects/${projectId}/duplicate`, { method: "POST", body: JSON.stringify(name ? { name } : {}) })).data;

export type DeletedProject = {
  id: string;
  name: string;
  stack: ProjectStack;
  backend: BackendChoice;
  deletedAt: string;
  updatedAt: string;
};

/** Projects deleted from this workspace that the caller may bring back. */
export const listDeletedProjects = async () => (await apiFetch<Data<DeletedProject[]>>("/projects/deleted")).data;

export const restoreProject = async (projectId: string) =>
  (await apiFetch<Data<ProjectListItem>>(`/projects/${projectId}/restore`, { method: "POST", body: "{}" })).data;

export type ShareLink = {
  token: string;
  /** The page's path in this app ("/s/<token>"). */
  path: string;
  createdAt: string;
  viewCount: number;
  lastViewedAt: string | null;
};

export const getShareLink = async (projectId: string) =>
  (await apiFetch<Data<{ link: ShareLink | null }>>(`/projects/${projectId}/share`)).data.link;

/** Turns the link on; `renew` replaces it with a new one (the old one stops working). */
export const createShareLink = async (projectId: string, renew = false) =>
  (await apiFetch<Data<{ link: ShareLink }>>(`/projects/${projectId}/share`, { method: "POST", body: JSON.stringify({ renew }) })).data.link;

export const revokeShareLink = (projectId: string) => apiFetch<void>(`/projects/${projectId}/share`, { method: "DELETE" });

/** What a share link shows (to anyone, signed in or not). */
export type SharedProject = {
  name: string;
  stack: ProjectStack;
  backend: BackendChoice;
  version: { number: number; createdAt: string } | null;
  files: Record<string, string> | null;
  assets: Asset[];
};

export const getSharedProject = async (token: string) =>
  (await apiFetch<Data<SharedProject>>(`/share/${encodeURIComponent(token)}`)).data;

/** One of a shared project's site files (logo, fonts…). */
export const downloadSharedAsset = async (token: string, assetId: string) =>
  (await apiDownload(`/share/${encodeURIComponent(token)}/assets/${assetId}/content`)).blob;
