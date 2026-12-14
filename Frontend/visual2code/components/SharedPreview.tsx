"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { addSharedComment, downloadSharedAsset, getSharedProject, type LinkComment, type SharedProject } from "@/lib/api";
import { loadSiteAssets, type LoadedAsset } from "@/lib/siteAssets";
import type { CommentPoint } from "@/lib/commentLayer";
import { Preview, type PreviewComments } from "./workspace/Preview";

const NAME_KEY = "v2c-feedback-name";

function savedName() {
  try {
    return window.localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

/**
 * What a share link opens: the project's newest version as a live preview,
 * read-only, for anyone with the link, who can pin feedback to it if the
 * owner allows.
 */
export function SharedPreview({ token }: { token: string }) {
  const [shared, setShared] = useState<SharedProject | null>(null);
  const [assets, setAssets] = useState<LoadedAsset[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Feedback: the notes, placing a new one, the draft, and the open one.
  const [comments, setComments] = useState<LinkComment[]>([]);
  const [placing, setPlacing] = useState(false);
  const [draft, setDraft] = useState<CommentPoint | null>(null);
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getSharedProject(token).then(
      (project) => {
        if (!active) return;
        setShared(project);
        setComments(project.comments ?? []);
        loadSiteAssets(`share:${token}`, project.assets, (assetId) => downloadSharedAsset(token, assetId)).then(
          (loaded) => active && setAssets(loaded),
          () => undefined,
        );
      },
      (err) => active && setError(err instanceof Error ? err.message : "This link doesn't work."),
    );
    return () => { active = false; };
  }, [token]);

  const feedbackOn = shared?.comments != null;
  const previewComments = useMemo<PreviewComments | undefined>(() => (feedbackOn
    ? {
      pins: comments.map((c, i) => ({ id: c.id, n: i + 1, x: c.x, y: c.y, route: c.route })),
      placing,
      onPlace: (point) => {
        setDraft(point);
        setPlacing(false);
        setSendError(null);
        setName((current) => current || savedName());
      },
      onOpen: (id) => {
        setOpenId(id);
        setListOpen(true);
      },
    }
    : undefined), [feedbackOn, comments, placing]);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (!draft || sending) return;
    setSending(true);
    setSendError(null);
    try {
      const comment = await addSharedComment(token, { name: name.trim(), body: body.trim(), route: draft.route, x: draft.x, y: draft.y, width: draft.width, element: draft.element });
      try {
        window.localStorage.setItem(NAME_KEY, name.trim());
      } catch { /* not kept: fine */ }
      setComments((all) => [...all, comment]);
      setDraft(null);
      setBody("");
      setOpenId(comment.id);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Couldn't send your feedback");
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="flex h-dvh flex-col bg-zinc-50 dark:bg-zinc-950">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-zinc-200 bg-white px-4 py-2 text-sm dark:border-zinc-800 dark:bg-zinc-900">
        <span className="truncate font-medium">{shared?.name ?? "Shared preview"}</span>
        {shared?.version && <span className="shrink-0 text-xs text-zinc-500">Version {shared.version.number}</span>}
        <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">View only</span>
        <span className="ml-auto" />
        {feedbackOn && shared?.files && (
          <>
            <button
              type="button"
              onClick={() => setListOpen((open) => !open)}
              aria-pressed={listOpen}
              className="rounded-md px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Feedback ({comments.length})
            </button>
            <button
              type="button"
              onClick={() => { setPlacing((on) => !on); setDraft(null); }}
              aria-pressed={placing}
              className={`rounded-md px-3 py-1 text-xs font-medium ${placing ? "bg-violet-600 text-white" : "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"}`}
            >
              {placing ? "Cancel" : "Leave feedback"}
            </button>
          </>
        )}
        <Link href="/" className="shrink-0 text-xs text-zinc-500 hover:underline">Made with Visual2Code</Link>
      </header>
      <main className="relative flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1">
          {!shared && !error && <p className="p-6 text-sm text-zinc-500">Loading…</p>}
          {error && (
            <div className="mx-auto mt-16 max-w-md space-y-2 px-4 text-center">
              <h1 className="text-lg font-semibold">This link isn&apos;t available</h1>
              <p className="text-sm text-zinc-600 dark:text-zinc-400">{error} Ask the person who sent it for a new one.</p>
            </div>
          )}
          {shared && !shared.files && <p className="p-6 text-sm text-zinc-500">There&apos;s nothing to show yet: this project has no pages.</p>}
          {shared?.files && <Preview files={shared.files} stack={shared.stack === "auto" ? "react" : shared.stack} assets={assets} comments={previewComments} />}
        </div>

        {draft && (
          <form
            onSubmit={send}
            aria-label="Your feedback"
            className="absolute right-3 bottom-3 z-20 w-[min(22rem,calc(100%-1.5rem))] space-y-2 rounded-lg border border-zinc-200 bg-white p-3 text-sm shadow-xl dark:border-zinc-700 dark:bg-zinc-900"
          >
            <p className="font-medium">Your feedback</p>
            {draft.element && <p className="truncate text-xs text-zinc-500" title={draft.element}>About: {draft.element}</p>}
            <label className="block text-xs">
              Your name
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoComplete="name" className="mt-0.5 w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-950" />
            </label>
            <label className="block text-xs">
              What should change?
              <textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={1000} required rows={3} autoFocus placeholder="e.g. Make this button bigger" className="mt-0.5 w-full resize-none rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-950" />
            </label>
            {sendError && <p role="alert" className="text-xs text-red-600">{sendError}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDraft(null)} className="rounded-md px-3 py-1 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800">Cancel</button>
              <button type="submit" disabled={sending || !name.trim() || !body.trim()} className="rounded-md bg-violet-600 px-3 py-1 text-xs font-medium text-white disabled:opacity-50">
                {sending ? "Sending…" : "Send feedback"}
              </button>
            </div>
          </form>
        )}

        {listOpen && feedbackOn && (
          <aside aria-label="Feedback" className="absolute inset-y-0 right-0 z-10 w-[min(20rem,100%)] overflow-auto border-l border-zinc-200 bg-white p-3 text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-900">
            <div className="mb-2 flex items-center">
              <h2 className="font-medium">Feedback</h2>
              <button type="button" onClick={() => setListOpen(false)} aria-label="Close" className="ml-auto rounded px-2 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
            </div>
            {comments.length === 0 && <p className="text-xs text-zinc-500">No feedback yet. Click &quot;Leave feedback&quot;, then the spot on the page.</p>}
            <ol className="space-y-2">
              {comments.map((comment, i) => (
                <li key={comment.id} className={`rounded-md border p-2 ${openId === comment.id ? "border-violet-500" : "border-zinc-200 dark:border-zinc-800"}`}>
                  <p className="text-xs text-zinc-500">
                    <span className="mr-1 inline-block min-w-5 rounded-full bg-violet-600 px-1.5 text-center text-[10px] font-semibold text-white">{i + 1}</span>
                    {comment.authorName} · {new Date(comment.createdAt).toLocaleDateString()}{comment.route !== "/" ? ` · ${comment.route}` : ""}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words">{comment.body}</p>
                </li>
              ))}
            </ol>
          </aside>
        )}
      </main>
    </div>
  );
}
