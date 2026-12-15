"use client";

import { useState } from "react";
import { ApiError } from "@/lib/api";

/**
 * "From Figma" in the composer: paste a frame's link; the first time, also a
 * personal access token (kept encrypted for the workspace). The frames come
 * back as attachments, like screenshots, with their exact text, colours and
 * fonts attached for the AI on the server.
 */
export function FigmaImport<T>({ onImport, onAdded }: {
  onImport: (url: string, token: string | null) => Promise<T[]>;
  onAdded: (items: T[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(event?: React.SyntheticEvent) {
    event?.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      onAdded(await onImport(url.trim(), token?.trim() || null));
      setOpen(false);
      setUrl("");
      setToken(null);
    } catch (err) {
      if (err instanceof ApiError && err.code === "figma_token_needed" && token === null) setToken("");
      setError(err instanceof Error ? err.message : "Couldn't import from Figma");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => { setOpen(true); setError(null); }}
        title="Paste a Figma frame's link to build it"
        className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
      >
        From Figma
      </button>
    );
  }

  const input = "min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900";
  return (
    <div className="basis-full space-y-2 rounded-md border border-zinc-200 p-2 dark:border-zinc-800">
      <label htmlFor="figma-url" className="block text-xs font-medium">Figma link</label>
      <div className="flex gap-2">
        <input
          id="figma-url"
          autoFocus
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void run(e); if (e.key === "Escape") setOpen(false); }}
          placeholder="https://www.figma.com/design/…?node-id=…"
          inputMode="url"
          className={input}
        />
        <button type="button" onClick={() => void run()} disabled={busy || !url.trim() || token === ""} className="rounded-md bg-zinc-900 px-3 py-1 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
          {busy ? "Importing…" : "Import"}
        </button>
        <button type="button" onClick={() => setOpen(false)} aria-label="Cancel" className="rounded-md px-2 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
      </div>
      {token !== null && (
        <div className="space-y-1">
          <label htmlFor="figma-token" className="block text-xs font-medium">Figma access token (only once)</label>
          <input id="figma-token" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void run(e); }} placeholder="figd_…" className={`${input} w-full`} />
          <p className="text-xs text-zinc-500">
            In Figma: your profile picture → <strong>Settings</strong> → <strong>Security</strong> → <strong>Personal access tokens</strong> → Generate, with &quot;File content: read-only&quot;. It&apos;s stored encrypted for this workspace.
          </p>
        </div>
      )}
      <p className="text-xs text-zinc-500">
        {busy ? "Exporting the frames from Figma…" : "In Figma, select a frame, then Share → Copy link. We bring in its picture plus its exact text, colours and fonts (a whole file brings its first 3 frames)."}
      </p>
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
