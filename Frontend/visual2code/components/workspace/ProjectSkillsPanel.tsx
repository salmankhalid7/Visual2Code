"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { setProjectSkill, type ProjectSkill, type ProjectSkills } from "@/lib/api";

/**
 * Which of the workspace's skills this project uses. Each follows the
 * workspace (the Skills page) unless switched on or off here.
 */
export function ProjectSkillsPanel({ projectId, state, onChange, onClose }: {
  projectId: string;
  state: ProjectSkills | null;
  onChange: (state: ProjectSkills) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function choose(skill: ProjectSkill, use: boolean | null) {
    setBusy(skill.id);
    setError(null);
    try {
      onChange(await setProjectSkill(projectId, skill.id, use));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change the skill");
    } finally {
      setBusy(null);
    }
  }

  const activeCount = state?.skills.filter((s) => s.active).length ?? 0;
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-skills-title"
        onClick={(e) => e.stopPropagation()}
        className="mt-10 w-full max-w-xl rounded-xl bg-white p-5 shadow-xl dark:bg-zinc-900"
      >
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 id="project-skills-title" className="text-lg font-semibold">Skills for this project</h2>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              The AI follows these on every change here. Switch one on or off for this project only; the rest follow your
              workspace&apos;s <Link href="/skills" className="underline">Skills page</Link>.
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-md px-2 text-xl leading-none text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {error && <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}

        {!state ? (
          <p className="mt-6 text-sm text-zinc-500">Loading…</p>
        ) : state.skills.length === 0 ? (
          <div className="mt-6 rounded-lg border border-dashed border-zinc-300 p-4 text-sm dark:border-zinc-700">
            <p className="text-zinc-600 dark:text-zinc-400">Your workspace has no skills yet.</p>
            <Link href="/skills" className="mt-2 inline-block rounded-md bg-zinc-900 px-3 py-1.5 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900">
              Browse skills
            </Link>
          </div>
        ) : (
          <>
            <p className="mt-4 text-xs text-zinc-500">{activeCount} of up to {state.limits.enabled} in use here.</p>
            <ul className="mt-2 divide-y divide-zinc-200 dark:divide-zinc-800">
              {state.skills.map((skill) => (
                <li key={skill.id} className="flex items-start gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{skill.title}</p>
                    <p className="line-clamp-2 text-sm text-zinc-600 dark:text-zinc-400">{skill.description}</p>
                    <p className="mt-1 text-xs text-zinc-500">
                      {skill.projectSetting === null
                        ? `Same as workspace (${skill.workspaceEnabled ? "on" : "off"})`
                        : `${skill.projectSetting ? "On" : "Off"} for this project only`}
                      {skill.projectSetting !== null && state.canEdit && (
                        <>
                          {" · "}
                          <button onClick={() => void choose(skill, null)} disabled={busy === skill.id} className="underline">Same as workspace</button>
                        </>
                      )}
                    </p>
                  </div>
                  <button
                    role="switch"
                    aria-checked={skill.active}
                    aria-label={`${skill.title} for this project`}
                    disabled={!state.canEdit || busy === skill.id}
                    onClick={() => void choose(skill, !skill.active)}
                    className={`relative mt-1 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${skill.active ? "bg-emerald-600" : "bg-zinc-300 dark:bg-zinc-700"}`}
                  >
                    <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${skill.active ? "translate-x-5" : "translate-x-0.5"}`} />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {state && !state.canEdit && <p className="mt-3 text-xs text-zinc-500">You have view-only access to this project.</p>}
      </div>
    </div>
  );
}
