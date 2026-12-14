"use client";

import { useEffect, useState, type FormEvent } from "react";
import { addBlock, listBlocks, type Block, type Job } from "@/lib/api";
import { savedAiChoice } from "./AiPicker";

const input = "mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900";

const ICON: Record<string, string> = { contact: "✉️", booking: "📅", menu: "📋", whatsapp: "💬", map: "📍", reviews: "⭐", newsletter: "📰" };

/**
 * "Add a section": ready-made blocks for small businesses. Picking one asks
 * for its few details, then the AI adds it to the site.
 */
export function BlocksPanel({ projectId, blockedReason, onStarted, onClose }: {
  projectId: string;
  /** Why the AI can't take a request right now, if so. */
  blockedReason: string | null;
  onStarted: (job: Job) => void;
  onClose: () => void;
}) {
  const [blocks, setBlocks] = useState<Block[] | null>(null);
  const [picked, setPicked] = useState<Block | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listBlocks().then((list) => active && setBlocks(list), (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the blocks"));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      onStarted(await addBlock(projectId, picked.id, values, savedAiChoice()));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't add it");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="blocks-title"
        onClick={(event) => event.stopPropagation()}
        className="mt-12 w-full max-w-2xl space-y-4 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex items-center gap-3">
          {picked && <button type="button" onClick={() => { setPicked(null); setError(null); }} className="rounded-md px-2 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label="Back to all sections">←</button>}
          <h2 id="blocks-title" className="text-lg font-semibold">{picked ? picked.name : "Add a section"}</h2>
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {!picked && (
          <>
            <p className="text-zinc-600 dark:text-zinc-400">Ready-made parts for a business site. Pick one and the AI adds it in your site&apos;s style. Forms really work: messages arrive in your Inbox.</p>
            {blocks === null && !error && <p className="text-zinc-500">Loading…</p>}
            <ul className="grid gap-2 sm:grid-cols-2">
              {blocks?.map((block) => (
                <li key={block.id}>
                  <button
                    type="button"
                    onClick={() => { setPicked(block); setValues({}); setError(null); }}
                    className="flex h-full w-full gap-3 rounded-lg border border-zinc-200 p-3 text-left hover:border-zinc-400 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:border-zinc-600 dark:hover:bg-zinc-900"
                  >
                    <span aria-hidden className="text-xl">{ICON[block.id] ?? "➕"}</span>
                    <span>
                      <span className="block font-medium">{block.name}</span>
                      <span className="block text-xs text-zinc-500">{block.description}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {picked && (
          <form onSubmit={submit} className="space-y-3">
            <p className="text-zinc-600 dark:text-zinc-400">{picked.description}</p>
            {picked.fields.map((field) => (
              <label key={field.id} className="block text-xs font-medium">
                {field.label}
                {field.multiline ? (
                  <textarea rows={5} value={values[field.id] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [field.id]: e.target.value }))} placeholder={field.placeholder} required={field.required} className={`${input} font-normal`} />
                ) : (
                  <input value={values[field.id] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [field.id]: e.target.value }))} placeholder={field.placeholder} required={field.required} className={`${input} font-normal`} />
                )}
              </label>
            ))}
            {picked.sendsToInbox && <p className="text-xs text-zinc-500">Messages from this form arrive in your project&apos;s Inbox. They work in the preview too, so you can try it.</p>}
            {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
            <div className="flex items-center gap-3">
              <button type="submit" disabled={busy || blockedReason !== null} className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
                {busy ? "Starting…" : "Add to my site"}
              </button>
              {blockedReason && <span className="text-xs text-zinc-500">{blockedReason}</span>}
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
