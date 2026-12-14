import { apiFetch } from "./client";
import type { Job } from "./projects";

type Data<T> = { data: T };

/** A ready-made section a site can get (contact form, booking, menu…). */
export type BlockField = { id: string; label: string; placeholder?: string; required?: boolean; multiline?: boolean };
export type Block = { id: string; name: string; description: string; fields: BlockField[]; sendsToInbox: boolean };

export const listBlocks = async () => (await apiFetch<Data<Block[]>>("/projects/blocks")).data;

/** Adds a block: an AI edit of the newest version (the returned job is followed like any generation). */
export const addBlock = async (projectId: string, block: string, options: Record<string, string>, ai?: { provider: string; model?: string } | null) =>
  (await apiFetch<Data<Job>>(`/projects/${projectId}/blocks`, { method: "POST", body: JSON.stringify({ block, options, ...(ai ? { ai } : {}) }) })).data;

/** A message from one of the site's forms. */
export type Submission = { id: string; form: string; fields: Record<string, string>; pageUrl: string | null; createdAt: string; readAt: string | null };
export type Inbox = { submissions: Submission[]; unread: number; forms: { form: string; count: number }[]; nextBefore: string | null };

export const listSubmissions = async (projectId: string, { form, before }: { form?: string; before?: string } = {}) => {
  const params = new URLSearchParams();
  if (form) params.set("form", form);
  if (before) params.set("before", before);
  return (await apiFetch<Data<Inbox>>(`/projects/${projectId}/submissions${params.size ? `?${params}` : ""}`)).data;
};

export const markSubmission = async (projectId: string, id: string, read: boolean) =>
  (await apiFetch<Data<Submission>>(`/projects/${projectId}/submissions/${id}`, { method: "PATCH", body: JSON.stringify({ read }) })).data;

export const deleteSubmission = (projectId: string, id: string) =>
  apiFetch<void>(`/projects/${projectId}/submissions/${id}`, { method: "DELETE" });

/** "Start from your business": what to pick from. */
export type BusinessOptions = {
  kinds: { id: string; label: string; pages: string[] }[];
  styles: { id: string; label: string; description: string }[];
};
export type BusinessDetails = {
  name: string; kind: string; style: string; pages?: string[]; about?: string; location?: string;
  address?: string; phone?: string; email?: string; hours?: string; whatsapp?: string; colors?: string; language?: string;
};

export const getBusinessOptions = async () => (await apiFetch<Data<BusinessOptions>>("/projects/business-options")).data;

/** Builds a whole first site from the business's details (followed like any generation). */
export const startFromBusiness = async (projectId: string, details: BusinessDetails, ai?: { provider: string; model?: string } | null) =>
  (await apiFetch<Data<Job>>(`/projects/${projectId}/from-business`, { method: "POST", body: JSON.stringify({ ...details, ...(ai ? { ai } : {}) }) })).data;

/** One-click translations. */
export type SiteLanguage = { code: string; name: string; native: string; rtl: boolean };
export const listSiteLanguages = async () => (await apiFetch<Data<SiteLanguage[]>>("/projects/languages")).data;
export const translateSite = async (projectId: string, input: { mode: "add" | "replace"; languages: string[]; from?: string }, ai?: { provider: string; model?: string } | null) =>
  (await apiFetch<Data<Job>>(`/projects/${projectId}/translate`, { method: "POST", body: JSON.stringify({ ...input, ...(ai ? { ai } : {}) }) })).data;
