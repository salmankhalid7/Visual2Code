"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  ApiError,
  getGithubStatus,
  importGithubRepo,
  listGithubBranches,
  listGithubRepos,
  type GithubRepo,
  type GithubStatus,
} from "@/lib/api";
import { ConnectGithub } from "./ConnectGithub";

const input = "w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900";

/**
 * "Import from GitHub": pick a repository, and it becomes a new project that
 * stays linked to it. Only projects in the shape Visual2Code edits (React,
 * Vue, Angular or plain HTML, using the packages that stack comes with) can
 * come in; for any other the reason is shown.
 */
export function ImportFromGithub({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [status, setStatus] = useState<GithubStatus | null>(null);
  const [repos, setRepos] = useState<GithubRepo[] | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [filter, setFilter] = useState("");
  const [picked, setPicked] = useState<GithubRepo | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [branch, setBranch] = useState("");
  const [name, setName] = useState("");
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<{ text: string; problems: string[] } | null>(null);

  useEffect(() => {
    getGithubStatus().then(setStatus, (err) => setError({ text: err instanceof Error ? err.message : "Couldn't load GitHub", problems: [] }));
  }, []);

  const ready = Boolean(status?.connection && !status.connection.needsReconnect);
  useEffect(() => {
    if (!ready) return;
    let active = true;
    listGithubRepos(1).then((result) => {
      if (!active) return;
      setRepos(result.repos);
      setHasMore(result.hasMore);
    }, (err) => active && setError({ text: err instanceof Error ? err.message : "Couldn't load your repositories", problems: [] }));
    return () => { active = false; };
  }, [ready]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && !importing && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, importing]);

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
    setError(null);
    setBranch(repo.defaultBranch);
    setBranches([repo.defaultBranch]);
    setName(repo.name);
    const result = await listGithubBranches(repo.owner, repo.name).catch(() => null);
    if (result) setBranches([...new Set([result.defaultBranch, ...result.branches])]);
  }

  async function runImport() {
    if (!picked) return;
    setImporting(true);
    setError(null);
    try {
      const result = await importGithubRepo({ owner: picked.owner, repo: picked.name, branch, name: name.trim() || undefined });
      router.push(`/projects/${result.project.id}`);
    } catch (err) {
      const problems = err instanceof ApiError && Array.isArray(err.details.problems) ? (err.details.problems as unknown[]).filter((p): p is string => typeof p === "string") : [];
      setError({ text: err instanceof Error ? err.message : "Couldn't import that repository", problems });
      setImporting(false);
    }
  }

  const visible = (repos ?? []).filter((repo) => repo.fullName.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={() => !importing && onClose()}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-github-title"
        onClick={(event) => event.stopPropagation()}
        className="mt-12 w-full max-w-lg space-y-4 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex items-center gap-3">
          <h2 id="import-github-title" className="text-lg font-semibold">Open a project from GitHub</h2>
          <button onClick={onClose} disabled={importing} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800">×</button>
        </div>
        <p className="text-zinc-600 dark:text-zinc-400">
          Pick a project from your GitHub account and it opens here, ready to edit. It stays connected to GitHub, so changes can go back there. This works with the kinds of projects Visual2Code makes (React, Vue, Angular and plain HTML).
        </p>

        {!status && !error && <p className="text-zinc-500">Loading…</p>}
        {status && !ready && <ConnectGithub status={status} returnTo="/?then=import" label="Continue with GitHub" onConnected={(connection) => setStatus({ ...status, connection })} />}

        {ready && !picked && (
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Find a repository</span>
              <input value={filter} onChange={(event) => setFilter(event.target.value)} placeholder="Type part of its name" className={input} autoFocus />
            </label>
            {!repos && !error && <p className="text-zinc-500">Loading your repositories…</p>}
            <ul className="max-h-72 divide-y divide-zinc-200 overflow-auto rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
              {visible.map((repo) => (
                <li key={repo.id}>
                  <button type="button" onClick={() => void choose(repo)} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-zinc-50 dark:hover:bg-zinc-900">
                    <span className="truncate font-medium">{repo.fullName}</span>
                    {repo.isPrivate && <span className="rounded-full bg-zinc-100 px-2 text-xs dark:bg-zinc-800">Private</span>}
                  </button>
                </li>
              ))}
              {repos && visible.length === 0 && <li className="px-3 py-2 text-zinc-500">No repository matches.</li>}
            </ul>
            {hasMore && (
              <button type="button" onClick={() => void more()} className="rounded-md border border-zinc-300 px-3 py-1.5 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800">
                Load more
              </button>
            )}
          </div>
        )}

        {ready && picked && (
          <div className="space-y-3">
            <p><span className="font-medium">{picked.fullName}</span> <button type="button" disabled={importing} className="text-xs underline" onClick={() => { setPicked(null); setError(null); }}>Choose another</button></p>
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Project name</span>
              <input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} className={input} />
            </label>
            <label className="block space-y-1">
              <span className="text-xs text-zinc-500">Branch</span>
              <select value={branch} onChange={(event) => setBranch(event.target.value)} className={input}>
                {branches.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </label>
            <button
              type="button"
              disabled={importing}
              onClick={() => void runImport()}
              className="rounded-md bg-zinc-900 px-4 py-2 font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
            >
              {importing ? "Opening…" : "Open as a new project"}
            </button>
          </div>
        )}

        {error && (
          <div role="alert" className="space-y-1 rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">
            <p className="whitespace-pre-line">{error.text}</p>
          </div>
        )}
      </section>
    </div>
  );
}
