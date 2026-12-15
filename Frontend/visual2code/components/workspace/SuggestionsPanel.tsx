"use client";

import { useEffect, useState } from "react";
import { getDesignSuggestions, type DesignSuggestion, type DesignSuggestions } from "@/lib/api";
import { savedAiChoice } from "./AiPicker";

const AREA: Record<DesignSuggestion["area"], string> = {
  layout: "Layout", colours: "Colours", text: "Text", images: "Images", mobile: "Phones", trust: "Trust", conversion: "More customers", accessibility: "Easy to use",
};
const IMPACT: Record<DesignSuggestion["impact"], { label: string; className: string }> = {
  high: { label: "Big impact", className: "bg-green-100 text-green-900 dark:bg-green-900 dark:text-green-100" },
  medium: { label: "Medium", className: "bg-zinc-100 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200" },
  low: { label: "Small", className: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400" },
};

/**
 * "Ideas": the AI looks at the site like a designer and suggests a few
 * improvements; each can be applied with one click (an AI edit).
 */
export function SuggestionsPanel({ projectId, versionId, versionNumber, blockedReason, onApply, onClose }: {
  projectId: string;
  versionId: string;
  versionNumber: number;
  /** Why the AI can't take a request right now, if so. */
  blockedReason: string | null;
  /** Starts the AI edit; resolves to whether it started. */
  onApply: (prompt: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [result, setResult] = useState<DesignSuggestions | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    getDesignSuggestions(projectId, versionId, { ai: savedAiChoice() }).then(
      (r) => active && setResult(r),
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't get ideas"),
    ).finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [projectId, versionId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function refresh() {
    setLoading(true);
    setError(null);
    try {
      setResult(await getDesignSuggestions(projectId, versionId, { refresh: true, ai: savedAiChoice() }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't get ideas");
    } finally {
      setLoading(false);
    }
  }

  async function apply(index: number, suggestion: DesignSuggestion) {
    setApplying(index);
    if (await onApply(suggestion.prompt)) onClose();
    else setApplying(null);
  }

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="ideas-title"
        aria-busy={loading}
        onClick={(event) => event.stopPropagation()}
        className="my-12 w-full max-w-2xl space-y-4 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex items-center gap-3">
          <h2 id="ideas-title" className="text-lg font-semibold">Ideas to improve v{versionNumber}</h2>
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {loading && (
          <div role="status" className="space-y-2">
            <p className="text-zinc-600 dark:text-zinc-400">The AI is looking at your site on a computer and a phone… This takes up to a minute.</p>
            {[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-lg bg-zinc-100 dark:bg-zinc-900" />)}
          </div>
        )}
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}

        {result && !loading && (
          <>
            {result.summary && <p className="text-zinc-700 dark:text-zinc-300">{result.summary}</p>}
            <ol className="space-y-2">
              {result.suggestions.map((s, i) => (
                <li key={`${s.title}-${i}`} className="space-y-2 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-medium">{s.title}</h3>
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${IMPACT[s.impact].className}`}>{IMPACT[s.impact].label}</span>
                    <span className="text-xs text-zinc-500">{AREA[s.area]}</span>
                  </div>
                  <p className="text-zinc-600 dark:text-zinc-400">{s.why}</p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void apply(i, s)}
                      disabled={applying !== null || blockedReason !== null}
                      className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
                    >
                      {applying === i ? "Starting…" : "Do it"}
                    </button>
                    <details className="text-xs text-zinc-500">
                      <summary className="cursor-pointer">What the AI will be asked</summary>
                      <p className="mt-1 whitespace-pre-wrap">{s.prompt}</p>
                    </details>
                  </div>
                </li>
              ))}
            </ol>
            {blockedReason && <p className="text-xs text-amber-700 dark:text-amber-400">{blockedReason}</p>}
            <div className="flex flex-wrap items-center gap-3 border-t border-zinc-200 pt-3 text-xs text-zinc-500 dark:border-zinc-800">
              <p className="flex-1">
                {result.cached ? "Ideas from " : "Fresh ideas, "}{new Date(result.createdAt).toLocaleString()}
                {!result.sawScreenshots && " (from the code only: the page couldn't be shown to the AI)"}. Each “Do it” makes a new version you can undo.
              </p>
              <button type="button" onClick={() => void refresh()} disabled={loading} className="rounded-md border border-zinc-300 px-2 py-1 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800">
                New ideas
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
