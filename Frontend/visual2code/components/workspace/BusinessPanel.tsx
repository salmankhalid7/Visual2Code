"use client";

import { useEffect, useState, type FormEvent } from "react";
import { getBusinessOptions, startFromBusiness, type BusinessDetails, type BusinessOptions, type Job } from "@/lib/api";
import { savedAiChoice } from "./AiPicker";

const input = "mt-1 w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm font-normal dark:border-zinc-700 dark:bg-zinc-900";

/**
 * "Start from your business": no screenshot needed. A few questions about the
 * business, then the AI plans, writes and designs the whole site.
 */
export function BusinessPanel({ projectId, projectName, blockedReason, onStarted, onClose }: {
  projectId: string;
  projectName: string;
  blockedReason: string | null;
  onStarted: (job: Job) => void;
  onClose: () => void;
}) {
  const [options, setOptions] = useState<BusinessOptions | null>(null);
  const [details, setDetails] = useState<BusinessDetails>({ name: projectName === "Untitled project" ? "" : projectName, kind: "", style: "modern" });
  const [pages, setPages] = useState<string[]>([]);
  const [newPage, setNewPage] = useState("");
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getBusinessOptions().then((o) => active && setOptions(o), (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the options"));
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const set = (key: keyof BusinessDetails) => (event: { target: { value: string } }) => setDetails((d) => ({ ...d, [key]: event.target.value }));

  function pickKind(id: string) {
    setDetails((d) => ({ ...d, kind: id }));
    setPages(options?.kinds.find((k) => k.id === id)?.pages ?? ["Home", "About", "Contact"]);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onStarted(await startFromBusiness(projectId, { ...details, kind: details.kind || "other", pages }, savedAiChoice()));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="business-title"
        onClick={(event) => event.stopPropagation()}
        className="my-12 w-full max-w-2xl rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <form onSubmit={submit} className="space-y-4">
          <div className="flex items-center gap-3">
            <h2 id="business-title" className="text-lg font-semibold">Start from your business</h2>
            <button type="button" onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
          </div>
          <p className="text-zinc-600 dark:text-zinc-400">No design needed. Tell us about your business and the AI plans the pages, writes the text and designs the whole site. You can change anything afterwards.</p>

          <label className="block text-xs font-medium">
            Business name
            <input value={details.name} onChange={set("name")} required maxLength={80} placeholder="Bloom Bakery" className={input} autoFocus />
          </label>

          <fieldset>
            <legend className="text-xs font-medium">What kind of business?</legend>
            {!options && !error && <p className="mt-1 text-zinc-500">Loading…</p>}
            <div className="mt-1 flex flex-wrap gap-1.5">
              {options?.kinds.map((kind) => (
                <button
                  key={kind.id}
                  type="button"
                  aria-pressed={details.kind === kind.id}
                  onClick={() => pickKind(kind.id)}
                  className={`rounded-full border px-3 py-1 text-xs ${details.kind === kind.id ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900" : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"}`}
                >
                  {kind.label}
                </button>
              ))}
            </div>
          </fieldset>

          <label className="block text-xs font-medium">
            Tell us about it <span className="font-normal text-zinc-500">(what you offer, what makes you special, who your customers are)</span>
            <textarea value={details.about ?? ""} onChange={set("about")} rows={3} maxLength={1500} placeholder="Family bakery since 1999. Sourdough, cakes for birthdays and weddings, fresh coffee. Known for our cinnamon rolls." className={input} />
          </label>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-medium">
              City or area
              <input value={details.location ?? ""} onChange={set("location")} maxLength={120} placeholder="Lahore" className={input} />
            </label>
            <label className="block text-xs font-medium">
              Style
              <select value={details.style} onChange={set("style")} className={input}>
                {options?.styles.map((s) => <option key={s.id} value={s.id} title={s.description}>{s.label}</option>)}
              </select>
            </label>
          </div>

          {pages.length > 0 && (
            <fieldset>
              <legend className="text-xs font-medium">Pages</legend>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {pages.map((page) => (
                  <span key={page} className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2.5 py-1 text-xs dark:bg-zinc-800">
                    {page}
                    {page !== "Home" && <button type="button" aria-label={`Remove ${page}`} onClick={() => setPages((p) => p.filter((x) => x !== page))} className="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">×</button>}
                  </span>
                ))}
                {pages.length < 8 && (
                  <input
                    value={newPage}
                    onChange={(e) => setNewPage(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return;
                      e.preventDefault();
                      const page = newPage.trim().slice(0, 30);
                      if (page && !pages.includes(page)) setPages((p) => [...p, page]);
                      setNewPage("");
                    }}
                    placeholder="+ Add a page"
                    aria-label="Add a page (press Enter)"
                    className="w-28 rounded-full border border-dashed border-zinc-300 bg-transparent px-2.5 py-1 text-xs dark:border-zinc-700"
                  />
                )}
              </div>
            </fieldset>
          )}

          <button type="button" onClick={() => setMore((m) => !m)} aria-expanded={more} className="text-xs underline">
            {more ? "Fewer details" : "Add contact details, hours, colours… (optional)"}
          </button>
          {more && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium sm:col-span-2">Address <span className="font-normal text-zinc-500">(shown with a map)</span>
                <input value={details.address ?? ""} onChange={set("address")} maxLength={200} placeholder="12 Mall Road, Lahore" className={input} />
              </label>
              <label className="block text-xs font-medium">Phone
                <input value={details.phone ?? ""} onChange={set("phone")} maxLength={40} className={input} />
              </label>
              <label className="block text-xs font-medium">WhatsApp <span className="font-normal text-zinc-500">(with country code)</span>
                <input value={details.whatsapp ?? ""} onChange={set("whatsapp")} maxLength={25} placeholder="+92 300 1234567" className={input} />
              </label>
              <label className="block text-xs font-medium">Email
                <input type="email" value={details.email ?? ""} onChange={set("email")} maxLength={120} className={input} />
              </label>
              <label className="block text-xs font-medium">Opening hours
                <input value={details.hours ?? ""} onChange={set("hours")} maxLength={200} placeholder="Mon–Sat 8am–8pm" className={input} />
              </label>
              <label className="block text-xs font-medium">Colours
                <input value={details.colors ?? ""} onChange={set("colors")} maxLength={120} placeholder="warm cream and dark brown" className={input} />
              </label>
              <label className="block text-xs font-medium">Language of the site
                <input value={details.language ?? ""} onChange={set("language")} maxLength={40} placeholder="English" className={input} />
              </label>
            </div>
          )}

          {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
          <div className="flex items-center gap-3">
            <button type="submit" disabled={busy || blockedReason !== null || !details.name.trim()} className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
              {busy ? "Starting…" : "Build my site"}
            </button>
            <span className="text-xs text-zinc-500">{blockedReason ?? "Your contact form will really work: messages go to your Inbox."}</span>
          </div>
        </form>
      </section>
    </div>
  );
}
