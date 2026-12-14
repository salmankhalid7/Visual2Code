"use client";

import { useEffect, useState } from "react";
import { deleteComment, listComments, setCommentResolved, type ProjectComment } from "@/lib/api";

const small = "rounded-md border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";

/** The words the AI gets for one piece of feedback. */
export function feedbackPrompt(comment: Pick<ProjectComment, "authorName" | "body" | "element" | "route">) {
  const where = [comment.element ? `the ${comment.element}` : null, comment.route !== "/" ? `on the ${comment.route} page` : null].filter(Boolean).join(" ");
  return `Feedback from ${comment.authorName}${where ? ` about ${where}` : ""}: "${comment.body}"\nMake this change.`;
}

/**
 * Feedback people left on the share link: hand one to the AI, mark it done,
 * or delete it.
 */
export function FeedbackPanel({ projectId, canEdit, askBlockedReason, onAskAi, onCountChange, onClose }: {
  projectId: string;
  canEdit: boolean;
  /** Why the AI can't take a request right now (one is running…), if so. */
  askBlockedReason: string | null;
  onAskAi: (prompt: string) => Promise<boolean>;
  onCountChange: (open: number) => void;
  onClose: () => void;
}) {
  const [comments, setComments] = useState<ProjectComment[] | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listComments(projectId, showDone).then(
      (list) => active && setComments(list),
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the feedback"),
    );
    return () => { active = false; };
  }, [projectId, showDone]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function replace(updated: ProjectComment | null, id: string) {
    setComments((list) => {
      const next = (list ?? [])
        .map((c) => (c.id === id ? updated : c))
        .filter((c): c is ProjectComment => c !== null && (showDone || !c.resolvedAt));
      onCountChange(next.filter((c) => !c.resolvedAt).length);
      return next;
    });
  }

  async function act(id: string, action: () => Promise<ProjectComment | null>, fallback: string) {
    setBusy(id);
    setError(null);
    try {
      replace(await action(), id);
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
    } finally {
      setBusy(null);
    }
  }

  async function askAi(comment: ProjectComment) {
    setBusy(comment.id);
    setError(null);
    try {
      if (!(await onAskAi(feedbackPrompt(comment)))) return;
      replace(await setCommentResolved(projectId, comment.id, true), comment.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send it to the AI");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-title"
        onClick={(event) => event.stopPropagation()}
        className="mt-12 w-full max-w-xl space-y-3 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex items-center gap-3">
          <h2 id="feedback-title" className="text-lg font-semibold">Feedback</h2>
          <label className="ml-auto flex items-center gap-1 text-xs text-zinc-600 dark:text-zinc-400">
            <input type="checkbox" checked={showDone} onChange={(e) => { setShowDone(e.target.checked); setComments(null); }} />
            Show done
          </label>
          <button onClick={onClose} aria-label="Close" className="rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>
        <p className="text-zinc-600 dark:text-zinc-400">
          Notes people left on your share link, pinned to the spot they clicked. &quot;Ask AI to fix&quot; sends one to the AI as a change and marks it done.
        </p>
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
        {comments === null && !error && <p className="text-zinc-500">Loading…</p>}
        {comments?.length === 0 && (
          <p className="text-zinc-500">{showDone ? "No feedback yet." : "Nothing waiting. Share the link (Share button) and people can click any spot to leave a note."}</p>
        )}
        <ul className="space-y-2">
          {comments?.map((comment) => (
            <li key={comment.id} className={`space-y-1 rounded-md border p-3 ${comment.resolvedAt ? "border-zinc-200 opacity-60 dark:border-zinc-800" : "border-zinc-300 dark:border-zinc-700"}`}>
              <p className="text-xs text-zinc-500">
                <span className="font-medium text-zinc-800 dark:text-zinc-200">{comment.authorName}</span>
                {" · "}{new Date(comment.createdAt).toLocaleString()}
                {comment.route !== "/" ? ` · ${comment.route}` : ""}
                {comment.versionNumber ? ` · on version ${comment.versionNumber}` : ""}
                {comment.resolvedAt ? " · done" : ""}
              </p>
              {comment.element && <p className="truncate text-xs text-zinc-500" title={comment.element}>About: {comment.element}</p>}
              <p className="whitespace-pre-wrap break-words">{comment.body}</p>
              {canEdit && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {!comment.resolvedAt && (
                    <button
                      type="button"
                      disabled={busy !== null || askBlockedReason !== null}
                      title={askBlockedReason ?? "Send this to the AI as a change"}
                      onClick={() => void askAi(comment)}
                      className="rounded-md bg-zinc-900 px-2 py-1 text-xs font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
                    >
                      Ask AI to fix
                    </button>
                  )}
                  <button type="button" disabled={busy !== null} className={small} onClick={() => void act(comment.id, () => setCommentResolved(projectId, comment.id, !comment.resolvedAt), "Couldn't update it")}>
                    {comment.resolvedAt ? "Not done" : "Mark done"}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    className={small}
                    onClick={() => window.confirm("Delete this feedback?") && void act(comment.id, async () => { await deleteComment(projectId, comment.id); return null; }, "Couldn't delete it")}
                  >
                    Delete
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
