"use client";

import { useAuth } from "@clerk/nextjs";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  addSkill,
  ApiError,
  applySkillPack,
  downloadSkill,
  exportSkills,
  getTaste,
  learnTaste,
  saveTaste,
  packState,
  type LearnedTaste,
  type TasteStatus,
  type SkillPack,
  editSkill,
  getSkill,
  improveSkill,
  skillFromWebsite,
  getSkills,
  previewSkill,
  removeSkill,
  searchSkills,
  setSkillEnabled,
  type CatalogSkill,
  type Skill,
  type SkillChoice,
  type SkillLibrary,
  type SkillPreview,
  type SkillSearch,
  type SkillWarning,
  type ImprovedSkill,
  type WebsiteSkill,
} from "@/lib/api";
import { AppHeader } from "./AppHeader";
import { savedAiChoice } from "./workspace/AiPicker";

type Tab = "mine" | "recommended" | "search" | "website" | "link";
const TABS: { id: Tab; label: string }[] = [
  { id: "mine", label: "My skills" },
  { id: "recommended", label: "Recommended" },
  { id: "search", label: "Search" },
  { id: "website", label: "From a website" },
  { id: "link", label: "Add from link" },
];

const SOURCE_LABEL: Record<Skill["source"], string> = { recommended: "Recommended", url: "From a link", pasted: "Pasted", edited: "Edited", website: "From a website", taste: "Learned from your edits" };
const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);
const without = <T,>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
// Warnings worth a second look before the AI follows the skill.
const SERIOUS = new Set(["override", "tracking", "data", "external-scripts", "hidden"]);
const kChars = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k characters` : `${n} characters`);

const button = "rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50";
const primary = `${button} bg-zinc-900 text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300`;
const secondary = `${button} border border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800`;
const card = "rounded-lg border border-zinc-200 p-4 dark:border-zinc-800";
const input = "w-full rounded-md border border-zinc-300 bg-transparent px-3 py-2 text-sm outline-none focus:border-zinc-500 dark:border-zinc-700";

/** The workspace's skills: what the AI follows on every build. */
export function SkillsPage() {
  const { isLoaded, userId, orgId } = useAuth();
  if (!isLoaded) return null;
  return (
    <div className="flex flex-1 flex-col">
      <AppHeader />
      <Skills key={`${userId}:${orgId ?? "personal"}`} />
    </div>
  );
}

function Skills() {
  const [library, setLibrary] = useState<SkillLibrary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("mine");
  // Messages show at the top: bring them into view (the user may be far down the page).
  const messageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error || notice) messageRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [error, notice]);

  useEffect(() => {
    let active = true;
    getSkills()
      .then((data) => {
        if (!active) return;
        setLibrary(data);
        if (data.skills.length === 0) setTab("recommended");
      })
      .catch((err) => active && setError(errorText(err, "Could not load skills")));
    return () => { active = false; };
  }, []);

  if (error && !library) return <p role="alert" className="mx-auto mt-24 max-w-md px-4 text-sm text-red-700 dark:text-red-400">{error}</p>;
  if (!library) return <p className="mx-auto mt-24 max-w-md px-4 text-sm text-zinc-500">Loading…</p>;

  const enabledCount = library.skills.filter((s) => s.enabled).length;
  const added = (skill: Skill) => {
    setLibrary((lib) => lib && { ...lib, skills: [...lib.skills, skill] });
    setNotice(`Added "${skill.title}"${skill.enabled
      ? " and switched it on."
      : enabledCount >= library.limits.enabled
        ? `. It's off because ${library.limits.enabled} skills are already on: switch one off in My skills to use it.`
        : ". It's off for now: read its warnings in My skills, then switch it on if you're happy with it."}`);
    setError(null);
  };
  const switchTab = (next: Tab) => {
    setTab(next);
    setError(null);
    setNotice(null);
  };
  const onError = (err: unknown, fallback: string) => {
    setError(errorText(err, fallback));
    setNotice(null);
  };

  return (
    <main className="mx-auto w-full max-w-5xl space-y-6 px-4 py-10">
      <div>
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Skills</h1>
          <Link href="/" className="text-sm text-zinc-500 underline hover:text-zinc-900 dark:hover:text-zinc-100">Back to projects</Link>
        </div>
        <p className="mt-1 max-w-3xl text-sm text-zinc-600 dark:text-zinc-400">
          Skills teach the AI how you like sites built: a design style, writing rules, accessibility and more. Skills that are on are used
          in every project in this workspace, with any AI; a project can switch any of them on or off for itself (Skills, in
          the project). Up to {library.limits.enabled} can be on at once ({enabledCount} on now).
        </p>
        {!library.canManage && (
          <p className="mt-2 text-sm text-amber-700 dark:text-amber-400">Only team admins can change this team&apos;s skills. You can see what&apos;s on.</p>
        )}
      </div>

      <nav className="-mx-4 flex gap-1 overflow-x-auto overflow-y-hidden border-b border-zinc-200 px-4 sm:mx-0 sm:px-0 dark:border-zinc-800" role="tablist" aria-label="Skills">
        {TABS.filter((t) => library.canManage || t.id === "mine" || t.id === "recommended").map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => switchTab(t.id)}
            className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${tab === t.id ? "border-zinc-900 dark:border-zinc-100" : "border-transparent text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"}`}
          >
            {t.label}
            {t.id === "mine" && library.skills.length > 0 && <span className="ml-1.5 rounded-full bg-zinc-100 px-1.5 text-xs dark:bg-zinc-800">{library.skills.length}</span>}
          </button>
        ))}
      </nav>

      <div ref={messageRef} className="scroll-mt-4 space-y-2 empty:hidden">
        {notice && (
          <p role="status" className="flex items-start gap-2 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
            <span className="flex-1">{notice}</span>
            <button onClick={() => setNotice(null)} aria-label="Dismiss" className="leading-none opacity-70 hover:opacity-100">×</button>
          </p>
        )}
        {error && (
          <p role="alert" className="flex items-start gap-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
            <span className="flex-1">{error}</span>
            <button onClick={() => setError(null)} aria-label="Dismiss" className="leading-none opacity-70 hover:opacity-100">×</button>
          </p>
        )}
      </div>

      {tab === "mine" && library.canManage && (
        <TasteCard
          onSaved={(skill) => {
            setLibrary((lib) => lib && {
              ...lib,
              skills: lib.skills.some((s) => s.id === skill.id) ? lib.skills.map((s) => (s.id === skill.id ? skill : s)) : [...lib.skills, skill],
            });
            setError(null);
            setNotice(`Saved "${skill.title}"${skill.enabled ? ". Your next sites and changes start the way you like them." : `. It's off because ${library.limits.enabled} skills are on: switch one off to use it.`}`);
          }}
          onError={onError}
        />
      )}
      {tab === "mine" && (
        <MySkills
          library={library}
          onChange={(skill) => setLibrary((lib) => lib && { ...lib, skills: lib.skills.map((s) => (s.id === skill.id ? skill : s)) })}
          onRemove={(id) => setLibrary((lib) => lib && { ...lib, skills: lib.skills.filter((s) => s.id !== id) })}
          onError={onError}
          onNotice={(text) => { setNotice(text); setError(null); }}
          onBrowse={() => switchTab("recommended")}
        />
      )}
      {tab === "recommended" && (
        <>
          <Packs
            library={library}
            onUsed={(next, pack) => {
              setLibrary(next);
              setError(null);
              setNotice(`${pack.emoji} ${pack.title} pack is on: ${pack.skills.map((s) => s.title).join(", ")}. Every project in this workspace uses it now; a project can switch skills off for itself.`);
            }}
            onError={onError}
          />
          <Recommended library={library} entries={library.catalog} onAdded={added} onError={onError} />
        </>
      )}
      {tab === "search" && <Search library={library} onAdded={added} onError={onError} />}
      {tab === "website" && <FromWebsite canManage={library.canManage} onAdded={added} onError={onError} />}
      {tab === "link" && <FromLink onAdded={added} onError={onError} />}
    </main>
  );
}

function Warnings({ warnings }: { warnings: SkillWarning[] }) {
  if (!warnings.length) return null;
  return (
    <ul className="mt-2 space-y-1">
      {warnings.map((w) => (
        <li key={w.id} className="flex gap-1.5 text-xs text-amber-800 dark:text-amber-300">
          <span aria-hidden>⚠</span>
          <span>{w.text}</span>
        </li>
      ))}
    </ul>
  );
}

function Toggle({ on, disabled, label, onChange }: { on: boolean; disabled?: boolean; label: string; onChange: (on: boolean) => void }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${on ? "bg-emerald-600" : "bg-zinc-300 dark:bg-zinc-700"}`}
    >
      <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-5" : "translate-x-0.5"}`} />
    </button>
  );
}

function Instructions({ text }: { text: string }) {
  return (
    <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-zinc-50 p-3 text-xs leading-relaxed text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">{text}</pre>
  );
}

function MySkills({ library, onChange, onRemove, onError, onNotice, onBrowse }: {
  library: SkillLibrary;
  onChange: (skill: Skill) => void;
  onRemove: (id: string) => void;
  onError: (err: unknown, fallback: string) => void;
  onNotice: (text: string) => void;
  onBrowse: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);

  async function download(id: string | "all") {
    setDownloading(id);
    try {
      if (id === "all") await exportSkills();
      else await downloadSkill(id);
      onNotice(id === "all"
        ? "Downloaded your skills as a zip: one folder per skill, each with a SKILL.md, plus a README on using them in Claude, Cursor and other tools."
        : "Downloaded the SKILL.md. It works in Claude, Cursor and other tools that read skills.");
    } catch (err) {
      onError(err, "Could not download");
    } finally {
      setDownloading(null);
    }
  }
  const [open, setOpen] = useState<Record<string, string | null>>({});
  const [editing, setEditing] = useState<string | null>(null);

  if (library.skills.length === 0) {
    return (
      <div className={`${card} text-center`}>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">No skills yet.</p>
        {library.canManage && <button onClick={onBrowse} className={`${primary} mt-3`}>Browse recommended skills</button>}
      </div>
    );
  }

  const enabledCount = library.skills.filter((s) => s.enabled).length;
  const full = enabledCount >= library.limits.enabled;

  async function toggle(skill: Skill, enabled: boolean) {
    const serious = skill.warnings.filter((w) => SERIOUS.has(w.id));
    if (enabled && serious.length && !window.confirm(`Switch on "${skill.title}"? We found:\n\n${serious.map((w) => `• ${w.text}`).join("\n")}\n\nThe AI ignores requests like these, but read the skill first if you're not sure.`)) return;
    setBusy(skill.id);
    try {
      onChange(await setSkillEnabled(skill.id, enabled));
    } catch (err) {
      onError(err, "Could not change the skill");
    } finally {
      setBusy(null);
    }
  }
  async function remove(skill: Skill) {
    if (!window.confirm(`Remove "${skill.title}" from this workspace?`)) return;
    setBusy(skill.id);
    try {
      await removeSkill(skill.id);
      onRemove(skill.id);
    } catch (err) {
      onError(err, "Could not remove the skill");
    } finally {
      setBusy(null);
    }
  }
  async function read(skill: Skill) {
    if (skill.id in open) {
      setOpen((o) => without(o, skill.id));
      return;
    }
    setOpen((o) => ({ ...o, [skill.id]: null }));
    try {
      const full = await getSkill(skill.id);
      setOpen((o) => ({ ...o, [skill.id]: full.instructions ?? "" }));
    } catch (err) {
      setOpen((o) => without(o, skill.id));
      onError(err, "Could not open the skill");
    }
  }

  return (
    <>
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <p className="flex-1 text-sm text-zinc-500">
        {full && library.canManage && library.skills.some((s) => !s.enabled)
          ? `${library.limits.enabled} skills are on, the most at once. Switch one off to switch on another.`
          : "Your skills are yours: download them as SKILL.md files for Claude, Cursor and other tools."}
      </p>
      <button onClick={() => download("all")} disabled={downloading !== null} className={secondary}>
        {downloading === "all" ? "Preparing…" : "Download all (.zip)"}
      </button>
    </div>
    <ul className="space-y-3">
      {library.skills.map((skill) => (
        <li key={skill.id} className={card}>
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-medium">{skill.title}</h2>
                <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">{SOURCE_LABEL[skill.source]}</span>
                <span className="text-xs text-zinc-500">{kChars(skill.size)}</span>
              </div>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{skill.description}</p>
              {skill.sourceUrl && (
                <a href={skill.sourceUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block break-all text-xs text-zinc-500 underline">{skill.sourceUrl}</a>
              )}
              <Warnings warnings={skill.warnings} />
              {editing !== skill.id && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <button onClick={() => read(skill)} aria-expanded={skill.id in open} className={secondary}>{skill.id in open ? "Hide" : "Read it"}</button>
                  {library.canManage && (
                    <button
                      onClick={() => {
                        setEditing(skill.id);
                        setOpen((o) => without(o, skill.id));
                      }}
                      disabled={editing !== null}
                      title={editing !== null ? "Finish editing the other skill first" : undefined}
                      className={secondary}
                    >
                      Edit
                    </button>
                  )}
                  <button onClick={() => download(skill.id)} disabled={downloading !== null} className={secondary} title="Download as a SKILL.md file">
                    {downloading === skill.id ? "Preparing…" : "Download"}
                  </button>
                  {library.canManage && <button onClick={() => remove(skill)} disabled={busy === skill.id} className={secondary}>Remove</button>}
                </div>
              )}
              {editing !== skill.id && skill.id in open && (open[skill.id] == null ? <p className="mt-3 text-sm text-zinc-500">Loading…</p> : <Instructions text={open[skill.id] ?? ""} />)}
              {editing === skill.id && (
                <SkillEditor
                  skill={skill}
                  onSaved={(saved) => {
                    onChange(saved);
                    setEditing(null);
                    setOpen((o) => without(o, skill.id));
                  }}
                  onCancel={() => setEditing(null)}
                  onError={onError}
                />
              )}
            </div>
            <div className="flex flex-col items-center gap-1">
              <Toggle
                on={skill.enabled}
                disabled={!library.canManage || busy === skill.id || (!skill.enabled && full)}
                label={`${skill.title} ${skill.enabled ? "on" : "off"}`}
                onChange={(on) => toggle(skill, on)}
              />
              <span className="text-xs text-zinc-500">{skill.enabled ? "On" : "Off"}</span>
            </div>
          </div>
        </li>
      ))}
    </ul>
    </>
  );
}

function CatalogCard({ entry, isAdded, canManage, onAdd, busy }: { entry: CatalogSkill; isAdded: boolean; canManage: boolean; onAdd: () => void; busy: boolean }) {
  return (
    <li className={`${card} flex flex-col`}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="font-medium">{entry.title}</h3>
        <span className="shrink-0 rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">{entry.category}</span>
      </div>
      <p className="mt-1 flex-1 text-sm text-zinc-600 dark:text-zinc-400">{entry.tagline}</p>
      <p className="mt-2 text-xs text-zinc-500">
        By {entry.author}
        {entry.stars && <> · ★ {entry.stars}</>}
        {entry.license && <> · {entry.license}</>}
        {entry.url && <> · <a href={entry.url} target="_blank" rel="noreferrer" className="underline">GitHub</a></>}
      </p>
      {canManage && (
        <button onClick={onAdd} disabled={isAdded || busy} className={`${isAdded ? secondary : primary} mt-3 self-start`}>
          {isAdded ? "Added ✓" : busy ? "Adding…" : "Add"}
        </button>
      )}
    </li>
  );
}

function Recommended({ library, entries, onAdded, onError }: {
  library: SkillLibrary;
  entries: CatalogSkill[];
  onAdded: (skill: Skill) => void;
  onError: (err: unknown, fallback: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const addedIds = useMemo(() => new Set(library.skills.map((s) => s.catalogId).filter(Boolean)), [library.skills]);
  const groups = useMemo(() => {
    const map = new Map<string, CatalogSkill[]>();
    for (const entry of entries) map.set(entry.category, [...(map.get(entry.category) ?? []), entry]);
    return [...map.entries()];
  }, [entries]);

  async function add(entry: CatalogSkill) {
    setBusy(entry.id);
    try {
      onAdded(await addSkill({ id: entry.id }));
    } catch (err) {
      onError(err, "Could not add the skill");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      {groups.map(([category, list]) => (
        <section key={category}>
          <h2 className="mb-2 text-sm font-semibold text-zinc-500">{category}</h2>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {list.map((entry) => (
              <CatalogCard key={entry.id} entry={entry} isAdded={addedIds.has(entry.id)} canManage={library.canManage} busy={busy === entry.id} onAdd={() => add(entry)} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Ready sets of skills for a kind of site: one click adds and switches them on. */
function Packs({ library, onUsed, onError }: {
  library: SkillLibrary;
  onUsed: (library: SkillLibrary, pack: SkillPack) => void;
  onError: (err: unknown, fallback: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  if (!library.packs?.length) return null;
  const using = library.skills.map((s) => ({ catalogId: s.catalogId, on: s.enabled }));

  async function apply(pack: SkillPack) {
    setBusy(pack.id);
    try {
      onUsed(await applySkillPack(pack.id), pack);
    } catch (err) {
      onError(err, "Could not use the pack");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="packs-title" className="mb-8">
      <h2 id="packs-title" className="text-sm font-semibold text-zinc-500">Start with a pack</h2>
      <p className="mb-3 mt-0.5 text-sm text-zinc-500">The right skills for your kind of site, in one click. A site has one type, so using a pack switches off another pack&apos;s site type.</p>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {library.packs.map((pack) => {
          const state = packState(pack, using);
          return (
            <li key={pack.id} className={`${card} flex flex-col`}>
              <h3 className="font-medium"><span aria-hidden className="mr-1.5">{pack.emoji}</span>{pack.title}</h3>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{pack.tagline}</p>
              <ul className="mt-2 flex flex-wrap gap-1" aria-label="Skills in this pack">
                {pack.skills.map((skill) => {
                  const on = using.some((row) => row.catalogId === skill.id && row.on);
                  return (
                    <li key={skill.id} className={`rounded-full px-2 py-0.5 text-xs ${on ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400"}`}>
                      {on && <span aria-label="on">✓ </span>}{skill.title}
                    </li>
                  );
                })}
              </ul>
              <div className="mt-auto pt-3">
                {state.all ? (
                  <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">✓ In use</p>
                ) : library.canManage ? (
                  <button onClick={() => apply(pack)} disabled={busy !== null} className={primary}>
                    {busy === pack.id ? "Switching on…" : state.on > 0 ? `Use the whole pack (${state.on} of ${pack.skills.length} on)` : "Use this pack"}
                  </button>
                ) : (
                  <p className="text-xs text-zinc-500">A team admin can switch this on.</p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Reads a link and shows the skill (or the skills to pick from) before adding it. */
function LinkReader(props: { url: string; onAdded: (skill: Skill) => void; onError: (err: unknown, fallback: string) => void; onCancel?: () => void }) {
  const [current, setCurrent] = useState(props.url);
  return <LinkPreview key={current} {...props} url={current} onPick={setCurrent} />;
}

function LinkPreview({ url: current, onAdded, onError, onCancel, onPick }: {
  url: string;
  onAdded: (skill: Skill) => void;
  onError: (err: unknown, fallback: string) => void;
  onCancel?: () => void;
  onPick: (url: string) => void;
}) {
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [showText, setShowText] = useState(false);
  // The latest callbacks, so a parent re-render doesn't read the link again.
  const callbacks = useRef({ onError, onCancel });
  useEffect(() => {
    callbacks.current = { onError, onCancel };
  });

  useEffect(() => {
    let active = true;
    previewSkill(current)
      .then((data) => active && setPreview(data))
      .catch((err) => {
        if (!active) return;
        callbacks.current.onError(err, "Could not read that link");
        callbacks.current.onCancel?.();
      })
      .finally(() => active && setLoading(false));
    return () => { active = false; };
  }, [current]);

  async function add() {
    setAdding(true);
    try {
      onAdded(await addSkill({ url: current }));
      onCancel?.();
    } catch (err) {
      if (err instanceof ApiError && Array.isArray(err.details.choices)) {
        setPreview({ kind: "choices", repo: "", choices: err.details.choices as SkillChoice[] });
      } else onError(err, "Could not add the skill");
    } finally {
      setAdding(false);
    }
  }

  if (loading) return <p className="text-sm text-zinc-500">Reading the skill…</p>;
  if (!preview) return null;
  if (preview.kind === "choices") {
    return (
      <div className={card}>
        <p className="text-sm font-medium">{preview.repo ? `${preview.repo} has` : "This link has"} {preview.choices.length} skills. Pick one:</p>
        <ul className="mt-3 divide-y divide-zinc-200 dark:divide-zinc-800">
          {preview.choices.map((choice) => (
            <li key={choice.url} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-sm font-medium">{choice.name}</p>
                <p className="truncate text-xs text-zinc-500">{choice.path}</p>
              </div>
              <button onClick={() => onPick(choice.url)} className={secondary}>Look at it</button>
            </li>
          ))}
        </ul>
        {onCancel && <button onClick={onCancel} className={`${secondary} mt-3`}>Cancel</button>}
      </div>
    );
  }
  const { skill } = preview;
  return (
    <div className={card}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{skill.title}</h3>
        <span className="text-xs text-zinc-500">{kChars(skill.size)}</span>
      </div>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{skill.description}</p>
      <a href={skill.sourceUrl} target="_blank" rel="noreferrer" className="mt-1 inline-block break-all text-xs text-zinc-500 underline">{skill.sourceUrl}</a>
      {skill.warnings.length === 0
        ? <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400">✓ Nothing unusual found.</p>
        : <Warnings warnings={skill.warnings} />}
      <p className="mt-2 text-xs text-zinc-500">This skill isn&apos;t checked by Visual2Code. Read it before adding it.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button onClick={add} disabled={adding} className={primary}>{adding ? "Adding…" : "Add to my skills"}</button>
        <button onClick={() => setShowText((s) => !s)} className={secondary}>{showText ? "Hide" : "Read it"}</button>
        {onCancel && <button onClick={onCancel} className={secondary}>Cancel</button>}
      </div>
      {showText && <Instructions text={skill.instructions} />}
    </div>
  );
}

function Search({ library, onAdded, onError }: { library: SkillLibrary; onAdded: (skill: Skill) => void; onError: (err: unknown, fallback: string) => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SkillSearch | null>(null);
  const [searching, setSearching] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [looking, setLooking] = useState<string | null>(null);
  const addedIds = useMemo(() => new Set(library.skills.map((s) => s.catalogId).filter(Boolean)), [library.skills]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (query.trim().length < 2) return;
    setSearching(true);
    setLooking(null);
    try {
      setResults(await searchSkills(query.trim()));
    } catch (err) {
      onError(err, "Search failed");
    } finally {
      setSearching(false);
    }
  }
  async function addEntry(entry: CatalogSkill) {
    setBusy(entry.id);
    try {
      onAdded(await addSkill({ id: entry.id }));
    } catch (err) {
      onError(err, "Could not add the skill");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <form onSubmit={submit} className="flex gap-2">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search skills, e.g. landing page, animation, accessibility" className={input} aria-label="Search skills" />
        <button type="submit" disabled={searching || query.trim().length < 2} className={`${primary} shrink-0`}>{searching ? "Searching…" : "Search"}</button>
      </form>

      {results && (
        <>
          <Section title="Recommended">
            {results.recommended.length === 0 ? (
              <p className="text-sm text-zinc-500">No recommended skills match.</p>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {results.recommended.map((entry) => (
                  <CatalogCard key={entry.id} entry={entry} isAdded={addedIds.has(entry.id)} canManage={library.canManage} busy={busy === entry.id} onAdd={() => addEntry(entry)} />
                ))}
              </ul>
            )}
          </Section>
          <Section title="From GitHub" note="Public skills shared by others. They aren't checked by us, so read one before adding it.">
            {results.githubError && <p className="text-sm text-amber-700 dark:text-amber-400">{results.githubError}</p>}
            {!results.githubError && results.github.length === 0 && <p className="text-sm text-zinc-500">Nothing found on GitHub.</p>}
            <ul className="space-y-3">
              {results.github.map((repo) => (
                <li key={repo.repo} className={card}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <a href={repo.url} target="_blank" rel="noreferrer" className="font-medium underline-offset-2 hover:underline">{repo.repo}</a>
                      {repo.description && <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">{repo.description}</p>}
                      <p className="mt-1 text-xs text-zinc-500">★ {repo.stars.toLocaleString("en-US")}{repo.license ? ` · ${repo.license}` : " · No licence listed"}</p>
                    </div>
                    {looking !== repo.url && <button onClick={() => setLooking(repo.url)} className={secondary}>Look inside</button>}
                  </div>
                  {looking === repo.url && (
                    <div className="mt-3">
                      <LinkReader url={repo.url} onAdded={onAdded} onError={onError} onCancel={() => setLooking(null)} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </Section>
        </>
      )}
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-sm font-semibold text-zinc-500">{title}</h2>
      {note && <p className="mb-2 text-xs text-zinc-500">{note}</p>}
      <div className={note ? "" : "mt-2"}>{children}</div>
    </section>
  );
}

function FromLink({ onAdded, onError }: { onAdded: (skill: Skill) => void; onError: (err: unknown, fallback: string) => void }) {
  const [url, setUrl] = useState("");
  const [reading, setReading] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [pasting, setPasting] = useState(false);

  async function addPasted(event: FormEvent) {
    event.preventDefault();
    setPasting(true);
    try {
      onAdded(await addSkill({ text }));
      setText("");
    } catch (err) {
      onError(err, "Could not add the skill");
    } finally {
      setPasting(false);
    }
  }

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div>
          <h2 className="font-medium">Add from a link</h2>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Paste a GitHub link to a skill folder, a SKILL.md file or a whole repository, or any https link to a SKILL.md file.
          </p>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) setReading(url.trim());
          }}
          className="flex gap-2"
        >
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/owner/repo/tree/main/skills/my-skill" className={input} aria-label="Skill link" />
          <button type="submit" disabled={!url.trim()} className={`${primary} shrink-0`}>Read skill</button>
        </form>
        {reading && <LinkReader key={reading} url={reading} onAdded={(s) => { onAdded(s); setUrl(""); }} onError={onError} onCancel={() => setReading(null)} />}
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="font-medium">Or paste a SKILL.md</h2>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Write your own: a name and description between <code>---</code> lines, then the instructions.
          </p>
        </div>
        <form onSubmit={addPasted} className="space-y-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={10}
            aria-label="SKILL.md text"
            placeholder={"---\nname: my-house-style\ndescription: Use on every page: our colours, tone and layout rules.\n---\n\n# My house style\n\n- Headlines are short and friendly.\n- Buttons are rounded and dark green."}
            className={`${input} font-mono`}
          />
          <button type="submit" disabled={pasting || text.trim().length < 20} className={primary}>{pasting ? "Adding…" : "Add skill"}</button>
        </form>
      </section>
    </div>
  );
}

/**
 * "From a website": the AI looks at a site you like (pictures and its exact
 * styles) and writes a skill for that look, to read and change before adding.
 */
function FromWebsite({ canManage, onAdded, onError }: { canManage: boolean; onAdded: (skill: Skill) => void; onError: (err: unknown, fallback: string) => void }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState<"making" | "adding" | null>(null);
  const [made, setMade] = useState<WebsiteSkill | null>(null);
  const [text, setText] = useState("");

  async function make(event: FormEvent) {
    event.preventDefault();
    if (!url.trim()) return;
    if (made && text !== made.text && !window.confirm("Make a new skill? Your changes to this one will be lost.")) return;
    setBusy("making");
    setMade(null);
    try {
      const result = await skillFromWebsite(url.trim(), savedAiChoice());
      setMade(result);
      setText(result.text);
    } catch (err) {
      onError(err, "Could not make a skill from that website");
    } finally {
      setBusy(null);
    }
  }
  async function add() {
    if (!made) return;
    setBusy("adding");
    try {
      onAdded(await addSkill({ text, websiteUrl: made.url }));
      setMade(null);
      setText("");
      setUrl("");
    } catch (err) {
      onError(err, "Could not add the skill");
    } finally {
      setBusy(null);
    }
  }

  if (!canManage) return <p className="text-sm text-zinc-500">Only the workspace&apos;s owner or admins can add skills.</p>;
  return (
    <section className="space-y-4">
      <div>
        <h2 className="font-medium">Make a skill from a website you like</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Paste the address of a site whose look you love. The AI studies its colours, fonts, spacing, buttons and tone, and writes a
          skill so your sites can have the same feel, with your own content. It never copies the site&apos;s name, text or pictures.
        </p>
      </div>
      <form onSubmit={make} className="flex gap-2">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="stripe.com" inputMode="url" className={input} aria-label="Website address" disabled={busy !== null} />
        <button type="submit" disabled={!url.trim() || busy !== null} className={`${primary} shrink-0`}>
          {busy === "making" ? "Studying the site…" : "✦ Make a skill"}
        </button>
      </form>
      {busy === "making" && (
        <p role="status" className="text-sm text-zinc-500">Opening the site on a computer and a phone, measuring its styles and writing the skill. This takes up to a minute.</p>
      )}
      {made && (
        <div className="space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
          <div>
            <p className="font-medium">{made.title}</p>
            <p className="text-sm text-zinc-600 dark:text-zinc-400">{made.description}</p>
            <p className="mt-1 text-xs text-zinc-500">The look of {made.pageTitle ? `“${made.pageTitle}” (${made.url})` : made.url}. Read it and change anything you like before adding.</p>
          </div>
          <Warnings warnings={made.warnings} />
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={16} aria-label="The new skill" className={`${input} font-mono text-xs leading-relaxed`} />
          <div className="flex flex-wrap gap-2">
            <button onClick={() => void add()} disabled={busy !== null || text.trim().length < 20} className={primary}>{busy === "adding" ? "Adding…" : "Add to my skills"}</button>
            <button onClick={() => { setMade(null); setText(""); }} disabled={busy !== null} className={secondary}>Discard</button>
          </div>
        </div>
      )}
    </section>
  );
}

const ago = (iso: string) => {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
};

/** "My taste": a personal skill learned from the person's own edits and chat requests. */
function TasteCard({ onSaved, onError }: { onSaved: (skill: Skill) => void; onError: (err: unknown, fallback: string) => void }) {
  const [status, setStatus] = useState<TasteStatus | null>(null);
  const [busy, setBusy] = useState<"learning" | "saving" | null>(null);
  const [learned, setLearned] = useState<LearnedTaste | null>(null);
  const [text, setText] = useState("");

  useEffect(() => {
    let active = true;
    // Quietly skipped if it can't load: the rest of the page works without it.
    getTaste().then((data) => active && setStatus(data)).catch(() => {});
    return () => { active = false; };
  }, []);

  async function learn() {
    if (learned && text !== learned.text && !window.confirm("Learn again? Your changes to this one will be lost.")) return;
    setBusy("learning");
    setLearned(null);
    try {
      const result = await learnTaste(savedAiChoice());
      setLearned(result);
      setText(result.text);
    } catch (err) {
      onError(err, "Could not learn your taste");
    } finally {
      setBusy(null);
    }
  }
  async function save() {
    setBusy("saving");
    try {
      const skill = await saveTaste(text);
      onSaved(skill);
      setLearned(null);
      setText("");
      setStatus(await getTaste().catch(() => status));
    } catch (err) {
      onError(err, "Could not save your taste");
    } finally {
      setBusy(null);
    }
  }

  if (!status) return null;
  const changes = status.edits + status.prompts;
  const left = Math.max(0, status.minimum - changes);
  return (
    <section aria-labelledby="taste-title" className="rounded-xl border border-violet-200 bg-violet-50/60 p-4 dark:border-violet-900 dark:bg-violet-950/30">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 id="taste-title" className="font-medium">✨ My taste</h2>
          <p className="mt-0.5 text-sm text-zinc-600 dark:text-zinc-400">
            {status.skill
              ? `Your personal skill, learned ${ago(status.skill.learnedAt)}. ${status.newSince > 0 ? `You've made ${status.newSince} change${status.newSince === 1 ? "" : "s"} since: learn again to include ${status.newSince === 1 ? "it" : "them"}.` : "It updates whenever you learn again."}`
              : status.ready
                ? `You seem to have a style. We've seen ${changes} change${changes === 1 ? "" : "s"} you made (by hand and in chat). Turn the ones you repeat into your personal skill, so new sites start the way you like them.`
                : `Make your edits by hand, in the visual editor or in chat, and the AI learns what you like: rounder corners, more space, a certain font. ${left} more change${left === 1 ? "" : "s"} to go.`}
          </p>
        </div>
        {(status.ready || status.skill) && (
          <button onClick={() => void learn()} disabled={busy !== null || !status.ready} className={primary}>
            {busy === "learning" ? "Learning…" : status.skill ? "Learn again" : "Learn my taste"}
          </button>
        )}
      </div>
      {busy === "learning" && (
        <p role="status" className="mt-3 text-sm text-zinc-500">Reading your changes from the last 90 days and finding what you do again and again. This takes up to a minute.</p>
      )}
      {learned && (
        <div className="mt-4 space-y-3 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            From {learned.edits} edit{learned.edits === 1 ? "" : "s"} and {learned.prompts} chat request{learned.prompts === 1 ? "" : "s"} across {learned.projects} project{learned.projects === 1 ? "" : "s"}.
            Remove anything that isn&apos;t really you, then save. {learned.existingId ? "It replaces your current taste skill." : ""}
          </p>
          <Warnings warnings={learned.warnings} />
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={16} aria-label="Your taste skill" className={`${input} font-mono text-xs leading-relaxed`} />
          <div className="flex flex-wrap gap-2">
            <button onClick={() => void save()} disabled={busy !== null || text.trim().length < 20} className={primary}>
              {busy === "saving" ? "Saving…" : learned.existingId ? "Update my taste" : "Save as my taste"}
            </button>
            <button onClick={() => { setLearned(null); setText(""); }} disabled={busy !== null} className={secondary}>Discard</button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Edits a skill's SKILL.md, with an optional rewrite by the AI first. */
function SkillEditor({ skill, onSaved, onCancel, onError }: {
  skill: Skill;
  onSaved: (skill: Skill) => void;
  onCancel: () => void;
  onError: (err: unknown, fallback: string) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [original, setOriginal] = useState("");
  const [improved, setImproved] = useState<ImprovedSkill | null>(null);
  const [beforeImprove, setBeforeImprove] = useState<string | null>(null);
  const [busy, setBusy] = useState<"improving" | "saving" | null>(null);
  const callbacks = useRef({ onError, onCancel });
  useEffect(() => {
    callbacks.current = { onError, onCancel };
  });

  useEffect(() => {
    let active = true;
    getSkill(skill.id)
      .then((full) => {
        if (!active) return;
        setText(full.markdown ?? "");
        setOriginal(full.markdown ?? "");
      })
      .catch((err) => {
        if (!active) return;
        callbacks.current.onError(err, "Could not open the skill");
        callbacks.current.onCancel();
      });
    return () => { active = false; };
  }, [skill.id]);

  async function improve() {
    if (text == null) return;
    setBusy("improving");
    try {
      const result = await improveSkill(text, savedAiChoice());
      setBeforeImprove(text);
      setText(result.text);
      setImproved(result);
    } catch (err) {
      onError(err, "Could not improve the skill");
    } finally {
      setBusy(null);
    }
  }
  async function save() {
    if (text == null) return;
    setBusy("saving");
    try {
      onSaved(await editSkill(skill.id, text));
    } catch (err) {
      onError(err, "Could not save the skill");
    } finally {
      setBusy(null);
    }
  }

  if (text == null) return <p className="mt-3 text-sm text-zinc-500">Opening…</p>;
  return (
    <div className="mt-3 space-y-2">
      <p className="text-xs text-zinc-500">
        Change anything: the name and description go between the <code>---</code> lines, then the instructions.
        {(skill.source === "recommended" || skill.source === "url") && " Only your copy changes; the original stays where it was."}
      </p>
      {improved && beforeImprove != null && (
        <div className="rounded-md bg-violet-50 px-3 py-2 text-xs text-violet-900 dark:bg-violet-950 dark:text-violet-200">
          The AI rewrote it for building websites ({kChars(improved.before)} → {kChars(improved.after)}). Read it, change anything, then save.{" "}
          <button
            type="button"
            onClick={() => {
              setText(beforeImprove);
              setImproved(null);
              setBeforeImprove(null);
            }}
            className="underline"
          >
            Undo
          </button>
          <Warnings warnings={improved.warnings} />
        </div>
      )}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        rows={16}
        aria-label={`${skill.title} SKILL.md`}
        className={`${input} font-mono text-xs leading-relaxed`}
      />
      <div className="flex flex-wrap gap-2">
        <button onClick={() => void save()} disabled={busy !== null || text === original || text.trim().length < 20} className={primary}>
          {busy === "saving" ? "Saving…" : "Save changes"}
        </button>
        <button onClick={() => void improve()} disabled={busy !== null} className={secondary} title="The AI rewrites it so the website builder follows it better">
          {busy === "improving" ? "Improving… (up to a minute)" : "✦ Improve with AI"}
        </button>
        <button
          onClick={() => {
            if (text !== original && !window.confirm("Discard your changes to this skill?")) return;
            onCancel();
          }}
          disabled={busy !== null}
          className={secondary}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
