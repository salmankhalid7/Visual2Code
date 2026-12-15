import { apiFetch } from "./client";

type Data<T> = { data: T };
type Row = { name: string; visitors: number };

/** Visitor numbers of the published site. Visitors are counted once a day. */
export type SiteStats = {
  days: number;
  enabled: boolean;
  published: boolean;
  totals: { views: number; visitors: number; live: number };
  series: { day: string; views: number; visitors: number }[];
  pages: (Row & { views: number })[];
  sources: Row[];
  devices: Row[];
  languages: Row[];
  countries: Row[];
};

export const getSiteStats = async (projectId: string, days: number) =>
  (await apiFetch<Data<SiteStats>>(`/projects/${projectId}/stats?days=${days}`)).data;

export const setSiteStatsEnabled = async (projectId: string, enabled: boolean) =>
  (await apiFetch<Data<{ enabled: boolean }>>(`/projects/${projectId}/stats`, { method: "PUT", body: JSON.stringify({ enabled }) })).data;
