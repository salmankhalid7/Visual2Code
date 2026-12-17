import { apiFetch } from "./client";

type Data<T> = { data: T };

export type SkillWarning = { id: string; text: string };

/** A skill in the workspace's library. */
export type Skill = {
  id: string;
  name: string;
  title: string;
  description: string;
  source: "recommended" | "url" | "pasted";
  sourceUrl: string | null;
  catalogId: string | null;
  warnings: SkillWarning[];
  enabled: boolean;
  size: number;
  createdAt: string;
  instructions?: string;
};

/** One of the recommended skills. */
export type CatalogSkill = {
  id: string;
  kind: "builtin" | "github";
  title: string;
  tagline: string;
  description: string;
  category: string;
  author: string;
  license: string | null;
  stars?: string;
  url?: string;
};

export type SkillLibrary = {
  skills: Skill[];
  catalog: CatalogSkill[];
  canManage: boolean;
  limits: { enabled: number; library: number };
};

export type SkillChoice = { name: string; path: string; url: string };
export type SkillPreview =
  | { kind: "skill"; skill: { name: string; title: string; description: string; warnings: SkillWarning[]; size: number; instructions: string; sourceUrl: string } }
  | { kind: "choices"; repo: string; choices: SkillChoice[] };

export type GithubSkillRepo = { repo: string; description: string; stars: number; license: string | null; url: string; updatedAt: string | null };
export type SkillSearch = { recommended: CatalogSkill[]; github: GithubSkillRepo[]; githubError: string | null };

export const getSkills = async () => (await apiFetch<Data<SkillLibrary>>("/skills")).data;

export const getSkill = async (id: string) => (await apiFetch<Data<Skill>>(`/skills/${id}`)).data;

export const searchSkills = async (q: string) =>
  (await apiFetch<Data<SkillSearch>>(`/skills/search?q=${encodeURIComponent(q)}`)).data;

/** Reads a link without saving it. */
export const previewSkill = async (url: string) =>
  (await apiFetch<Data<SkillPreview>>("/skills/preview", { method: "POST", body: JSON.stringify({ url }) })).data;

/** Adds a recommended skill ({ id }), a link ({ url }) or a pasted SKILL.md ({ text }). */
export const addSkill = async (body: { id: string } | { url: string } | { text: string }) =>
  (await apiFetch<Data<Skill>>("/skills", { method: "POST", body: JSON.stringify(body) })).data;

export const setSkillEnabled = async (id: string, enabled: boolean) =>
  (await apiFetch<Data<Skill>>(`/skills/${id}`, { method: "PATCH", body: JSON.stringify({ enabled }) })).data;

export const removeSkill = (id: string) => apiFetch<void>(`/skills/${id}`, { method: "DELETE" });
