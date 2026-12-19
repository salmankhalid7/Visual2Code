"use client";

import { useEffect, useState } from "react";
import { deleteSubmission, listSubmissions, markSubmission, type Inbox, type Submission } from "@/lib/api";

const FORM_LABEL: Record<string, string> = { contact: "Contact", booking: "Booking request", newsletter: "Newsletter sign-up", order: "Payment", deposit: "Deposit paid" };
const small = "rounded-md border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";

/** Messages sent from the site's forms. */
export function InboxPanel({ projectId, canEdit, onUnreadChange, onClose }: {
  projectId: string;
  canEdit: boolean;
  onUnreadChange: (unread: number) => void;
  onClose: () => void;
}) {
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [form, setForm] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listSubmissions(projectId, { form: form || undefined }).then(
      (result) => {
        if (!active) return;
        setInbox(result);
        onUnreadChange(result.unread);
      },
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the messages"),
    );
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when the filter changes
  }, [projectId, form]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function update(id: string, change: (s: Submission) => Submission | null, unreadDelta: number) {
    setInbox((current) => {
      if (!current) return current;
      const next = { ...current, unread: Math.max(0, current.unread + unreadDelta), submissions: current.submissions.map((s) => (s.id === id ? change(s) : s)).filter((s): s is Submission => s !== null) };
      onUnreadChange(next.unread);
      return next;
    });
  }

  async function toggleRead(item: Submission) {
    setBusy(item.id);
    try {
      const updated = await markSubmission(projectId, item.id, !item.readAt);
      update(item.id, () => updated, item.readAt ? 1 : -1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't update it");
    } finally {
      setBusy(null);
    }
  }

  async function remove(item: Submission) {
    if (!window.confirm("Delete this message? This can't be undone.")) return;
    setBusy(item.id);
    try {
      await deleteSubmission(projectId, item.id);
      update(item.id, () => null, item.readAt ? 0 : -1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't delete it");
    } finally {
      setBusy(null);
    }
  }

  async function more() {
    if (!inbox?.nextBefore) return;
    try {
      const page = await listSubmissions(projectId, { form: form || undefined, before: inbox.nextBefore });
      setInbox({ ...page, submissions: [...inbox.submissions, ...page.submissions] });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load more");
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="inbox-title"
        onClick={(event) => event.stopPropagation()}
        className="mt-12 w-full max-w-2xl space-y-3 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="inbox-title" className="text-lg font-semibold">Inbox</h2>
          {inbox && inbox.forms.length > 1 && (
            <select aria-label="Which form" value={form} onChange={(e) => { setForm(e.target.value); setInbox(null); }} className="rounded border border-zinc-300 bg-white px-1 py-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-900">
              <option value="">All forms</option>
              {inbox.forms.map((f) => <option key={f.form} value={f.form}>{FORM_LABEL[f.form] ?? f.form} ({f.count})</option>)}
            </select>
          )}
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>
        <p className="text-zinc-600 dark:text-zinc-400">Messages people sent from your site&apos;s forms (contact, booking, newsletter).</p>
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
        {inbox === null && !error && <p className="text-zinc-500">Loading…</p>}
        {inbox?.submissions.length === 0 && <p className="text-zinc-500">No messages yet. Add a contact or booking form with &quot;Add a section&quot;, and messages will show up here.</p>}
        <ul className="space-y-2">
          {inbox?.submissions.map((item) => (
            <li key={item.id} className={`space-y-2 rounded-md border p-3 ${item.readAt ? "border-zinc-200 dark:border-zinc-800" : "border-zinc-400 bg-zinc-50 dark:border-zinc-600 dark:bg-zinc-900"}`}>
              <p className="flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                {!item.readAt && <span className="rounded-full bg-blue-600 px-1.5 text-[10px] font-semibold text-white">NEW</span>}
                <span className="font-medium text-zinc-800 dark:text-zinc-200">{FORM_LABEL[item.form] ?? item.form}</span>
                · {new Date(item.createdAt).toLocaleString()}
                {item.pageUrl && <span className="truncate">· {item.pageUrl}</span>}
              </p>
              <dl className="grid grid-cols-[minmax(5rem,auto)_1fr] gap-x-3 gap-y-1">
                {Object.entries(item.fields).map(([key, value]) => (
                  <div key={key} className="contents">
                    <dt className="text-xs text-zinc-500 capitalize">{key}</dt>
                    <dd className="whitespace-pre-wrap break-words">
                      {/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? <a href={`mailto:${value}`} className="underline">{value}</a>
                        : /^\+?[\d\s()-]{7,}$/.test(value) ? <a href={`tel:${value.replace(/[^\d+]/g, "")}`} className="underline">{value}</a>
                          : value}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className="flex gap-2">
                <button type="button" disabled={busy === item.id} onClick={() => void toggleRead(item)} className={small}>{item.readAt ? "Mark unread" : "Mark read"}</button>
                {canEdit && <button type="button" disabled={busy === item.id} onClick={() => void remove(item)} className={small}>Delete</button>}
              </div>
            </li>
          ))}
        </ul>
        {inbox?.nextBefore && <button type="button" onClick={() => void more()} className={small}>Show older</button>}
      </section>
    </div>
  );
}
