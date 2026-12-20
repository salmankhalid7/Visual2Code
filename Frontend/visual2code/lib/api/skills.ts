import { apiDownload, apiFetch, ApiError } from "./client";

type Data<T> = { data: T };

export type SkillWarning = { id: string; text: string };

/** A skill in the workspace's library. */
export type Skill = {
  id: string;
  name: string;
  title: string;
  description: string;
  source: "recommended" | "url" | "pasted" | "edited" | "website" | "taste";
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

/** A ready set of skills for a kind of site. */
export type SkillPack = { id: string; title: string; emoji: string; tagline: string; skills: { id: string; title: string }[] };

export type SkillLibrary = {
  skills: Skill[];
  catalog: CatalogSkill[];
  packs: SkillPack[];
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
export const addSkill = async (body: { id: string; enabled?: boolean } | { url: string } | { text: string; websiteUrl?: string }) =>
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
export type ProjectSkills = { skills: ProjectSkill[]; packs: SkillPack[]; canEdit: boolean; canManage: boolean; autoPick?: boolean; limits: { enabled: number; oneBuild: number } };

export const getProjectSkills = async (projectId: string) =>
  (await apiFetch<Data<ProjectSkills>>(`/projects/${projectId}/skills`)).data;

/** use: true / false for this project only, null to follow the workspace. */
export const setProjectSkill = async (projectId: string, skillId: string, use: boolean | null) =>
  (await apiFetch<Data<ProjectSkills>>(`/projects/${projectId}/skills`, { method: "PUT", body: JSON.stringify({ skillId, use }) })).data;

/** Lets the AI pick skills and components for each build of the project (on by default). */
export const setProjectAutoPick = async (projectId: string, autoPick: boolean) =>
  (await apiFetch<Data<ProjectSkills>>(`/projects/${projectId}/skills`, { method: "PUT", body: JSON.stringify({ autoPick }) })).data;

/** Saves a changed SKILL.md over a skill. */
export const editSkill = async (id: string, text: string) =>
  (await apiFetch<Data<Skill>>(`/skills/${id}`, { method: "PUT", body: JSON.stringify({ text }) })).data;

export type ImprovedSkill = { text: string; name: string; description: string; warnings: SkillWarning[]; before: number; after: number; model: string };

/** The AI's rewrite of a SKILL.md for this app (not saved). */
export const improveSkill = (text: string, ai?: { provider: string; model?: string } | null) =>
  runTask<ImprovedSkill>("/skills/improve", ai ? { text, ai } : { text });

export type WebsiteSkill = { text: string; name: string; title: string; description: string; warnings: SkillWarning[]; url: string; pageTitle: string; model: string };

/** The AI writes a skill from a public website's look (not saved). Takes up to a minute. */
export const skillFromWebsite = (url: string, ai?: { provider: string; model?: string } | null) =>
  runTask<WebsiteSkill>("/skills/from-website", ai ? { url, ai } : { url });

export type SkillCheckProblem = { title: string; why: string; prompt: string };
export type SkillCheckResult = { skill: string; title: string; verdict: "follows" | "mostly" | "misses"; summary: string; problems: SkillCheckProblem[] };
export type SkillCheck = { versionId: string; versionNumber: number; results: SkillCheckResult[]; model: string; createdAt: string; sawScreenshots: boolean; cached: boolean };

/** Does a version follow the skills it was built with? Kept; refresh asks again. */
export const checkSkills = (projectId: string, body: { versionId?: string; refresh?: boolean; ai?: { provider: string; model?: string } | null }) =>
  runTask<SkillCheck>(`/projects/${projectId}/skill-check`, {
    ...(body.versionId ? { versionId: body.versionId } : {}),
    ...(body.refresh ? { refresh: true } : {}),
    ...(body.ai ? { ai: body.ai } : {}),
  });

type TaskState<T> = { taskId: string; status: "running" | "done" | "failed"; data?: T; error?: { status: number; message: string; details?: Record<string, unknown> } };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** How long the page waits for a background task before giving up. */
export const TASK_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Starts slow AI work on the server (it answers at once with a task id) and
 * checks back until it's done, so no request runs long enough for a host to
 * cut it off.
 */
export async function runTask<T>(path: string, body: unknown, { timeoutMs = TASK_TIMEOUT_MS } = {}): Promise<T> {
  const started = (await apiFetch<Data<TaskState<T>>>(path, { method: "POST", body: JSON.stringify(body) })).data;
  if (!started?.taskId) throw new ApiError(502, "The server didn't start the task. Try again.");
  const deadline = Date.now() + timeoutMs;
  let wait = 1500;
  for (let state = started; ; ) {
    if (state.status === "done") return state.data as T;
    if (state.status === "failed") throw new ApiError(state.error?.status ?? 500, state.error?.message || "Something went wrong. Try again.", state.error?.details ?? {});
    if (Date.now() > deadline) throw new ApiError(504, "This is taking too long. Try again in a minute.");
    await sleep(wait);
    wait = Math.min(wait + 500, 4000);
    state = (await apiFetch<Data<TaskState<T>>>(`/skills/tasks/${encodeURIComponent(started.taskId)}`)).data;
  }
}

/** Switches a pack's skills on (adding any missing) for the workspace. */
export const applySkillPack = async (packId: string) =>
  (await apiFetch<Data<SkillLibrary>>(`/skills/packs/${encodeURIComponent(packId)}`, { method: "POST", body: "{}" })).data;

/** The same, for one project only. */
export const applyProjectSkillPack = async (projectId: string, packId: string) =>
  (await apiFetch<Data<ProjectSkills>>(`/skills/packs/${encodeURIComponent(packId)}`, { method: "POST", body: JSON.stringify({ projectId }) })).data;

/** Which skills of a pack are on, given the skills in use. */
export function packState(pack: SkillPack, using: { catalogId: string | null; on: boolean }[]) {
  const on = pack.skills.filter((skill) => using.some((row) => row.catalogId === skill.id && row.on)).length;
  return { on, all: on === pack.skills.length };
}

function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

/** Downloads one skill as a SKILL.md file. */
export async function downloadSkill(id: string) {
  const { blob, filename } = await apiDownload(`/skills/${encodeURIComponent(id)}/download`);
  saveFile(blob, filename ?? "SKILL.md");
}

/** Downloads every skill as a zip of <name>/SKILL.md folders. */
export async function exportSkills() {
  const { blob, filename } = await apiDownload("/skills/export");
  saveFile(blob, filename ?? "visual2code-skills.zip");
}

/** "My taste": what could be learned from the person's own changes now. */
export type TasteStatus = {
  edits: number;
  prompts: number;
  ready: boolean;
  minimum: number;
  canManage: boolean;
  skill: { id: string; title: string; enabled: boolean; learnedAt: string } | null;
  /** Changes made since the taste skill was last learned. */
  newSince: number;
};
export type LearnedTaste = {
  text: string;
  name: string;
  title: string;
  description: string;
  warnings: SkillWarning[];
  edits: number;
  prompts: number;
  projects: number;
  existingId: string | null;
  model: string;
};

export const getTaste = async () => (await apiFetch<Data<TasteStatus>>("/skills/my-taste")).data;

/** Reads the person's edits and asks the AI for their taste (not saved). */
export const learnTaste = (ai?: { provider: string; model?: string } | null) => runTask<LearnedTaste>("/skills/my-taste", ai ? { ai } : {});

/** Saves the reviewed taste skill (creates it or replaces the old one). */
export const saveTaste = async (text: string) =>
  (await apiFetch<Data<Skill>>("/skills/my-taste", { method: "PUT", body: JSON.stringify({ text }) })).data;
