"use client";

import { useEffect, useState, type FormEvent } from "react";
import { getSeoSettings, listSiteLanguages, translateSite, type Job, type SiteLanguage } from "@/lib/api";
import { savedAiChoice } from "./AiPicker";

const MAX = 6;

/**
 * One-click translations: add languages with a switcher, or translate the
 * whole site into one language. The AI does it as an edit (a new version).
 */
export function TranslatePanel({ projectId, blockedReason, onStarted, onClose }: {
  projectId: string;
  blockedReason: string | null;
  onStarted: (job: Job) => void;
  onClose: () => void;
}) {
  const [languages, setLanguages] = useState<SiteLanguage[] | null>(null);
  const [mode, setMode] = useState<"add" | "replace">("add");
  const [from, setFrom] = useState("en");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    listSiteLanguages().then((list) => active && setLanguages(list), (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the languages"));
    // The site's language, from its search engine settings (where known).
    getSeoSettings(projectId).then((seo) => active && setFrom(seo.settings.language.slice(0, 2).toLowerCase()), () => undefined);
    return () => { active = false; };
  }, [projectId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function toggle(code: string) {
    setPicked((current) => {
      if (mode === "replace") return current[0] === code ? [] : [code];
      if (current.includes(code)) return current.filter((c) => c !== code);
      return current.length >= MAX ? current : [...current, code];
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onStarted(await translateSite(projectId, { mode, languages: picked, from }, savedAiChoice()));
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start the translation");
    } finally {
      setBusy(false);
    }
  }

  const name = (code: string) => languages?.find((l) => l.code === code)?.name ?? code;

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="translate-title"
        onClick={(event) => event.stopPropagation()}
        className="my-12 w-full max-w-2xl rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <form onSubmit={submit} className="space-y-4">
          <div className="flex items-center gap-3">
            <h2 id="translate-title" className="text-lg font-semibold">Languages</h2>
            <button type="button" onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
          </div>
          <p className="text-zinc-600 dark:text-zinc-400">Reach more customers: the AI translates all the text on your site, like a native speaker would. Names, addresses and prices stay as they are.</p>

          <fieldset className="grid gap-2 sm:grid-cols-2">
            <legend className="sr-only">What to do</legend>
            {([
              ["add", "Add languages", "Visitors pick their language with a switcher. Your current language stays."],
              ["replace", "Translate the whole site", "All the text changes to one other language."],
            ] as const).map(([value, title, text]) => (
              <label key={value} className={`cursor-pointer rounded-lg border p-3 ${mode === value ? "border-zinc-900 dark:border-zinc-200" : "border-zinc-200 dark:border-zinc-800"}`}>
                <input type="radio" name="mode" value={value} checked={mode === value} onChange={() => { setMode(value); setPicked((p) => (value === "replace" ? p.slice(0, 1) : p)); }} className="sr-only" />
                <span className="block font-medium">{title}</span>
                <span className="block text-xs text-zinc-500">{text}</span>
              </label>
            ))}
          </fieldset>

          <label className="block text-xs font-medium">
            The site is now in
            <select value={from} onChange={(e) => { setFrom(e.target.value); setPicked((p) => p.filter((c) => c !== e.target.value)); }} className="mt-1 block rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm font-normal dark:border-zinc-700 dark:bg-zinc-900">
              {(languages ?? [{ code: from, name: from, native: from, rtl: false }]).map((l) => <option key={l.code} value={l.code}>{l.name}</option>)}
            </select>
          </label>

          <fieldset>
            <legend className="text-xs font-medium">{mode === "add" ? `Add (up to ${MAX})` : "Translate into"}</legend>
            {!languages && !error && <p className="mt-1 text-zinc-500">Loading…</p>}
            <div className="mt-1 flex flex-wrap gap-1.5">
              {languages?.filter((l) => l.code !== from).map((l) => {
                const on = picked.includes(l.code);
                return (
                  <button
                    key={l.code}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(l.code)}
                    disabled={!on && mode === "add" && picked.length >= MAX}
                    title={l.name}
                    className={`rounded-full border px-3 py-1 text-xs disabled:opacity-40 ${on ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900" : "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"}`}
                  >
                    <span dir={l.rtl ? "rtl" : undefined}>{l.native}</span>{l.native !== l.name && <span className="ml-1 opacity-60">{l.name}</span>}
                  </button>
                );
              })}
            </div>
          </fieldset>

          {picked.some((c) => languages?.find((l) => l.code === c)?.rtl) && (
            <p className="text-xs text-zinc-500">{picked.filter((c) => languages?.find((l) => l.code === c)?.rtl).map(name).join(" and ")} {picked.filter((c) => languages?.find((l) => l.code === c)?.rtl).length > 1 ? "are" : "is"} written right to left: the layout mirrors for {picked.filter((c) => languages?.find((l) => l.code === c)?.rtl).length > 1 ? "them" : "it"}.</p>
          )}
          {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={busy || blockedReason !== null || picked.length === 0} className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
              {busy ? "Starting…" : picked.length === 0 ? "Pick a language" : mode === "add" ? `Add ${picked.map(name).join(", ")}` : `Translate into ${name(picked[0])}`}
            </button>
            <span className="text-xs text-zinc-500">{blockedReason ?? "Saved as a new version, so you can always go back."}</span>
          </div>
        </form>
      </section>
    </div>
  );
}
