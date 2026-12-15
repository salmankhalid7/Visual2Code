"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  applyBrand, brandFromLogo, getBrand, removeBrand, saveBrand, uploadAsset,
  type Asset, type BrandColors, type FontPair, type Job,
} from "@/lib/api";
import type { LoadedAsset } from "@/lib/siteAssets";
import { savedAiChoice } from "./AiPicker";

const ROLES: { key: keyof BrandColors; label: string; hint: string }[] = [
  { key: "primary", label: "Brand colour", hint: "Highlights, links, icons" },
  { key: "button", label: "Buttons", hint: "Button background" },
  { key: "onButton", label: "Button text", hint: "Text on buttons" },
  { key: "secondary", label: "Second colour", hint: "Headings, footer" },
  { key: "accent", label: "Accent", hint: "Badges, stars, small highlights" },
  { key: "text", label: "Text", hint: "Body text" },
  { key: "background", label: "Background", hint: "Page background" },
  { key: "surface", label: "Soft background", hint: "Alternate sections" },
];
const small = "rounded-md border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";

function luminance(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const lin = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

/** Loads a Google font pair so the choices preview in their own fonts. */
function useGoogleFonts(families: string[]) {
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
 * Brand kit: the site's colours and fonts, made from the owner's logo. Saved,
 * the AI uses it for every change; "Apply" restyles the current site.
 */
export function BrandPanel({ projectId, images, canEdit, blockedReason, onAssetsChange, onStarted, onClose }: {
  projectId: string;
  /** The project's uploaded images (the logo is one of them). */
  images: LoadedAsset[];
  canEdit: boolean;
  blockedReason: string | null;
  onAssetsChange: (added: Asset) => void;
  onStarted: (job: Job) => void;
  onClose: () => void;
}) {
  const [pairs, setPairs] = useState<FontPair[]>([]);
  const [logoId, setLogoId] = useState<string | null>(null);
  const [colors, setColors] = useState<BrandColors | null>(null);
  const [fonts, setFonts] = useState<{ id: string; heading: string; body: string } | null>(null);
  const [extracted, setExtracted] = useState<{ hex: string; share: number }[]>([]);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    getBrand(projectId).then((r) => {
      if (!active) return;
      setPairs(r.fontPairs);
      if (r.brand) {
        setColors(r.brand.colors);
        setFonts(r.brand.fonts);
        setLogoId(r.brand.logo?.assetId ?? null);
        setSaved(true);
      }
    }, (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the brand kit"));
    return () => { active = false; };
  }, [projectId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useGoogleFonts(useMemo(() => pairs.flatMap((p) => [p.heading, p.body]), [pairs]));
  const logo = images.find((i) => i.id === logoId) ?? null;

  async function readLogo(assetId: string) {
    setLogoId(assetId);
    setBusy("reading");
    setError(null);
    setNotice(null);
    try {
      const result = await brandFromLogo(projectId, assetId);
      setColors(result.colors);
      setFonts(result.fonts);
      setExtracted(result.extracted);
      setSaved(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read the logo");
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File) {
    setBusy("uploading");
    setError(null);
    try {
      const asset = await uploadAsset(projectId, file, "Logo", "site");
      onAssetsChange(asset);
      await readLogo(asset.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't upload the logo");
      setBusy(null);
    }
  }

  async function save(andApply: boolean) {
    if (!colors || !fonts) return;
    setBusy(andApply ? "applying" : "saving");
    setError(null);
    try {
      await saveBrand(projectId, { colors, fonts, logoAssetId: logoId });
      setSaved(true);
      if (andApply) {
        onStarted(await applyBrand(projectId, savedAiChoice()));
        onClose();
        return;
      }
      setNotice("Saved. The AI uses these colours and fonts for every change from now on.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the brand kit");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!window.confirm("Remove the brand kit? The site stays as it is; the AI just stops using these colours and fonts.")) return;
    setBusy("removing");
    try {
      await removeBrand(projectId);
      setColors(null);
      setFonts(null);
      setLogoId(null);
      setExtracted([]);
      setSaved(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't remove it");
    } finally {
      setBusy(null);
    }
  }

  const lowContrast = colors ? [
    contrast(colors.button, colors.onButton) < 4.5 && "button text",
    contrast(colors.text, colors.background) < 4.5 && "body text",
  ].filter(Boolean) : [];

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="brand-title"
        onClick={(event) => event.stopPropagation()}
        className="my-12 w-full max-w-3xl space-y-4 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex items-center gap-3">
          <h2 id="brand-title" className="text-lg font-semibold">Brand kit</h2>
          {saved && <span className="rounded bg-green-100 px-1.5 py-0.5 text-[10px] font-semibold text-green-900 dark:bg-green-900 dark:text-green-100">SAVED</span>}
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>
        <p className="text-zinc-600 dark:text-zinc-400">Your colours and fonts, made from your logo. Once saved, the AI uses them for every change, so the whole site stays on brand.</p>
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
        {notice && <p role="status" className="rounded-md bg-green-50 px-3 py-2 text-green-800 dark:bg-green-950 dark:text-green-300">{notice}</p>}

        <fieldset>
          <legend className="text-xs font-medium">1. Your logo</legend>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {images.map((image) => (
              <button
                key={image.id}
                type="button"
                onClick={() => void readLogo(image.id)}
                disabled={!canEdit || busy !== null}
                aria-pressed={logoId === image.id}
                title={image.label ?? image.originalName ?? "Image"}
                className={`flex h-16 w-20 items-center justify-center overflow-hidden rounded-md border bg-[repeating-conic-gradient(#f4f4f5_0_25%,#fff_0_50%)] bg-[length:12px_12px] p-1 disabled:opacity-60 ${logoId === image.id ? "border-zinc-900 ring-2 ring-zinc-900 dark:border-zinc-100 dark:ring-zinc-100" : "border-zinc-300 dark:border-zinc-700"}`}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- uploaded file as a data address */}
                {image.dataUrl ? <img src={image.dataUrl} alt={image.label ?? "Uploaded image"} className="max-h-full max-w-full object-contain" /> : <span className="text-[10px] text-zinc-500">{image.fileName}</span>}
              </button>
            ))}
            {canEdit && (
              <>
                <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
                <button type="button" onClick={() => fileInput.current?.click()} disabled={busy !== null} className="h-16 rounded-md border border-dashed border-zinc-400 px-3 text-xs hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-600 dark:hover:bg-zinc-900">
                  {busy === "uploading" ? "Uploading…" : "+ Upload logo"}
                </button>
              </>
            )}
          </div>
          {busy === "reading" && <p role="status" className="mt-1 text-xs text-zinc-500">Reading the logo&apos;s colours…</p>}
          {images.length === 0 && <p className="mt-1 text-xs text-zinc-500">Upload your logo (PNG, JPG or SVG) to start. You can also pick colours by hand below.</p>}
          {extracted.length > 0 && (
            <p className="mt-2 flex flex-wrap items-center gap-1 text-xs text-zinc-500">
              Colours in the logo:
              {extracted.map((c) => <span key={c.hex} title={`${c.hex} (${Math.round(c.share * 100)}%)`} className="inline-block h-4 w-4 rounded-full border border-zinc-300 dark:border-zinc-700" style={{ background: c.hex }} />)}
            </p>
          )}
        </fieldset>

        {!colors && canEdit && (
          <button type="button" onClick={() => { setColors({ primary: "#2563eb", secondary: "#1e293b", accent: "#f59e0b", text: "#1f2937", background: "#ffffff", surface: "#f1f5f9", button: "#2563eb", onButton: "#ffffff" }); setFonts(pairs[0] ?? null); }} className={small}>
            No logo? Pick colours by hand
          </button>
        )}

        {colors && fonts && (
          <>
            <fieldset>
              <legend className="text-xs font-medium">2. Colours <span className="font-normal text-zinc-500">(click one to change it)</span></legend>
              <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {ROLES.map((role) => (
                  <label key={role.key} className="flex cursor-pointer items-center gap-2 rounded-md border border-zinc-200 p-2 dark:border-zinc-800" title={role.hint}>
                    <input type="color" value={colors[role.key]} disabled={!canEdit} onChange={(e) => { setColors({ ...colors, [role.key]: e.target.value }); setSaved(false); }} className="h-8 w-8 shrink-0 cursor-pointer rounded border-0 bg-transparent p-0" />
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-medium">{role.label}</span>
                      <span className="block font-mono text-[10px] text-zinc-500">{colors[role.key]}</span>
                    </span>
                  </label>
                ))}
              </div>
              {lowContrast.length > 0 && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">The {lowContrast.join(" and ")} may be hard to read on its background. Try a darker or lighter colour.</p>}
            </fieldset>

            <fieldset>
              <legend className="text-xs font-medium">3. Fonts</legend>
              <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">
                {pairs.map((pair) => (
                  <button
                    key={pair.id}
                    type="button"
                    disabled={!canEdit}
                    aria-pressed={fonts.id === pair.id}
                    onClick={() => { setFonts({ id: pair.id, heading: pair.heading, body: pair.body }); setSaved(false); }}
                    className={`rounded-md border p-2 text-left ${fonts.id === pair.id ? "border-zinc-900 ring-1 ring-zinc-900 dark:border-zinc-100 dark:ring-zinc-100" : "border-zinc-200 hover:border-zinc-400 dark:border-zinc-800"}`}
                  >
                    <span className="block text-base font-bold" style={{ fontFamily: `"${pair.heading}", sans-serif` }}>{pair.label}</span>
                    <span className="block text-[11px] text-zinc-500" style={{ fontFamily: `"${pair.body}", sans-serif` }}>{pair.heading}{pair.body !== pair.heading ? ` + ${pair.body}` : ""}</span>
                  </button>
                ))}
              </div>
            </fieldset>

            <figure>
              <figcaption className="mb-1 text-xs font-medium">Preview</figcaption>
              <div className="overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800" style={{ background: colors.background, color: colors.text, fontFamily: `"${fonts.body}", sans-serif` }}>
                <div className="flex items-center gap-2 px-4 py-2" style={{ borderBottom: `1px solid ${colors.surface}` }}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- the uploaded logo */}
                  {logo?.dataUrl ? <img src={logo.dataUrl} alt="" className="h-7 w-auto" /> : <span className="font-bold" style={{ color: colors.primary, fontFamily: `"${fonts.heading}", sans-serif` }}>Your logo</span>}
                  <span className="ml-auto text-xs" style={{ color: colors.primary }}>Menu · About · Contact</span>
                </div>
                <div className="space-y-2 px-4 py-5">
                  <p className="text-xl font-bold" style={{ color: colors.secondary, fontFamily: `"${fonts.heading}", sans-serif` }}>Fresh bread, every morning</p>
                  <p className="text-sm">This is how text on your site will look, with your colours and fonts.</p>
                  <div className="flex items-center gap-3">
                    <span className="rounded-md px-3 py-1.5 text-sm font-semibold" style={{ background: colors.button, color: colors.onButton }}>Order now</span>
                    <span className="rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ background: colors.accent, color: contrast(colors.accent, "#ffffff") >= 3 ? "#ffffff" : "#111111" }}>New</span>
                    <span className="text-sm underline" style={{ color: colors.primary }}>Learn more</span>
                  </div>
                </div>
                <div className="px-4 py-3 text-xs" style={{ background: colors.surface }}>A softer section background, for things like reviews.</div>
              </div>
            </figure>

            {canEdit && (
              <div className="flex flex-wrap items-center gap-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
                <button type="button" onClick={() => void save(true)} disabled={busy !== null || blockedReason !== null} className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
                  {busy === "applying" ? "Starting…" : "Save and apply to my site"}
                </button>
                <button type="button" onClick={() => void save(false)} disabled={busy !== null} className="rounded-md border border-zinc-300 px-3 py-2 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800">
                  {busy === "saving" ? "Saving…" : "Just save"}
                </button>
                {saved && <button type="button" onClick={() => void remove()} disabled={busy !== null} className={`${small} ml-auto`}>Remove kit</button>}
                <p className="basis-full text-xs text-zinc-500">{blockedReason ?? "Applying restyles the site as a new version, so you can always go back."}</p>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
