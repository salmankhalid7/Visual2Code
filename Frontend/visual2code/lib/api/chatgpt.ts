import { apiFetch } from "./client";
import type { AiModel } from "./ai";

type Data<T> = { data: T };

export type ChatgptStatus = {
  /** Whether this app may offer Sign in with ChatGPT (it has OpenAI's approval and client id). */
  enabled: boolean;
  connected: boolean;
  email: string | null;
  name: string | null;
  planUsage: boolean;
  /** active · limited (plan limit reached) · signin (sign in again) · not_eligible. */
  status: "active" | "limited" | "signin" | "not_eligible" | null;
  statusMessage: string | null;
  /** Whether "You're using your ChatGPT plan" was acknowledged. */
  noticeSeen: boolean;
  models: AiModel[];
  /** OpenAI's page for usage and per-app limits ("Manage usage"). */
  usageUrl: string;
};

export const getChatgptStatus = async () => (await apiFetch<Data<ChatgptStatus>>("/ai/chatgpt")).data;

/** The OpenAI address to send the browser to for "Sign in with ChatGPT". */
export const startChatgptConnect = async (returnTo: string) =>
  (await apiFetch<Data<{ url: string }>>("/ai/chatgpt/connect", { method: "POST", body: JSON.stringify({ returnTo }) })).data.url;

export const resumeChatgpt = async () => (await apiFetch<Data<ChatgptStatus>>("/ai/chatgpt/resume", { method: "POST" })).data;
export const acknowledgeChatgptNotice = () => apiFetch<void>("/ai/chatgpt/notice", { method: "POST" });
export const disconnectChatgpt = () => apiFetch<void>("/ai/chatgpt", { method: "DELETE" });
