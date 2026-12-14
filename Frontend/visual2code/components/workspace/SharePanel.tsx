"use client";

import { useEffect, useState } from "react";
import { createShareLink, getShareLink, revokeShareLink, setLinkComments, type ShareLink } from "@/lib/api";

const button = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";
const primary = "rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900";

/**
 * "Share": a link anyone can open to see the project's preview, without
 * signing up and without being able to change anything.
 */
export function SharePanel({ projectId, canEdit, onClose }: { projectId: string; canEdit: boolean; onClose: () => void }) {
  const [link, setLink] = useState<ShareLink | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getShareLink(projectId).then(
      (current) => active && setLink(current),
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the share link"),
    );
    return () => { active = false; };
  }, [projectId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const address = link ? `${window.location.origin}${link.path}` : "";

  async function run(action: () => Promise<ShareLink | null>, fallback: string) {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      setLink(await action());
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      setError("Couldn't copy: select the link and copy it yourself.");
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="share-title"
        onClick={(event) => event.stopPropagation()}
        className="mt-12 w-full max-w-lg space-y-4 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex items-center gap-3">
          <h2 id="share-title" className="text-lg font-semibold">Share a preview</h2>
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>
        <p className="text-zinc-600 dark:text-zinc-400">
          Anyone with the link can see this project&apos;s preview, without signing up. They can&apos;t change anything or see your chat, history or uploads, only the site. It always shows the newest version.
        </p>

        {link === undefined && !error && <p className="text-zinc-500">Loading…</p>}

        {link === null && (canEdit ? (
          <button type="button" disabled={busy} onClick={() => void run(() => createShareLink(projectId), "Couldn't create the link")} className={primary}>
            {busy ? "Creating…" : "Create a link"}
          </button>
        ) : (
          <p className="text-zinc-500">There&apos;s no share link for this project. Someone who can edit it can make one.</p>
        ))}

        {link && (
          <div className="space-y-3">
            <div className="flex gap-2">
              <label htmlFor="share-link" className="sr-only">Share link</label>
              <input id="share-link" readOnly value={address} onFocus={(event) => event.target.select()} className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-zinc-50 px-2 py-1.5 font-mono text-xs dark:border-zinc-700 dark:bg-zinc-900" />
              <button type="button" onClick={() => void copy()} className={primary}>{copied ? "Copied" : "Copy"}</button>
            </div>
            <p className="text-xs text-zinc-500">
              Opened {link.viewCount} {link.viewCount === 1 ? "time" : "times"}
              {link.lastViewedAt ? `, last on ${new Date(link.lastViewedAt).toLocaleString()}` : ""}.
              {" "}<a href={address} target="_blank" rel="noreferrer" className="underline">Open it</a>
            </p>
            {canEdit && (
              <label className="flex items-start gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={link.allowComments}
                  disabled={busy}
                  onChange={(e) => {
                    const allow = e.target.checked;
                    void run(async () => { await setLinkComments(projectId, allow); return { ...link, allowComments: allow }; }, "Couldn't change it");
                  }}
                />
                <span>
                  Let people leave feedback
                  <span className="block text-xs text-zinc-500">They click a spot on the page and type a note, with their name. You see it under Feedback.</span>
                </span>
              </label>
            )}
            {canEdit && (
              <div className="flex flex-wrap gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <button
                  type="button"
                  disabled={busy}
                  className={button}
                  onClick={() => window.confirm("Make a new link? The current one stops working for everyone who has it.") && void run(() => createShareLink(projectId, true), "Couldn't make a new link")}
                >
                  New link
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className={button}
                  onClick={() => window.confirm("Turn off the link? Anyone who has it will see \"not available\".") && void run(async () => { await revokeShareLink(projectId); return null; }, "Couldn't turn off the link")}
                >
                  Turn off link
                </button>
              </div>
            )}
          </div>
        )}

        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
      </section>
    </div>
  );
}
