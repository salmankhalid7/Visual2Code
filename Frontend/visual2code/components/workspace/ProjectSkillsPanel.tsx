"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { addSkill, getSkills, getTaste, setProjectAutoPick, setProjectSkill, type CatalogSkill, type ProjectSkill, type ProjectSkills, type TasteStatus } from "@/lib/api";

/** One row of the list: a skill already in the library, or a recommended one not added yet. */
type Row =
  | { kind: "library"; key: string; title: string; text: string; category: string; on: boolean; skill: ProjectSkill }
  | { kind: "catalog"; key: string; title: string; text: string; category: string; on: false; entry: CatalogSkill };

/**
 * The skills this project uses, as one simple list: every skill (the
 * workspace's and the recommended ones) with one button to use it here.
 * A recommended skill is added to the library on first use, switched on
 * for this project only.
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
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState<CatalogSkill[]>([]);
  const [taste, setTaste] = useState<TasteStatus | null>(null);

  useEffect(() => {
    let active = true;
    getSkills().then((data) => active && setCatalog(data.catalog)).catch(() => {});
    getTaste().then((data) => active && setTaste(data)).catch(() => {});
    return () => { active = false; };
  }, []);
  // Offer "My taste" once there's something to learn and it isn't learned yet (or is out of date).
  const tasteHint = taste?.canManage && taste.ready && (!taste.skill || taste.newSince >= 5)
    ? taste.skill
      ? `You've made ${taste.newSince} changes since your taste skill was learned.`
      : `You seem to have a style: we've seen ${taste.edits + taste.prompts} changes you made.`
    : null;

  const dialogRef = useRef<HTMLDivElement>(null);
  // Keyboard and screen reader users start inside the window.
  useEffect(() => dialogRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const rows = useMemo<Row[]>(() => {
    if (!state) return [];
    const inLibrary = new Set(state.skills.map((s) => s.catalogId).filter(Boolean));
    const byCatalogId = new Map(catalog.map((c) => [c.id, c]));
    const library: Row[] = state.skills.map((skill) => ({
      kind: "library",
      key: skill.id,
      title: skill.title,
      text: (skill.catalogId && byCatalogId.get(skill.catalogId)?.tagline) || skill.description,
      category: (skill.catalogId && byCatalogId.get(skill.catalogId)?.category) || "Yours",
      on: skill.active,
      skill,
    }));
    const extra: Row[] = state.canManage
      ? catalog.filter((c) => !inLibrary.has(c.id)).map((entry) => ({
        kind: "catalog", key: `cat:${entry.id}`, title: entry.title, text: entry.tagline, category: entry.category, on: false, entry,
      }))
      : [];
    return [...library, ...extra];
  }, [state, catalog]);

  const words = query.trim().toLowerCase();
  const shown = words ? rows.filter((r) => `${r.title} ${r.text} ${r.category}`.toLowerCase().includes(words)) : rows;
  const using = shown.filter((r) => r.on);
  const others = shown.filter((r) => !r.on);
  const activeCount = state?.skills.filter((s) => s.active).length ?? 0;
  const full = state ? activeCount >= state.limits.enabled : false;

  async function toggle(row: Row) {
    if (!state) return;
    setBusy(row.key);
    setError(null);
    try {
      if (row.kind === "library") {
        onChange(await setProjectSkill(projectId, row.skill.id, !row.on));
      } else {
        // Added switched off for the workspace, then on for this project only.
        const added = await addSkill({ id: row.entry.id, enabled: false });
        onChange(await setProjectSkill(projectId, added.id, true));
      }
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

  const rowView = (row: Row) => {
    const working = busy === row.key;
    const blocked = !state?.canEdit || busy !== null || (!row.on && full);
    return (
      <li key={row.key}>
        <button
          onClick={() => void toggle(row)}
          disabled={blocked}
          aria-pressed={row.on}
          title={!row.on && full ? `${state?.limits.enabled} skills are already in use. Stop one first.` : undefined}
          className={`flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed ${row.on
            ? "border-emerald-300 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40"
            : "border-zinc-200 hover:border-zinc-400 hover:bg-zinc-50 disabled:opacity-60 dark:border-zinc-800 dark:hover:border-zinc-600 dark:hover:bg-zinc-800/50"}`}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{row.title}</span>
            <span className="block truncate text-xs text-zinc-500">{row.text}</span>
          </span>
          <span
            className={`shrink-0 rounded-md px-2.5 py-1 text-xs font-semibold ${row.on
              ? "bg-emerald-600 text-white"
              : "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"}`}
          >
            {working ? (row.kind === "catalog" ? "Adding…" : "…") : row.on ? "✓ Using" : "Use"}
          </span>
        </button>
        {!row.on && row.kind === "library" && onTry && state?.canEdit && (
          <button
            onClick={async () => {
              setTrying(row.skill.id);
              try { await onTry(row.skill); } finally { setTrying(null); }
            }}
            disabled={tryBlockedReason !== null || trying !== null}
            title={tryBlockedReason ?? "Rebuild the site with this skill, then compare before and after"}
            className="ml-3 mt-0.5 text-xs text-violet-700 underline disabled:opacity-40 dark:text-violet-300"
          >
            {trying === row.skill.id ? "Starting…" : "Try it first"}
          </button>
        )}
      </li>
    );
  };

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-skills-title"
        onClick={(e) => e.stopPropagation()}
        className="mt-10 flex max-h-[85vh] w-full max-w-lg flex-col rounded-xl bg-white shadow-xl outline-none dark:bg-zinc-900"
      >
        <div className="border-b border-zinc-200 p-4 dark:border-zinc-800">
          <div className="flex items-center gap-3">
            <h2 id="project-skills-title" className="flex-1 text-lg font-semibold">Skills</h2>
            {state && <span className="text-xs text-zinc-500">{activeCount} of {state.limits.enabled} in use</span>}
            <button onClick={onClose} aria-label="Close" className="rounded-md px-2 text-xl leading-none text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
          </div>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">Click a skill to use it on this site. Click again to stop.</p>
          {state && (
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search skills (e.g. design, animation, SEO)"
              aria-label="Search skills"
              className="mt-3 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-950"
            />
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {error && <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}

          {!state && loadError ? (
            <div role="alert" className="space-y-2 text-sm">
              <p className="text-red-700 dark:text-red-400">{loadError}</p>
              {onRetry && <button onClick={onRetry} className="rounded-md border border-zinc-300 px-3 py-1.5 font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800">Try again</button>}
            </div>
          ) : !state ? (
            <p className="text-sm text-zinc-500">Loading…</p>
          ) : shown.length === 0 ? (
            <p className="text-sm text-zinc-500">{words ? `No skills match “${query}”.` : "No skills yet."}</p>
          ) : (
            <>
              {using.length > 0 && (
                <>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Using on this site</h3>
                  <ul className="mb-5 space-y-2">{using.map(rowView)}</ul>
                </>
              )}
              {others.length > 0 && (
                <>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">{using.length > 0 ? "More skills" : "All skills"}</h3>
                  <ul className="space-y-2">{others.map(rowView)}</ul>
                </>
              )}
            </>
          )}
          {state && !state.canEdit && <p className="mt-3 text-xs text-zinc-500">You have view-only access to this project.</p>}
        </div>

        {state && (
          <div className="space-y-2 border-t border-zinc-200 p-4 text-sm dark:border-zinc-800">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="size-4"
                checked={state.autoPick !== false}
                disabled={!state.canEdit || busy !== null}
                onChange={(e) => void chooseAutoPick(e.target.checked)}
              />
              <span>Also let the AI pick extra skills and components for each change</span>
            </label>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-500">
              <Link href="/skills" target="_blank" className="underline">Add your own skill</Link>
              {onCheck && activeCount > 0 && <button onClick={onCheck} className="underline">Check the site follows its skills</button>}
            </div>
            {tasteHint && (
              <p className="rounded-md bg-violet-50 px-3 py-2 text-xs text-violet-900 dark:bg-violet-950/50 dark:text-violet-200">
                ✨ {tasteHint}{" "}
                <Link href="/skills" target="_blank" className="font-medium underline">{taste?.skill ? "Learn again" : "Learn my taste"}</Link>
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
