"use client";

import { useAuth } from "@clerk/nextjs";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ApiError, getUsage, setMonthlyLimit, type UsageGroup, type UsageLimits, type UsageReport } from "@/lib/api";
import { AppHeader } from "./AppHeader";

const usd = (micros: number) => {
  const value = micros / 1_000_000;
  if (value > 0 && value < 0.01) return "<$0.01";
  return value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const compact = (n: number) => n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });

function shiftMonth(month: string, by: number): string {
  const [year, m] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, m - 1 + by, 1));
  return date.toISOString().slice(0, 7);
}
const monthLabel = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const KEY_LABEL: Record<string, string> = { platform: "Included AI", workspace: "Your key", demo: "Demo" };

/** The workspace's AI spending: what it cost, where, and the monthly limits. */
export function UsagePage() {
  const { isLoaded, userId, orgId } = useAuth();
  if (!isLoaded) return null;
  return (
    <div className="flex flex-1 flex-col">
      <AppHeader />
      <Usage key={`${userId}:${orgId ?? "personal"}`} />
    </div>
  );
}

function Usage() {
  const [month, setMonth] = useState<string | null>(null);
  const [report, setReport] = useState<UsageReport | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "forbidden" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getUsage(month ?? undefined)
      .then((data) => {
        if (!active) return;
        setReport(data);
        setState("ready");
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 403) setState("forbidden");
        else {
          setError(err instanceof Error ? err.message : "Could not load usage");
          setState("error");
        }
      });
    return () => { active = false; };
  }, [month]);

  if (state === "forbidden") {
    return (
      <p className="mx-auto mt-24 max-w-md px-4 text-sm text-zinc-600 dark:text-zinc-400">
        Only team admins can see this team&apos;s AI costs. <Link href="/" className="underline">Back to projects</Link>
      </p>
    );
  }
  if (state === "error") return <p role="alert" className="mx-auto mt-24 max-w-md px-4 text-sm text-red-700 dark:text-red-400">{error}</p>;
  if (!report) return <p className="mx-auto mt-24 max-w-md px-4 text-sm text-zinc-500">Loading…</p>;

  const current = report.limits.month;
  const shown = report.month;
  return (
    <main className="mx-auto w-full max-w-5xl space-y-8 px-4 py-10">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">AI usage</h1>
        <div className="ml-auto flex items-center gap-1 text-sm">
          <button onClick={() => setMonth(shiftMonth(shown, -1))} aria-label="Previous month" className="rounded-md px-2 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-800">←</button>
          <span className="min-w-36 text-center font-medium">{monthLabel(shown)}</span>
          <button onClick={() => setMonth(shiftMonth(shown, 1))} disabled={shown >= current} aria-label="Next month" className="rounded-md px-2 py-1 hover:bg-zinc-100 disabled:opacity-30 dark:hover:bg-zinc-800">→</button>
        </div>
      </div>

      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Spent" value={usd(report.totals.costMicros)} />
        <Stat label="AI calls" value={compact(report.totals.calls)} />
        <Stat label="Tokens read" value={compact(report.totals.inputTokens)} />
        <Stat label="Tokens written" value={compact(report.totals.outputTokens)} />
      </ul>
      {report.totals.unpricedCalls > 0 && (
        <p className="text-sm text-zinc-500">
          {report.totals.unpricedCalls} call{report.totals.unpricedCalls === 1 ? "" : "s"} used a model without a known price and {report.totals.unpricedCalls === 1 ? "isn't" : "aren't"} included in the total.
        </p>
      )}

      <Limits initial={report.limits} />

      <section aria-labelledby="daily-title" className="space-y-3">
        <h2 id="daily-title" className="font-semibold">Spending per day</h2>
        <DailyChart days={report.byDay} />
      </section>

      <div className="grid gap-8 lg:grid-cols-2">
        <Breakdown
          title="By AI"
          rows={report.byModel.map((row) => ({ key: `${row.provider}/${row.model}/${row.keySource}`, label: `${row.providerLabel} · ${row.model}`, note: KEY_LABEL[row.keySource] ?? row.keySource, ...row }))}
        />
        <Breakdown
          title="By project"
          rows={report.byProject.map((row) => ({ key: row.projectId ?? "other", label: row.name, href: row.projectId && !row.name.endsWith("(deleted)") && row.name !== "Deleted project" ? `/projects/${row.projectId}` : undefined, ...row }))}
        />
        <Breakdown title="By person" rows={report.byUser.map((row) => ({ key: String(row.userId), label: row.name, ...row }))} />
      </div>
      <p className="text-xs text-zinc-500">
        Costs are estimates from each AI&apos;s published prices; your AI provider&apos;s bill is what counts. Months run in UTC.
      </p>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <li className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <p className="text-sm text-zinc-500">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    </li>
  );
}

/** A meter: blue while there's room, amber from 80%, red when used up (with words). */
function Meter({ label, spent, limit, children }: { label: string; spent: number; limit: number | null; children?: React.ReactNode }) {
  const ratio = limit === null ? 0 : limit === 0 ? 1 : Math.min(spent / limit, 1);
  const level = limit === null ? "none" : ratio >= 1 ? "out" : ratio >= 0.8 ? "near" : "ok";
  const fill = level === "out" ? "bg-[#d03b3b]" : level === "near" ? "bg-[#fab219]" : "bg-[#2a78d6] dark:bg-[#3987e5]";
  return (
    <div className="space-y-2 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="font-medium">{label}</h3>
        <p className="ml-auto text-sm tabular-nums text-zinc-600 dark:text-zinc-400">
          {limit === null ? `${usd(spent)} · no limit` : `${usd(spent)} of ${usd(limit)}`}
        </p>
      </div>
      {limit !== null && (
        <div
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={limit}
          aria-valuenow={Math.min(spent, limit)}
          className="h-2 overflow-hidden rounded-full bg-[#cde2fb] dark:bg-[#104281]"
        >
          <div className={`h-full rounded-full ${fill}`} style={{ width: `${ratio * 100}%` }} />
        </div>
      )}
      {level === "out" && <p className="text-sm font-medium text-red-700 dark:text-red-400">Used up for this month.</p>}
      {level === "near" && <p className="text-sm font-medium text-amber-700 dark:text-amber-400">Over 80% used.</p>}
      {children}
    </div>
  );
}

function Limits({ initial }: { initial: UsageLimits }) {
  const [limits, setLimits] = useState(initial);
  const [value, setValue] = useState(initial.workspaceLimit.limitMicros === null ? "" : String(initial.workspaceLimit.limitMicros / 1_000_000));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const resets = new Date(limits.resetsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

  async function save(event: FormEvent) {
    event.preventDefault();
    const trimmed = value.trim();
    const amount = trimmed === "" ? null : Number(trimmed);
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) {
      setMessage({ kind: "error", text: "Enter an amount in dollars, or leave it empty for no limit." });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      setLimits(await setMonthlyLimit(amount));
      setMessage({ kind: "ok", text: amount === null ? "Limit removed." : "Limit saved." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Could not save the limit" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="limits-title" className="space-y-3">
      <h2 id="limits-title" className="font-semibold">This month&apos;s limits <span className="font-normal text-zinc-500">· reset on {resets}</span></h2>
      <div className="grid gap-3 md:grid-cols-2">
        <Meter label="Included AI" spent={limits.included.spentMicros} limit={limits.included.limitMicros}>
          <p className="text-sm text-zinc-500">
            AI on Visual2Code&apos;s keys. <Link href="/settings/ai" className="underline">Connect your own key</Link> to go beyond it; your own keys aren&apos;t limited here.
          </p>
        </Meter>
        <Meter label="Your spending limit" spent={limits.workspaceLimit.spentMicros} limit={limits.workspaceLimit.limitMicros}>
          <form onSubmit={(e) => void save(e)} className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="monthly-limit" className="block text-sm text-zinc-500">Stop new generations at (USD per month)</label>
              <input
                id="monthly-limit"
                inputMode="decimal"
                placeholder="No limit"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                className="mt-1 w-32 rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
              />
            </div>
            <button type="submit" disabled={saving} className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
              {saving ? "Saving…" : "Save"}
            </button>
            {message && (
              <p role={message.kind === "error" ? "alert" : "status"} className={`w-full text-sm ${message.kind === "error" ? "text-red-700 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}`}>
                {message.text}
              </p>
            )}
          </form>
        </Meter>
      </div>
    </section>
  );
}

/** One bar per day; hover or focus a bar for the exact figures. Table view below. */
function DailyChart({ days }: { days: UsageReport["byDay"] }) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(...days.map((day) => day.costMicros), 0);
  const shownDay = active === null ? null : days[active];
  const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

  if (max === 0) return <p className="text-sm text-zinc-500">No AI spending this month.</p>;
  return (
    <div className="space-y-2">
      <div className="relative">
        <div className="flex items-baseline justify-between text-xs text-zinc-500">
          <span className="tabular-nums">{usd(max)}</span>
          <span aria-live="polite" className="tabular-nums text-zinc-900 dark:text-zinc-100">
            {shownDay ? `${dayLabel(shownDay.date)}: ${usd(shownDay.costMicros)} · ${shownDay.calls} call${shownDay.calls === 1 ? "" : "s"}` : " "}
          </span>
        </div>
        <div className="relative mt-1 flex h-40 items-end gap-[2px] border-b border-zinc-300 dark:border-zinc-700" onMouseLeave={() => setActive(null)}>
          {/* Recessive gridline at the top value. */}
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-zinc-200 dark:border-zinc-800" />
          {days.map((day, index) => (
            <button
              key={day.date}
              type="button"
              aria-label={`${dayLabel(day.date)}: ${usd(day.costMicros)}, ${day.calls} calls`}
              onMouseEnter={() => setActive(index)}
              onFocus={() => setActive(index)}
              onBlur={() => setActive(null)}
              // The whole column is the hit target; the bar inside is the mark.
              className="group flex h-full flex-1 items-end focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {day.costMicros > 0 && (
                <span
                  className={`block w-full rounded-t-[4px] bg-[#2a78d6] dark:bg-[#3987e5] ${active !== null && active !== index ? "opacity-50" : ""}`}
                  style={{ height: `${Math.max((day.costMicros / max) * 100, 1.5)}%` }}
                />
              )}
            </button>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs text-zinc-500">
          <span>{dayLabel(days[0].date)}</span>
          <span>{dayLabel(days[days.length - 1].date)}</span>
        </div>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-zinc-500">Show as a table</summary>
        <table className="mt-2 w-full max-w-sm text-left tabular-nums">
          <thead className="text-zinc-500"><tr><th className="py-1 font-normal">Day</th><th className="py-1 text-right font-normal">Calls</th><th className="py-1 text-right font-normal">Cost</th></tr></thead>
          <tbody>
            {days.filter((day) => day.calls > 0).map((day) => (
              <tr key={day.date} className="border-t border-zinc-100 dark:border-zinc-800">
                <td className="py-1">{dayLabel(day.date)}</td><td className="py-1 text-right">{day.calls}</td><td className="py-1 text-right">{usd(day.costMicros)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

type Row = UsageGroup & { key: string; label: string; note?: string; href?: string };

function Breakdown({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">{title}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-zinc-500">Nothing yet.</p>
      ) : (
        <table className="w-full text-left text-sm tabular-nums">
          <thead className="text-zinc-500">
            <tr><th className="py-1 font-normal">Name</th><th className="py-1 text-right font-normal">Calls</th><th className="py-1 text-right font-normal">Cost</th></tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="border-t border-zinc-100 dark:border-zinc-800">
                <td className="py-1.5 pr-2">
                  {row.href ? <Link href={row.href} className="hover:underline">{row.label}</Link> : row.label}
                  {row.note && <span className="ml-2 text-xs text-zinc-500">{row.note}</span>}
                </td>
                <td className="py-1.5 text-right">{row.calls}</td>
                <td className="py-1.5 text-right">{usd(row.costMicros)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
