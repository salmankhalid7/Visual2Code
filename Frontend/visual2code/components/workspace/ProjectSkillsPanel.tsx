"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { applyProjectSkillPack, getTaste, packState, setProjectAutoPick, setProjectSkill, type TasteStatus, type ProjectSkill, type ProjectSkills, type SkillPack } from "@/lib/api";

/**
 * Which of the workspace's skills this project uses. Each follows the
 * workspace (the Skills page) unless switched on or off here.
 */
export function ProjectSkillsPanel({ projectId, state, loadError = null, onRetry, onChange, onClose, onTry, tryBlockedReason = null, onCheck }: {
  projectId: string;
  state: ProjectSkills | null;
  /** Why the skills couldn't be loaded, if so. */
  loadError?: string | null;
  onRetry?: () => void;
  onChange: (state: ProjectSkills) => void;
  onClose: () => void;
  /** "Try it": builds the site with one skill, to compare before and after. */
  onTry?: (skill: ProjectSkill) => Promise<void>;
  /** Why "Try it" can't start now, if so. */
  tryBlockedReason?: string | null;
  /** Opens "Does it follow its skills?" for the version shown. */
  onCheck?: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [trying, setTrying] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [packNotice, setPackNotice] = useState<string | null>(null);
  const [taste, setTaste] = useState<TasteStatus | null>(null);
  useEffect(() => {
    let active = true;
    getTaste().then((data) => active && setTaste(data)).catch(() => {});
    return () => { active = false; };
  }, []);
  // Offer "My taste" once there's something to learn and it isn't learned yet (or is out of date).
  const tasteHint = taste?.canManage && taste.ready && (!taste.skill || taste.newSince >= 5)
    ? taste.skill
      ? `You've made ${taste.newSince} changes since your taste skill was learned.`
      : `You seem to have a style: we've seen ${taste.edits + taste.prompts} changes you made.`
    : null;

  async function choosePack(pack: SkillPack) {
    setBusy(`pack:${pack.id}`);
    setError(null);
    setPackNotice(null);
    try {
      onChange(await applyProjectSkillPack(projectId, pack.id));
      setPackNotice(`${pack.emoji} ${pack.title} is on for this project. Your next change uses it.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not use the pack");
    } finally {
      setBusy(null);
    }
  }
  const dialogRef = useRef<HTMLDivElement>(null);
  // Keyboard and screen reader users start inside the window.
  useEffect(() => dialogRef.current?.focus(), []);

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

  async function chooseAutoPick(on: boolean) {
    setBusy("autoPick");
    setError(null);
    try {
      onChange(await setProjectAutoPick(projectId, on));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change the setting");
    } finally {
      setBusy(null);
    }
  }

  const activeCount = state?.skills.filter((s) => s.active).length ?? 0;
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-skills-title"
        onClick={(e) => e.stopPropagation()}
        className="mt-10 w-full outline-none max-w-xl rounded-xl bg-white p-5 shadow-xl dark:bg-zinc-900"
      >
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 id="project-skills-title" className="text-lg font-semibold">Skills for this project</h2>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
              The AI follows these on every change here. Switch one on or off for this project only; the rest follow your
              workspace&apos;s <Link href="/skills" target="_blank" className="underline">Skills page</Link>.
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-md px-2 text-xl leading-none text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {state && (
          <label className="mt-4 flex items-start gap-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <input
              type="checkbox"
              className="mt-0.5 size-4"
              checked={state.autoPick !== false}
              disabled={!state.canEdit || busy === "autoPick"}
              onChange={(e) => chooseAutoPick(e.target.checked)}
            />
            <span className="text-sm">
              <span className="font-medium">Let the AI pick for each change</span>
              <span className="mt-0.5 block text-zinc-600 dark:text-zinc-400">
                Before each change, the AI picks up to 3 more skills from your library and the recommended list. On React
                sites it also picks up to 4 ready-made components from Kokonut UI, SmoothUI and Bklit UI and adds them for you.
              </span>
            </span>
          </label>
        )}

        {state && state.canEdit && (state.packs?.length ?? 0) > 0 && (
          <div className="mt-4">
            <p className="text-xs font-medium text-zinc-500">What kind of site is this? Pick a pack for this project:</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {state.packs.map((pack) => {
                const all = packState(pack, state.skills.map((s) => ({ catalogId: s.catalogId, on: s.active }))).all;
                return (
                  <button
                    key={pack.id}
                    onClick={() => void choosePack(pack)}
                    disabled={busy !== null || all}
                    aria-pressed={all}
                    title={`${pack.tagline} Skills: ${pack.skills.map((s) => s.title).join(", ")}.`}
                    className={`rounded-full border px-2.5 py-1 text-xs font-medium disabled:cursor-default ${all
                      ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"
                      : "border-zinc-300 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800"}`}
                  >
                    <span aria-hidden>{pack.emoji}</span> {busy === `pack:${pack.id}` ? "Switching on…" : pack.title}{all && " ✓"}
                  </button>
                );
              })}
            </div>
            {packNotice && <p role="status" className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">{packNotice}</p>}
          </div>
        )}

        {error && <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}

        {!state && loadError ? (
          <div role="alert" className="mt-6 space-y-2 text-sm">
            <p className="text-red-700 dark:text-red-400">{loadError}</p>
            {onRetry && <button onClick={onRetry} className="rounded-md border border-zinc-300 px-3 py-1.5 font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800">Try again</button>}
          </div>
        ) : !state ? (
          <p className="mt-6 text-sm text-zinc-500">Loading…</p>
        ) : state.skills.length === 0 ? (
          <div className="mt-6 rounded-lg border border-dashed border-zinc-300 p-4 text-sm dark:border-zinc-700">
            <p className="text-zinc-600 dark:text-zinc-400">Your workspace has no skills yet.</p>
            <Link href="/skills" target="_blank" className="mt-2 inline-block rounded-md bg-zinc-900 px-3 py-1.5 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900">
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
                    {!skill.active && onTry && state.canEdit && (
                      <button
                        onClick={async () => {
                          setTrying(skill.id);
                          try { await onTry(skill); } finally { setTrying(null); }
                        }}
                        disabled={tryBlockedReason !== null || trying !== null}
                        title={tryBlockedReason ?? "Rebuild the site with this skill, then compare before and after"}
                        className="mt-1.5 rounded-md border border-violet-300 px-2 py-0.5 text-xs font-medium text-violet-800 hover:bg-violet-50 disabled:opacity-40 dark:border-violet-800 dark:text-violet-200 dark:hover:bg-violet-950"
                      >
                        {trying === skill.id ? "Starting…" : "✦ Try it"}
                      </button>
                    )}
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
                    disabled={!state.canEdit || busy === skill.id || (!skill.active && activeCount >= state.limits.enabled)}
                    title={!skill.active && activeCount >= state.limits.enabled ? `${state.limits.enabled} skills are already in use here. Switch one off first.` : undefined}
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
        {state && state.skills.some((s) => !s.active) && onTry && state.canEdit && (
          <p className="mt-3 text-xs text-zinc-500">
            {tryBlockedReason ?? "“Try it” rebuilds the site with that skill so you can compare before and after, then keep it or go back."}
          </p>
        )}
        {onCheck && state?.skills.some((s) => s.active) && (
          <div className="mt-4 flex items-center gap-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
            <p className="flex-1 text-xs text-zinc-500">Is the site following these skills?</p>
            <button onClick={onCheck} className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800">
              Check the site
            </button>
          </div>
        )}
        {tasteHint && (
          <p className="mt-4 rounded-md bg-violet-50 px-3 py-2 text-xs text-violet-900 dark:bg-violet-950/50 dark:text-violet-200">
            ✨ {tasteHint}{" "}
            <Link href="/skills" target="_blank" className="font-medium underline">{taste?.skill ? "Learn again" : "Learn my taste"}</Link>
            {" "}so new sites start the way you like them.
          </p>
        )}
        {state && !state.canEdit && <p className="mt-3 text-xs text-zinc-500">You have view-only access to this project.</p>}
      </div>
    </div>
  );
}
