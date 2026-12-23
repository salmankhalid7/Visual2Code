import { apiDownload, apiFetch } from "./client";
import type { ProjectStack, StackId } from "../stacks";
import type { GithubSummary } from "./github";

export type ProjectStatus = "DRAFT" | "GENERATING" | "READY" | "FAILED";

/** What the caller may do; mirrors Backend/src/auth/permissions.js. */
export type Permission =
  | "project:read"
  | "project:create"
  | "project:edit"
  | "project:export"
  | "project:delete"
  | "audit:read"
  | "ai_keys:manage"
  | "usage:read"
  | "usage:manage"
  | "skills:manage";
export type VersionSource = "GENERATION" | "CHAT_EDIT" | "MANUAL_EDIT" | "ROLLBACK" | "GITHUB_PULL" | "GITHUB_IMPORT" | "DUPLICATE";

export type Project = {
  id: string;
  name: string;
  description: string | null;
  framework: string;
  sourceType: string;
  status: ProjectStatus;
  /** Who created it (null if that account was deleted). */
  userId: number | null;
  /** The team it belongs to; null for a personal project. */
  organizationId: string | null;
  /** The technology it's generated in; "auto" until the AI has picked one. */
  stack: ProjectStack;
  /** Who picked it: the user, or the AI (beginner mode). */
  stackChosenBy: "user" | "ai" | null;
  /**
   * Whether it has a server and database (Express + SQLite): "none" (pages
   * only), "express", or "auto" until the AI has decided (beginner mode).
   */
  backend: BackendChoice;
  backendChosenBy: "user" | "ai" | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * REFERENCE_IMAGE / REFERENCE_PDF: a screenshot or PDF the AI copies (a
 * PDF's pages are sent as pictures, its text as text). IMAGE / FONT / FILE:
 * a file the generated site uses, served at `url` (/assets/<fileName>).
 */
export type AssetKind = "REFERENCE_IMAGE" | "REFERENCE_PDF" | "IMAGE" | "FONT" | "FILE";

export type BackendChoice = "none" | "express" | "auto";

export type Asset = {
  id: string;
  kind: AssetKind;
  mimeType: string;
  sizeBytes: number;
  originalName: string | null;
  /** What it is ("Company logo"); for fonts, the font family. */
  label: string | null;
  fileName: string | null;
  url: string | null;
  /** Images: { width, height }. Fonts: { weight, style }. PDFs: pages and whether it has text. */
  details: {
    width?: number;
    height?: number;
    weight?: number;
    style?: "normal" | "italic";
    pageCount?: number;
    renderedPages?: number;
    hasText?: boolean;
  };
  createdAt: string;
};

export const isSiteAsset = (asset: Asset) => asset.kind === "IMAGE" || asset.kind === "FONT" || asset.kind === "FILE";
export const isReference = (asset: Asset) => asset.kind === "REFERENCE_IMAGE" || asset.kind === "REFERENCE_PDF";

export type VersionMeta = {
  provider?: string;
  model?: string;
  imageCount?: number;
  changedFiles?: string[];
  deletedFiles?: string[];
  /** How the AI got there: calls made, answers continued, code repairs. */
  pipeline?: { calls: number; continuations: number; repairs: number; fixedProblems: string[] };
  /** Estimated AI cost in micro-dollars (1 USD = 1,000,000); null = unknown price. */
  costMicros?: number | null;
  /** Whose key paid: the platform's, the workspace's own, or the free demo. */
  keySource?: "platform" | "workspace" | "demo" | "chatgpt_plan";
  /** Set on ROLLBACK versions. */
  restoredFromId?: string;
  restoredFromNumber?: number;
  /** The skills that shaped it; oneBuild: picked for this build only. */
  skills?: { name: string; title: string; oneBuild: boolean; auto?: boolean }[];
  /** Ready-made components the AI picked and installed for this build. */
  components?: { id: string; title: string; library: string }[];
  /** Why the AI picked them, in a sentence. */
  planned?: string;
  /** "Try it": this version applied one skill to the version before. */
  trial?: { skillId: string; name: string; title: string; beforeVersionId: string | null };
  /** A kept check against the skills (see checkSkills). */
  skillCheck?: { results: { verdict: "follows" | "mostly" | "misses" }[] };
};

export type Version = {
  id: string;
  number: number;
  parentId: string | null;
  source: VersionSource;
  prompt: string | null;
  generationJobId: string | null;
  meta: VersionMeta;
  createdAt: string;
};

export type VersionWithFiles = Version & { files: { path: string; content: string }[] };

export type ProjectDetail = Project & {
  assets: Asset[];
  latestVersion: Version | null;
  /** How its GitHub copy stands; null when it has none. */
  github: GithubSummary | null;
  /** The generation running for this project right now, whoever started it. */
  activeJob: Job | null;
  /** What the caller may do here. The API still checks every action. */
  permissions: Permission[];
};

export type Me = {
  user: { id: number; email: string; name: string | null; imageUrl: string | null };
  workspace: { organizationId: string | null; role: string | null; permissions: Permission[] };
};

/** The signed-in user and their permissions in the current workspace. */
export async function getMe(): Promise<Me> {
  return (await apiFetch<Data<Me>>("/me")).data;
}

export type AuditEvent = {
  id: string;
  createdAt: string;
  action: string;
  actor: { id: number; name: string | null; email: string; imageUrl: string | null } | null;
  projectId: string | null;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  ip: string | null;
};

/** The current workspace's activity, newest first. Team admins only. */
export async function listAuditEvents(before?: string): Promise<{ events: AuditEvent[]; nextCursor: string | null }> {
  const query = before ? `?before=${encodeURIComponent(before)}` : "";
  return (await apiFetch<Data<{ events: AuditEvent[]; nextCursor: string | null }>>(`/audit-events${query}`)).data;
}

export type JobStatus = "queued" | "active" | "retrying" | "completed" | "failed" | "cancelled";

export type LiveFile = { path: string; done: boolean };

export type Job = {
  id: string;
  projectId: string | null;
  status: JobStatus;
  progress: number;
  error: string | null;
  /** What the AI is doing right now: the files it is writing and has written. */
  /** rev: goes up each time the AI finishes a file (then getJobDrafts has its code). */
  /** tail: the newest code being written (tailPath: its file), for the build screen. */
  live?: { stage: string; chars: number; files: LiveFile[]; rev?: number; stack?: StackId; tail?: string; tailPath?: string | null; design?: { title: string; sourceLabel: string; url: string } | false; sections?: { name: string; done: boolean }[]; designTopic?: string } | null;
  /** Cancel was pressed; the AI call stops within about a second. */
  cancelRequested?: boolean;
};

/** Stops a generation that is waiting or running (anyone who may edit the project). */
export async function cancelGeneration(projectId: string, jobId: string): Promise<Job> {
  return (await apiFetch<Data<Job>>(`/projects/${projectId}/generations/${jobId}/cancel`, { method: "POST" })).data;
}

type Data<T> = { data: T };

/** A project in the dashboard list, with what the caller may do to it. */
export type ProjectListItem = Project & { canDelete: boolean; permissions: Permission[] };

/** Projects of the current workspace (personal, or the team selected in Clerk). */
export async function listProjects(): Promise<ProjectListItem[]> {
  return (await apiFetch<Data<ProjectListItem[]>>("/projects")).data;
}

export type StackChoice = { id: StackId | "auto"; label: string; description: string; available: boolean };

/** The stacks a project can use ("auto" lets the AI pick). */
export async function listStacks(): Promise<StackChoice[]> {
  return (await apiFetch<Data<StackChoice[]>>("/stacks")).data;
}

/** Changes the stack of a project that has no version yet. */
/** Sets the technology, and with `backend` whether it has a server (until the first version exists). */
export async function setProjectStack(projectId: string, stack: StackId | "auto", backend?: BackendChoice): Promise<Project> {
  return (await apiFetch<Data<Project>>(`/projects/${projectId}/stack`, { method: "PUT", body: JSON.stringify({ stack, ...(backend ? { backend } : {}) }) })).data;
}

export async function createProject(input: { name: string; description?: string; stack?: StackId | "auto"; backend?: BackendChoice }): Promise<Project> {
  return (await apiFetch<Data<Project>>("/projects", { method: "POST", body: JSON.stringify(input) })).data;
}

/** Deletes a project. In a team, only admins and the project's creator may. */
export async function deleteProject(id: string): Promise<void> {
  await apiFetch<void>(`/projects/${id}`, { method: "DELETE" });
}

export async function getProject(id: string): Promise<ProjectDetail> {
  return (await apiFetch<Data<ProjectDetail>>(`/projects/${id}`)).data;
}

export async function listVersions(projectId: string): Promise<Version[]> {
  return (await apiFetch<Data<Version[]>>(`/projects/${projectId}/versions`)).data;
}

export async function getVersion(projectId: string, versionId: string): Promise<VersionWithFiles> {
  return (await apiFetch<Data<VersionWithFiles>>(`/projects/${projectId}/versions/${versionId}`)).data;
}

export async function saveVersion(
  projectId: string,
  input: { baseVersionId: string; files: Record<string, string>; label?: string },
): Promise<VersionWithFiles> {
  return (await apiFetch<Data<VersionWithFiles>>(`/projects/${projectId}/versions`, {
    method: "POST",
    body: JSON.stringify(input),
  })).data;
}

/** Copies an older version's files into a new ROLLBACK version. */
export async function restoreVersion(projectId: string, versionId: string): Promise<VersionWithFiles> {
  return (await apiFetch<Data<VersionWithFiles>>(`/projects/${projectId}/versions/${versionId}/restore`, {
    method: "POST",
  })).data;
}

/** Downloads a version as a runnable ZIP and hands it to the browser to save. */
export async function downloadVersionZip(projectId: string, versionId: string): Promise<void> {
  const { blob, filename } = await apiDownload(`/projects/${projectId}/versions/${versionId}/export`);
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename ?? "project.zip";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // Revoke after the click has been handled; the download keeps its own copy.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

/**
 * Uploads a reference image (default) or, with purpose "site", an image,
 * font or file for the site itself.
 */
export async function uploadAsset(projectId: string, file: File, label?: string, purpose: "reference" | "site" = "reference"): Promise<Asset> {
  const params = new URLSearchParams();
  if (label) params.set("label", label);
  if (purpose === "site") params.set("purpose", "site");
  const query = params.size ? `?${params}` : "";
  return (await apiFetch<Data<Asset>>(`/projects/${projectId}/assets${query}`, {
    method: "POST",
    body: file,
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      // Header values must be ASCII; drop anything else from the name.
      "X-File-Name": file.name.replace(/[^\x20-\x7e]/g, "_"),
    },
  })).data;
}

export function assetUrl(projectId: string, assetId: string): string {
  return `/api/projects/${projectId}/assets/${assetId}/content`;
}

/** A picture of one page of a reference PDF. */
export function pdfPageUrl(projectId: string, assetId: string, page = 1): string {
  return `/api/projects/${projectId}/assets/${assetId}/pages/${page}`;
}

export async function updateAsset(
  projectId: string,
  assetId: string,
  changes: { label?: string; weight?: number; style?: "normal" | "italic" },
): Promise<Asset> {
  return (await apiFetch<Data<Asset>>(`/projects/${projectId}/assets/${assetId}`, {
    method: "PATCH",
    body: JSON.stringify(changes),
  })).data;
}

export async function deleteAsset(projectId: string, assetId: string): Promise<void> {
  await apiFetch<void>(`/projects/${projectId}/assets/${assetId}`, { method: "DELETE" });
}

/** A file's bytes, from the API with the session token. */
/** "Start from a website": screenshots of the page (desktop, mobile) saved as reference pictures. */
export async function captureWebsite(projectId: string, url: string): Promise<{ url: string; title: string; assets: Asset[] }> {
  return (await apiFetch<Data<{ url: string; title: string; assets: Asset[] }>>(`/projects/${projectId}/assets/from-website`, {
    method: "POST",
    body: JSON.stringify({ url }),
    headers: { "Content-Type": "application/json" },
  })).data;
}

/** "Find designs": matching designs from Awwwards, Made in Webflow, Aura, Lapa Ninja, v0, Lovable, SaaS Landing Page, Dribbble, Behance and galleries (different each time), saved as reference pictures to borrow. */
export async function findDribbbleReferences(projectId: string, prompt: string): Promise<{ query: string; references: { url: string; title: string; source?: string; sourceLabel?: string }[]; assets: Asset[] }> {
  return (await apiFetch<Data<{ query: string; references: { url: string; title: string }[]; assets: Asset[] }>>(`/projects/${projectId}/assets/from-dribbble`, {
    method: "POST",
    body: JSON.stringify({ prompt }),
    headers: { "Content-Type": "application/json" },
  })).data;
}

export async function downloadAsset(projectId: string, assetId: string): Promise<Blob> {
  return (await apiDownload(`/projects/${projectId}/assets/${assetId}/content`)).blob;
}

export async function startGeneration(
  projectId: string,
  input: { prompt?: string; assetIds?: string[]; referenceUse?: "copy" | "feel"; baseVersionId?: string; ai?: { provider: string; model?: string }; skillIds?: string[]; metadata?: { label?: string; trySkillId?: string } },
): Promise<Job> {
  return (await apiFetch<Data<Job>>(`/projects/${projectId}/generations`, {
    method: "POST",
    body: JSON.stringify(input),
  })).data;
}

export async function getJob(jobId: string): Promise<Job> {
  return (await apiFetch<Data<Job>>(`/jobs/generation/${jobId}`)).data;
}

/** The code of the files a running build has finished so far, for the live preview. */
export async function getJobDrafts(jobId: string): Promise<{ rev: number; files: Record<string, string> }> {
  return (await apiFetch<Data<{ rev: number; files: Record<string, string> }>>(`/jobs/generation/${jobId}/drafts`)).data;
}

export type BusinessType = "website" | "organization" | "local_business" | "product" | "blog" | "portfolio";

/** How the page appears in search results and link previews (whole project). */
export type SeoSettings = {
  siteName: string;
  title: string;
  description: string;
  url: string;
  language: string;
  businessType: BusinessType;
  socialImageUrl: string;
  themeColor: string;
  phone: string;
  address: string;
  /** Who filled them in last: defaults, the AI's suggestion, or the user. */
  source?: "default" | "ai" | "user";
};

export type SeoSettingsResponse = { settings: SeoSettings; businessTypes: { id: BusinessType; label: string }[] };

export async function getSeoSettings(projectId: string): Promise<SeoSettingsResponse> {
  return (await apiFetch<Data<SeoSettingsResponse>>(`/projects/${projectId}/seo`)).data;
}

export async function saveSeoSettings(projectId: string, settings: Omit<SeoSettings, "source">): Promise<SeoSettingsResponse> {
  return (await apiFetch<Data<SeoSettingsResponse>>(`/projects/${projectId}/seo`, {
    method: "PUT",
    body: JSON.stringify(settings),
  })).data;
}

export type ComparisonRun = {
  jobId: string;
  /** "3 options": the design direction this run took ("refined", "bold", "fresh"). */
  option: string | null;
  optionLabel: string | null;
  provider: string | null;
  providerLabel: string;
  model: string | null;
  modelLabel: string | null;
  keySource: "platform" | "workspace" | null;
  job: Job;
  /** 0-100, how closely the page looks like the first screenshot (rough). */
  match: number | null;
  scores: Record<AuditCategory, number> | null;
  costMicros: number | null;
  durationMs: number | null;
  repairs: number | null;
  fileCount: number | null;
  /** The run's technology, once finished. */
  stack: StackId | null;
};

export type Comparison = {
  id: string;
  /** "models": several AIs; "options": one AI, three design directions. */
  kind: "models" | "options";
  /** For options made from the site: the version they change. */
  baseVersionId: string | null;
  createdAt: string;
  prompt: string | null;
  imageCount: number;
  /** The run that was turned into a version, if any. */
  chosenJobId: string | null;
  runs: ComparisonRun[];
};

/** Sends the same screenshots and instructions to 2-4 AIs side by side. */
export async function startComparison(
  projectId: string,
  input: { assetIds?: string[]; prompt?: string; models: { provider: string; model?: string }[] },
): Promise<Comparison> {
  return (await apiFetch<Data<Comparison>>(`/projects/${projectId}/comparisons`, { method: "POST", body: JSON.stringify(input) })).data;
}

export async function listComparisons(projectId: string): Promise<Comparison[]> {
  return (await apiFetch<Data<Comparison[]>>(`/projects/${projectId}/comparisons`)).data;
}

export async function getComparison(projectId: string, comparisonId: string): Promise<Comparison> {
  return (await apiFetch<Data<Comparison>>(`/projects/${projectId}/comparisons/${comparisonId}`)).data;
}

export async function getComparisonRunFiles(projectId: string, comparisonId: string, jobId: string): Promise<Record<string, string>> {
  const { files } = (await apiFetch<Data<{ files: { path: string; content: string }[] }>>(
    `/projects/${projectId}/comparisons/${comparisonId}/runs/${jobId}/files`,
  )).data;
  return Object.fromEntries(files.map((file) => [file.path, file.content]));
}

/** "3 options": one AI makes three designs side by side (of the site when baseVersionId is given). */
export async function startOptions(
  projectId: string,
  input: { prompt: string; baseVersionId?: string; ai?: { provider: string; model?: string } | null },
): Promise<Comparison> {
  const body = { prompt: input.prompt, ...(input.baseVersionId ? { baseVersionId: input.baseVersionId } : {}), ...(input.ai ? { ai: input.ai } : {}) };
  return (await apiFetch<Data<Comparison>>(`/projects/${projectId}/options`, { method: "POST", body: JSON.stringify(body) })).data;
}

/** Keeps one option and has the AI bring in parts of another: the kept one's version, and the AI change that follows. */
export async function mixOptions(projectId: string, comparisonId: string, input: { keepJobId: string; fromJobId: string; prompt?: string }): Promise<{ versionId: string; job: Job }> {
  return (await apiFetch<Data<{ versionId: string; job: Job }>>(`/projects/${projectId}/comparisons/${comparisonId}/mix`, { method: "POST", body: JSON.stringify(input) })).data;
}

/** Makes a finished run the project's newest version. */
export async function chooseComparisonRun(projectId: string, comparisonId: string, jobId: string): Promise<{ versionId: string; versionNumber: number }> {
  return (await apiFetch<Data<{ versionId: string; versionNumber: number }>>(
    `/projects/${projectId}/comparisons/${comparisonId}/runs/${jobId}/use`,
    { method: "POST" },
  )).data;
}

export type AuditCategory = "seo" | "accessibility" | "performance";

export type AuditCheck = {
  category: AuditCategory;
  id: string;
  weight: number;
  passed: boolean;
  /** What's wrong, in plain words (null when passed). */
  message: string | null;
  /** Where it's fixed: in the code (the AI can) or in the SEO settings. */
  fix: "code" | "settings" | null;
};

export type VersionAudit = {
  versionId: string;
  versionNumber: number;
  checkedAt: string;
  scores: Record<AuditCategory, number>;
  checks: AuditCheck[];
  /** Instructions for an AI edit that fixes the code problems, or null. */
  fixPrompt: string | null;
};

/** The SEO / accessibility / speed score of a version. May take a few seconds the first time. */
export async function getVersionAudit(projectId: string, versionId: string): Promise<VersionAudit> {
  return (await apiFetch<Data<VersionAudit>>(`/projects/${projectId}/versions/${versionId}/audit`)).data;
}

/** A reference picture a version can be compared with. */
export type DesignReference = { id: string; label: string | null; name: string; fromWebsite: boolean };

/** "Does it match?": a version next to its design. */
export type DesignCheck = {
  versionId: string;
  versionNumber: number;
  reference: DesignReference;
  references: DesignReference[];
  score: number;
  verdict: string;
  width: number;
  /** Height / width of the compared pictures. */
  aspect: number;
  /** Where they differ (0-1 of the picture; diff 0-1). */
  differences: { x: number; y: number; w: number; h: number; diff: number }[];
  areas: string[];
  /** The page as rendered (a data: URL). */
  rendered: string;
  fixPrompt: string;
  checkedAt: string;
};

export async function checkDesign(projectId: string, versionId: string, assetId?: string): Promise<DesignCheck> {
  return (await apiFetch<Data<DesignCheck>>(`/projects/${projectId}/versions/${versionId}/design-check`, {
    method: "POST",
    body: JSON.stringify(assetId ? { assetId } : {}),
  })).data;
}
