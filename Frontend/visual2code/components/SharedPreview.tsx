"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { downloadSharedAsset, getSharedProject, type SharedProject } from "@/lib/api";
import { loadSiteAssets, type LoadedAsset } from "@/lib/siteAssets";
import { Preview } from "./workspace/Preview";

/**
 * What a share link opens: the project's newest version as a live preview,
 * read-only, for anyone with the link.
 */
export function SharedPreview({ token }: { token: string }) {
  const [shared, setShared] = useState<SharedProject | null>(null);
  const [assets, setAssets] = useState<LoadedAsset[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getSharedProject(token).then(
      (project) => {
        if (!active) return;
        setShared(project);
        loadSiteAssets(`share:${token}`, project.assets, (assetId) => downloadSharedAsset(token, assetId)).then(
          (loaded) => active && setAssets(loaded),
          () => undefined,
        );
      },
      (err) => active && setError(err instanceof Error ? err.message : "This link doesn't work."),
    );
    return () => { active = false; };
  }, [token]);

  return (
    <div className="flex h-dvh flex-col bg-zinc-50 dark:bg-zinc-950">
      <header className="flex items-center gap-3 border-b border-zinc-200 bg-white px-4 py-2 text-sm dark:border-zinc-800 dark:bg-zinc-900">
        <span className="truncate font-medium">{shared?.name ?? "Shared preview"}</span>
        {shared?.version && <span className="shrink-0 text-xs text-zinc-500">Version {shared.version.number}</span>}
        <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">View only</span>
        <Link href="/" className="ml-auto shrink-0 text-xs text-zinc-500 hover:underline">Made with Visual2Code</Link>
      </header>
      <main className="min-h-0 flex-1">
        {!shared && !error && <p className="p-6 text-sm text-zinc-500">Loading…</p>}
        {error && (
          <div className="mx-auto mt-16 max-w-md space-y-2 px-4 text-center">
            <h1 className="text-lg font-semibold">This link isn&apos;t available</h1>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{error} Ask the person who sent it for a new one.</p>
          </div>
        )}
        {shared && !shared.files && <p className="p-6 text-sm text-zinc-500">There&apos;s nothing to show yet: this project has no pages.</p>}
        {shared?.files && <Preview files={shared.files} stack={shared.stack === "auto" ? "react" : shared.stack} assets={assets} />}
      </main>
    </div>
  );
}
