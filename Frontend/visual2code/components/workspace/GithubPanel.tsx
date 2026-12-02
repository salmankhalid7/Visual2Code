"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  backupToGithub,
  changeGithubBranch,
  createGithubRepo,
  getGithubStatus,
  getProjectGithub,
  linkGithubRepo,
  listGithubBranches,
  listGithubOwners,
  listGithubRepos,
  pullFromGithub,
  pushToGithub,
  setGithubAutoPush,
  unlinkGithubRepo,
  type GithubOwner,
  type GithubRepo,
  type GithubStatus,
  type ProjectGithub,
  type RemoteChange,
} from "@/lib/api";
import { ConnectGithub } from "../ConnectGithub";

const input = "w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900";
const button = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";
const primary = "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900";

type Props = {
  projectId: string;
  projectName: string;
  /** Whether the project has any code to back up. */
  hasCode: boolean;
  /** Edits in the editor that aren't saved: a backup leaves them out, bringing in GitHub's changes would lose them. */
  unsavedEdits: boolean;
  /** Why nothing should change the project right now (an AI run), if so. */
  busyReason: string | null;
  /** Set when the user came back from connecting GitHub to do this ("backup"): it's done for them. */
  intent: "backup" | null;
  /** Called after anything changed, so the workspace can refresh its GitHub indicator. */
  onChanged: () => void;
  /** Called after GitHub's code became a new version, so the workspace shows it. */
  onPulled: () => Promise<void>;
  onClose: () => void;
};

const slug = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || "my-site";

const KIND: Record<RemoteChange["kind"], string> = { added: "added", changed: "changed", removed: "removed" };

/** "just now", "5 minutes ago", "3 days ago". */
function ago(iso: string | null): string {
  if (!iso) return "never";
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return "just now";
  const units: [number, string][] = [[86400, "day"], [3600, "hour"], [60, "minute"]];
  for (const [size, name] of units) {
    if (seconds >= size) {
      const n = Math.floor(seconds / size);
      return `${n} ${name}${n === 1 ? "" : "s"} ago`;
    }
  }
  return "just now";
}

/**
 * Keeping a safe copy of the project on GitHub, written for someone who has
 * never heard of a repository. The common path is one click: "Back up this
 * project" makes a private repository and keeps it up to date by itself.
 * Choosing a repository, branches and unlinking sit under "More options",
 * and when both sides changed it says so plainly and asks which to keep:
 * nothing is merged or lost (versions stay in the history, and GitHub keeps
 * every commit).
 */
export function GithubPanel({ projectId, projectName, hasCode, unsavedEdits, busyReason, intent, onChanged, onPulled, onClose }: Props) {
  const [account, setAccount] = useState<GithubStatus | null>(null);
  const [state, setState] = useState<ProjectGithub | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string; details?: string[] } | null>(null);
  const resumed = useRef(false);

  const reload = useCallback(async () => {
    try {
      const [status, project] = await Promise.all([getGithubStatus(), getProjectGithub(projectId)]);
      setAccount(status);
      setState(project);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Couldn't load GitHub");
    }
  }, [projectId]);

  /** Runs one action, showing what it did or why it couldn't. */
  const run = useCallback(async function run<T>(label: string, action: () => Promise<T>, done: (result: T) => { text: string; details?: string[] } | null) {
    setWorking(label);
    setMessage(null);
    try {
      const result = await action();
      const note = done(result);
      if (note) setMessage({ kind: "ok", ...note });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't work" });
    } finally {
      setWorking(null);
      void reload();
      onChanged();
    }
  }, [reload, onChanged]);

  const backup = useCallback(() => run("Backing up…", () => backupToGithub(projectId), (result) => ({
    text: `Done. A private copy of your project is now on GitHub (${result.repository.fullName}), and it will be kept up to date automatically.`,
  })), [run, projectId]);

  useEffect(() => {
    let active = true;
    Promise.all([getGithubStatus(), getProjectGithub(projectId)]).then(
      ([status, project]) => {
        if (!active) return;
        setAccount(status);
        setState(project);
        // Back from connecting GitHub after asking for a backup: do it now, without another click.
        if (intent === "backup" && !resumed.current && project.connected && !project.repository && hasCode) {
          resumed.current = true;
          void backup();
        }
      },
      (err) => active && setLoadError(err instanceof Error ? err.message : "Couldn't load GitHub"),
    );
    return () => { active = false; };
  }, [projectId, intent, hasCode, backup]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const linked = state?.repository ?? null;
  const status = state?.status ?? null;
  const canSync = Boolean(state?.canSync);
  const locked = Boolean(working) || Boolean(busyReason);

  const push = (resolution?: "overwrite") =>
    run("Backing up…", () => pushToGithub(projectId, resolution ? { resolution } : {}), (result) => ({
      text: result.pushed
        ? `Backed up your latest version (${result.changedFiles} file${result.changedFiles === 1 ? "" : "s"} updated).`
        : "GitHub already has everything: nothing to back up.",
    }));

  const pull = (resolution?: "github") =>
    run("Bringing in changes…", () => pullFromGithub(projectId, resolution ? { resolution } : {}), (result) => {
      if (result.upToDate) return { text: "Nothing new on GitHub: you're up to date." };
      void onPulled();
      return {
        text: `Brought in the changes from GitHub as version ${result.version}.`,
        details: [
          ...result.warnings.map((warning) => `This may not work yet: ${warning}`),
          ...(result.skipped.length ? [`Left out (Visual2Code can't edit these): ${result.skipped.slice(0, 6).join(", ")}${result.skipped.length > 6 ? "…" : ""}`] : []),
        ],
      };
    });

  const toggleAuto = (enabled: boolean) =>
    run(enabled ? "Turning on automatic backup…" : "Turning it off…", () => setGithubAutoPush(projectId, enabled), () => ({
      text: enabled ? "Automatic backup is on." : "Automatic backup is off. Use “Back up now” whenever you want a copy.",
    }));

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="github-panel-title"
        onClick={(event) => event.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col bg-white shadow-xl dark:bg-zinc-950"
      >
        <header className="flex items-center gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <h2 id="github-panel-title" className="font-semibold">Back up to GitHub</h2>
          {state?.account && <span className="text-xs text-zinc-500">signed in as {state.account}</span>}
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm">
          {loadError && <p role="alert" className="text-red-700 dark:text-red-400">{loadError}</p>}
          {!state && !loadError && <p className="text-zinc-500">Loading…</p>}
          {working && <p role="status" className="text-zinc-600 dark:text-zinc-400">{working}</p>}

          {message && (
            <div role={message.kind === "error" ? "alert" : "status"} className={`rounded-md px-3 py-2 ${message.kind === "error" ? "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-300" : "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"}`}>
              <p>{message.text}</p>
              {message.details?.map((line) => <p key={line} className="mt-1 text-xs">{line}</p>)}
            </div>
          )}
          {busyReason && <p className="text-xs text-zinc-500">{busyReason}</p>}

          {state && account && !state.connected && (
            <section className="space-y-4">
              <div className="space-y-2">
                <h3 className="text-base font-medium">Keep a safe copy of your project on GitHub</h3>
                <ul className="list-disc space-y-1 pl-5 text-zinc-600 dark:text-zinc-400">
                  <li>The copy lives in your own GitHub account, so your code is always yours.</li>
                  <li>It&apos;s private: only you can see it.</li>
                  <li>It updates by itself whenever your project changes.</li>
                  <li>Later, a hosting service can publish your site straight from it.</li>
                </ul>
              </div>
              {state.needsReconnect && <p role="alert" className="text-amber-700 dark:text-amber-400">GitHub stopped accepting the saved sign-in. Continue with GitHub again to carry on.</p>}
              <ConnectGithub
                status={account}
                returnTo={`/projects/${projectId}?then=backup`}
                label="Continue with GitHub"
                onConnected={() => void reload()}
              />
              <p className="text-xs text-zinc-500">No GitHub account? You can create a free one on the next screen.</p>
            </section>
          )}

          {state?.connected && !linked && (
            <section className="space-y-4">
              <div className="space-y-2">
                <h3 className="text-base font-medium">Keep a safe copy of your project on GitHub</h3>
                <p className="text-zinc-600 dark:text-zinc-400">
                  We&apos;ll make a private repository (a folder on GitHub that only you can see) called <strong>{slug(projectName)}</strong> in your account, and keep it up to date every time your project changes.
                </p>
              </div>
              {!hasCode && <p className="text-amber-700 dark:text-amber-400">Make your site first: there&apos;s nothing to back up yet.</p>}
              <button className={primary} disabled={locked || !canSync || !hasCode} onClick={() => void backup()}>Back up this project</button>
              {!canSync && <p className="text-zinc-500">You have view-only access to this project, so you can&apos;t back it up.</p>}
              <details className="rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
                <summary className="cursor-pointer text-zinc-700 dark:text-zinc-300">More options</summary>
                <div className="mt-3">
                  <ChooseRepository
                    projectId={projectId}
                    projectName={projectName}
                    hasCode={hasCode}
                    canSync={canSync}
                    locked={locked}
                    run={run}
                    onLinked={(project) => setState(project)}
                    reload={reload}
                  />
                </div>
              </details>
            </section>
          )}

          {state?.connected && linked && (
            <>
              <section className="space-y-2">
                <Headline status={status} problem={state.problem ?? linked.problem} repo={linked.fullName} lastSyncedAt={linked.lastSyncedAt} autoPush={linked.autoPush} />
                {unsavedEdits && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">You have changes in the editor that aren&apos;t saved yet. Save them first, or they won&apos;t be in the backup.</p>}
              </section>

              {linked.problem && status?.state !== "behind" && status?.state !== "diverged" && (
                <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-amber-800 dark:bg-amber-950 dark:text-amber-300">{linked.problem}</p>
              )}

              {status && (
                <SyncActions
                  status={status}
                  canSync={canSync}
                  locked={locked}
                  hasCode={hasCode}
                  unsavedEdits={unsavedEdits}
                  branch={linked.branch}
                  autoPush={linked.autoPush}
                  onPush={push}
                  onPull={pull}
                />
              )}

              {canSync && (
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5" checked={linked.autoPush} disabled={locked} onChange={(event) => void toggleAuto(event.target.checked)} />
                  <span>
                    Back up automatically whenever my project changes
                    <span className="block text-xs text-zinc-500">It never overwrites changes made on GitHub: if there are any, it pauses and tells you.</span>
                  </span>
                </label>
              )}

              <details className="rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
                <summary className="cursor-pointer text-zinc-700 dark:text-zinc-300">More options</summary>
                <div className="mt-3 space-y-3">
                  <p>
                    <a href={linked.branchUrl} target="_blank" rel="noreferrer" className="underline">Open {linked.fullName} on GitHub</a>
                    <span className="ml-2 rounded-full bg-zinc-100 px-2 py-0.5 text-xs dark:bg-zinc-800">{linked.isPrivate ? "Private" : "Public"}</span>
                  </p>
                  <BranchPicker repository={linked} disabled={locked || !canSync} run={run} projectId={projectId} onChanged={(project) => setState(project)} />
                  {canSync && (
                    <button
                      className={button}
                      disabled={locked}
                      onClick={() => {
                        if (window.confirm(`Stop backing up to ${linked.fullName}? The copy stays on GitHub; this project just stops updating it.`)) {
                          void run("Unlinking…", () => unlinkGithubRepo(projectId), () => ({ text: "Stopped. The copy on GitHub is still there." }));
                        }
                      }}
                    >
                      Stop backing up to this repository
                    </button>
                  )}
                </div>
              </details>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

type Runner = <T>(label: string, action: () => Promise<T>, done: (result: T) => { text: string; details?: string[] } | null) => Promise<void>;

/** One plain sentence about where things stand. */
function Headline({ status, problem, repo, lastSyncedAt, autoPush }: {
  status: ProjectGithub["status"];
  problem: string | null;
  repo: string;
  lastSyncedAt: string | null;
  autoPush: boolean;
}) {
  const tone = (kind: "good" | "wait" | "warn", text: string, sub?: string) => (
    <div className="flex gap-2">
      <span aria-hidden="true" className={kind === "good" ? "text-emerald-600" : kind === "warn" ? "text-amber-600" : "text-zinc-400"}>{kind === "good" ? "✓" : kind === "warn" ? "!" : "…"}</span>
      <div>
        <p className="font-medium">{text}</p>
        {sub && <p className="text-xs text-zinc-500">{sub}</p>}
      </div>
    </div>
  );
  if (!status) return problem ? tone("warn", "Couldn't check GitHub just now.", problem) : tone("wait", "Checking GitHub…");
  const updated = `Last updated ${ago(lastSyncedAt)}.`;
  // A problem the last automatic backup ran into outranks a tick.
  if (problem && (status.state === "in_sync" || status.state === "ahead")) return tone("warn", "Your latest changes aren't being backed up.", "Details below.");
  switch (status.state) {
    case "in_sync": return tone("good", `Your project is backed up to ${repo}.`, updated);
    case "ahead": return autoPush ? tone("wait", "Backing up your latest changes…", "This takes a few seconds. You can close this window.") : tone("warn", "You have changes that aren't backed up yet.", updated);
    case "not_pushed": return tone("wait", "Nothing has been backed up yet.");
    case "behind": return tone("warn", "Someone changed this project on GitHub.", "You can bring those changes in.");
    case "diverged": return tone("warn", "This project and GitHub both changed.", "Nothing is lost either way: choose which version to keep.");
    case "branch_missing": return tone("warn", "The place this project backs up to was removed from GitHub.", "Choose another under More options.");
  }
}

function SyncActions({ status, canSync, locked, hasCode, unsavedEdits, branch, autoPush, onPush, onPull }: {
  status: NonNullable<ProjectGithub["status"]>;
  canSync: boolean;
  locked: boolean;
  hasCode: boolean;
  unsavedEdits: boolean;
  branch: string;
  autoPush: boolean;
  onPush: (resolution?: "overwrite") => Promise<void>;
  onPull: (resolution?: "github") => Promise<void>;
}) {
  const files = (
    <ul className="mt-1 max-h-32 overflow-auto font-mono text-xs">
      {status.remoteChanges.map((change) => <li key={change.path}>{change.path} <span className="text-zinc-500">({KIND[change.kind]})</span></li>)}
      {status.remoteChangeCount > status.remoteChanges.length && <li className="text-zinc-500">…and {status.remoteChangeCount - status.remoteChanges.length} more</li>}
    </ul>
  );
  const pushDisabled = locked || !canSync || !hasCode;
  const pullDisabled = locked || !canSync || unsavedEdits;

  if (status.state === "branch_missing") {
    return <p className="text-zinc-600 dark:text-zinc-400">It was called &ldquo;{branch}&rdquo;.</p>;
  }
  return (
    <section aria-label="Backup actions" className="space-y-3">
      {(status.state === "not_pushed" || status.state === "ahead" || (status.state === "in_sync" && !autoPush)) && (
        <button className={status.state === "in_sync" ? button : primary} disabled={pushDisabled} onClick={() => void onPush()}>Back up now</button>
      )}
      {status.state === "behind" && (
        <>
          <p className="text-zinc-600 dark:text-zinc-400">What changed on GitHub ({status.remoteChangeCount} file{status.remoteChangeCount === 1 ? "" : "s"}):</p>
          {files}
          <button className={primary} disabled={pullDisabled} onClick={() => void onPull()}>Bring in the changes</button>
          <p className="text-xs text-zinc-500">They become a new version of your project. Your current version stays in the history.</p>
        </>
      )}
      {status.state === "diverged" && (
        <>
          <p className="text-zinc-600 dark:text-zinc-400">What changed on GitHub:</p>
          {files}
          <div className="flex flex-wrap gap-2">
            <button
              className={button}
              disabled={pullDisabled}
              onClick={() => window.confirm("Use the version from GitHub? It becomes a new version of your project, and your current one stays in the history.") && void onPull("github")}
            >
              Use the GitHub version
            </button>
            <button
              className={button}
              disabled={pushDisabled}
              onClick={() => window.confirm("Keep your version? GitHub's copy is replaced with yours. GitHub still remembers its earlier versions, so nothing is lost there.") && void onPush("overwrite")}
            >
              Keep my version
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function BranchPicker({ repository, disabled, run, projectId, onChanged }: {
  repository: NonNullable<ProjectGithub["repository"]>;
  disabled: boolean;
  run: Runner;
  projectId: string;
  onChanged: (project: ProjectGithub) => void;
}) {
  const [branches, setBranches] = useState<string[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [newBranch, setNewBranch] = useState("");

  useEffect(() => {
    let active = true;
    listGithubBranches(repository.owner, repository.name).then((result) => active && setBranches(result.branches), () => {});
    return () => { active = false; };
  }, [repository.owner, repository.name, repository.branch]);

  const switchTo = (branch: string, create: boolean) =>
    run("Switching branch…", () => changeGithubBranch(projectId, { branch, create }), (project) => {
      onChanged(project);
      return { text: `Now syncing with ${branch}.` };
    });

  function submit(event: FormEvent) {
    event.preventDefault();
    void switchTo(newBranch.trim(), true).then(() => {
      setAdding(false);
      setNewBranch("");
    });
  }

  const options = [...new Set([repository.branch, ...(branches ?? [])])];
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <label htmlFor="github-branch" className="text-xs text-zinc-500">Branch</label>
        <select
          id="github-branch"
          value={repository.branch}
          disabled={disabled}
          onChange={(event) => void switchTo(event.target.value, false)}
          className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        >
          {options.map((branch) => <option key={branch} value={branch}>{branch}</option>)}
        </select>
        <button type="button" className="text-xs underline disabled:opacity-40" disabled={disabled} onClick={() => setAdding((open) => !open)}>New branch…</button>
      </div>
      {adding && (
        <form onSubmit={submit} className="flex items-center gap-2">
          <label htmlFor="github-new-branch" className="sr-only">New branch name</label>
          <input id="github-new-branch" value={newBranch} onChange={(event) => setNewBranch(event.target.value)} placeholder="e.g. redesign" required maxLength={100} className={input} />
          <button type="submit" disabled={disabled || !newBranch.trim()} className={button}>Create</button>
        </form>
      )}
      <p className="text-xs text-zinc-500">A new branch starts as a copy of {repository.defaultBranch}. Switching branch starts the comparison again.</p>
    </div>
  );
}

function ChooseRepository({ projectId, projectName, hasCode, canSync, locked, run, onLinked, reload }: {
  projectId: string;
  projectName: string;
  hasCode: boolean;
  canSync: boolean;
  locked: boolean;
  run: Runner;
  onLinked: (project: ProjectGithub) => void;
  reload: () => Promise<void>;
}) {
  const [tab, setTab] = useState<"new" | "existing">("new");
  const [name, setName] = useState(slug(projectName));
  const [description, setDescription] = useState("");
  const [isPrivate, setIsPrivate] = useState(true);
  const [owners, setOwners] = useState<GithubOwner[]>([]);
  const [owner, setOwner] = useState("");
  const [repos, setRepos] = useState<GithubRepo[] | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<GithubRepo | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [branch, setBranch] = useState("");
  const [listError, setListError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listGithubOwners().then((list) => {
      if (!active) return;
      setOwners(list);
      setOwner(list[0]?.login ?? "");
    }, () => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (tab !== "existing" || repos) return;
    let active = true;
    listGithubRepos(1).then((result) => {
      if (!active) return;
      setRepos(result.repos);
      setHasMore(result.hasMore);
    }, (err) => active && setListError(err instanceof Error ? err.message : "Couldn't load your repositories"));
    return () => { active = false; };
  }, [tab, repos]);

  async function more() {
    const next = page + 1;
    const result = await listGithubRepos(next).catch(() => null);
    if (!result) return;
    setPage(next);
    setHasMore(result.hasMore);
    setRepos((current) => [...(current ?? []), ...result.repos]);
  }

  async function choose(repo: GithubRepo) {
    setPicked(repo);
    setBranch(repo.defaultBranch);
    setBranches([repo.defaultBranch]);
    const result = await listGithubBranches(repo.owner, repo.name).catch(() => null);
    if (result) setBranches([...new Set([result.defaultBranch, ...result.branches])]);
  }

  const create = (event: FormEvent) => {
    event.preventDefault();
    void run("Creating the repository and pushing…", () => createGithubRepo(projectId, { name, description: description.trim() || undefined, private: isPrivate, owner: owner || undefined }), (result) => {
      void reload();
      return { text: `Created ${result.repository.fullName} and pushed version ${result.version}.` };
    });
  };

  const link = () => {
    if (!picked) return;
    void run("Linking…", () => linkGithubRepo(projectId, { owner: picked.owner, repo: picked.name, branch }), (project) => {
      onLinked(project);
      return { text: `Linked ${picked.fullName}.` };
    });
  };

  const visible = (repos ?? []).filter((repo) => repo.fullName.toLowerCase().includes(filter.trim().toLowerCase()));
  const disabled = locked || !canSync;

  return (
    <section className="space-y-3">
      {!canSync && <p className="text-zinc-500">You have view-only access, so you can&apos;t link a repository.</p>}
      <div role="tablist" className="flex gap-1">
        {([["new", "New repository"], ["existing", "Existing repository"]] as const).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={`rounded-md px-2.5 py-1 ${tab === id ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}>
            {label}
          </button>
        ))}
      </div>

      {tab === "new" && (
        <form onSubmit={create} className="space-y-3">
          {!hasCode && <p className="text-amber-700 dark:text-amber-400">Generate something in this project first: there&apos;s no code to push yet.</p>}
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">Repository name</span>
            <input required value={name} onChange={(event) => setName(event.target.value)} maxLength={100} pattern="[A-Za-z0-9._\-]+" title="Letters, numbers, dots, dashes and underscores" className={input} />
          </label>
          {owners.length > 1 && (
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Owner</span>
              <select value={owner} onChange={(event) => setOwner(event.target.value)} className={input}>
                {owners.map((o) => <option key={o.login} value={o.login}>{o.login}{o.type === "org" ? " (organisation)" : ""}</option>)}
              </select>
            </label>
          )}
          <label className="block space-y-1">
            <span className="text-xs text-zinc-500">Description (optional)</span>
            <input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={350} className={input} />
          </label>
          <fieldset className="space-y-1">
            <legend className="text-xs text-zinc-500">Who can see it</legend>
            <label className="flex items-center gap-2"><input type="radio" name="visibility" checked={isPrivate} onChange={() => setIsPrivate(true)} /> Private: only you and people you invite</label>
            <label className="flex items-center gap-2"><input type="radio" name="visibility" checked={!isPrivate} onChange={() => setIsPrivate(false)} /> Public: anyone can see the code</label>
          </fieldset>
          <button type="submit" disabled={disabled || !hasCode || !name} className={primary}>Create and push</button>
        </form>
      )}

      {tab === "existing" && (
        <div className="space-y-3">
          {listError && <p role="alert" className="text-red-700 dark:text-red-400">{listError}</p>}
          {!picked && (
            <>
              <label className="block space-y-1">
                <span className="text-xs text-zinc-500">Find a repository</span>
                <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Type part of its name" className={input} />
              </label>
              {!repos && !listError && <p className="text-zinc-500">Loading your repositories…</p>}
              <ul className="max-h-72 divide-y divide-zinc-200 overflow-auto rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                {visible.map((repo) => (
                  <li key={repo.id}>
                    <button type="button" disabled={disabled} onClick={() => void choose(repo)} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-zinc-50 disabled:opacity-50 dark:hover:bg-zinc-900">
                      <span className="truncate font-medium">{repo.fullName}</span>
                      {repo.isPrivate && <span className="rounded-full bg-zinc-100 px-2 text-xs dark:bg-zinc-800">Private</span>}
                    </button>
                  </li>
                ))}
                {repos && visible.length === 0 && <li className="px-3 py-2 text-zinc-500">No repository matches.</li>}
              </ul>
              {hasMore && <button type="button" className={button} onClick={() => void more()}>Load more</button>}
            </>
          )}
          {picked && (
            <div className="space-y-3">
              <p><span className="font-medium">{picked.fullName}</span> <button type="button" className="text-xs underline" onClick={() => setPicked(null)}>Choose another</button></p>
              <label className="block space-y-1">
                <span className="text-xs text-zinc-500">Branch to sync with</span>
                <select value={branch} onChange={(event) => setBranch(event.target.value)} className={input}>
                  {branches.map((b) => <option key={b} value={b}>{b}</option>)}
                </select>
              </label>
              <p className="text-xs text-zinc-500">If the repository already has code, you&apos;ll choose next whether to keep this project&apos;s code or GitHub&apos;s.</p>
              <button type="button" disabled={disabled} className={primary} onClick={link}>Link this repository</button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
