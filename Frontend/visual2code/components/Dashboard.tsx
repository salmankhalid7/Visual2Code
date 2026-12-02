"use client";

import { useAuth, useOrganization } from "@clerk/nextjs";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { createProject, deleteProject, getMe, listProjects, listStacks, type BackendChoice, type Permission, type ProjectListItem, type StackChoice } from "@/lib/api";
import { STACK_LABEL, type ProjectStack } from "@/lib/stacks";
import { ImportFromGithub } from "./ImportFromGithub";
import { AppHeader } from "./AppHeader";
import { StatusBadge } from "./StatusBadge";

/** The signed-in home page: projects of the current workspace. */
export function Dashboard() {
  const { userId, orgId } = useAuth();
  return (
    <div className="flex flex-1 flex-col">
      <AppHeader />
      {/* A new workspace (or user) starts with a fresh list. */}
      <ProjectList key={`${userId}:${orgId ?? "personal"}`} />
    </div>
  );
}

function ProjectList() {
  const router = useRouter();
  const { organization } = useOrganization();
  const [projects, setProjects] = useState<ProjectListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  // "auto" lets the AI pick the technology: the easiest start for beginners.
  const [stack, setStack] = useState<string>("auto");
  const [stacks, setStacks] = useState<StackChoice[] | null>(null);
  // Whether the site needs a server and database. Until the user picks, it
  // follows the technology: a beginner who lets the AI choose lets it decide this too.
  const [backendPick, setBackendPick] = useState<BackendChoice | null>(null);
  const backend: BackendChoice = backendPick ?? (stack === "auto" ? "auto" : "none");
  const [importing, setImporting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  // What the caller may do in this workspace (null until loaded).
  const [permissions, setPermissions] = useState<Permission[] | null>(null);
  const canCreate = permissions?.includes("project:create") ?? false;
  const canSeeActivity = permissions?.includes("audit:read") ?? false;
  const canSeeUsage = permissions?.includes("usage:read") ?? false;

  useEffect(() => {
    let active = true;
    listProjects().then(
      (list) => {
        if (!active) return;
        setProjects(list);
        // Back from connecting GitHub after choosing "import": carry on where they were.
        const back = new URLSearchParams(window.location.search);
        if (back.get("github") === "connected" && back.get("then") === "import") setImporting(true);
        if (back.get("github")) window.history.replaceState(null, "", window.location.pathname);
      },
      (err) => active && setError(err instanceof Error ? err.message : "Could not load projects"),
    );
    listStacks().then((list) => active && setStacks(list), () => {});
    getMe().then(
      (me) => active && setPermissions(me.workspace.permissions),
      () => active && setPermissions([]),
    );
    return () => {
      active = false;
    };
  }, []);

  async function onCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    try {
      const project = await createProject({ name: name.trim(), stack: stack as ProjectStack, backend });
      router.push(`/projects/${project.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the project");
      setCreating(false);
    }
  }

  async function onDelete(project: ProjectListItem) {
    const where = organization ? ` It will be removed for everyone in ${organization.name}.` : "";
    if (!window.confirm(`Delete "${project.name}"?${where}`)) return;
    setDeleting(project.id);
    setError(null);
    try {
      await deleteProject(project.id);
      setProjects((list) => list?.filter((p) => p.id !== project.id) ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the project");
    } finally {
      setDeleting(null);
    }
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-10">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">{organization ? organization.name : "Your projects"}</h1>
        <Link href="/settings/ai" className="text-sm text-zinc-500 underline hover:text-zinc-900 dark:hover:text-zinc-100">
          AI settings
        </Link>
        <Link href="/settings/github" className="text-sm text-zinc-500 underline hover:text-zinc-900 dark:hover:text-zinc-100">
          GitHub
        </Link>
        {canSeeUsage && (
          <Link href="/usage" className="text-sm text-zinc-500 underline hover:text-zinc-900 dark:hover:text-zinc-100">
            Usage
          </Link>
        )}
        {canSeeActivity && (
          <Link href="/activity" className="text-sm text-zinc-500 underline hover:text-zinc-900 dark:hover:text-zinc-100">
            Activity
          </Link>
        )}
      </div>
      <p className="mt-1 text-sm text-zinc-500">
        {!organization
          ? "Personal workspace: only you can see these projects."
          : permissions && !permissions.includes("project:create")
            ? "Team workspace: you have view-only access to these projects."
            : "Team workspace: everyone in this team can open and edit these projects."}
      </p>

      {canCreate && (
        <form onSubmit={onCreate} className="mt-8 flex flex-col gap-2 sm:flex-row">
          <label htmlFor="project-name" className="sr-only">New project name</label>
          <input
            id="project-name"
            required
            maxLength={120}
            placeholder="New project name, e.g. Landing page"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="flex-1 rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:focus:border-zinc-300"
          />
          <label htmlFor="project-stack-new" className="sr-only">Technology</label>
          <select
            id="project-stack-new"
            value={stack}
            onChange={(e) => setStack(e.target.value)}
            title={stacks?.find((s) => s.id === stack)?.description}
            className="rounded-md border border-zinc-300 bg-white px-2 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          >
            {(stacks ?? [{ id: "auto", label: "Let AI choose", description: "", available: true }]).map((choice) => (
              <option key={choice.id} value={choice.id} disabled={!choice.available}>
                {choice.label}{choice.id === "auto" ? " (beginner)" : ""}{choice.available ? "" : " (soon)"}
              </option>
            ))}
          </select>
          <label htmlFor="project-backend-new" className="sr-only">Server and database</label>
          <select
            id="project-backend-new"
            value={backend}
            onChange={(e) => setBackendPick(e.target.value as BackendChoice)}
            title="A server and database save what visitors enter: contact forms, sign-ups, comments"
            className="rounded-md border border-zinc-300 bg-white px-2 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          >
            <option value="none">No server (pages only)</option>
            <option value="express">With a server and database</option>
            <option value="auto">Let AI decide{stack === "auto" ? " (beginner)" : ""}</option>
          </select>
          <button
            type="submit"
            disabled={creating}
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
          >
            {creating ? "Creating…" : "New project"}
          </button>
        </form>
      )}

      {canCreate && stacks && (
        <p className="mt-2 text-xs text-zinc-500">{stacks.find((s) => s.id === stack)?.description}</p>
      )}
      {canCreate && (
        <p className="mt-2 text-xs text-zinc-500">
          Already have a project on GitHub?{" "}
          <button type="button" onClick={() => setImporting(true)} className="underline hover:text-zinc-900 dark:hover:text-zinc-100">Open it here</button>
        </p>
      )}
      {importing && <ImportFromGithub onClose={() => setImporting(false)} />}
      {error && <p className="mt-4 text-sm text-red-600" role="alert">{error}</p>}

      <ul className="mt-8 divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {projects === null && !error && <li className="p-4 text-sm text-zinc-500">Loading…</li>}
        {projects?.length === 0 && (
          <li className="p-4 text-sm text-zinc-500">
            {canCreate ? "No projects yet. Create one to upload your first screenshot." : "No projects yet."}
          </li>
        )}
        {projects?.map((project) => (
          <li key={project.id} className="flex items-center gap-2 pr-3 hover:bg-zinc-50 dark:hover:bg-zinc-900">
            <Link href={`/projects/${project.id}`} className="flex min-w-0 flex-1 items-center justify-between gap-4 p-4">
              <div className="min-w-0">
                <p className="truncate font-medium">{project.name}</p>
                <p className="text-xs text-zinc-500">
                  {STACK_LABEL[project.stack as ProjectStack] ?? project.stack}{project.backend === "express" ? " + server" : ""} · Updated {new Date(project.updatedAt).toLocaleString()}
                </p>
              </div>
              <StatusBadge status={project.status} />
            </Link>
            {project.canDelete && (
              <button
                onClick={() => void onDelete(project)}
                disabled={deleting === project.id}
                aria-label={`Delete ${project.name}`}
                className="rounded-md px-2 py-1 text-sm text-zinc-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-40 dark:hover:bg-red-950 dark:hover:text-red-300"
              >
                {deleting === project.id ? "Deleting…" : "Delete"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
