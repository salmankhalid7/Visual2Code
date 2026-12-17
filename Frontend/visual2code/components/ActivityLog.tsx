"use client";

import { useAuth, useOrganization } from "@clerk/nextjs";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ApiError, listAuditEvents, type AuditEvent } from "@/lib/api";
import { AppHeader } from "./AppHeader";

const ACTION_LABELS: Record<string, string> = {
  "project.created": "created project",
  "project.deleted": "deleted project",
  "project.exported": "downloaded",
  "asset.uploaded": "uploaded an image to",
  "generation.started": "started a generation in",
  "version.saved": "saved code in",
  "version.restored": "restored a version in",
  "skill.added": "added the skill",
  "skill.removed": "removed the skill",
  "skill.edited": "edited the skill",
};

function describe(event: AuditEvent): string {
  const meta = event.metadata as { name?: string; number?: number; restoredFromNumber?: number; edit?: boolean; enabled?: boolean };
  const label = event.action === "skill.toggled"
    ? `switched ${meta.enabled ? "on" : "off"} the skill`
    : ACTION_LABELS[event.action] ?? event.action;
  const extra = [
    meta.name && `"${meta.name}"`,
    event.action === "generation.started" && (meta.edit ? "(AI edit)" : "(new design)"),
    event.action === "version.restored" && meta.restoredFromNumber !== undefined && `(v${meta.restoredFromNumber} → v${meta.number})`,
    (event.action === "version.saved" || event.action === "project.exported") && meta.number !== undefined && `(v${meta.number})`,
  ].filter(Boolean);
  return [label, ...extra].join(" ");
}

/** The workspace's audit log: who did what, newest first. */
export function ActivityLog() {
  const { isLoaded, userId, orgId } = useAuth();
  if (!isLoaded) return null;
  return (
    <div className="flex flex-1 flex-col">
      <AppHeader />
      <Events key={`${userId}:${orgId ?? "personal"}`} />
    </div>
  );
}

function Events() {
  const { organization } = useOrganization();
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "forbidden" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (before?: string) => {
    try {
      const page = await listAuditEvents(before);
      setEvents((current) => (before ? [...current, ...page.events] : page.events));
      setNextCursor(page.nextCursor);
      setState("ready");
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setState("forbidden");
      else {
        setError(err instanceof Error ? err.message : "Could not load activity");
        setState("error");
      }
    }
  }, []);

  useEffect(() => {
    // Loads the first page once, when the workspace's view mounts.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- data fetch on mount
    void load();
  }, [load]);

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-10">
      <Link href="/" className="text-sm text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">← Projects</Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Activity</h1>
      <p className="mt-1 text-sm text-zinc-500">
        {organization ? `Everything members did in ${organization.name}.` : "Everything you did in your personal workspace."}
      </p>

      {state === "forbidden" && (
        <p role="alert" className="mt-8 text-sm text-zinc-600 dark:text-zinc-400">Only team admins can see this team’s activity.</p>
      )}
      {state === "error" && <p role="alert" className="mt-8 text-sm text-red-600">{error}</p>}
      {state === "loading" && <p className="mt-8 text-sm text-zinc-500">Loading…</p>}

      {state === "ready" && (
        <>
          <ul className="mt-8 divide-y divide-zinc-200 rounded-lg border border-zinc-200 text-sm dark:divide-zinc-800 dark:border-zinc-800">
            {events.length === 0 && <li className="p-4 text-zinc-500">No activity yet.</li>}
            {events.map((event) => (
              <li key={event.id} className="flex flex-wrap items-baseline gap-2 p-4">
                <span className="font-medium">{event.actor ? event.actor.name ?? event.actor.email : "A deleted user"}</span>
                <span className="text-zinc-600 dark:text-zinc-400">{describe(event)}</span>
                <time dateTime={event.createdAt} className="ml-auto text-xs text-zinc-500">
                  {new Date(event.createdAt).toLocaleString()}
                </time>
              </li>
            ))}
          </ul>
          {nextCursor && (
            <button
              onClick={() => void load(nextCursor)}
              className="mt-4 rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Load more
            </button>
          )}
        </>
      )}
    </main>
  );
}
