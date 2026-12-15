"use client";

import { useEffect, useState } from "react";
import { getSiteStats, setSiteStatsEnabled, type SiteStats } from "@/lib/api";

const RANGES = [[1, "Today"], [7, "7 days"], [30, "30 days"], [90, "90 days"]] as const;
const DEVICE: Record<string, string> = { mobile: "Phone", tablet: "Tablet", desktop: "Computer" };
const number = (n: number) => n.toLocaleString();

function languageName(code: string) {
  try {
    return new Intl.DisplayNames(undefined, { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

function countryName(code: string) {
  const flag = code.length === 2 ? String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "";
  try {
    return `${flag} ${new Intl.DisplayNames(undefined, { type: "region" }).of(code) ?? code}`;
  } catch {
    return code;
  }
}

/** Visitors to the published site: counted without cookies or anything personal. */
export function StatsPanel({ projectId, canEdit, onClose }: { projectId: string; canEdit: boolean; onClose: () => void }) {
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<SiteStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    const load = () => getSiteStats(projectId, days).then(
      (result) => { if (active) { setStats(result); setError(null); } },
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the numbers"),
    );
    void load();
    // "On the site now" stays fresh while the panel is open.
    const timer = window.setInterval(load, 30_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [projectId, days]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function toggle() {
    if (!stats) return;
    setSaving(true);
    try {
      const { enabled } = await setSiteStatsEnabled(projectId, !stats.enabled);
      setStats({ ...stats, enabled });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change that");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="stats-title"
        onClick={(event) => event.stopPropagation()}
        className="my-12 w-full max-w-3xl space-y-4 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="stats-title" className="text-lg font-semibold">Visitors</h2>
          <div role="group" aria-label="Time range" className="flex rounded-md border border-zinc-300 p-0.5 dark:border-zinc-700">
            {RANGES.map(([value, label]) => (
              <button key={value} type="button" aria-pressed={days === value} onClick={() => setDays(value)} className={`rounded px-2 py-0.5 text-xs ${days === value ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}>
                {label}
              </button>
            ))}
          </div>
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
        {!stats && !error && <p className="text-zinc-500">Loading…</p>}

        {stats && (
          <>
            {!stats.published && stats.totals.views === 0 && (
              <p className="rounded-md bg-zinc-100 px-3 py-2 dark:bg-zinc-900">Publish your site and visitors are counted from then on. The preview and share links aren&apos;t counted.</p>
            )}
            {!stats.enabled && <p className="rounded-md bg-amber-50 px-3 py-2 text-amber-900 dark:bg-amber-950 dark:text-amber-200">Counting is off. Turn it on and publish again to count visitors.</p>}

            <div className="grid grid-cols-3 gap-2">
              <Tile label="Visitors" value={stats.totals.visitors} hint="Each person once a day" />
              <Tile label="Page views" value={stats.totals.views} />
              <Tile label="On the site now" value={stats.totals.live} live />
            </div>

            <DailyChart series={stats.series} />

            <div className="grid gap-4 sm:grid-cols-2">
              <List title="Pages" rows={stats.pages.map((p) => ({ name: p.name, visitors: p.visitors, extra: `${number(p.views)} views` }))} />
              <List title="Where visitors came from" rows={stats.sources} />
              <List title="Devices" rows={stats.devices.map((d) => ({ ...d, name: DEVICE[d.name] ?? d.name }))} />
              <List title="Languages" rows={stats.languages.map((l) => ({ ...l, name: languageName(l.name) }))} />
              {stats.countries.length > 0 && <List title="Countries" rows={stats.countries.map((c) => ({ ...c, name: countryName(c.name) }))} />}
            </div>

            <div className="flex flex-wrap items-center gap-3 border-t border-zinc-200 pt-3 text-xs text-zinc-500 dark:border-zinc-800">
              <p className="flex-1">No cookies and nothing personal is stored, so no cookie banner is needed. Bots and browsers that ask not to be tracked aren&apos;t counted.</p>
              {canEdit && (
                <button type="button" onClick={() => void toggle()} disabled={saving} className="rounded-md border border-zinc-300 px-2 py-1 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800">
                  {stats.enabled ? "Turn counting off" : "Turn counting on"}
                </button>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function Tile({ label, value, hint, live }: { label: string; value: number; hint?: string; live?: boolean }) {
  return (
    <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800" title={hint}>
      <p className="flex items-center gap-1.5 text-xs text-zinc-500">
        {live && <span aria-hidden className={`h-2 w-2 rounded-full ${value > 0 ? "bg-green-500" : "bg-zinc-300 dark:bg-zinc-700"}`} />}
        {label}
      </p>
      <p className="text-2xl font-semibold tabular-nums">{number(value)}</p>
    </div>
  );
}

/** Visitors per day: one series, so no legend; hover a day for its numbers. */
function DailyChart({ series }: { series: SiteStats["series"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...series.map((d) => d.visitors));
  const format = (day: string, opts: Intl.DateTimeFormatOptions) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { ...opts, timeZone: "UTC" });
  const shown = hover ?? series.length - 1;
  const point = series[shown];
  return (
    <figure className="space-y-1">
      <figcaption className="flex items-baseline justify-between text-xs text-zinc-500">
        <span>Visitors per day</span>
        {point && <span className="tabular-nums text-zinc-700 dark:text-zinc-300">{format(point.day, { weekday: "short", day: "numeric", month: "short" })}: {number(point.visitors)} visitor{point.visitors === 1 ? "" : "s"} · {number(point.views)} view{point.views === 1 ? "" : "s"}</span>}
      </figcaption>
      <div className="relative h-32 border-b border-zinc-200 dark:border-zinc-800" onMouseLeave={() => setHover(null)}>
        <div aria-hidden className="absolute inset-x-0 top-0 border-t border-dashed border-zinc-200 dark:border-zinc-800" />
        <span aria-hidden className="absolute -top-2 right-0 bg-white pl-1 text-[10px] text-zinc-400 tabular-nums dark:bg-zinc-950">{number(max)}</span>
        <ol className="absolute inset-0 flex items-end gap-[2px]">
          {series.map((d, i) => (
            <li key={d.day} className="flex h-full flex-1 items-end" onMouseEnter={() => setHover(i)}>
              <div
                className={`w-full rounded-t-[4px] ${i === hover ? "bg-blue-700 dark:bg-blue-300" : "bg-blue-600 dark:bg-blue-400"}`}
                style={{ height: `${d.visitors ? Math.max(3, (d.visitors / max) * 100) : 0}%` }}
              />
              <span className="sr-only">{format(d.day, { day: "numeric", month: "long" })}: {d.visitors} visitors, {d.views} page views</span>
            </li>
          ))}
        </ol>
      </div>
      {series.length > 1 && (
        <div aria-hidden className="flex justify-between text-[10px] text-zinc-400">
          <span>{format(series[0].day, { day: "numeric", month: "short" })}</span>
          <span>{format(series[series.length - 1].day, { day: "numeric", month: "short" })}</span>
        </div>
      )}
    </figure>
  );
}

function List({ title, rows }: { title: string; rows: { name: string; visitors: number; extra?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.visitors));
  return (
    <div>
      <h3 className="mb-1 text-xs font-medium text-zinc-500">{title}</h3>
      {rows.length === 0 ? <p className="text-xs text-zinc-400">Nothing yet</p> : (
        <ul className="space-y-1">
          {rows.map((row) => (
            <li key={row.name} className="relative flex items-center justify-between gap-2 overflow-hidden rounded px-2 py-1">
              <span aria-hidden className="absolute inset-y-0 left-0 rounded bg-blue-50 dark:bg-blue-950" style={{ width: `${(row.visitors / max) * 100}%` }} />
              <span className="relative truncate" title={row.name}>{row.name}</span>
              <span className="relative shrink-0 tabular-nums text-zinc-600 dark:text-zinc-400" title={row.extra}>{number(row.visitors)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
