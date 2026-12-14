"use client";

import { useEffect, useState } from "react";
import { checkDesign, downloadAsset, type DesignCheck } from "@/lib/api";

const scoreTone = (score: number) =>
  score >= 88 ? "text-emerald-700 dark:text-emerald-400" : score >= 75 ? "text-lime-700 dark:text-lime-400" : score >= 60 ? "text-amber-700 dark:text-amber-400" : "text-red-700 dark:text-red-400";

/**
 * "Does it match?": the design picture next to the page as built, a score,
 * the areas that differ highlighted, and a one-click AI fix.
 */
export function DesignCheckPanel({ projectId, versionId, canEdit, fixBlockedReason, onFix, onClose }: {
  projectId: string;
  versionId: string;
  canEdit: boolean;
  fixBlockedReason: string | null;
  /** Starts an AI edit with this prompt, showing the AI this reference picture. */
  onFix: (prompt: string, referenceId: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const [referenceId, setReferenceId] = useState<string | undefined>(undefined);
  const [check, setCheck] = useState<DesignCheck | null>(null);
  const [referenceUrl, setReferenceUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showDifferences, setShowDifferences] = useState(true);
  const [fixing, setFixing] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    checkDesign(projectId, versionId, referenceId).then(
      async (result) => {
        if (!active) return;
        setCheck(result);
        try {
          const blob = await downloadAsset(projectId, result.reference.id);
          if (!active) return;
          objectUrl = URL.createObjectURL(blob);
          setReferenceUrl(objectUrl);
        } catch { /* the picture just isn't shown */ }
      },
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't compare with the design"),
    );
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [projectId, versionId, referenceId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function fix() {
    if (!check) return;
    setFixing(true);
    try {
      if (await onFix(check.fixPrompt, check.reference.id)) onClose();
    } finally {
      setFixing(false);
    }
  }

  const loading = !check && !error;
  const frame = check ? { aspectRatio: `1 / ${check.aspect}` } : undefined;

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="match-title"
        onClick={(event) => event.stopPropagation()}
        className="mt-8 w-full max-w-5xl space-y-4 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="match-title" className="text-lg font-semibold">Does it match the design?</h2>
          {check && check.references.length > 1 && (
            <label className="flex items-center gap-1 text-xs text-zinc-600 dark:text-zinc-400">
              Compare with
              <select
                value={check.reference.id}
                onChange={(e) => { setReferenceId(e.target.value); setCheck(null); setReferenceUrl(null); setError(null); }}
                className="rounded border border-zinc-300 bg-white px-1 py-0.5 dark:border-zinc-700 dark:bg-zinc-900"
              >
                {check.references.map((r) => <option key={r.id} value={r.id}>{r.name}{r.label ? ` (${r.label})` : ""}</option>)}
              </select>
            </label>
          )}
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {loading && <p role="status" className="text-zinc-500">Opening the page and comparing it with the design… this takes a few seconds.</p>}
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}

        {check && (
          <>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <p className={`text-4xl font-semibold tabular-nums ${scoreTone(check.score)}`}>{check.score}%</p>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{check.verdict}</p>
                <p className="text-xs text-zinc-500">
                  Version {check.versionNumber} compared with {check.reference.name} at {check.width}px wide. A rough measure of layout, colours and big shapes; small text and exact pixels don&apos;t count.
                </p>
              </div>
              {canEdit && check.areas.length > 0 && (
                <button
                  type="button"
                  disabled={fixing || fixBlockedReason !== null}
                  title={fixBlockedReason ?? "The AI changes the page to look more like the design"}
                  onClick={() => void fix()}
                  className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
                >
                  {fixing ? "Starting…" : "Fix the differences"}
                </button>
              )}
            </div>

            {check.areas.length > 0 ? (
              <p className="text-zinc-700 dark:text-zinc-300">Most different: {check.areas.join("; ")}.</p>
            ) : (
              <p className="text-zinc-700 dark:text-zinc-300">No area stands out as different.</p>
            )}

            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={showDifferences} onChange={(e) => setShowDifferences(e.target.checked)} />
              Highlight the differences
            </label>

            <div className="grid gap-4 md:grid-cols-2">
              <figure className="space-y-1">
                <figcaption className="text-xs font-medium text-zinc-500">The design</figcaption>
                <div className="relative overflow-hidden rounded border border-zinc-200 bg-zinc-50 dark:border-zinc-800" style={frame}>
                  {referenceUrl
                    // eslint-disable-next-line @next/next/no-img-element -- local object URL
                    ? <img src={referenceUrl} alt="The design picture" className="absolute inset-0 h-full w-full object-cover object-top" />
                    : <p className="p-3 text-xs text-zinc-500">Loading…</p>}
                  {showDifferences && <Highlights check={check} />}
                </div>
              </figure>
              <figure className="space-y-1">
                <figcaption className="text-xs font-medium text-zinc-500">Your page (version {check.versionNumber})</figcaption>
                <div className="relative overflow-hidden rounded border border-zinc-200 bg-white dark:border-zinc-800" style={frame}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- a data: URL from the server */}
                  <img src={check.rendered} alt={`The page as built, version ${check.versionNumber}`} className="absolute inset-0 h-full w-full object-cover object-top" />
                  {showDifferences && <Highlights check={check} />}
                </div>
              </figure>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function Highlights({ check }: { check: DesignCheck }) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      {check.differences.map((cell) => (
        <span
          key={`${cell.x}-${cell.y}`}
          className="absolute border border-red-500/60 bg-red-500"
          style={{ left: `${cell.x * 100}%`, top: `${cell.y * 100}%`, width: `${cell.w * 100}%`, height: `${cell.h * 100}%`, opacity: Math.min(0.45, 0.12 + cell.diff) }}
        />
      ))}
    </div>
  );
}
