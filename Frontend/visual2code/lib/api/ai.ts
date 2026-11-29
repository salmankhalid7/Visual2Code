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
  keySource: "workspace" | "platform" | "demo" | null;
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

/** A provider's full model list, fetched live by the API. */
export async function getLiveModels(provider: string): Promise<AiModel[]> {
  return (await apiFetch<Data<AiModel[]>>(`/ai/providers/${encodeURIComponent(provider)}/models`)).data;
}
