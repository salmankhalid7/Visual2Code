import { apiFetch } from "./client";

export type AiModel = {
  id: string;
  label: string;
  tier?: "best" | "balanced" | "fast";
  /** Whether it can read screenshots; null when the provider doesn't say. */
  vision: boolean | null;
};

export type AiProvider = {
  id: string;
  label: string;
  company: string;
  description: string;
  keyUrl: string | null;
  /** Whether a key is connected, so generations can use it. */
  available: boolean;
  /** Whose key: the workspace's own, the platform's, or the demo. */
  keySource: "workspace" | "platform" | "demo" | "chatgpt_plan" | null;
  /** "chatgpt": connected by signing in with ChatGPT (the person's own plan), not a key. */
  connectWith?: "chatgpt";
  status?: "active" | "limited" | "signin" | "not_eligible" | null;
  statusMessage?: string | null;
  /** e.g. "sk-…a1b2" for the workspace's own key; never the key itself. */
  keyHint: string | null;
  defaultModel: string | null;
  models: AiModel[];
};

export type AiChoice = { provider: string; model?: string };

type Data<T> = { data: T };

export type AiProviders = {
  default: AiChoice | null;
  providers: AiProvider[];
  /** Whether the caller may connect or change keys (personal workspace, team admins). */
  canManageKeys: boolean;
  /** False until the server has its encryption key; keys can't be saved before. */
  keyStorageReady: boolean;
  /** Best value among the usable AIs, learned from AI comparisons (null until enough runs). */
  recommended: { provider: string; model: string; quality: number; avgCostMicros: number | null; runs: number } | null;
};

/** Every AI the app knows, which are connected, and the default choice. */
export async function getAiProviders(): Promise<AiProviders> {
  return (await apiFetch<Data<AiProviders>>("/ai/providers")).data;
}

export type AiCredential = {
  provider: string;
  keyHint: string;
  addedBy: { name: string | null; email: string } | null;
  createdAt: string;
  updatedAt: string;
  lastVerifiedAt: string | null;
  lastUsedAt: string | null;
};

/** The workspace's own connected keys (metadata only). */
export async function listAiCredentials(): Promise<AiCredential[]> {
  return (await apiFetch<Data<AiCredential[]>>("/ai/credentials")).data;
}

/** Checks the key with the provider, then saves it encrypted. */
export async function connectAiKey(provider: string, apiKey: string): Promise<AiCredential> {
  return (await apiFetch<Data<AiCredential>>(`/ai/credentials/${encodeURIComponent(provider)}`, {
    method: "PUT",
    body: JSON.stringify({ apiKey }),
  })).data;
}

/** Re-checks a saved key with the provider. */
export async function testAiKey(provider: string): Promise<AiCredential> {
  return (await apiFetch<Data<AiCredential>>(`/ai/credentials/${encodeURIComponent(provider)}/test`, { method: "POST" })).data;
}

export async function removeAiKey(provider: string): Promise<void> {
  await apiFetch<void>(`/ai/credentials/${encodeURIComponent(provider)}`, { method: "DELETE" });
}

/** Totals for one group of AI calls. Costs are micro-dollars (1 USD = 1,000,000). */
export type UsageGroup = { calls: number; costMicros: number; inputTokens: number; outputTokens: number };

export type UsageLimits = {
  month: string;
  resetsAt: string;
  spentMicros: number;
  /** The allowance on the platform's own keys (null limit = unlimited). */
  included: { limitMicros: number | null; spentMicros: number };
  /** The workspace's own limit on all of its AI spending (null = none set). */
  workspaceLimit: { limitMicros: number | null; spentMicros: number };
};

export type UsageReport = {
  month: string;
  totals: UsageGroup & { unpricedCalls: number };
  byDay: { date: string; costMicros: number; calls: number }[];
  byModel: (UsageGroup & { provider: string; providerLabel: string; model: string; keySource: string })[];
  byProject: (UsageGroup & { projectId: string | null; name: string })[];
  byUser: (UsageGroup & { userId: number | null; name: string })[];
  limits: UsageLimits;
};

/** The workspace's AI spending for a month ("2026-11"; default this month). Admins only. */
export async function getUsage(month?: string): Promise<UsageReport> {
  const query = month ? `?month=${encodeURIComponent(month)}` : "";
  return (await apiFetch<Data<UsageReport>>(`/usage${query}`)).data;
}

/** Sets the workspace's monthly AI spending limit in USD, or null for none. */
export async function setMonthlyLimit(monthlyLimitUsd: number | null): Promise<UsageLimits> {
  return (await apiFetch<Data<UsageLimits>>("/usage/limit", {
    method: "PUT",
    body: JSON.stringify({ monthlyLimitUsd }),
  })).data;
}

/** A provider's full model list, fetched live by the API. */
export async function getLiveModels(provider: string): Promise<AiModel[]> {
  return (await apiFetch<Data<AiModel[]>>(`/ai/providers/${encodeURIComponent(provider)}/models`)).data;
}
