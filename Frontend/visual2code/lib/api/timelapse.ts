import { apiDownload, apiFetch } from "./client";

type Data<T> = { data: T };

export type TimelapseVersion = { id: string; number: number; source: string; caption: string; createdAt: string; by: string | null; ready: boolean };
export type Timelapse = { frame: { width: number; height: number }; renderable: boolean; versions: TimelapseVersion[] };

export const getTimelapse = async (projectId: string) =>
  (await apiFetch<Data<Timelapse>>(`/projects/${projectId}/timelapse`)).data;

/** The picture of one version (taken on the server the first time). */
export const getVersionFrame = async (projectId: string, versionId: string) =>
  (await apiDownload(`/projects/${projectId}/versions/${versionId}/frame`)).blob;
