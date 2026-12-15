import { apiFetch } from "./client";

type Data<T> = { data: T };

export type LivePerson = {
  userId: number;
  name: string;
  initials: string;
  imageUrl: string | null;
  color: string;
  activity: "viewing" | "editing" | "asking";
  file: string | null;
  dirty: boolean;
  since: number;
  you: boolean;
};
type Who = { userId: number; name: string; you: boolean } | null;
export type LiveState = {
  people: LivePerson[];
  latestVersion: { id: string; number: number; createdAt: string; source: string; by: Who } | null;
  job: { id: string; status: string; startedAt: string; by: Who } | null;
  heartbeatMs: number;
};

/** "I'm here, doing this": answers with who else is here and the newest work. */
export const sendHeartbeat = async (projectId: string, beat: { sessionId: string; activity: LivePerson["activity"]; file?: string | null; dirty?: boolean }) =>
  (await apiFetch<Data<LiveState>>(`/projects/${projectId}/presence`, { method: "POST", body: JSON.stringify(beat) })).data;

export const leaveProject = (projectId: string, sessionId: string) =>
  apiFetch<void>(`/projects/${projectId}/presence/leave`, { method: "POST", body: JSON.stringify({ sessionId }) });
