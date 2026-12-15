import { apiFetch } from "./client";
import type { Asset } from "./projects";

type Data<T> = { data: T };

export type FigmaImport = {
  fileName: string;
  tokenSaved: boolean;
  frames: { name: string; width: number; height: number; viewport: string; colors: string[]; fonts: string[] }[];
  assets: Asset[];
};

/** Whether a Figma token is connected for this workspace. */
export const getFigmaStatus = async () =>
  (await apiFetch<Data<{ connected: boolean; keyHint: string | null; server: boolean }>>("/projects/figma")).data;

export const forgetFigmaToken = () => apiFetch<void>("/projects/figma", { method: "DELETE" });

/** Imports frames from a Figma link; fails with code "figma_token_needed" until a token is given once. */
export const importFigma = async (projectId: string, url: string, token?: string | null) =>
  (await apiFetch<Data<FigmaImport>>(`/projects/${projectId}/assets/from-figma`, {
    method: "POST",
    body: JSON.stringify(token ? { url, token } : { url }),
    headers: { "Content-Type": "application/json" },
  })).data;
