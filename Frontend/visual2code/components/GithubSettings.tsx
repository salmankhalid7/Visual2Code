"use client";

import { useEffect, useState } from "react";
import { disconnectGithub, getGithubStatus, type GithubStatus } from "@/lib/api";
import { AppHeader } from "./AppHeader";
import { ConnectGithub } from "./ConnectGithub";

/** What the address says happened when GitHub sent the browser back (?github=…). */
const OUTCOME: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "GitHub is connected." },
  denied: { ok: false, text: "You didn't allow Visual2Code on GitHub, so nothing was connected." },
  failed: { ok: false, text: "GitHub didn't complete the connection. Try again." },
  invalid_state: { ok: false, text: "That sign-in link expired. Start again from here." },
};

/** Settings > GitHub: connect or disconnect the account used for pushing, pulling and importing. */
export function GithubSettings() {
  const [status, setStatus] = useState<GithubStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getGithubStatus().then(
      (loaded) => {
        setStatus(loaded);
        // GitHub sends the browser back here with the outcome in the address.
        const result = new URLSearchParams(window.location.search).get("github");
        if (result && OUTCOME[result]) {
          setOutcome(OUTCOME[result]);
          // So a reload doesn't show it again.
          window.history.replaceState(null, "", window.location.pathname);
        }
      },
      (err) => setError(err instanceof Error ? err.message : "Couldn't load GitHub settings"),
    );
  }, []);

  async function disconnect() {
    if (!window.confirm("Disconnect GitHub? Projects stay linked to their repositories, but you can't push or pull until you connect again.")) return;
    setBusy(true);
    try {
      await disconnectGithub();
      setStatus((current) => (current ? { ...current, connection: null } : current));
      setOutcome(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't disconnect");
    } finally {
      setBusy(false);
    }
  }

  const connection = status?.connection ?? null;

  return (
    <div className="min-h-dvh">
      <AppHeader />
      <main className="mx-auto max-w-2xl space-y-6 px-4 py-8">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">GitHub</h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Connect your GitHub account to keep a safe, private copy of each project there. It updates by itself, your code stays yours,
            and you can open projects you already have on GitHub.
          </p>
        </div>

        {outcome && (
          <p role={outcome.ok ? "status" : "alert"} className={`rounded-md px-3 py-2 text-sm ${outcome.ok ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-300"}`}>
            {outcome.text}
          </p>
        )}
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
        {!status && !error && <p className="text-sm text-zinc-500">Loading…</p>}

        {status && connection && (
          <section aria-label="Connected account" className="space-y-4 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
            <div className="flex items-center gap-3">
              {/* eslint-disable-next-line @next/next/no-img-element -- GitHub's avatar, a small remote image */}
              {connection.avatarUrl && <img src={connection.avatarUrl} alt="" width={40} height={40} className="size-10 rounded-full" />}
              <div className="min-w-0">
                <p className="font-medium">{connection.login}</p>
                <p className="text-xs text-zinc-500">
                  Connected {connection.method === "oauth" ? "with GitHub" : "with a personal access token"} on {new Date(connection.connectedAt).toLocaleDateString()}
                </p>
              </div>
              <button
                onClick={() => void disconnect()}
                disabled={busy}
                className="ml-auto rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800"
              >
                Disconnect
              </button>
            </div>
            {connection.needsReconnect && (
              <div className="space-y-2">
                <p role="alert" className="text-sm text-amber-800 dark:text-amber-300">GitHub no longer accepts this connection (it may have been revoked or expired). Connect again to keep syncing.</p>
                <ConnectGithub status={status} returnTo="/settings/github" onConnected={(next) => setStatus({ ...status, connection: next })} />
              </div>
            )}
            <p className="text-xs text-zinc-500">
              Visual2Code can read and write the repositories you can. You can take that back any time, here or in GitHub&apos;s settings under Applications.
            </p>
          </section>
        )}

        {status && !connection && (
          <section aria-label="Connect GitHub" className="space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
            <h2 className="font-medium">Connect your account</h2>
            <ConnectGithub status={status} returnTo="/settings/github" label="Continue with GitHub" onConnected={(next) => setStatus({ ...status, connection: next })} />
          </section>
        )}
      </main>
    </div>
  );
}
