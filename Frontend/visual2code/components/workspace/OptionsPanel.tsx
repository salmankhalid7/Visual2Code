"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  cancelGeneration, chooseComparisonRun, getComparison, getComparisonRunFiles, listComparisons, mixOptions, startOptions,
  type Comparison, type ComparisonRun, type Job,
} from "@/lib/api";
import { buildStackPreviewAsync } from "@/lib/preview";
import { savedAiChoice } from "./AiPicker";

const POLL_MS = 1500;
const FINISHED = new Set(["completed", "failed", "cancelled"]);
const primary = "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900";
const secondary = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800";
const field = "w-full rounded-md border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700";

export const OPTION_HINTS: Record<string, string> = {
  refined: "Clean, calm and polished",
  bold: "Stronger, bigger, more personality",
  fresh: "A different layout",
};

/**
 * "3 options": one AI makes three designs at once (refined, bold, a fresh
 * layout). The person picks one, or keeps one and mixes in parts of another.
 * Nothing changes on the site until they choose.
 */
export function OptionsPanel({ projectId, baseVersionId, stack, initialPrompt = "", canEdit, blockedReason, onUsed, onMixStarted, onClose }: {
  projectId: string;
  /** The version shown now: options change it. null when the site isn't built yet. */
  baseVersionId: string | null;
  stack: string;
  initialPrompt?: string;
  canEdit: boolean;
  /** Why options can't be used now (unsaved edits, the AI is busy), if so. */
  blockedReason: string | null;
  onUsed: (versionId: string) => Promise<void>;
  onMixStarted: (job: Job) => void;
  onClose: () => void;
}) {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mixKeep, setMixKeep] = useState("");
  const [mixFrom, setMixFrom] = useState("");
  const [mixWords, setMixWords] = useState("");
  const [mixing, setMixing] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => dialogRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Options still being made (the window was closed meanwhile): show them again.
  useEffect(() => {
    if (initialPrompt) return;
    let active = true;
    listComparisons(projectId).then((list) => {
      const latest = list[0];
      const recent = latest && Date.now() - new Date(latest.createdAt).getTime() < 24 * 3600 * 1000;
      if (active && latest?.kind === "options" && (latest.runs.some((r) => !FINISHED.has(r.job.status)) || (recent && !latest.chosenJobId))) setComparison(latest);
    }, () => {});
    return () => { active = false; };
  }, [projectId, initialPrompt]);

  const comparisonId = comparison?.id;
  const running = comparison?.runs.some((run) => !FINISHED.has(run.job.status)) ?? false;
  useEffect(() => {
    if (!comparisonId || !running) return;
    const timer = setInterval(() => getComparison(projectId, comparisonId).then(setComparison, () => {}), POLL_MS);
    return () => clearInterval(timer);
  }, [projectId, comparisonId, running]);

  async function start(event?: FormEvent) {
    event?.preventDefault();
    if (!prompt.trim()) return;
    setStarting(true);
    setError(null);
    try {
      setComparison(await startOptions(projectId, { prompt: prompt.trim(), ...(baseVersionId ? { baseVersionId } : {}), ai: savedAiChoice() }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start the options");
    } finally {
      setStarting(false);
    }
  }

  async function mix() {
    if (!comparison || !mixKeep || !mixFrom) return;
    setMixing(true);
    setError(null);
    try {
      const { job } = await mixOptions(projectId, comparison.id, { keepJobId: mixKeep, fromJobId: mixFrom, ...(mixWords.trim() ? { prompt: mixWords.trim() } : {}) });
      onMixStarted(job);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't mix them");
      // The kept option may already be saved (the AI part is what failed): show it.
      void onUsed("").catch(() => {});
    } finally {
      setMixing(false);
    }
  }

  const done = comparison?.runs.filter((run) => run.job.status === "completed") ?? [];
  const nameOf = (run: ComparisonRun) => run.optionLabel ?? "Option";
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="options-title"
        onClick={(e) => e.stopPropagation()}
        className="mt-6 w-full max-w-6xl rounded-xl bg-white p-5 shadow-xl outline-none dark:bg-zinc-900"
      >
        <div className="flex items-start gap-3">
          <div className="flex-1">
            <h2 id="options-title" className="text-lg font-semibold">✦ 3 options</h2>
            <p className="mt-0.5 text-sm text-zinc-600 dark:text-zinc-400">
              The AI makes three different designs at once. Pick the one you like, or keep one and mix in parts of another. Nothing changes until you choose.
            </p>
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-md px-2 text-xl leading-none text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {error && <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}

        {!comparison ? (
          <form onSubmit={start} className="mt-4 space-y-3">
            <label className="block space-y-1">
              <span className="text-sm font-medium">What should the options be?</span>
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                rows={3}
                className={field}
                placeholder={baseVersionId ? "e.g. a new hero section, or: redesign the whole page" : "e.g. a website for my bakery in Leeds"}
              />
            </label>
            <ul className="grid gap-2 text-xs text-zinc-500 sm:grid-cols-3">
              {Object.entries(OPTION_HINTS).map(([id, hint]) => <li key={id} className="rounded-md bg-zinc-50 px-2 py-1.5 dark:bg-zinc-800/60"><b className="text-zinc-700 dark:text-zinc-300">{id === "fresh" ? "Fresh layout" : id[0].toUpperCase() + id.slice(1)}:</b> {hint}</li>)}
            </ul>
            <div className="flex flex-wrap items-center gap-3">
              <button type="submit" disabled={!canEdit || starting || !prompt.trim()} className={primary}>{starting ? "Starting…" : "Make 3 options"}</button>
              <p className="text-xs text-zinc-500">Three AI builds at once: it costs about three changes and takes a minute or two.</p>
            </div>
          </form>
        ) : (
          <>
            <p className="mt-4 text-sm text-zinc-600 dark:text-zinc-400"><span className="font-medium text-zinc-900 dark:text-zinc-100">“{comparison.prompt}”</span>{running ? " · making them…" : ""}</p>
            <ul className="mt-3 grid gap-3 md:grid-cols-3">
              {comparison.runs.map((run) => (
                <OptionCard
                  key={run.jobId}
                  projectId={projectId}
                  comparisonId={comparison.id}
                  run={run}
                  stack={run.stack ?? stack}
                  chosen={comparison.chosenJobId === run.jobId}
                  blockedReason={!canEdit ? "You have view-only access." : blockedReason}
                  onUsed={async (versionId) => {
                    setComparison({ ...comparison, chosenJobId: run.jobId });
                    await onUsed(versionId);
                    onClose();
                  }}
                  onError={setError}
                />
              ))}
            </ul>

            {done.length >= 2 && canEdit && (
              <section className="mt-4 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <h3 className="text-sm font-medium">Mix two</h3>
                <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                  <span>Keep</span>
                  <select value={mixKeep} onChange={(e) => setMixKeep(e.target.value)} className="rounded-md border border-zinc-300 bg-transparent px-2 py-1 dark:border-zinc-700" aria-label="Option to keep">
                    <option value="">pick…</option>
                    {done.map((run) => <option key={run.jobId} value={run.jobId}>{nameOf(run)}</option>)}
                  </select>
                  <span>and take from</span>
                  <select value={mixFrom} onChange={(e) => setMixFrom(e.target.value)} className="rounded-md border border-zinc-300 bg-transparent px-2 py-1 dark:border-zinc-700" aria-label="Option to take from">
                    <option value="">pick…</option>
                    {done.filter((run) => run.jobId !== mixKeep).map((run) => <option key={run.jobId} value={run.jobId}>{nameOf(run)}</option>)}
                  </select>
                </div>
                <input
                  value={mixWords}
                  onChange={(e) => setMixWords(e.target.value)}
                  placeholder="What to take, e.g. its colours and the big photo layout (optional)"
                  className={`${field} mt-2`}
                />
                <button onClick={() => void mix()} disabled={!mixKeep || !mixFrom || mixing || blockedReason !== null} title={blockedReason ?? undefined} className={`${secondary} mt-2`}>
                  {mixing ? "Mixing…" : "Mix them"}
                </button>
              </section>
            )}
            {!running && (
              <button onClick={() => { setComparison(null); setMixKeep(""); setMixFrom(""); }} className="mt-3 text-sm text-zinc-500 underline">Make new options</button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function OptionCard({ projectId, comparisonId, run, stack, chosen, blockedReason, onUsed, onError }: {
  projectId: string;
  comparisonId: string;
  run: ComparisonRun;
  stack: string;
  chosen: boolean;
  blockedReason: string | null;
  onUsed: (versionId: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [using, setUsing] = useState(false);
  const status = run.job.status;

  useEffect(() => {
    if (status !== "completed") return;
    let active = true;
    getComparisonRunFiles(projectId, comparisonId, run.jobId)
      .then((files) => buildStackPreviewAsync(files, stack))
      .then((built) => active && setHtml(built.html), () => {});
    return () => { active = false; };
  }, [projectId, comparisonId, run.jobId, stack, status]);

  async function use() {
    setUsing(true);
    try {
      const { versionId } = await chooseComparisonRun(projectId, comparisonId, run.jobId);
      await onUsed(versionId);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Couldn't use this one");
    } finally {
      setUsing(false);
    }
  }

  return (
    <li className={`flex flex-col overflow-hidden rounded-lg border ${chosen ? "border-emerald-600" : "border-zinc-200 dark:border-zinc-800"}`}>
      <div className="flex items-baseline gap-2 px-3 py-2">
        <h3 className="font-medium">{run.optionLabel ?? "Option"}</h3>
        <span className="text-xs text-zinc-500">{OPTION_HINTS[run.option ?? ""] ?? ""}</span>
        {chosen && <span className="ml-auto text-xs font-medium text-emerald-700 dark:text-emerald-400">✓ In use</span>}
      </div>
      <div className="relative h-64 overflow-hidden border-y border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
        {html ? (
          <iframe
            title={`Preview of the ${run.optionLabel ?? "option"} design`}
            sandbox="allow-scripts"
            srcDoc={html}
            tabIndex={-1}
            className="pointer-events-none absolute left-0 top-0 h-[1000px] w-[1280px] origin-top-left scale-[0.27] border-0 bg-white"
          />
        ) : (
          <p className="p-4 text-sm text-zinc-500">
            {status === "failed" ? run.job.error ?? "This option couldn't be made." : status === "cancelled" ? "Stopped." : `Designing… ${run.job.progress}%`}
          </p>
        )}
      </div>
      <div className="flex items-center gap-2 px-3 py-2">
        {status === "completed" ? (
          <button onClick={() => void use()} disabled={using || chosen || blockedReason !== null} title={blockedReason ?? undefined} className={primary}>
            {using ? "Using…" : chosen ? "In use" : "Use this one"}
          </button>
        ) : !FINISHED.has(status) ? (
          <button onClick={() => void cancelGeneration(projectId, run.jobId).catch(() => {})} className="text-xs text-zinc-500 underline">Stop</button>
        ) : null}
      </div>
    </li>
  );
}
