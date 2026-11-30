"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import { deleteAsset, updateAsset, uploadAsset, type Asset } from "@/lib/api";
import { isAssetUsed, MAX_INLINE_BYTES, type LoadedAsset } from "@/lib/siteAssets";

const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon,.ico,.svg,.woff2,.woff,.ttf,.otf,.pdf,.mp4,.webm,.mp3";
const WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];
const input = "w-full rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900";

type Props = {
  projectId: string;
  assets: Asset[];
  /** The same files with their contents, for thumbnails and font samples. */
  loaded: LoadedAsset[];
  /** The code being shown, to tell which files it uses. */
  files: Record<string, string> | null;
  canEdit: boolean;
  /** Why the AI can't be asked right now (running job, unsaved edits), if so. */
  askBlockedReason: string | null;
  onChange: (assets: Asset[]) => void;
  onAskAi: (prompt: string) => Promise<boolean>;
  onClose: () => void;
};

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * "Files": images, fonts and other files (PDF menu, video) for the site.
 * They're served at /assets/<name>; the AI is told about them on every
 * generation and edit, and exports put them in public/assets/.
 */
export function AssetsPanel({ projectId, assets, loaded, files, canEdit, askBlockedReason, onChange, onAskAi, onClose }: Props) {
  const site = assets.filter((asset) => asset.kind !== "REFERENCE_IMAGE");
  const [uploading, setUploading] = useState<string[]>([]);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const dataUrlOf = (id: string) => loaded.find((asset) => asset.id === id)?.dataUrl ?? null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function upload(list: FileList | File[]) {
    const chosen = [...list];
    if (!chosen.length || !canEdit) return;
    setMessage(null);
    setUploading(chosen.map((file) => file.name));
    let current = assets;
    const failed: string[] = [];
    // One at a time: each gets a unique name among the ones before it.
    for (const file of chosen) {
      try {
        const asset = await uploadAsset(projectId, file, undefined, "site");
        current = [...current, asset];
        onChange(current);
      } catch (err) {
        failed.push(`${file.name}: ${err instanceof Error ? err.message : "couldn't be uploaded"}`);
      }
    }
    setUploading([]);
    if (failed.length) setMessage({ kind: "error", text: failed.join("\n") });
    else setMessage({ kind: "ok", text: `${chosen.length === 1 ? "Uploaded" : `Uploaded ${chosen.length} files`}. The AI uses them in your next generation or edit.` });
  }

  async function change(asset: Asset, changes: Parameters<typeof updateAsset>[2]) {
    try {
      const updated = await updateAsset(projectId, asset.id, changes);
      onChange(assets.map((a) => (a.id === updated.id ? updated : a)));
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Couldn't save the change" });
    }
  }

  async function remove(asset: Asset) {
    const used = isAssetUsed(asset, files);
    const warning = used
      ? `The site's code uses ${asset.kind === "FONT" ? `the font "${asset.label}"` : asset.url}. Delete it anyway? That part will show as missing until the code changes.`
      : `Delete ${asset.fileName}?`;
    if (!window.confirm(warning)) return;
    try {
      await deleteAsset(projectId, asset.id);
      onChange(assets.filter((a) => a.id !== asset.id));
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Couldn't delete the file" });
    }
  }

  async function ask(asset: Asset) {
    const what = asset.kind === "FONT"
      ? `the font "${asset.label}" for the headings`
      : `${asset.url}${asset.label ? ` (${asset.label})` : ""} where it fits best`;
    if (await onAskAi(`Use ${what}.`)) onClose();
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    void upload(event.dataTransfer.files);
  }

  const groups = [
    { kind: "IMAGE", title: "Images" },
    { kind: "FONT", title: "Fonts" },
    { kind: "FILE", title: "Other files" },
  ] as const;

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/30" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="assets-panel-title"
        onClick={(event) => event.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col bg-white shadow-xl dark:bg-zinc-950"
      >
        <header className="flex items-center gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <h2 id="assets-panel-title" className="font-semibold">Files</h2>
          <span className="text-xs text-zinc-500">{site.length} file{site.length === 1 ? "" : "s"}</span>
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 text-sm">
          <p className="text-zinc-600 dark:text-zinc-400">
            Your logo, photos, fonts and files (a PDF menu, a video) for the site. The AI uses them in every generation and edit, and the
            download puts them in <code className="font-mono text-xs">public/assets/</code>.
          </p>

          {canEdit && (
            <div
              onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
              className={`rounded-lg border-2 border-dashed p-5 text-center ${dragging ? "border-zinc-900 bg-zinc-50 dark:border-zinc-100 dark:bg-zinc-900" : "border-zinc-300 dark:border-zinc-700"}`}
            >
              <input
                ref={fileInput}
                type="file"
                multiple
                accept={ACCEPT}
                className="sr-only"
                aria-label="Choose files to upload"
                onChange={(event) => {
                  if (event.target.files) void upload(event.target.files);
                  event.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                disabled={uploading.length > 0}
                className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
              >
                {uploading.length ? `Uploading ${uploading.length} file${uploading.length === 1 ? "" : "s"}…` : "Upload files"}
              </button>
              <p className="mt-2 text-xs text-zinc-500">or drop them here · images (PNG, JPEG, WebP, GIF, SVG), fonts (WOFF2, WOFF, TTF, OTF), PDF, MP4, WebM, MP3</p>
            </div>
          )}

          {message && (
            <p role={message.kind === "error" ? "alert" : "status"} className={`whitespace-pre-line ${message.kind === "error" ? "text-red-700 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}`}>
              {message.text}
            </p>
          )}

          {site.length === 0 && <p className="text-zinc-500">No files yet.</p>}

          {groups.map(({ kind, title }) => {
            const items = site.filter((asset) => asset.kind === kind);
            if (!items.length) return null;
            return (
              <section key={kind} aria-labelledby={`assets-${kind}`}>
                <h3 id={`assets-${kind}`} className="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">{title}</h3>
                <ul className="space-y-2">
                  {items.map((asset) => (
                    <AssetRow
                      key={asset.id}
                      asset={asset}
                      dataUrl={dataUrlOf(asset.id)}
                      used={isAssetUsed(asset, files)}
                      canEdit={canEdit}
                      askBlockedReason={askBlockedReason}
                      onChange={(changes) => change(asset, changes)}
                      onDelete={() => remove(asset)}
                      onAsk={() => ask(asset)}
                    />
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      </section>
    </div>
  );
}

function AssetRow({ asset, dataUrl, used, canEdit, askBlockedReason, onChange, onDelete, onAsk }: {
  asset: Asset;
  dataUrl: string | null;
  used: boolean;
  canEdit: boolean;
  askBlockedReason: string | null;
  onChange: (changes: Parameters<typeof updateAsset>[2]) => Promise<void>;
  onDelete: () => void;
  onAsk: () => void;
}) {
  const [label, setLabel] = useState(asset.label ?? "");
  const [copied, setCopied] = useState(false);
  const isFont = asset.kind === "FONT";
  // A sample of the font, loaded under its own name so it doesn't clash.
  const sampleFamily = `v2c-sample-${asset.id}`;
  useEffect(() => {
    if (!isFont || !dataUrl || typeof FontFace === "undefined") return;
    const face = new FontFace(sampleFamily, `url("${dataUrl}")`);
    face.load().then((loadedFace) => document.fonts.add(loadedFace)).catch(() => {});
    return () => { document.fonts.delete(face); };
  }, [isFont, dataUrl, sampleFamily]);

  async function copy() {
    if (!asset.url) return;
    await navigator.clipboard?.writeText(asset.url).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const saveLabel = () => {
    const next = label.trim();
    if (next !== (asset.label ?? "")) void onChange({ label: next });
  };

  return (
    <li className="flex gap-3 rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
      <div className="flex h-16 w-20 shrink-0 items-center justify-center overflow-hidden rounded bg-zinc-100 dark:bg-zinc-900" aria-hidden="true">
        {asset.kind === "IMAGE" && dataUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={dataUrl} alt="" className="max-h-full max-w-full object-contain" />
        ) : isFont ? (
          <span style={{ fontFamily: `"${sampleFamily}", sans-serif`, fontWeight: asset.details.weight, fontStyle: asset.details.style }} className="text-2xl">Aa</span>
        ) : (
          <span className="font-mono text-xs text-zinc-500 uppercase">{asset.fileName?.split(".").pop()}</span>
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-2">
          <code className="truncate font-mono text-xs" title={asset.url ?? ""}>{asset.url}</code>
          <button onClick={() => void copy()} className="shrink-0 text-xs text-zinc-500 underline hover:text-zinc-900 dark:hover:text-zinc-100">
            {copied ? "Copied" : "Copy"}
          </button>
          {used && <span className="shrink-0 rounded bg-emerald-100 px-1.5 text-xs text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">In use</span>}
        </div>
        <p className="text-xs text-zinc-500">
          {formatSize(asset.sizeBytes)}
          {asset.details.width && asset.details.height ? ` · ${asset.details.width}×${asset.details.height}` : ""}
          {asset.sizeBytes > MAX_INLINE_BYTES ? " · too big to show in the preview (fine in the download)" : ""}
        </p>
        <label className="block">
          <span className="sr-only">{isFont ? "Font family" : "Description"}</span>
          <input
            value={label}
            disabled={!canEdit}
            maxLength={60}
            placeholder={isFont ? "Font family" : "What is it? e.g. Company logo"}
            onChange={(event) => setLabel(event.target.value)}
            onBlur={saveLabel}
            onKeyDown={(event) => event.key === "Enter" && (event.target as HTMLInputElement).blur()}
            className={input}
          />
        </label>
        {isFont && (
          <div className="flex gap-2">
            <select
              aria-label="Weight"
              disabled={!canEdit}
              value={asset.details.weight ?? 400}
              onChange={(event) => void onChange({ weight: Number(event.target.value) })}
              className={input}
            >
              {WEIGHTS.map((weight) => <option key={weight} value={weight}>Weight {weight}</option>)}
            </select>
            <select
              aria-label="Style"
              disabled={!canEdit}
              value={asset.details.style ?? "normal"}
              onChange={(event) => void onChange({ style: event.target.value as "normal" | "italic" })}
              className={input}
            >
              <option value="normal">Normal</option>
              <option value="italic">Italic</option>
            </select>
          </div>
        )}
        {canEdit && (
          <div className="flex gap-3 pt-0.5 text-xs">
            <button
              onClick={onAsk}
              disabled={Boolean(askBlockedReason)}
              title={askBlockedReason ?? "Ask the AI to put this file on the page"}
              className="text-zinc-700 underline hover:text-zinc-950 disabled:opacity-40 dark:text-zinc-300 dark:hover:text-white"
            >
              Ask the AI to use it
            </button>
            <button onClick={onDelete} className="text-red-700 underline hover:text-red-900 dark:text-red-400">Delete</button>
          </div>
        )}
      </div>
    </li>
  );
}
