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
  /** Whether people with the link can leave feedback. */
  allowComments: boolean;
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
  /** Open feedback, shown as pins; null when feedback is off for the link. */
  comments: LinkComment[] | null;
};

/** Feedback pinned to a spot: x is 0-1 of the page's width, y pixels from the top. */
export type LinkComment = {
  id: string;
  authorName: string;
  body: string;
  route: string;
  x: number | null;
  y: number | null;
  viewportWidth: number | null;
  createdAt: string;
};

export type NewLinkComment = { name: string; body: string; route: string; x?: number; y?: number; width?: number; element?: string };

export const addSharedComment = async (token: string, comment: NewLinkComment) =>
  (await apiFetch<Data<LinkComment>>(`/share/${encodeURIComponent(token)}/comments`, { method: "POST", body: JSON.stringify(comment) })).data;

/** Feedback as the project's people see it. */
export type ProjectComment = LinkComment & {
  element: string | null;
  versionNumber: number | null;
  resolvedAt: string | null;
  fromLink: boolean;
};

export const listComments = async (projectId: string, all = false) =>
  (await apiFetch<Data<ProjectComment[]>>(`/projects/${projectId}/comments${all ? "?status=all" : ""}`)).data;

export const setCommentResolved = async (projectId: string, commentId: string, resolved: boolean) =>
  (await apiFetch<Data<ProjectComment>>(`/projects/${projectId}/comments/${commentId}`, { method: "PATCH", body: JSON.stringify({ resolved }) })).data;

export const deleteComment = (projectId: string, commentId: string) =>
  apiFetch<void>(`/projects/${projectId}/comments/${commentId}`, { method: "DELETE" });

export const setLinkComments = (projectId: string, allowComments: boolean) =>
  apiFetch<void>(`/projects/${projectId}/share`, { method: "PATCH", body: JSON.stringify({ allowComments }) });

export const getSharedProject = async (token: string) =>
  (await apiFetch<Data<SharedProject>>(`/share/${encodeURIComponent(token)}`)).data;

/** One of a shared project's site files (logo, fonts…). */
export const downloadSharedAsset = async (token: string, assetId: string) =>
  (await apiDownload(`/share/${encodeURIComponent(token)}/assets/${assetId}/content`)).blob;
