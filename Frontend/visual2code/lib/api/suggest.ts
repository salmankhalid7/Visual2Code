import { apiFetch } from "./client";

type Data<T> = { data: T };

export type DesignSuggestion = {
  title: string;
  why: string;
  area: "layout" | "colours" | "text" | "images" | "mobile" | "trust" | "conversion" | "accessibility";
  impact: "high" | "medium" | "low";
  /** The change request for the AI editor. */
  prompt: string;
};
export type DesignSuggestions = {
  versionId: string;
  versionNumber: number;
  summary: string;
  suggestions: DesignSuggestion[];
  model: string;
  createdAt: string;
  sawScreenshots: boolean;
  cached: boolean;
};

/** The AI's improvement ideas for a version (kept answers come back free unless `refresh`). */
export const getDesignSuggestions = async (projectId: string, versionId: string, options: { refresh?: boolean; ai?: { provider: string; model?: string } | null } = {}) =>
  (await apiFetch<Data<DesignSuggestions>>(`/projects/${projectId}/suggestions`, {
    method: "POST",
    body: JSON.stringify({ versionId, ...(options.refresh ? { refresh: true } : {}), ...(options.ai ? { ai: options.ai } : {}) }),
  })).data;
