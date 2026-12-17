"use client";

import { useEffect, useRef, useState } from "react";
import { checkSkills, type SkillCheck, type SkillCheckResult } from "@/lib/api";
import { savedAiChoice } from "./AiPicker";

const VERDICT: Record<SkillCheckResult["verdict"], { label: string; mark: string; className: string }> = {
  follows: { label: "Follows it", mark: "✓", className: "bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100" },
  mostly: { label: "Mostly", mark: "~", className: "bg-amber-100 text-amber-900 dark:bg-amber-900 dark:text-amber-100" },
  misses: { label: "Misses it", mark: "✗", className: "bg-red-100 text-red-900 dark:bg-red-900 dark:text-red-100" },
};

/** One request that fixes all the problems found. */
export function fixAllPrompt(results: SkillCheckResult[]): string {
  const items = results.flatMap((r) => r.problems.map((p) => `- ${p.prompt}`));
  return `Fix these problems so the site follows its skills. Change only what's listed:\n${items.join("\n")}`;
}

/**
 * "Check skills": the AI checks a version against the skills it was built
 * with, skill by skill, and lists what it misses; each fix is one click.
 */
export function SkillCheckPanel({ projectId, versionId, versionNumber, blockedReason, onApply, onClose }: {
  projectId: string;
  versionId: string;
  versionNumber: number;
  /** Why the AI can't take a request right now, if so. */
  blockedReason: string | null;
  /** Starts the AI edit; resolves to whether it started. */
  onApply: (prompt: string, label: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [result, setResult] = useState<SkillCheck | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    checkSkills(projectId, { versionId, ai: savedAiChoice() }).then(
      (r) => active && setResult(r),
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't check the skills"),
    ).finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [projectId, versionId]);

  const dialogRef = useRef<HTMLElement & HTMLDivElement>(null);
  // Keyboard and screen reader users start inside the window.
  useEffect(() => dialogRef.current?.focus(), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      setResult(await checkSkills(projectId, { versionId, refresh: true, ai: savedAiChoice() }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't check the skills");
    } finally {
      setLoading(false);
    }
  }

  async function apply(key: string, prompt: string, label: string) {
    setApplying(key);
    if (await onApply(prompt, label)) onClose();
    else setApplying(null);
  }

  const problemCount = result?.results.reduce((n, r) => n + r.problems.length, 0) ?? 0;
  const busy = applying !== null || blockedReason !== null;
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        ref={dialogRef} tabIndex={-1} role="dialog"
        aria-modal="true"
        aria-labelledby="skill-check-title"
        aria-busy={loading}
        onClick={(event) => event.stopPropagation()}
        className="my-12 w-full max-w-2xl space-y-4 rounded-lg outline-none bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex items-center gap-3">
          <h2 id="skill-check-title" className="text-lg font-semibold">Does v{versionNumber} follow its skills?</h2>
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {loading && (
          <div role="status" className="space-y-2">
            <p className="text-zinc-600 dark:text-zinc-400">The AI is checking the site against each skill, on a computer and a phone… This takes up to a minute.</p>
            {[0, 1].map((i) => <div key={i} className="h-20 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900" />)}
          </div>
        )}
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}

        {result && !loading && (
          <>
            <p className="text-zinc-700 dark:text-zinc-300">
              {problemCount === 0
                ? "All good: the site follows every skill."
                : `${problemCount} thing${problemCount === 1 ? "" : "s"} to fix across ${result.results.filter((r) => r.problems.length).length} skill${result.results.filter((r) => r.problems.length).length === 1 ? "" : "s"}.`}
            </p>
            <ul className="space-y-3">
              {result.results.map((r) => (
                <li key={r.skill} className="space-y-2 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-medium">{r.title}</h3>
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${VERDICT[r.verdict].className}`}>
                      <span aria-hidden>{VERDICT[r.verdict].mark} </span>{VERDICT[r.verdict].label}
                    </span>
                  </div>
                  {r.summary && <p className="text-zinc-600 dark:text-zinc-400">{r.summary}</p>}
                  {r.problems.length > 0 && (
                    <ol className="space-y-2 border-l-2 border-zinc-200 pl-3 dark:border-zinc-800">
                      {r.problems.map((p, i) => {
                        const key = `${r.skill}-${i}`;
                        return (
                          <li key={key} className="space-y-1">
                            <p className="font-medium">{p.title}</p>
                            {p.why && <p className="text-zinc-600 dark:text-zinc-400">{p.why}</p>}
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void apply(key, p.prompt, `Fixed for ${r.title}: ${p.title}`)}
                                disabled={busy}
                                className="rounded-md bg-zinc-900 px-3 py-1 text-xs font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
                              >
                                {applying === key ? "Starting…" : "Fix it"}
                              </button>
                              <details className="text-xs text-zinc-500">
                                <summary className="cursor-pointer">What the AI will be asked</summary>
                                <p className="mt-1 whitespace-pre-wrap">{p.prompt}</p>
                              </details>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </li>
              ))}
            </ul>
            {blockedReason && <p className="text-xs text-amber-700 dark:text-amber-400">{blockedReason}</p>}
            <div className="flex flex-wrap items-center gap-3 border-t border-zinc-200 pt-3 text-xs text-zinc-500 dark:border-zinc-800">
              {problemCount > 1 && (
                <button
                  type="button"
                  onClick={() => void apply("all", fixAllPrompt(result.results), `Fixed ${problemCount} skill problems`)}
                  disabled={busy}
                  className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
                >
                  {applying === "all" ? "Starting…" : `Fix all ${problemCount}`}
                </button>
              )}
              <p className="flex-1">
                {result.cached ? "Checked " : "Checked just now, "}{new Date(result.createdAt).toLocaleString()}
                {!result.sawScreenshots && " (from the code only: the page couldn't be shown to the AI)"}. Each fix makes a new version you can undo.
              </p>
              <button type="button" onClick={() => void refresh()} disabled={loading} className="rounded-md border border-zinc-300 px-2 py-1 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800">
                Check again
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
