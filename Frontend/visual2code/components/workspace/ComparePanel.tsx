"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  assetUrl,
  pdfPageUrl,
  cancelGeneration,
  chooseComparisonRun,
  getAiProviders,
  getComparison,
  getComparisonRunFiles,
  listComparisons,
  startComparison,
  type AiProvider,
  type Asset,
  type Comparison,
  type ComparisonRun,
} from "@/lib/api";
import { buildStackPreviewAsync } from "@/lib/preview";
import { STACK_LABEL } from "@/lib/stacks";

const POLL_MS = 1500;
const MAX_MODELS = 4;
const FINISHED = new Set(["completed", "failed", "cancelled"]);

const usd = (micros: number | null) => {
  if (micros === null) return "unknown";
  const value = micros / 1_000_000;
  return value > 0 && value < 0.01 ? "<$0.01" : `$${value.toFixed(2)}`;
};
const seconds = (ms: number | null) => (ms === null ? "–" : `${Math.round(ms / 1000)}s`);

type Props = {
  projectId: string;
  assets: Asset[];
  canEdit: boolean;
  /** Why runs can't be turned into a version right now (unsaved edits), if so. */
  useBlockedReason: string | null;
  onUsed: (versionId: string) => Promise<void>;
  onClose: () => void;
};

/**
 * "Compare AIs": the same screenshots and instructions to 2-4 AIs at once,
 * side by side with a live preview, design match, scores, time and cost.
 * "Use this one" makes a run the project's newest version.
 */
export function ComparePanel({ projectId, assets, canEdit, useBlockedReason, onUsed, onClose }: Props) {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [history, setHistory] = useState<Comparison[]>([]);
  const [view, setView] = useState<"new" | "result">("new");

  useEffect(() => {
    let active = true;
    listComparisons(projectId).then((list) => {
      if (!active) return;
      setHistory(list);
      if (list[0] && list[0].runs.some((run) => !FINISHED.has(run.job.status))) {
        setComparison(list[0]);
        setView("result");
      }
    }, () => {});
    return () => { active = false; };
  }, [projectId]);

  // Follow the runs until every one has finished.
  const comparisonId = comparison?.id;
  const running = comparison?.runs.some((run) => !FINISHED.has(run.job.status)) ?? false;
  useEffect(() => {
    if (!comparisonId || !running) return;
    const timer = setInterval(() => {
      getComparison(projectId, comparisonId).then(setComparison, () => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [projectId, comparisonId, running]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="compare-title"
        onClick={(event) => event.stopPropagation()}
        className="flex h-full w-full max-w-6xl flex-col bg-white shadow-xl dark:bg-zinc-950"
      >
        <header className="flex flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <h2 id="compare-title" className="font-semibold">Compare AIs</h2>
          <div className="ml-2 flex gap-1 text-sm">
            <button
              onClick={() => setView("new")}
              aria-pressed={view === "new"}
              className={`rounded-md px-2.5 py-1 ${view === "new" ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}
            >
              New comparison
            </button>
            {history.length > 0 && (
              <select
                aria-label="Earlier comparisons"
                value={view === "result" ? comparison?.id ?? "" : ""}
                onChange={(e) => {
                  const picked = history.find((c) => c.id === e.target.value);
                  if (picked) {
                    setComparison(picked);
                    setView("result");
                  }
                }}
                className="rounded-md border border-zinc-300 bg-white px-2 py-1 dark:border-zinc-700 dark:bg-zinc-900"
              >
                <option value="" disabled>Earlier comparisons</option>
                {history.map((c) => (
                  <option key={c.id} value={c.id}>
                    {new Date(c.createdAt).toLocaleString()} · {c.runs.map((r) => r.modelLabel ?? r.model).join(" vs ")}
                  </option>
                ))}
              </select>
            )}
          </div>
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 text-sm">
          {view === "new" ? (
            <NewComparison
              projectId={projectId}
              assets={assets}
              canEdit={canEdit}
              onStarted={(started) => {
                setComparison(started);
                setHistory((list) => [started, ...list.filter((c) => c.id !== started.id)]);
                setView("result");
              }}
            />
          ) : comparison ? (
            <Results
              projectId={projectId}
              comparison={comparison}
              canEdit={canEdit}
              useBlockedReason={useBlockedReason}
              onUsed={async (jobId, versionId) => {
                setComparison({ ...comparison, chosenJobId: jobId });
                await onUsed(versionId);
              }}
            />
          ) : null}
        </div>
      </section>
    </div>
  );
}

function NewComparison({ projectId, assets, canEdit, onStarted }: {
  projectId: string;
  assets: Asset[];
  canEdit: boolean;
  onStarted: (comparison: Comparison) => void;
}) {
  const [providers, setProviders] = useState<AiProvider[] | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  // The newest screenshot is picked to start with.
  const [assetIds, setAssetIds] = useState<string[]>(assets.length ? [assets[assets.length - 1].id] : []);
  const [prompt, setPrompt] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getAiProviders().then((data) => {
      if (!active) return;
      // OpenRouter's huge list is left out here; pick its models in the chat.
      setProviders(data.providers.filter((p) => p.available && p.models.length > 0));
    }, (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the AIs"));
    return () => { active = false; };
  }, []);

  const needsVision = assetIds.length > 0;
  const toggle = (value: string) =>
    setPicked((list) => (list.includes(value) ? list.filter((v) => v !== value) : list.length >= MAX_MODELS ? list : [...list, value]));

  async function start(event: FormEvent) {
    event.preventDefault();
    setStarting(true);
    setError(null);
    try {
      const started = await startComparison(projectId, {
        ...(assetIds.length ? { assetIds } : {}),
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
        models: picked.map((value) => {
          const [provider, model] = value.split("::");
          return { provider, model };
        }),
      });
      onStarted(started);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start the comparison");
    } finally {
      setStarting(false);
    }
  }

  if (!canEdit) return <p className="text-zinc-500">You have view-only access to this project.</p>;
  return (
    <form onSubmit={(e) => void start(e)} className="max-w-3xl space-y-5">
      <p className="text-zinc-600 dark:text-zinc-400">
        Send the same design to several AIs and see which does it best for the money. Each AI is billed as a normal generation. Nothing changes in your project until you pick one.
      </p>

      <fieldset className="space-y-2">
        <legend className="font-medium">Screenshots</legend>
        {assets.length === 0 ? (
          <p className="text-zinc-500">No screenshots or PDFs in this project yet: add one in the chat first, or compare on instructions alone.</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {assets.map((asset) => (
              <li key={asset.id}>
                <label className={`block cursor-pointer overflow-hidden rounded-md border-2 ${assetIds.includes(asset.id) ? "border-zinc-900 dark:border-zinc-100" : "border-transparent"}`}>
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={assetIds.includes(asset.id)}
                    onChange={() => setAssetIds((ids) => (ids.includes(asset.id) ? ids.filter((id) => id !== asset.id) : [...ids, asset.id]))}
                  />
                  {/* eslint-disable-next-line @next/next/no-img-element -- authenticated API image */}
                  <img
                    src={asset.kind === "REFERENCE_PDF" ? pdfPageUrl(projectId, asset.id) : assetUrl(projectId, asset.id)}
                    alt={asset.kind === "REFERENCE_PDF" ? `${asset.originalName ?? "PDF"} (${asset.details.pageCount ?? "?"} pages)` : asset.label ?? asset.originalName ?? "Screenshot"}
                    title={asset.kind === "REFERENCE_PDF" ? `${asset.originalName ?? "PDF"}: ${asset.details.renderedPages} page picture(s) sent to each AI` : undefined}
                    width={96}
                    height={64}
                    className="h-16 w-24 object-cover object-top"
                  />
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <div className="space-y-1">
        <label htmlFor="compare-prompt" className="font-medium">Instructions (optional)</label>
        <textarea id="compare-prompt" rows={2} value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={4000} className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 dark:border-zinc-700 dark:bg-zinc-900" />
      </div>

      <fieldset className="space-y-2">
        <legend className="font-medium">AIs to compare <span className="font-normal text-zinc-500">· pick 2 to {MAX_MODELS}</span></legend>
        {!providers ? (
          <p className="text-zinc-500">Loading…</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {providers.map((provider) => (
              <div key={provider.id} className="rounded-md border border-zinc-200 p-2 dark:border-zinc-800">
                <p className="mb-1 font-medium">{provider.label}{provider.keySource === "workspace" && <span className="ml-1 text-xs font-normal text-zinc-500">your key</span>}</p>
                {provider.models.map((model) => {
                  const value = `${provider.id}::${model.id}`;
                  const blind = needsVision && model.vision === false;
                  return (
                    <label key={value} className={`flex items-center gap-2 py-0.5 ${blind ? "opacity-50" : ""}`}>
                      <input
                        type="checkbox"
                        checked={picked.includes(value)}
                        disabled={blind || (!picked.includes(value) && picked.length >= MAX_MODELS)}
                        onChange={() => toggle(value)}
                      />
                      {model.label}
                      {blind && <span className="text-xs text-zinc-500">can&apos;t read images</span>}
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </fieldset>

      {error && <p role="alert" className="text-red-700 dark:text-red-400">{error}</p>}
      <button
        type="submit"
        disabled={starting || picked.length < 2 || (assetIds.length === 0 && !prompt.trim())}
        className="rounded-md bg-zinc-900 px-4 py-2 font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
      >
        {starting ? "Starting…" : `Compare ${picked.length || ""} AIs`.replace("  ", " ")}
      </button>
    </form>
  );
}

function Results({ projectId, comparison, canEdit, useBlockedReason, onUsed }: {
  projectId: string;
  comparison: Comparison;
  canEdit: boolean;
  useBlockedReason: string | null;
  onUsed: (jobId: string, versionId: string) => Promise<void>;
}) {
  // Highlights: best design match, cheapest and fastest among finished runs.
  const done = comparison.runs.filter((run) => run.job.status === "completed");
  const best = (pick: (run: ComparisonRun) => number | null, lowest = false) => {
    const values = done.map(pick).filter((v): v is number => v !== null);
    if (values.length < 2 || values.every((v) => v === values[0])) return null;
    return lowest ? Math.min(...values) : Math.max(...values);
  };
  const highlights = {
    match: best((run) => run.match),
    cost: best((run) => run.costMicros, true),
    time: best((run) => run.durationMs, true),
  };

  return (
    <div className="space-y-3">
      <p className="text-zinc-600 dark:text-zinc-400">
        {comparison.imageCount ? `${comparison.imageCount} screenshot${comparison.imageCount === 1 ? "" : "s"}` : "No screenshots"}
        {comparison.prompt ? ` · “${comparison.prompt.slice(0, 120)}”` : ""}
      </p>
      <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {comparison.runs.map((run) => (
          <RunCard
            key={run.jobId}
            projectId={projectId}
            comparisonId={comparison.id}
            run={run}
            chosen={comparison.chosenJobId === run.jobId}
            highlights={highlights}
            canEdit={canEdit}
            useBlockedReason={useBlockedReason}
            onUsed={onUsed}
          />
        ))}
      </ul>
      <p className="text-xs text-zinc-500">
        Design match compares the page with the first screenshot at a glance (layout and colours, not fine detail). Costs are estimates.
      </p>
    </div>
  );
}

function RunCard({ projectId, comparisonId, run, chosen, highlights, canEdit, useBlockedReason, onUsed }: {
  projectId: string;
  comparisonId: string;
  run: ComparisonRun;
  chosen: boolean;
  highlights: { match: number | null; cost: number | null; time: number | null };
  canEdit: boolean;
  useBlockedReason: string | null;
  onUsed: (jobId: string, versionId: string) => Promise<void>;
}) {
  const [html, setHtml] = useState<string | null>(null);
  const [using, setUsing] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = run.job.status;
  const runningNow = !FINISHED.has(status);

  async function stop() {
    setStopping(true);
    try {
      await cancelGeneration(projectId, run.jobId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't stop it");
      setStopping(false);
    }
  }

  // Once finished: load the run's files and build its preview in its stack.
  useEffect(() => {
    if (status !== "completed") return;
    let active = true;
    getComparisonRunFiles(projectId, comparisonId, run.jobId)
      .then((files) => buildStackPreviewAsync(files, run.stack ?? "react"))
      .then((built) => active && setHtml(built.html), () => {});
    return () => { active = false; };
  }, [projectId, comparisonId, run.jobId, run.stack, status]);

  async function use() {
    setUsing(true);
    setError(null);
    try {
      const { versionId } = await chooseComparisonRun(projectId, comparisonId, run.jobId);
      await onUsed(run.jobId, versionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't use this one");
    } finally {
      setUsing(false);
    }
  }

  const badge = (on: boolean, text: string) => (on ? <span className="ml-1 rounded bg-emerald-100 px-1 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">{text}</span> : null);

  return (
    <li className={`flex flex-col overflow-hidden rounded-lg border ${chosen ? "border-emerald-600" : "border-zinc-200 dark:border-zinc-800"}`}>
      <div className="flex items-baseline gap-2 px-3 py-2">
        <h3 className="font-medium">{run.modelLabel ?? run.model ?? run.providerLabel}</h3>
        <span className="text-xs text-zinc-500">
          {run.providerLabel}{run.keySource === "workspace" ? " · your key" : ""}{run.stack ? ` · ${STACK_LABEL[run.stack]}` : ""}
        </span>
        {chosen && <span className="ml-auto text-xs font-medium text-emerald-700 dark:text-emerald-400">✓ In use</span>}
      </div>

      {/* A desktop-width render, scaled down to the card. */}
      <div className="relative h-56 overflow-hidden border-y border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900">
        {html ? (
          <iframe
            title={`Preview from ${run.modelLabel ?? run.providerLabel}`}
            sandbox="allow-scripts"
            srcDoc={html}
            loading="lazy"
            tabIndex={-1}
            className="pointer-events-none absolute left-0 top-0 h-[900px] w-[1280px] origin-top-left scale-[0.3] border-0 bg-white"
          />
        ) : (
          <p className="p-4 text-zinc-500">
            {status === "failed" ? "This AI couldn't finish." : status === "cancelled" ? "Cancelled." : `Working… ${run.job.progress}%`}
          </p>
        )}
      </div>

      <div className="flex-1 space-y-1 px-3 py-2">
        {status === "failed" && <p className="text-red-700 dark:text-red-400">{run.job.error}</p>}
        {status === "completed" && (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 tabular-nums">
            <dt className="text-zinc-500">Design match</dt>
            <dd>{run.match === null ? "–" : `${run.match}%`}{badge(highlights.match !== null && run.match === highlights.match, "closest")}</dd>
            <dt className="text-zinc-500">SEO · A11y · Speed</dt>
            <dd>{run.scores ? `${run.scores.seo} · ${run.scores.accessibility} · ${run.scores.performance}` : "–"}</dd>
            <dt className="text-zinc-500">Time</dt>
            <dd>{seconds(run.durationMs)}{badge(highlights.time !== null && run.durationMs === highlights.time, "fastest")}</dd>
            <dt className="text-zinc-500">Cost</dt>
            <dd>{usd(run.costMicros)}{badge(highlights.cost !== null && run.costMicros === highlights.cost, "cheapest")}</dd>
            {!!run.repairs && (<><dt className="text-zinc-500">Auto-fixes</dt><dd>{run.repairs}</dd></>)}
          </dl>
        )}
        {error && <p role="alert" className="text-red-700 dark:text-red-400">{error}</p>}
      </div>

      {runningNow && canEdit && (
        <div className="px-3 pb-3">
          <button
            onClick={() => void stop()}
            disabled={stopping || run.job.cancelRequested}
            className="w-full rounded-md border border-zinc-300 px-3 py-1.5 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            {stopping || run.job.cancelRequested ? "Stopping…" : "Stop this AI"}
          </button>
        </div>
      )}
      {status === "completed" && canEdit && !chosen && (
        <div className="px-3 pb-3">
          <button
            onClick={() => void use()}
            disabled={using || Boolean(useBlockedReason)}
            title={useBlockedReason ?? "Make this the project's newest version"}
            className="w-full rounded-md bg-zinc-900 px-3 py-1.5 font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
          >
            {using ? "Saving…" : "Use this one"}
          </button>
        </div>
      )}
    </li>
  );
}
