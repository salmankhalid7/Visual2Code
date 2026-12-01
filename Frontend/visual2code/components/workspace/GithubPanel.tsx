"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ApiError,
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
  /** Whether the project has any code to push. */
  hasCode: boolean;
  /** Edits in the editor that aren't saved: a push leaves them out, a pull would lose them. */
  unsavedEdits: boolean;
  /** Why nothing should change the project right now (an AI run), if so. */
  busyReason: string | null;
  /** Called after a pull made a new version, so the workspace shows it. */
  onPulled: () => Promise<void>;
  onClose: () => void;
};

const slug = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 100) || "my-site";

const KIND: Record<RemoteChange["kind"], string> = { added: "added", changed: "changed", removed: "removed" };

/**
 * GitHub for one project: connect, create or choose a repository, then push
 * and pull. When both sides changed, it says so and asks which to keep:
 * nothing is merged and nothing is lost (versions stay in the history, and
 * GitHub keeps every commit).
 */
export function GithubPanel({ projectId, projectName, hasCode, unsavedEdits, busyReason, onPulled, onClose }: Props) {
  const [account, setAccount] = useState<GithubStatus | null>(null);
  const [state, setState] = useState<ProjectGithub | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string; details?: string[] } | null>(null);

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

  useEffect(() => {
    let active = true;
    Promise.all([getGithubStatus(), getProjectGithub(projectId)]).then(
      ([status, project]) => {
        if (!active) return;
        setAccount(status);
        setState(project);
      },
      (err) => active && setLoadError(err instanceof Error ? err.message : "Couldn't load GitHub"),
    );
    return () => { active = false; };
  }, [projectId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /** Runs one action, showing what it did or why it couldn't. */
  async function run<T>(label: string, action: () => Promise<T>, done: (result: T) => { text: string; details?: string[] } | null) {
    setWorking(label);
    setMessage(null);
    try {
      const result = await action();
      const note = done(result);
      if (note) setMessage({ kind: "ok", ...note });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "That didn't work" });
      // The reason is often that the two sides moved since the panel loaded.
      if (err instanceof ApiError && err.code?.startsWith("github_")) void reload();
    } finally {
      setWorking(null);
      void reload();
    }
  }

  const linked = state?.repository ?? null;
  const status = state?.status ?? null;
  const canSync = Boolean(state?.canSync);
  const locked = Boolean(working) || Boolean(busyReason);

  const push = (resolution?: "overwrite") =>
    run("Pushing…", () => pushToGithub(projectId, resolution ? { resolution } : {}), (result) => ({
      text: result.pushed
        ? `Pushed version ${result.version} (${result.changedFiles} file${result.changedFiles === 1 ? "" : "s"} changed).`
        : "GitHub already has everything: nothing to push.",
    }));

  const pull = (resolution?: "github") =>
    run("Pulling…", () => pullFromGithub(projectId, resolution ? { resolution } : {}), (result) => {
      if (result.upToDate) return { text: "Already up to date: GitHub has no new code." };
      void onPulled();
      return {
        text: `Pulled GitHub's code as version ${result.version}.`,
        details: [
          ...result.warnings.map((warning) => `It may not build: ${warning}`),
          ...(result.skipped.length ? [`Not used (Visual2Code can't edit these): ${result.skipped.slice(0, 6).join(", ")}${result.skipped.length > 6 ? "…" : ""}`] : []),
        ],
      };
    });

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
          <h2 id="github-panel-title" className="font-semibold">GitHub</h2>
          {state?.account && <span className="text-xs text-zinc-500">as {state.account}</span>}
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm">
          {loadError && <p role="alert" className="text-red-700 dark:text-red-400">{loadError}</p>}
          {!state && !loadError && <p className="text-zinc-500">Loading…</p>}

          {message && (
            <div role={message.kind === "error" ? "alert" : "status"} className={`rounded-md px-3 py-2 ${message.kind === "error" ? "bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-300" : "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300"}`}>
              <p>{message.text}</p>
              {message.details?.map((line) => <p key={line} className="mt-1 text-xs">{line}</p>)}
            </div>
          )}
          {busyReason && <p className="text-xs text-zinc-500">{busyReason}</p>}

          {state && account && !state.connected && (
            <section className="space-y-3">
              <p className="text-zinc-600 dark:text-zinc-400">
                {state.needsReconnect ? "GitHub no longer accepts the saved connection." : "Connect your GitHub account to keep this project in a repository."}
              </p>
              <ConnectGithub status={account} returnTo={`/projects/${projectId}`} onConnected={() => void reload()} />
              <p className="text-xs text-zinc-500"><Link href="/settings/github" className="underline">GitHub settings</Link></p>
            </section>
          )}

          {state?.connected && !linked && (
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
          )}

          {state?.connected && linked && (
            <>
              <section className="space-y-2 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <div className="flex flex-wrap items-center gap-2">
                  <a href={linked.htmlUrl} target="_blank" rel="noreferrer" className="font-medium underline">{linked.fullName}</a>
                  <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs dark:bg-zinc-800">{linked.isPrivate ? "Private" : "Public"}</span>
                  <a href={linked.branchUrl} target="_blank" rel="noreferrer" className="ml-auto text-xs text-zinc-500 underline">View on GitHub</a>
                </div>
                <BranchPicker repository={linked} disabled={locked || !canSync} run={run} projectId={projectId} onChanged={(project) => setState(project)} />
                <p className="text-xs text-zinc-500">
                  {linked.lastSyncedAt ? `Last in step ${new Date(linked.lastSyncedAt).toLocaleString()}${linked.syncedCommit ? ` (commit ${linked.syncedCommit})` : ""}.` : "Not pushed or pulled yet."}
                </p>
              </section>

              {state.problem && <p role="alert" className="text-red-700 dark:text-red-400">{state.problem}</p>}
              {unsavedEdits && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">You have unsaved edits in the editor. Save them first: a push sends only saved versions, and a pull would replace what&apos;s on screen.</p>}

              {status && (
                <SyncStatus
                  status={status}
                  canSync={canSync}
                  locked={locked}
                  hasCode={hasCode}
                  unsavedEdits={unsavedEdits}
                  branch={linked.branch}
                  onPush={push}
                  onPull={pull}
                />
              )}

              {canSync && (
                <div className="flex items-center gap-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                  <button
                    className={button}
                    disabled={locked}
                    onClick={() => {
                      if (window.confirm(`Unlink ${linked.fullName}? The repository and its code stay on GitHub; this project just stops syncing with it.`)) {
                        void run("Unlinking…", () => unlinkGithubRepo(projectId), () => ({ text: "Unlinked." }));
                      }
                    }}
                  >
                    Unlink repository
                  </button>
                  {working && <span className="text-xs text-zinc-500">{working}</span>}
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </div>
  );
}

type Runner = <T>(label: string, action: () => Promise<T>, done: (result: T) => { text: string; details?: string[] } | null) => Promise<void>;

function SyncStatus({ status, canSync, locked, hasCode, unsavedEdits, branch, onPush, onPull }: {
  status: NonNullable<ProjectGithub["status"]>;
  canSync: boolean;
  locked: boolean;
  hasCode: boolean;
  unsavedEdits: boolean;
  branch: string;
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
    return <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-amber-800 dark:bg-amber-950 dark:text-amber-300">The branch &ldquo;{branch}&rdquo; isn&apos;t on GitHub any more. Choose another branch above, or unlink the repository.</p>;
  }
  return (
    <section aria-label="Sync status" className="space-y-3">
      {status.state === "not_pushed" && (
        <>
          <p>GitHub doesn&apos;t have this project&apos;s code yet.</p>
          <button className={primary} disabled={pushDisabled} onClick={() => void onPush()}>Push to GitHub</button>
        </>
      )}
      {status.state === "in_sync" && <p className="text-emerald-700 dark:text-emerald-400">In step: the project and GitHub have the same code{status.latestVersion ? ` (version ${status.latestVersion})` : ""}.</p>}
      {status.state === "ahead" && (
        <>
          <p>This project has changes GitHub doesn&apos;t{status.latestVersion ? `: version ${status.latestVersion}` : ""}{status.syncedVersion ? `, since version ${status.syncedVersion} was last in step` : ""}.</p>
          <button className={primary} disabled={pushDisabled} onClick={() => void onPush()}>Push to GitHub</button>
        </>
      )}
      {status.state === "behind" && (
        <>
          <p>GitHub has newer code ({status.remoteChangeCount} file{status.remoteChangeCount === 1 ? "" : "s"}):</p>
          {files}
          <button className={primary} disabled={pullDisabled} onClick={() => void onPull()}>Pull into a new version</button>
        </>
      )}
      {status.state === "diverged" && (
        <>
          <p className="font-medium">Both changed since they were last in step.</p>
          <p className="text-zinc-600 dark:text-zinc-400">GitHub changed:</p>
          {files}
          <p className="text-zinc-600 dark:text-zinc-400">Nothing is merged. Choose which code to keep; the other stays in this project&apos;s version history or GitHub&apos;s commit history.</p>
          <div className="flex flex-wrap gap-2">
            <button
              className={button}
              disabled={pullDisabled}
              onClick={() => window.confirm("Use GitHub's code? It becomes a new version of this project. Your current version stays in the history.") && void onPull("github")}
            >
              Use GitHub&apos;s code
            </button>
            <button
              className={button}
              disabled={pushDisabled}
              onClick={() => window.confirm("Replace GitHub's code with this project's? GitHub keeps its earlier commits, so nothing is lost there.") && void onPush("overwrite")}
            >
              Keep this project&apos;s code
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
