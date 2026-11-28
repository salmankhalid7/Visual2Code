"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { createProject, listProjects, type Project } from "@/lib/api";
import { setSessionUser, useSessionUser } from "@/lib/session";
import { SignIn } from "./SignIn";
import { StatusBadge } from "./StatusBadge";

export function Dashboard() {
  const user = useSessionUser();
  if (user === undefined) return null; // first client render, session not read yet
  if (!user) return <SignIn />;
  return <ProjectList email={user.email} />;
}

function ProjectList({ email }: { email: string }) {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let active = true;
    listProjects().then(
      (list) => active && setProjects(list),
      (err) => active && setError(err instanceof Error ? err.message : "Could not load projects"),
    );
    return () => {
      active = false;
    };
  }, []);

  async function onCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    try {
      const project = await createProject({ name: name.trim() });
      router.push(`/projects/${project.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the project");
      setCreating(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-10">
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
        <div className="flex items-center gap-3 text-sm text-zinc-500">
          <span className="truncate">{email}</span>
          <button onClick={() => setSessionUser(null)} className="underline hover:text-zinc-900 dark:hover:text-zinc-100">
            Sign out
          </button>
        </div>
      </header>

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
        <button
          type="submit"
          disabled={creating}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {creating ? "Creating…" : "New project"}
        </button>
      </form>

      {error && <p className="mt-4 text-sm text-red-600" role="alert">{error}</p>}

      <ul className="mt-8 divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
        {projects === null && !error && <li className="p-4 text-sm text-zinc-500">Loading…</li>}
        {projects?.length === 0 && (
          <li className="p-4 text-sm text-zinc-500">No projects yet. Create one to upload your first screenshot.</li>
        )}
        {projects?.map((project) => (
          <li key={project.id}>
            <Link
              href={`/projects/${project.id}`}
              className="flex items-center justify-between gap-4 p-4 hover:bg-zinc-50 dark:hover:bg-zinc-900"
            >
              <div className="min-w-0">
                <p className="truncate font-medium">{project.name}</p>
                <p className="text-xs text-zinc-500">Updated {new Date(project.updatedAt).toLocaleString()}</p>
              </div>
              <StatusBadge status={project.status} />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
