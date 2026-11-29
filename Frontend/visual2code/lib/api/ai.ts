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
  defaultModel: string | null;
  models: AiModel[];
};

export type AiChoice = { provider: string; model?: string };

type Data<T> = { data: T };

/** Every AI the app knows, which are connected, and the default choice. */
export async function getAiProviders(): Promise<{ default: AiChoice | null; providers: AiProvider[] }> {
  return (await apiFetch<Data<{ default: AiChoice | null; providers: AiProvider[] }>>("/ai/providers")).data;
}

/** A provider's full model list, fetched live by the API. */
export async function getLiveModels(provider: string): Promise<AiModel[]> {
  return (await apiFetch<Data<AiModel[]>>(`/ai/providers/${encodeURIComponent(provider)}/models`)).data;
}
