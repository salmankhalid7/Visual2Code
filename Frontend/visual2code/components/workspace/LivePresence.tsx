"use client";

import { useEffect, useRef, useState } from "react";
import { leaveProject, sendHeartbeat, type LivePerson, type LiveState } from "@/lib/api";

const DOING: Record<LivePerson["activity"], string> = {
  viewing: "looking",
  editing: "editing code",
  asking: "asking the AI for a change",
};

function newSessionId() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `tab${Math.random().toString(36).slice(2, 14)}`;
}

/**
 * Keeps this tab's presence alive (a heartbeat every few seconds, slower
 * while the tab is hidden) and returns what's live on the project.
 */
export function useLivePresence(projectId: string, status: { activity: LivePerson["activity"]; file: string | null; dirty: boolean }, enabled: boolean) {
  const [sessionId] = useState(newSessionId);
  const [live, setLive] = useState<LiveState | null>(null);
  const latest = useRef(status);
  useEffect(() => {
    latest.current = status;
  });
  const key = `${status.activity}|${status.file ?? ""}|${status.dirty}`;

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const beat = async () => {
      clearTimeout(timer);
      let wait = 5_000;
      try {
        const state = await sendHeartbeat(projectId, { sessionId, ...latest.current });
        if (stopped) return;
        setLive(state);
        wait = state.heartbeatMs;
      } catch {
        wait = 15_000;
      }
      if (!stopped) timer = setTimeout(() => void beat(), document.hidden ? Math.max(wait, 15_000) : wait);
    };
    void beat();
    const onVisible = () => !document.hidden && void beat();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // A change of activity is sent at once (key), not only on the next beat.
  }, [projectId, sessionId, enabled, key]);

  useEffect(() => () => { void leaveProject(projectId, sessionId).catch(() => undefined); }, [projectId, sessionId]);
  return live;
}

/** The faces of everyone here (shown only when someone else is). */
export function PresenceFaces({ people }: { people: LivePerson[] }) {
  if (!people.some((p) => !p.you)) return null;
  const shown = people.slice(0, 5);
  const label = people.map((p) => `${p.you ? "You" : p.name}: ${DOING[p.activity]}${p.file ? ` (${p.file})` : ""}`).join("\n");
  return (
    <div className="flex items-center" role="group" aria-label={`Here now: ${people.length} people`} title={label}>
      {shown.map((person, i) => (
        <span
          key={person.userId}
          className="relative -ml-1.5 flex h-7 w-7 items-center justify-center overflow-hidden rounded-full border-2 border-white text-[10px] font-semibold text-white first:ml-0 dark:border-zinc-950"
          style={{ background: person.color, zIndex: shown.length - i }}
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- account picture */}
          {person.imageUrl ? <img src={person.imageUrl} alt="" className="h-full w-full object-cover" /> : person.initials}
          {person.activity !== "viewing" && <span aria-hidden className="absolute bottom-0 right-0 h-2 w-2 rounded-full border border-white bg-amber-400 dark:border-zinc-950" />}
          <span className="sr-only">{person.you ? "You" : person.name}, {DOING[person.activity]}</span>
        </span>
      ))}
      {people.length > shown.length && <span className="ml-1 text-xs text-zinc-500">+{people.length - shown.length}</span>}
    </div>
  );
}

/**
 * What teammates are doing that affects you: a newer version they saved, an
 * AI change they started, or code they're editing at the same time.
 */
export function LiveBanner({ live, knownLatest, jobIsMine, dirty, onShowLatest }: {
  live: LiveState | null;
  /** The newest version number this tab has in its list. */
  knownLatest: number;
  jobIsMine: boolean;
  dirty: boolean;
  onShowLatest: () => void;
}) {
  if (!live) return null;
  const others = live.people.filter((p) => !p.you);
  const messages: { key: string; text: string; action?: { label: string; run: () => void } }[] = [];
  const newer = live.latestVersion && live.latestVersion.number > knownLatest ? live.latestVersion : null;
  if (newer && !newer.by?.you) {
    messages.push({
      key: `v${newer.number}`,
      text: `${newer.by?.name ?? "Someone"} made version ${newer.number}.`,
      action: { label: "Show it", run: onShowLatest },
    });
  }
  if (live.job && !jobIsMine && live.job.by && !live.job.by.you) {
    messages.push({ key: `j${live.job.id}`, text: `${live.job.by.name} is asking the AI for a change. You'll see it when it's done.` });
  }
  const coEditors = others.filter((p) => p.activity === "editing" && p.dirty);
  if (dirty && coEditors.length) {
    messages.push({ key: "edit", text: `${coEditors.map((p) => p.name).join(", ")} ${coEditors.length > 1 ? "are" : "is"} also editing code${coEditors[0].file ? ` (${coEditors[0].file})` : ""}. Save soon; each save is its own version, so nothing is lost.` });
  }
  if (!messages.length) return null;
  return (
    <div role="status" className="space-y-1 border-b border-blue-200 bg-blue-50 px-4 py-2 text-sm text-blue-900 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-100">
      {messages.map((m) => (
        <p key={m.key} className="flex flex-wrap items-center gap-2">
          <span aria-hidden>●</span>
          {m.text}
          {m.action && <button type="button" onClick={m.action.run} className="rounded-md border border-blue-300 px-2 py-0.5 text-xs font-medium hover:bg-blue-100 dark:border-blue-800 dark:hover:bg-blue-900">{m.action.label}</button>}
        </p>
      ))}
    </div>
  );
}
