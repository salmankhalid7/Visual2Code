"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  fillWithPhotos, listSiteImages, replaceWithPhoto, searchStockPhotos,
  type PhotoProvider, type SiteImage, type StockPhoto, type VersionWithFiles,
} from "@/lib/api";

const small = "rounded-md border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";
const SOURCE: Record<PhotoProvider, string> = { pixabay: "Pixabay", pexels: "Pexels", unsplash: "Unsplash", openverse: "Openverse (public domain)" };

/**
 * Real photos instead of placeholders: swap them all in one click, or pick
 * each photo yourself. Every change is a new version, so it can be undone.
 */
export function PhotosPanel({ projectId, versionId, canEdit, blockedReason, onNewVersion, onClose }: {
  projectId: string;
  versionId: string;
  canEdit: boolean;
  /** Why changes can't be made right now (AI running, unsaved code), if so. */
  blockedReason: string | null;
  onNewVersion: (version: VersionWithFiles) => void;
  onClose: () => void;
}) {
  const [images, setImages] = useState<SiteImage[] | null>(null);
  const [provider, setProvider] = useState<PhotoProvider>("openverse");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filling, setFilling] = useState(false);
  const [picking, setPicking] = useState<SiteImage | null>(null);

  useEffect(() => {
    let active = true;
    listSiteImages(projectId, versionId).then(
      (result) => {
        if (!active) return;
        setImages(result.images);
        setProvider(result.provider);
      },
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the images"),
    );
    return () => { active = false; };
  }, [projectId, versionId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && (picking ? setPicking(null) : onClose());
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, picking]);

  const placeholders = images?.filter((i) => i.placeholder) ?? [];
  const described = placeholders.filter((i) => i.query);

  async function fillAll() {
    setFilling(true);
    setError(null);
    setNotice(null);
    try {
      const result = await fillWithPhotos(projectId, versionId);
      setNotice(`Added ${result.replaced} photo${result.replaced === 1 ? "" : "s"} as a new version.${result.skipped.length ? ` ${result.skipped.length} couldn't be matched: pick those yourself.` : ""}`);
      onNewVersion(result.version);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't add photos");
    } finally {
      setFilling(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/30 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="photos-title"
        onClick={(event) => event.stopPropagation()}
        className="my-12 w-full max-w-3xl space-y-4 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex items-center gap-3">
          {picking && <button type="button" onClick={() => setPicking(null)} className="rounded-md px-2 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-800" aria-label="Back to all images">←</button>}
          <h2 id="photos-title" className="text-lg font-semibold">{picking ? "Choose a photo" : "Photos"}</h2>
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>

        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
        {notice && <p role="status" className="rounded-md bg-green-50 px-3 py-2 text-green-800 dark:bg-green-950 dark:text-green-300">{notice}</p>}

        {picking ? (
          <PhotoPicker
            projectId={projectId}
            image={picking}
            disabledReason={blockedReason}
            onPick={async (photo) => {
              setError(null);
              const result = await replaceWithPhoto(projectId, versionId, picking.url, photo);
              setNotice("Photo changed (a new version).");
              setPicking(null);
              onNewVersion(result.version);
            }}
          />
        ) : (
          <>
            <p className="text-zinc-600 dark:text-zinc-400">
              Free stock photos from {SOURCE[provider]}. Each change is saved as a new version, so you can always go back.
              {provider === "openverse" && " Searches are slower and the choice is smaller; with a free Pixabay key set up, photos are better and faster."}
            </p>
            {images === null && !error && <p className="text-zinc-500">Looking for images…</p>}
            {images && images.length === 0 && <p className="text-zinc-500">This version has no images yet.</p>}
            {canEdit && described.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
                <p className="flex-1">
                  <span className="font-medium">{placeholders.length} placeholder image{placeholders.length === 1 ? "" : "s"}</span> in this version.
                  {" "}Swap {described.length === placeholders.length ? "them all" : `the ${described.length} that say what they show`} for matching real photos?
                </p>
                <button type="button" onClick={() => void fillAll()} disabled={filling || blockedReason !== null} className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
                  {filling ? "Finding photos…" : "Use real photos"}
                </button>
                {filling && <p className="basis-full text-xs text-zinc-500">This can take up to a minute.</p>}
                {blockedReason && <p className="basis-full text-xs text-zinc-500">{blockedReason}</p>}
              </div>
            )}
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {images?.map((image) => (
                <li key={image.url} className="space-y-1.5 rounded-lg border border-zinc-200 p-2 dark:border-zinc-800">
                  {/* eslint-disable-next-line @next/next/no-img-element -- any outside address */}
                  <img src={image.url} alt={image.query || "Image in the site"} loading="lazy" className="aspect-video w-full rounded bg-zinc-100 object-cover dark:bg-zinc-900" />
                  <p className="truncate text-xs" title={image.query}>
                    {image.placeholder && <span className="mr-1 rounded bg-amber-100 px-1 text-[10px] font-semibold text-amber-900 dark:bg-amber-900 dark:text-amber-100">PLACEHOLDER</span>}
                    {image.query || <span className="text-zinc-500">No description</span>}
                    {image.count > 1 && <span className="text-zinc-500"> · used {image.count}×</span>}
                  </p>
                  {image.credit && (
                    <p className="truncate text-[11px] text-zinc-500">
                      Photo: {image.credit.link ? <a href={image.credit.link} target="_blank" rel="noreferrer" className="underline">{image.credit.name}</a> : image.credit.name} · {image.credit.license}
                    </p>
                  )}
                  {canEdit && <button type="button" onClick={() => { setPicking(image); setNotice(null); }} disabled={blockedReason !== null} className={small}>{image.placeholder ? "Choose photo" : "Change"}</button>}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
  );
}

function PhotoPicker({ projectId, image, disabledReason, onPick }: {
  projectId: string;
  image: SiteImage;
  disabledReason: string | null;
  onPick: (photo: StockPhoto) => Promise<void>;
}) {
  const [query, setQuery] = useState(image.query);
  const [photos, setPhotos] = useState<StockPhoto[] | null>(null);
  // The image's own description is searched straight away.
  const [searching, setSearching] = useState(Boolean(image.query));
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function search(event?: FormEvent) {
    event?.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    setError(null);
    try {
      setPhotos((await searchStockPhotos(projectId, query.trim(), image)).photos);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Search failed");
    } finally {
      setSearching(false);
    }
  }

  useEffect(() => {
    if (!image.query) return;
    let active = true;
    searchStockPhotos(projectId, image.query, image).then(
      (result) => active && setPhotos(result.photos),
      (err) => active && setError(err instanceof Error ? err.message : "Search failed"),
    ).finally(() => active && setSearching(false));
    return () => { active = false; };
  }, [projectId, image]);

  async function pick(photo: StockPhoto) {
    setSaving(photo.id);
    setError(null);
    try {
      await onPick(photo);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't use that photo");
      setSaving(null);
    }
  }

  return (
    <div className="space-y-3">
      <form onSubmit={search} className="flex gap-2">
        <label htmlFor="photo-search" className="sr-only">What should the photo show?</label>
        <input id="photo-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="What should the photo show? e.g. fresh bread" autoFocus className="flex-1 rounded-md border border-zinc-300 bg-white px-2 py-1.5 dark:border-zinc-700 dark:bg-zinc-900" />
        <button type="submit" disabled={searching || !query.trim()} className="rounded-md bg-zinc-900 px-3 py-1.5 font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">{searching ? "Searching…" : "Search"}</button>
      </form>
      {image.width && image.height && <p className="text-xs text-zinc-500">The photo is cropped to {image.width}×{image.height} to fit its place.</p>}
      {error && <p role="alert" className="text-red-600">{error}</p>}
      {disabledReason && <p className="text-xs text-amber-700 dark:text-amber-400">{disabledReason}</p>}
      {photos?.length === 0 && <p className="text-zinc-500">No photos found. Try simpler words, like &quot;bread&quot; or &quot;coffee shop&quot;.</p>}
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {photos?.map((photo) => (
          <li key={photo.id}>
            <button
              type="button"
              onClick={() => void pick(photo)}
              disabled={saving !== null || disabledReason !== null}
              className="group block w-full overflow-hidden rounded-lg border border-zinc-200 text-left hover:border-zinc-500 disabled:opacity-60 dark:border-zinc-800"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- stock photo thumbnails */}
              <img src={photo.thumb} alt={photo.alt} loading="lazy" className="aspect-[4/3] w-full bg-zinc-100 object-cover dark:bg-zinc-900" />
              <span className="block truncate px-2 py-1 text-[11px] text-zinc-500">{saving === photo.id ? "Using this photo…" : `Photo: ${photo.credit.name}`}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
