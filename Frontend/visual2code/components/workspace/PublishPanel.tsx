"use client";

import { useEffect, useState, type FormEvent } from "react";
import { DomainSection } from "./DomainSection";
import {
  ApiError,
  connectVercel,
  disconnectVercel,
  getDeploymentLog,
  getProjectDeployments,
  getVercelStatus,
  publishProject,
  startVercelConnect,
  type Deployment,
  type ProjectDeployments,
  type VercelStatus,
} from "@/lib/api";

const input = "w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900";
const button = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";
const primary = "rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900";
const TOKEN_PAGE = "https://vercel.com/account/tokens";
const POLL_MS = 3000;

const WORDS: Record<Deployment["status"], string> = {
  queued: "Waiting to start…",
  building: "Building your site…",
  ready: "Live",
  error: "Couldn't publish",
  canceled: "Canceled",
};

/** "just now", "5 minutes ago", "3 days ago". */
function ago(iso: string): string {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return "just now";
  for (const [size, name] of [[86400, "day"], [3600, "hour"], [60, "minute"]] as const) {
    if (seconds >= size) {
      const n = Math.floor(seconds / size);
      return `${n} ${name}${n === 1 ? "" : "s"} ago`;
    }
  }
  return "just now";
}

/**
 * "Publish": put the project on the internet as a real website (on Vercel),
 * see the build run, get the address, and publish again after changes.
 */
export function PublishPanel({ projectId, busyReason, intent = null, notice = null, onClose }: {
  projectId: string;
  /** Set when the user came back from connecting Vercel to publish ("publish"): it's started for them. */
  intent?: "publish" | null;
  /** What happened on the way back from Vercel, when it didn't work. */
  notice?: string | null;
  /** Why nothing should change the project right now (an AI run), if so. */
  busyReason: string | null;
  onClose: () => void;
}) {
  const [vercel, setVercel] = useState<VercelStatus | null>(null);
  const [state, setState] = useState<ProjectDeployments | null>(null);
  const [error, setError] = useState<string | null>(notice);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState("");
  const [teamId, setTeamId] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [showLog, setShowLog] = useState<string[] | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([getVercelStatus(), getProjectDeployments(projectId)]).then(
      ([status, deployments]) => {
        if (!active) return;
        setVercel(status);
        setState(deployments);
        // They connected Vercel to publish: carry on and do it.
        const ready = Boolean(status.connection && !status.connection.needsReconnect);
        if (intent === "publish" && ready && deployments.supported && deployments.hasCode && !deployments.building && !busyReason) void publish();
      },
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't load publishing"),
    );
    return () => { active = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per project; the intent and publish() only matter on arrival
  }, [projectId]);

  // While a build runs, ask how it's going until it's done.
  const building = state?.building ?? false;
  useEffect(() => {
    if (!building) return;
    let active = true;
    const timer = window.setInterval(() => {
      getProjectDeployments(projectId).then(
        (next) => active && setState(next),
        () => undefined,
      );
    }, POLL_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [building, projectId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const fail = (err: unknown, fallback: string) => {
    setError(err instanceof Error ? err.message : fallback);
    // A refused token: show the connect form again.
    if (err instanceof ApiError && err.code === "vercel_reconnect") {
      setVercel((current) => (current?.connection ? { ...current, connection: { ...current.connection, needsReconnect: true } } : current));
    }
  };

  async function connect(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const connection = await connectVercel(token, teamId.trim());
      setVercel((current) => (current ? { ...current, connection } : current));
      setToken("");
    } catch (err) {
      fail(err, "Couldn't connect to Vercel");
    } finally {
      setBusy(false);
    }
  }

  async function continueWithVercel() {
    setBusy(true);
    setError(null);
    try {
      window.location.assign(await startVercelConnect(`/projects/${projectId}?then=publish`));
    } catch (err) {
      fail(err, "Couldn't start connecting to Vercel");
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!window.confirm("Disconnect Vercel? Sites you already published stay online; you just can't publish new versions until you connect again.")) return;
    setBusy(true);
    try {
      await disconnectVercel();
      setVercel((current) => (current ? { ...current, connection: null } : current));
    } catch (err) {
      fail(err, "Couldn't disconnect");
    } finally {
      setBusy(false);
    }
  }

  async function publish() {
    setBusy(true);
    setError(null);
    setShowLog(null);
    try {
      await publishProject(projectId);
      setState(await getProjectDeployments(projectId));
    } catch (err) {
      fail(err, "Couldn't publish");
    } finally {
      setBusy(false);
    }
  }

  async function openLog(deployment: Deployment) {
    try {
      setShowLog(await getDeploymentLog(projectId, deployment.id));
    } catch (err) {
      fail(err, "Couldn't load the build log");
    }
  }

  const connection = vercel?.connection ?? null;
  const ready = Boolean(connection && !connection.needsReconnect);
  const latest = state?.latest ?? null;
  const live = state?.live ?? null;
  const failed = latest && (latest.status === "error" || latest.status === "canceled") && latest.id !== live?.id ? latest : null;
  const canPublish = ready && state?.supported && state.hasCode && !state.building && !busy && !busyReason;

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="publish-title"
        onClick={(event) => event.stopPropagation()}
        className="mt-12 w-full max-w-lg space-y-4 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex items-center gap-3">
          <h2 id="publish-title" className="text-lg font-semibold">Publish your website</h2>
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {!state && !error && <p className="text-zinc-500">Loading…</p>}
        {state && !state.supported && <p role="status" className="rounded-md bg-amber-50 px-3 py-2 text-amber-800 dark:bg-amber-950 dark:text-amber-300">{state.unsupportedReason}</p>}
        {state && state.supported && !state.hasCode && <p className="text-zinc-600 dark:text-zinc-400">Generate your site first, then you can publish it here.</p>}

        {state?.supported && state.hasCode && (
          <>
            <p className="text-zinc-600 dark:text-zinc-400">
              Put this project on the internet with its own address, free to start. We build it and give you the link. After you change it, publish again to update the live site.
            </p>

            {vercel?.oauth && !ready && (
              <div className="space-y-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
                <p className="font-medium">{connection ? "Connect Vercel again" : "Connect your Vercel account"}</p>
                {connection && <p role="alert" className="text-amber-800 dark:text-amber-300">Vercel no longer accepts the saved connection.</p>}
                <button type="button" onClick={() => void continueWithVercel()} disabled={busy} className={primary}>
                  {busy ? "Opening Vercel…" : "Continue with Vercel"}
                </button>
                <p className="text-xs text-zinc-500">Vercel asks you to sign in (or sign up, it&apos;s free) and allow Visual2Code to publish sites for you. You come straight back here and your site starts publishing.</p>
              </div>
            )}

            {vercel && !ready && (!vercel.oauth || showToken) && (
              <form onSubmit={connect} className="space-y-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
                <p className="font-medium">{connection ? "Connect Vercel again" : "Connect your Vercel account"}</p>
                {connection && <p role="alert" className="text-amber-800 dark:text-amber-300">Vercel no longer accepts the saved token (it may have expired or been removed).</p>}
                {!vercel.canStoreToken ? (
                  <p role="alert" className="text-amber-800 dark:text-amber-300">Publishing isn&apos;t set up on this server yet: it needs AI_KEYS_ENCRYPTION_KEY. See the README.</p>
                ) : (
                  <>
                    <ol className="list-decimal space-y-0.5 pl-5 text-xs text-zinc-600 dark:text-zinc-400">
                      <li>
                        <a href={TOKEN_PAGE} target="_blank" rel="noreferrer" className="underline">Open Vercel&apos;s token page</a>
                        {" "}(sign up for free if you don&apos;t have an account).
                      </li>
                      <li>Create a token, choose how long it lasts, and copy it.</li>
                      <li>Paste it below. It&apos;s stored encrypted and never shown again.</li>
                    </ol>
                    <label htmlFor="vercel-token" className="sr-only">Vercel access token</label>
                    <input id="vercel-token" type="password" autoComplete="off" required value={token} onChange={(event) => setToken(event.target.value)} placeholder="Paste your Vercel token" className={`${input} font-mono`} />
                    <details className="text-xs text-zinc-600 dark:text-zinc-400">
                      <summary className="cursor-pointer">Publish under a team (optional)</summary>
                      <label className="mt-2 block space-y-1">
                        <span>Team id (looks like team_…)</span>
                        <input value={teamId} onChange={(event) => setTeamId(event.target.value)} placeholder="team_…" className={`${input} font-mono`} />
                      </label>
                    </details>
                    <button type="submit" disabled={busy || token.trim().length < 20} className={button}>{busy ? "Checking…" : "Connect"}</button>
                  </>
                )}
              </form>
            )}

            {vercel?.oauth && !ready && !showToken && (
              <p className="text-xs text-zinc-500">
                <button type="button" onClick={() => setShowToken(true)} className="underline">Advanced: use an access token instead</button>
              </p>
            )}

            {ready && (
              <>
                {live && (
                  <div className="space-y-1 rounded-md border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-900 dark:bg-emerald-950">
                    <p className="font-medium text-emerald-900 dark:text-emerald-200">Your site is live</p>
                    <a href={live.url} target="_blank" rel="noreferrer" className="block truncate text-emerald-800 underline dark:text-emerald-300">{live.url}</a>
                    <p className="text-xs text-emerald-800/80 dark:text-emerald-300/80">
                      Version {live.version ?? "?"}, published {ago(live.finishedAt ?? live.createdAt)}.
                      {state.outOfDate && " You've changed the project since: publish again to update it."}
                    </p>
                  </div>
                )}

                {state.building && latest && (
                  <p role="status" className="flex items-center gap-2 rounded-md bg-zinc-100 px-3 py-2 dark:bg-zinc-900">
                    <span aria-hidden className="size-2 animate-pulse rounded-full bg-zinc-500" />
                    {WORDS[latest.status]} This usually takes a minute or two.
                  </p>
                )}

                {failed && (
                  <div role="alert" className="space-y-2 rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">
                    <p className="font-medium">{WORDS[failed.status]}</p>
                    {failed.error && <pre className="whitespace-pre-wrap break-words font-mono text-xs">{failed.error}</pre>}
                    <button type="button" onClick={() => void openLog(failed)} className="text-xs underline">Show the full build log</button>
                  </div>
                )}
                {showLog && (
                  <pre className="max-h-60 overflow-auto rounded-md bg-zinc-900 p-3 font-mono text-xs text-zinc-100">{showLog.join("\n") || "No log yet."}</pre>
                )}

                <div className="flex flex-wrap items-center gap-3">
                  <button type="button" disabled={!canPublish} onClick={() => void publish()} className={primary}>
                    {busy || state.building ? "Publishing…" : live ? "Publish update" : "Publish"}
                  </button>
                  {busyReason && <span className="text-xs text-zinc-500">{busyReason}</span>}
                </div>

                {live && (
                  <DomainSection
                    projectId={projectId}
                    canEdit
                    onLiveUrl={(url) => setState((current) => (current?.live && current.live.url !== url ? { ...current, live: { ...current.live, url } } : current))}
                  />
                )}

                <p className="flex flex-wrap items-center gap-2 border-t border-zinc-200 pt-3 text-xs text-zinc-500 dark:border-zinc-800">
                  Connected to Vercel{connection?.method === "token" ? ` as ${connection.username}` : ""}.
                  <button type="button" onClick={() => void disconnect()} disabled={busy} className="underline disabled:opacity-40">Disconnect</button>
                </p>
              </>
            )}
          </>
        )}

        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
      </section>
    </div>
  );
}
