import { apiFetch } from "./client";
import type { Asset, VersionWithFiles } from "./projects";

type Data<T> = { data: T };

export type PhotoCredit = { name: string; link: string; license: string };
/** An image in the site's code: a placeholder (says what belongs there) or a photo. */
export type SiteImage = { url: string; placeholder: boolean; query: string; width: number | null; height: number | null; count: number; files: string[]; credit: PhotoCredit | null };
export type PhotoProvider = "pixabay" | "pexels" | "unsplash" | "openverse";
export type StockPhoto = { id: string; source: PhotoProvider; url: string; thumb: string; width: number | null; height: number | null; alt: string; credit: PhotoCredit; download?: string };

export const listSiteImages = async (projectId: string, versionId: string) =>
  (await apiFetch<Data<{ provider: PhotoProvider; images: SiteImage[] }>>(`/projects/${projectId}/photos?versionId=${encodeURIComponent(versionId)}`)).data;

export const searchStockPhotos = async (projectId: string, q: string, size: { width?: number | null; height?: number | null } = {}) => {
  const params = new URLSearchParams({ q });
  if (size.width) params.set("width", String(size.width));
  if (size.height) params.set("height", String(size.height));
  return (await apiFetch<Data<{ provider: PhotoProvider; photos: StockPhoto[] }>>(`/projects/${projectId}/photos/search?${params}`)).data;
};

/** Every placeholder that says what it shows gets a matching photo, as a new version. */
export const fillWithPhotos = async (projectId: string, versionId: string) =>
  (await apiFetch<Data<{ version: VersionWithFiles; replaced: number; skipped: { url: string; query: string }[] }>>(`/projects/${projectId}/photos/fill`, { method: "POST", body: JSON.stringify({ versionId }) })).data;

/**
 * Credits a photo picked in the visual editor (the edit itself is unsaved
 * code). A Pixabay photo is copied into the project first: use the returned
 * url (and add the returned asset to the project's files).
 */
export const recordPhotoUse = async (projectId: string, photo: StockPhoto) =>
  (await apiFetch<Data<{ url: string; credited: boolean; asset?: Asset }>>(`/projects/${projectId}/photos/used`, {
    method: "POST",
    body: JSON.stringify({ id: photo.id, alt: photo.alt, url: photo.url, credit: photo.credit, ...(photo.download ? { download: photo.download } : {}) }),
  })).data;

/** Puts a chosen photo in place of one image, as a new version. */
export const replaceWithPhoto = async (projectId: string, versionId: string, from: string, photo: StockPhoto) =>
  (await apiFetch<Data<{ version: VersionWithFiles; replaced: number }>>(`/projects/${projectId}/photos/replace`, {
    method: "POST",
    body: JSON.stringify({ versionId, from, to: photo.url, id: photo.id, alt: photo.alt, credit: photo.credit, ...(photo.download ? { download: photo.download } : {}) }),
  })).data;
