"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  getSeoSettings,
  getVersionAudit,
  saveSeoSettings,
  type AuditCategory,
  type SeoSettings,
  type SeoSettingsResponse,
  type VersionAudit,
} from "@/lib/api";

const CATEGORIES: { id: AuditCategory; label: string }[] = [
  { id: "seo", label: "SEO" },
  { id: "accessibility", label: "Accessibility" },
  { id: "performance", label: "Performance" },
];

const scoreColour = (score: number) =>
  score >= 90 ? "text-emerald-700 border-emerald-300 dark:text-emerald-400 dark:border-emerald-800"
    : score >= 50 ? "text-amber-700 border-amber-300 dark:text-amber-400 dark:border-amber-800"
      : "text-red-700 border-red-300 dark:text-red-400 dark:border-red-800";

const input = "w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900";

type Props = {
  projectId: string;
  versionId: string;
  canEdit: boolean;
  /** Why the AI can't be asked right now (running job, unsaved edits), if so. */
  fixBlockedReason: string | null;
  onFixWithAi: (prompt: string) => Promise<boolean>;
  onClose: () => void;
};

/**
 * "SEO & speed": the version's score with plain-language fixes, and the
 * project's SEO settings (title, description, address…) used in exports.
 */
export function SeoPanel({ projectId, versionId, canEdit, fixBlockedReason, onFixWithAi, onClose }: Props) {
  const [tab, setTab] = useState<"score" | "settings">("score");
  // The score for `key` (version + settings revision); stale while they differ.
  const [scored, setScored] = useState<{ key: string; audit?: VersionAudit; error?: string } | null>(null);
  const [revision, setRevision] = useState(0);
  const [seo, setSeo] = useState<SeoSettingsResponse | null>(null);
  const [form, setForm] = useState<SeoSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [fixing, setFixing] = useState(false);

  // Settings first: the score depends on them.
  useEffect(() => {
    let active = true;
    getSeoSettings(projectId)
      .then((data) => {
        if (!active) return;
        setSeo(data);
        setForm(data.settings);
      })
      .catch((err) => active && setMessage({ kind: "error", text: err instanceof Error ? err.message : "Could not load the settings" }));
    return () => { active = false; };
  }, [projectId]);

  // Re-scored after the settings load or are saved.
  const scoreKey = `${versionId}:${revision}`;
  useEffect(() => {
    if (!seo) return;
    let active = true;
    getVersionAudit(projectId, versionId)
      .then((audit) => active && setScored({ key: scoreKey, audit }))
      .catch((err) => active && setScored({ key: scoreKey, error: err instanceof Error ? err.message : "Could not check this version" }));
    return () => { active = false; };
  }, [projectId, versionId, seo, scoreKey]);
  const current = scored?.key === scoreKey ? scored : null;
  const audit = current?.audit ?? null;
  const auditError = current?.error ?? null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    setMessage(null);
    try {
      const settings: Partial<SeoSettings> = { ...form };
      delete settings.source;
      const saved = await saveSeoSettings(projectId, settings as Omit<SeoSettings, "source">);
      setSeo(saved);
      setRevision((r) => r + 1);
      setForm(saved.settings);
      setMessage({ kind: "ok", text: "Saved. Your next download uses these settings." });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Could not save" });
    } finally {
      setSaving(false);
    }
  }

  async function fix() {
    if (!audit?.fixPrompt) return;
    setFixing(true);
    if (await onFixWithAi(audit.fixPrompt)) onClose();
    setFixing(false);
  }

  const set = (field: keyof SeoSettings) => (event: { target: { value: string } }) =>
    setForm((f) => (f ? { ...f, [field]: event.target.value } : f));
  const failed = audit?.checks.filter((check) => !check.passed) ?? [];
  const showContact = form?.businessType === "local_business" || form?.businessType === "organization";

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="seo-panel-title"
        onClick={(event) => event.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col bg-white shadow-xl dark:bg-zinc-950"
      >
        <header className="flex items-center gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <h2 id="seo-panel-title" className="font-semibold">SEO &amp; speed</h2>
          <div role="tablist" className="ml-2 flex gap-1 text-sm">
            {(["score", "settings"] as const).map((id) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`rounded-md px-2.5 py-1 ${tab === id ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}
              >
                {id === "score" ? "Score" : "Search & sharing"}
              </button>
            ))}
          </div>
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto p-4 text-sm">
          {tab === "score" && (
            <div className="space-y-4">
              {auditError && <p role="alert" className="text-red-700 dark:text-red-400">{auditError}</p>}
              {!audit && !auditError && <p className="text-zinc-500">Checking the page… this takes a few seconds.</p>}
              {audit && (
                <>
                  <ul className="grid grid-cols-3 gap-2">
                    {CATEGORIES.map(({ id, label }) => (
                      <li key={id} className={`rounded-lg border p-3 text-center ${scoreColour(audit.scores[id])}`}>
                        <span className="block text-2xl font-semibold">{audit.scores[id]}</span>
                        <span className="text-xs">{label}</span>
                      </li>
                    ))}
                  </ul>

                  {failed.length === 0 ? (
                    <p className="text-emerald-700 dark:text-emerald-400">Everything we check passes for v{audit.versionNumber}. Nice.</p>
                  ) : (
                    <>
                      <h3 className="font-medium">{failed.length} thing{failed.length === 1 ? "" : "s"} to improve in v{audit.versionNumber}</h3>
                      <ul className="space-y-2">
                        {failed.map((check) => (
                          <li key={`${check.category}-${check.id}`} className="rounded-md border border-zinc-200 p-2.5 dark:border-zinc-800">
                            <p className="mb-1 text-xs uppercase tracking-wide text-zinc-500">
                              {CATEGORIES.find((c) => c.id === check.category)?.label} · {check.fix === "settings" ? "fix in Search & sharing" : "fixable by the AI"}
                            </p>
                            <p className="whitespace-pre-line break-words">{check.message}</p>
                            {check.fix === "settings" && canEdit && (
                              <button onClick={() => setTab("settings")} className="mt-1 text-xs underline">Open the settings</button>
                            )}
                          </li>
                        ))}
                      </ul>
                      {audit.fixPrompt && canEdit && (
                        <div className="space-y-1">
                          <button
                            onClick={() => void fix()}
                            disabled={fixing || Boolean(fixBlockedReason)}
                            className="w-full rounded-md bg-zinc-900 px-3 py-2 font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
                          >
                            {fixing ? "Starting…" : "Fix with AI"}
                          </button>
                          <p className="text-xs text-zinc-500">
                            {fixBlockedReason ?? "Asks the AI to fix the code problems above without changing the design. It makes a new version you can undo."}
                          </p>
                        </div>
                      )}
                    </>
                  )}
                  <p className="text-xs text-zinc-500">Checked {new Date(audit.checkedAt).toLocaleString()}.</p>
                </>
              )}
            </div>
          )}

          {tab === "settings" && (
            !form || !seo ? (
              message?.kind === "error" ? <p role="alert" className="text-red-700 dark:text-red-400">{message.text}</p> : <p className="text-zinc-500">Loading…</p>
            ) : (
              <form onSubmit={(e) => void save(e)} className="space-y-3">
                <p className="text-zinc-600 dark:text-zinc-400">
                  How your site shows up in Google and when someone shares the link.
                  {form.source === "ai" && " The AI filled these in from your design; check and adjust them."}
                </p>
                <fieldset disabled={!canEdit || saving} className="space-y-3">
                  <Field id="seo-siteName" label="Site or business name">
                    <input id="seo-siteName" required maxLength={80} value={form.siteName} onChange={set("siteName")} className={input} />
                  </Field>
                  <Field id="seo-title" label="Page title" hint={`${form.title.length}/60 · shown as the blue link in search results`}>
                    <input id="seo-title" required maxLength={70} value={form.title} onChange={set("title")} className={input} />
                  </Field>
                  <Field id="seo-description" label="Description" hint={`${form.description.length}/160 · the text under the title in search results`}>
                    <textarea id="seo-description" rows={3} maxLength={200} value={form.description} onChange={set("description")} className={input} />
                  </Field>
                  <Field id="seo-url" label="Website address" hint="Where the site will live, e.g. https://www.yourbakery.com. Needed for the sitemap.">
                    <input id="seo-url" type="url" placeholder="https://" value={form.url} onChange={set("url")} className={input} />
                  </Field>
                  <Field id="seo-type" label="What kind of site is it?">
                    <select id="seo-type" value={form.businessType} onChange={set("businessType")} className={input}>
                      {seo.businessTypes.map((type) => <option key={type.id} value={type.id}>{type.label}</option>)}
                    </select>
                  </Field>
                  {showContact && (
                    <div className="grid grid-cols-2 gap-3">
                      <Field id="seo-phone" label="Phone">
                        <input id="seo-phone" type="tel" maxLength={40} value={form.phone} onChange={set("phone")} className={input} />
                      </Field>
                      <Field id="seo-address" label="Address">
                        <input id="seo-address" maxLength={200} value={form.address} onChange={set("address")} className={input} />
                      </Field>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-3">
                    <Field id="seo-language" label="Language code" hint="e.g. en, de, pt-BR">
                      <input id="seo-language" required maxLength={12} value={form.language} onChange={set("language")} className={input} />
                    </Field>
                    <Field id="seo-color" label="Brand colour">
                      <input id="seo-color" type="color" value={form.themeColor} onChange={set("themeColor")} className="h-9 w-full rounded-md border border-zinc-300 dark:border-zinc-700" />
                    </Field>
                  </div>
                  <Field id="seo-image" label="Social image (optional)" hint="An https link to a 1200×630 image. Leave empty and we make one from your page.">
                    <input id="seo-image" type="url" placeholder="https://" value={form.socialImageUrl} onChange={set("socialImageUrl")} className={input} />
                  </Field>
                </fieldset>
                {message && (
                  <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "text-red-700 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}>
                    {message.text}
                  </p>
                )}
                {canEdit ? (
                  <button type="submit" disabled={saving} className="rounded-md bg-zinc-900 px-4 py-2 font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
                    {saving ? "Saving…" : "Save"}
                  </button>
                ) : (
                  <p className="text-zinc-500">You have view-only access to this project.</p>
                )}
              </form>
            )
          )}
        </div>
      </section>
    </div>
  );
}

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block font-medium">{label}</label>
      {children}
      {hint && <p className="text-xs text-zinc-500">{hint}</p>}
    </div>
  );
}
