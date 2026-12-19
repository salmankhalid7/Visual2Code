"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { getBrand, type BrandKit, type FontPair } from "@/lib/api";
import {
  applyTheme, currentAccent, detectAccent, EMPTY_THEME, FONTS, PRESETS, readTheme, stylesheetOf, SWATCH_COLORS,
  type Corners, type Shadows, type Spacing, type TextSize, type Theme,
} from "@/lib/siteTheme";

const pill = "rounded-full border px-2.5 py-1 text-xs font-medium disabled:opacity-40";
const pillOff = "border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800";
const pillOn = "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900";
const heading = "text-xs font-semibold uppercase tracking-wide text-zinc-500";
const select = "w-full rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900";

/** A row of choices, with "Site's own" to keep what the site has. */
function Choice<T extends string>({ label, value, options, disabled, onChange }: {
  label: string; value: T | null; options: [T, string][]; disabled: boolean; onChange: (value: T | null) => void;
}) {
  return (
    <fieldset className="space-y-1.5">
      <legend className={heading}>{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        <button onClick={() => onChange(null)} disabled={disabled} aria-pressed={value === null} className={`${pill} ${value === null ? pillOn : pillOff}`}>Site&apos;s own</button>
        {options.map(([id, text]) => (
          <button key={id} onClick={() => onChange(id)} disabled={disabled} aria-pressed={value === id} className={`${pill} ${value === id ? pillOn : pillOff}`}>{text}</button>
        ))}
      </div>
    </fieldset>
  );
}

/** Loads Google fonts so each option shows in its own typeface. */
function useFonts(families: string[]) {
  const key = [...new Set(families)].sort().join("|");
  useEffect(() => {
    if (!key) return;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = `https://fonts.googleapis.com/css2?${key.split("|").map((f) => `family=${encodeURIComponent(f)}:wght@400;700`).join("&")}&display=swap`;
    document.head.appendChild(link);
    return () => link.remove();
  }, [key]);
}

/**
 * Theme: the whole site's look in one place. Every choice shows in the
 * preview at once (no AI, nothing to pay); Save keeps it as a new version.
 */
export function ThemePanel({ projectId, files, blockedReason, dirty, saving, onDraft, onSave, onClose }: {
  projectId: string;
  /** The site's files as shown now (saved code plus unsaved edits). */
  files: Record<string, string>;
  blockedReason: string | null;
  dirty: boolean;
  saving: boolean;
  /** New contents for files (the theme's changes, or the originals to undo them). */
  onDraft: (changes: Record<string, string>) => void;
  onSave: () => void;
  onClose: () => void;
}) {
  // The files as they were when the panel opened: every choice is made from these.
  const [base] = useState(files);
  const sheet = stylesheetOf(base);
  const source = useMemo(() => detectAccent(base), [base]);
  const opened = useMemo(() => {
    const saved = sheet ? readTheme(base[sheet]) : { ...EMPTY_THEME };
    return { accent: saved.accent, heading: saved.heading, body: saved.body, corners: saved.corners, spacing: saved.spacing, text: saved.text, shadows: saved.shadows } as Theme;
  }, [base, sheet]);
  const [theme, setTheme] = useState<Theme>(opened);
  const touched = useRef(new Set<string>());
  const [brand, setBrand] = useState<BrandKit | null>(null);
  const [pairs, setPairs] = useState<FontPair[]>([]);
  const dialogRef = useRef<HTMLElement>(null);
  const disabled = blockedReason !== null || !sheet;

  useEffect(() => dialogRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  useEffect(() => {
    let active = true;
    getBrand(projectId).then((data) => { if (active) { setBrand(data.brand); setPairs(data.fontPairs); } }).catch(() => {});
    return () => { active = false; };
  }, [projectId]);
  useFonts([...FONTS, ...pairs.flatMap((p) => [p.heading, p.body])]);

  function choose(next: Theme) {
    setTheme(next);
    const changes = applyTheme(base, next, source);
    // Files an earlier choice changed but this one doesn't go back to how they were.
    const drafts: Record<string, string> = {};
    for (const path of touched.current) if (!(path in changes)) drafts[path] = base[path];
    for (const [path, content] of Object.entries(changes)) {
      drafts[path] = content;
      touched.current.add(path);
    }
    onDraft(drafts);
  }
  const set = <K extends keyof Theme>(key: K, value: Theme[K]) => choose({ ...theme, [key]: value });
  const accent = currentAccent(theme, source);
  const changed = JSON.stringify(theme) !== JSON.stringify(opened);
  const anyTheme = Object.values(theme).some((v) => v !== null);
  const fontOptions = [...new Set([...FONTS, ...pairs.flatMap((p) => [p.heading, p.body]), ...[theme.heading, theme.body].filter((f): f is string => Boolean(f))])].sort();

  return (
    <aside
      ref={dialogRef}
      tabIndex={-1}
      aria-label="Theme"
      className="fixed inset-y-0 right-0 z-40 flex w-80 max-w-full flex-col border-l border-zinc-200 bg-white shadow-xl outline-none dark:border-zinc-800 dark:bg-zinc-950"
    >
      <header className="flex items-start gap-2 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <div className="flex-1">
          <h2 className="font-semibold">Theme</h2>
          <p className="text-xs text-zinc-500">Change the whole site&apos;s look at once. You see it right away; nothing is saved until you press Save.</p>
        </div>
        <button onClick={onClose} aria-label="Close" className="rounded-md px-2 text-xl leading-none text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
      </header>

      <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
        {!sheet && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300">This site has no main stylesheet, so its theme can&apos;t be changed here. Ask the AI in chat instead.</p>}
        {blockedReason && sheet && <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300">{blockedReason}</p>}

        <section className="space-y-1.5">
          <h3 className={heading}>Quick looks</h3>
          <div className="grid grid-cols-2 gap-1.5">
            {PRESETS.map((preset) => (
              <button
                key={preset.id}
                onClick={() => choose({ ...preset.theme, accent: theme.accent })}
                disabled={disabled}
                title={preset.hint}
                className="rounded-lg border border-zinc-200 px-2.5 py-2 text-left hover:border-zinc-400 disabled:opacity-40 dark:border-zinc-800 dark:hover:border-zinc-600"
              >
                <span className="block text-sm font-semibold" style={{ fontFamily: `"${preset.theme.heading}"` }}>{preset.label}</span>
                <span className="block text-[11px] leading-tight text-zinc-500">{preset.hint}</span>
              </button>
            ))}
          </div>
          {brand && (
            <button
              onClick={() => choose({ ...theme, accent: brand.colors.primary, heading: brand.fonts.heading, body: brand.fonts.body })}
              disabled={disabled}
              className={`${pill} ${pillOff} mt-1 inline-flex items-center gap-1.5`}
            >
              <span aria-hidden className="size-3 rounded-full" style={{ background: brand.colors.primary }} /> Use my brand kit
            </button>
          )}
        </section>

        <section className="space-y-1.5">
          <h3 className={heading}>Main colour</h3>
          {source ? (
            <>
              <div className="flex flex-wrap gap-1.5">
                {SWATCH_COLORS.map((hex) => (
                  <button
                    key={hex}
                    onClick={() => set("accent", hex)}
                    disabled={disabled}
                    aria-label={`Use ${hex}`}
                    aria-pressed={accent?.toLowerCase() === hex}
                    className={`size-7 rounded-full border-2 disabled:opacity-40 ${accent?.toLowerCase() === hex ? "border-zinc-900 ring-2 ring-zinc-900/20 dark:border-white" : "border-white dark:border-zinc-900"}`}
                    style={{ background: hex }}
                  />
                ))}
                <label className="relative size-7 cursor-pointer overflow-hidden rounded-full border border-dashed border-zinc-400" title="Any colour">
                  <span aria-hidden className="absolute inset-0 grid place-items-center text-sm text-zinc-500">+</span>
                  <input type="color" value={accent ?? "#4f46e5"} disabled={disabled} onChange={(e) => set("accent", e.target.value)} aria-label="Pick any colour" className="absolute inset-0 cursor-pointer opacity-0" />
                </label>
              </div>
              <p className="text-xs text-zinc-500">
                Buttons, links and highlights. {theme.accent ? <button onClick={() => set("accent", null)} disabled={disabled} className="underline">Back to the site&apos;s own</button> : "Now: the site's own colour."}
              </p>
            </>
          ) : (
            <p className="text-xs text-zinc-500">This site doesn&apos;t use one main colour that can be swapped here. Click a part in Design mode to change its colour, or ask the AI.</p>
          )}
        </section>

        <section className="space-y-2">
          <h3 className={heading}>Fonts</h3>
          {pairs.length > 0 && (
            <label className="block space-y-0.5">
              <span className="text-xs text-zinc-500">Ready-made pairs</span>
              <select
                value={pairs.find((p) => p.heading === theme.heading && p.body === theme.body)?.id ?? ""}
                disabled={disabled}
                onChange={(e) => { const pair = pairs.find((p) => p.id === e.target.value); if (pair) choose({ ...theme, heading: pair.heading, body: pair.body }); }}
                className={select}
              >
                <option value="">Pick a pair…</option>
                {pairs.map((pair) => <option key={pair.id} value={pair.id}>{pair.label}: {pair.heading} + {pair.body}</option>)}
              </select>
            </label>
          )}
          {(["heading", "body"] as const).map((key) => (
            <label key={key} className="block space-y-0.5">
              <span className="text-xs text-zinc-500">{key === "heading" ? "Headings" : "Text"}</span>
              <select value={theme[key] ?? ""} disabled={disabled} onChange={(e) => set(key, e.target.value || null)} className={select} style={theme[key] ? { fontFamily: `"${theme[key]}"` } : undefined}>
                <option value="">Site&apos;s own</option>
                {fontOptions.map((font) => <option key={font} value={font} style={{ fontFamily: `"${font}"` }}>{font}</option>)}
              </select>
            </label>
          ))}
        </section>

        <Choice<Corners> label="Corners" value={theme.corners} disabled={disabled} onChange={(v) => set("corners", v)} options={[["square", "Square"], ["soft", "Slight"], ["rounded", "Rounded"], ["extra", "Very round"]]} />
        <Choice<Spacing> label="Spacing" value={theme.spacing} disabled={disabled} onChange={(v) => set("spacing", v)} options={[["compact", "Compact"], ["normal", "Normal"], ["airy", "Airy"]]} />
        <Choice<TextSize> label="Text size" value={theme.text} disabled={disabled} onChange={(v) => set("text", v)} options={[["smaller", "Smaller"], ["normal", "Normal"], ["larger", "Larger"]]} />
        <Choice<Shadows> label="Shadows" value={theme.shadows} disabled={disabled} onChange={(v) => set("shadows", v)} options={[["none", "None"], ["soft", "Soft"], ["strong", "Strong"]]} />

        <p className="text-xs text-zinc-500">
          These change the whole site at once. Parts given an exact size or colour in the code keep it: click them in Design mode to change them one by one.
        </p>
      </div>

      <footer className="flex flex-wrap items-center gap-2 border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <button onClick={onSave} disabled={disabled || !dirty || saving} className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900">
          {saving ? "Saving…" : "Save"}
        </button>
        {changed && (
          <button onClick={() => choose(opened)} disabled={disabled || saving} className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:hover:bg-zinc-800">
            Undo changes
          </button>
        )}
        {anyTheme && (
          <button onClick={() => choose({ ...EMPTY_THEME })} disabled={disabled || saving} className="ml-auto text-xs text-zinc-500 underline disabled:opacity-50">
            Remove theme
          </button>
        )}
      </footer>
    </aside>
  );
}
