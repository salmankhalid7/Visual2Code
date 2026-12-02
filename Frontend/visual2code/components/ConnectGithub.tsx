"use client";

import { useState, type FormEvent } from "react";
import { connectGithubWithToken, startGithubConnect, type GithubConnection, type GithubStatus } from "@/lib/api";

const TOKEN_PAGE = "https://github.com/settings/tokens/new?scopes=repo,read:org&description=Visual2Code";

/**
 * Connecting a GitHub account: "Connect with GitHub" (GitHub asks the user to
 * allow Visual2Code, then sends them back to `returnTo`), or, where that
 * isn't set up on the server or the user prefers it, a personal access token.
 */
export function ConnectGithub({ status, returnTo, onConnected, compact = false, label = "Connect with GitHub" }: {
  status: Pick<GithubStatus, "oauth" | "canStoreToken">;
  /** Where GitHub sends the browser back to, a path in this app. */
  returnTo: string;
  onConnected: (connection: GithubConnection) => void;
  compact?: boolean;
  /** The button's words. */
  label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(!status.oauth);

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      window.location.assign(await startGithubConnect(returnTo));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start connecting to GitHub");
      setBusy(false);
    }
  }

  async function saveToken(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onConnected(await connectGithubWithToken(token));
      setToken("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't connect with that token");
    } finally {
      setBusy(false);
    }
  }

  if (!status.canStoreToken) {
    return (
      <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300">
        Connecting GitHub isn&apos;t set up on this server yet: it needs AI_KEYS_ENCRYPTION_KEY (the same key that protects AI keys). See the README.
      </p>
    );
  }

  return (
    <div className={compact ? "space-y-2" : "space-y-3"}>
      {status.oauth && (
        <button
          type="button"
          onClick={() => void connect()}
          disabled={busy}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {busy ? "Opening GitHub…" : label}
        </button>
      )}
      {status.oauth && (
        <p className="text-xs text-zinc-500">
          GitHub will ask you to sign in (if you aren&apos;t already) and allow Visual2Code to save your projects to your account. You can stop that any time.
        </p>
      )}
      {status.oauth && !showToken && (
        <p className="text-xs text-zinc-500">
          <button type="button" onClick={() => setShowToken(true)} className="underline">Advanced: use an access token instead</button>
        </p>
      )}
      {!status.oauth && (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">Signing in with GitHub isn&apos;t switched on for this site yet, so connect with an access token instead. (The site owner can switch it on in the settings.)</p>
      )}
      {showToken && (
        <form onSubmit={saveToken} className="space-y-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
          <p className="text-sm font-medium">{status.oauth ? "Personal access token" : "Connect with a personal access token"}</p>
          <ol className="list-decimal space-y-0.5 pl-5 text-xs text-zinc-600 dark:text-zinc-400">
            <li>
              <a href={TOKEN_PAGE} target="_blank" rel="noreferrer" className="underline">Create a token on GitHub</a>
              {" "}(it&apos;s filled in for you: the <code>repo</code> permission, any expiry you like).
            </li>
            <li>Click &ldquo;Generate token&rdquo; and copy it.</li>
            <li>Paste it below. It&apos;s stored encrypted and never shown again.</li>
          </ol>
          <label htmlFor="github-token" className="sr-only">GitHub personal access token</label>
          <input
            id="github-token"
            type="password"
            autoComplete="off"
            required
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="ghp_… or github_pat_…"
            className="w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 font-mono text-sm dark:border-zinc-700 dark:bg-zinc-900"
          />
          <button type="submit" disabled={busy || token.trim().length < 20} className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800">
            {busy ? "Checking…" : "Connect"}
          </button>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}
    </div>
  );
}
