import { apiFetch } from "./client";
import type { Job } from "./projects";

type Data<T> = { data: T };

export type BrandColors = { primary: string; secondary: string; accent: string; text: string; background: string; surface: string; button: string; onButton: string };
export type FontPair = { id: string; label: string; heading: string; body: string };
export type BrandKit = { colors: BrandColors; fonts: { id: string; heading: string; body: string }; logo: { assetId: string; url: string | null } | null; updatedAt: string };
export type LogoBrand = { logoAssetId: string; logoUrl: string | null; extracted: { hex: string; share: number }[]; colors: BrandColors; fonts: { id: string; heading: string; body: string } };

export const getBrand = async (projectId: string) =>
  (await apiFetch<Data<{ brand: BrandKit | null; fontPairs: FontPair[] }>>(`/projects/${projectId}/brand`)).data;

/** Colours and fonts suggested from an uploaded logo (not saved). */
export const brandFromLogo = async (projectId: string, assetId: string) =>
  (await apiFetch<Data<LogoBrand>>(`/projects/${projectId}/brand/from-logo`, { method: "POST", body: JSON.stringify({ assetId }) })).data;

export const saveBrand = async (projectId: string, kit: { colors: BrandColors; fonts: { id: string; heading: string; body: string }; logoAssetId?: string | null }) =>
  (await apiFetch<Data<{ brand: BrandKit; fontPairs: FontPair[] }>>(`/projects/${projectId}/brand`, { method: "PUT", body: JSON.stringify(kit) })).data;

export const removeBrand = (projectId: string) => apiFetch<void>(`/projects/${projectId}/brand`, { method: "DELETE" });

/** Restyles the newest version with the saved kit (followed like any generation). */
export const applyBrand = async (projectId: string, ai?: { provider: string; model?: string } | null) =>
  (await apiFetch<Data<Job>>(`/projects/${projectId}/brand/apply`, { method: "POST", body: JSON.stringify(ai ? { ai } : {}) })).data;
