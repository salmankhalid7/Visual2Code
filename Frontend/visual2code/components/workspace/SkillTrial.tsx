"use client";

import { useEffect, useRef, useState } from "react";
import { getVersion, type VersionMeta } from "@/lib/api";
import type { LoadedAsset } from "@/lib/siteAssets";
import type { ProjectStack } from "@/lib/stacks";
import { Preview } from "./Preview";

export type Trial = NonNullable<VersionMeta["trial"]>;

/** The prompt for "Try it": apply one skill to the whole site, nothing else. */
export const trialPrompt = (title: string) =>
  `Restyle the whole site following the "${title}" skill. Keep every page, section, text, image, link and feature; change only what the skill asks for (look, layout, wording style), so the result can be compared with the version before.`;

/**
 * Over the preview after "Try it": the version applied a skill; compare it
 * with the version before, keep the skill for this project, or go back.
 */
export function SkillTrialBar({ trial, busy, onCompare, onKeep, onUndo, onDismiss }: {
  trial: Trial;
  busy: "keeping" | "undoing" | null;
  onCompare: () => void;
  onKeep: () => void;
  onUndo?: () => void;
  onDismiss: () => void;
}) {
  return (
    <div role="region" aria-label={`Trying ${trial.title}`} className="flex flex-wrap items-center gap-2 border-b border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-950 dark:border-violet-900 dark:bg-violet-950 dark:text-violet-100">
      <p className="min-w-0 flex-1">
        <span aria-hidden>✦ </span>Trying <strong>{trial.title}</strong>. Like it?
      </p>
      <button type="button" onClick={onCompare} className="rounded-md border border-violet-300 px-2.5 py-1 text-xs font-medium hover:bg-violet-100 dark:border-violet-700 dark:hover:bg-violet-900">
        Before / after
      </button>
      <button type="button" onClick={onKeep} disabled={busy !== null} className="rounded-md bg-violet-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-violet-600 disabled:opacity-50">
        {busy === "keeping" ? "Keeping…" : "Keep it"}
      </button>
      {onUndo && (
        <button type="button" onClick={onUndo} disabled={busy !== null} className="rounded-md border border-violet-300 px-2.5 py-1 text-xs font-medium hover:bg-violet-100 disabled:opacity-50 dark:border-violet-700 dark:hover:bg-violet-900">
          {busy === "undoing" ? "Going back…" : "Go back"}
        </button>
      )}
      <button type="button" onClick={onDismiss} aria-label="Hide" className="rounded px-1.5 text-base leading-none text-violet-700 hover:bg-violet-100 dark:text-violet-300 dark:hover:bg-violet-900">×</button>
    </div>
  );
}

const toRecord = (files: { path: string; content: string }[]) => Object.fromEntries(files.map((f) => [f.path, f.content]));

/** The version before and the one with the skill, side by side (stacked on phones). */
export function SkillTrialCompare({ projectId, trial, after, stack, assets, busy, onKeep, onUndo, onClose }: {
  projectId: string;
  trial: Trial;
  after: Record<string, string> | null;
  stack: ProjectStack;
  assets: LoadedAsset[];
  busy: "keeping" | "undoing" | null;
  onKeep: () => void;
  onUndo?: () => void;
  onClose: () => void;
}) {
  const [before, setBefore] = useState<Record<string, string> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!trial.beforeVersionId) return;
    let active = true;
    getVersion(projectId, trial.beforeVersionId).then(
      (v) => active && setBefore(toRecord(v.files)),
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the version before"),
    );
    return () => { active = false; };
  }, [projectId, trial.beforeVersionId]);

  const dialogRef = useRef<HTMLElement & HTMLDivElement>(null);
  // Keyboard and screen reader users start inside the window.
  useEffect(() => dialogRef.current?.focus(), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="trial-title" className="fixed inset-0 z-40 flex flex-col bg-white outline-none dark:bg-zinc-950">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
        <h2 id="trial-title" className="min-w-0 flex-1 font-semibold">
          Before and after <span className="text-violet-700 dark:text-violet-300">✦ {trial.title}</span>
        </h2>
        <button type="button" onClick={onKeep} disabled={busy !== null} className="rounded-md bg-violet-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-violet-600 disabled:opacity-50">
          {busy === "keeping" ? "Keeping…" : "Keep it"}
        </button>
        {onUndo && (
          <button type="button" onClick={onUndo} disabled={busy !== null} className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800">
            {busy === "undoing" ? "Going back…" : "Go back"}
          </button>
        )}
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-md px-2 text-xl leading-none text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
      </div>
      <div className="grid min-h-0 flex-1 grid-rows-2 lg:grid-cols-2 lg:grid-rows-1">
        <section aria-label="Before" className="flex min-h-0 flex-col border-b border-zinc-200 lg:border-r lg:border-b-0 dark:border-zinc-800">
          <p className="border-b border-zinc-200 px-3 py-1 text-xs font-medium text-zinc-500 dark:border-zinc-800">Before</p>
          <div className="min-h-0 flex-1">
            {error ? <p role="alert" className="p-4 text-sm text-red-600">{error}</p>
              : !trial.beforeVersionId ? <p className="p-4 text-sm text-zinc-500">There was no version before this one.</p>
              : before ? <Preview files={before} stack={stack} assets={assets} />
              : <p className="p-4 text-sm text-zinc-500">Loading…</p>}
          </div>
        </section>
        <section aria-label={`After, with ${trial.title}`} className="flex min-h-0 flex-col">
          <p className="border-b border-zinc-200 px-3 py-1 text-xs font-medium text-violet-700 dark:border-zinc-800 dark:text-violet-300">After, with {trial.title}</p>
          <div className="min-h-0 flex-1">
            {after ? <Preview files={after} stack={stack} assets={assets} /> : <p className="p-4 text-sm text-zinc-500">Loading…</p>}
          </div>
        </section>
      </div>
    </div>
  );
}
