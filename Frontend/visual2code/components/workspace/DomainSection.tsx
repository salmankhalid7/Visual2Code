"use client";

import { useEffect, useState, type FormEvent } from "react";
import { addSiteDomain, checkSiteDomain, listSiteDomains, removeSiteDomain, type SiteDomain } from "@/lib/api";

const input = "w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900";
const small = "rounded-md border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";

const STATUS: Record<SiteDomain["status"], { label: string; tone: string }> = {
  ready: { label: "Working", tone: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" },
  dns: { label: "Waiting for DNS", tone: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" },
  verify: { label: "Needs proof it's yours", tone: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" },
};

/**
 * "Your own domain" under a live site: add www.mybakery.com, see the one DNS
 * record to set where the domain was bought, and check until it works.
 */
export function DomainSection({ projectId, canEdit, onLiveUrl }: { projectId: string; canEdit: boolean; onLiveUrl: (url: string) => void }) {
  const [domains, setDomains] = useState<SiteDomain[] | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listSiteDomains(projectId).then(
      (result) => {
        if (!active) return;
        setDomains(result.domains);
        onLiveUrl(result.liveUrl);
      },
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't load your domains"),
    );
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per project
  }, [projectId]);

  async function run(key: string, action: () => Promise<void>, fallback: string) {
    setBusy(key);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(null);
    }
  }

  const add = (event: FormEvent) => {
    event.preventDefault();
    void run("add", async () => {
      const added = await addSiteDomain(projectId, value);
      setDomains((list) => [...(list ?? []), added]);
      setValue("");
    }, "Couldn't add the domain");
  };

  const check = (name: string) => run(name, async () => {
    const updated = await checkSiteDomain(projectId, name);
    setDomains((list) => list?.map((d) => (d.name === name ? updated : d)) ?? null);
    if (updated.status === "ready") onLiveUrl(updated.url);
  }, "Couldn't check the domain");

  const remove = (name: string) => {
    if (!window.confirm(`Remove ${name}? The site stops answering there.`)) return;
    void run(name, async () => {
      await removeSiteDomain(projectId, name);
      const result = await listSiteDomains(projectId);
      setDomains(result.domains);
      onLiveUrl(result.liveUrl);
    }, "Couldn't remove the domain");
  };

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
    } catch { /* they can select it */ }
  }

  return (
    <section aria-label="Your own domain" className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
      <h3 className="font-medium">Your own domain</h3>
      <p className="text-xs text-zinc-500">Use an address you own, like www.mybakery.com. You&apos;ll add one setting where you bought the domain (GoDaddy, Namecheap…). HTTPS is set up for you.</p>

      {domains === null && !error && <p className="text-xs text-zinc-500">Loading…</p>}
      <ul className="space-y-2">
        {domains?.map((domain) => (
          <li key={domain.name} className="space-y-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="flex flex-wrap items-center gap-2">
              <a href={domain.url} target="_blank" rel="noreferrer" className="truncate font-medium underline">{domain.name}</a>
              <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS[domain.status].tone}`}>{STATUS[domain.status].label}</span>
              {canEdit && (
                <span className="ml-auto flex gap-1">
                  {domain.status !== "ready" && <button type="button" disabled={busy !== null} onClick={() => void check(domain.name)} className={small}>{busy === domain.name ? "Checking…" : "Check again"}</button>}
                  <button type="button" disabled={busy !== null} onClick={() => remove(domain.name)} className={small}>Remove</button>
                </span>
              )}
            </div>
            {domain.status !== "ready" && (
              <div className="space-y-1 text-xs">
                <p className="text-zinc-600 dark:text-zinc-400">
                  {domain.status === "verify"
                    ? "This domain is used by another Vercel site. Add both records below, where you bought it:"
                    : "Add this record in your domain's DNS settings, where you bought it:"}
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-left font-mono">
                    <thead className="text-zinc-500"><tr><th className="pr-3 font-normal">Type</th><th className="pr-3 font-normal">Name / Host</th><th className="font-normal">Value / Points to</th></tr></thead>
                    <tbody>
                      {domain.records.map((record) => (
                        <tr key={`${record.type}-${record.name}-${record.value}`} className="align-top">
                          <td className="pr-3">{record.type}</td>
                          <td className="pr-3">{record.name}</td>
                          <td className="break-all">
                            {record.value}{" "}
                            <button type="button" onClick={() => void copy(record.value)} className="font-sans text-zinc-500 underline">{copied === record.value ? "copied" : "copy"}</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-zinc-500">
                  {domain.apex ? "\"@\" means the domain itself; some providers want it left empty. " : ""}
                  Changes can take from a few minutes to a few hours to show up. Then press &quot;Check again&quot;.
                </p>
              </div>
            )}
          </li>
        ))}
      </ul>

      {canEdit && (domains?.length ?? 0) < 5 && (
        <form onSubmit={add} className="flex gap-2">
          <label htmlFor="own-domain" className="sr-only">Domain</label>
          <input id="own-domain" value={value} onChange={(e) => setValue(e.target.value)} placeholder="www.mybakery.com" inputMode="url" autoComplete="off" className={input} />
          <button type="submit" disabled={busy !== null || !value.trim()} className="shrink-0 rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800">
            {busy === "add" ? "Adding…" : "Add domain"}
          </button>
        </form>
      )}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </section>
  );
}
