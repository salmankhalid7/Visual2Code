import { apiFetch } from "./client";

type Data<T> = { data: T };

export type SkillWarning = { id: string; text: string };

/** A skill in the workspace's library. */
export type Skill = {
  id: string;
  name: string;
  title: string;
  description: string;
  source: "recommended" | "url" | "pasted" | "edited";
  sourceUrl: string | null;
  catalogId: string | null;
  warnings: SkillWarning[];
  enabled: boolean;
  size: number;
  createdAt: string;
  instructions?: string;
  /** The whole SKILL.md (front matter + instructions), when read on its own. */
  markdown?: string;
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

/** A library skill as one project uses it. */
export type ProjectSkill = Skill & {
  workspaceEnabled: boolean;
  /** true / false: chosen for this project; null: follows the workspace. */
  projectSetting: boolean | null;
  active: boolean;
};
export type ProjectSkills = { skills: ProjectSkill[]; canEdit: boolean; canManage: boolean; limits: { enabled: number; oneBuild: number } };

export const getProjectSkills = async (projectId: string) =>
  (await apiFetch<Data<ProjectSkills>>(`/projects/${projectId}/skills`)).data;

/** use: true / false for this project only, null to follow the workspace. */
export const setProjectSkill = async (projectId: string, skillId: string, use: boolean | null) =>
  (await apiFetch<Data<ProjectSkills>>(`/projects/${projectId}/skills`, { method: "PUT", body: JSON.stringify({ skillId, use }) })).data;

/** Saves a changed SKILL.md over a skill. */
export const editSkill = async (id: string, text: string) =>
  (await apiFetch<Data<Skill>>(`/skills/${id}`, { method: "PUT", body: JSON.stringify({ text }) })).data;

export type ImprovedSkill = { text: string; name: string; description: string; warnings: SkillWarning[]; before: number; after: number; model: string };

/** The AI's rewrite of a SKILL.md for this app (not saved). */
export const improveSkill = async (text: string, ai?: { provider: string; model?: string } | null) =>
  (await apiFetch<Data<ImprovedSkill>>("/skills/improve", { method: "POST", body: JSON.stringify(ai ? { text, ai } : { text }) })).data;
