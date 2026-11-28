// No "use client" here: lib/api/client.ts imports getSessionUser, and it
// also runs on the server (where it returns null).
import { useSyncExternalStore } from "react";

/**
 * TEMPORARY sign-in stub, matching the backend's X-User-Id stub. The chosen
 * user is kept in localStorage; real authentication replaces this in
 * Milestone 4.
 */
export type SessionUser = { id: number; email: string };

const KEY = "v2c.user";
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedUser: SessionUser | null = null;

function read(): SessionUser | null {
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(KEY);
  } catch {
    // Storage blocked (private mode): behave as signed out.
  }
  if (raw === cachedRaw) return cachedUser;
  cachedRaw = raw;
  try {
    const parsed = raw ? (JSON.parse(raw) as SessionUser) : null;
    cachedUser = parsed && Number.isInteger(parsed.id) ? parsed : null;
  } catch {
    cachedUser = null;
  }
  return cachedUser;
}

export function getSessionUser(): SessionUser | null {
  return typeof window === "undefined" ? null : read();
}

export function setSessionUser(user: SessionUser | null) {
  try {
    if (user) window.localStorage.setItem(KEY, JSON.stringify({ id: user.id, email: user.email }));
    else window.localStorage.removeItem(KEY);
  } catch {
    // Ignore; the session just won't persist.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => event.key === KEY && listener();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** `undefined` while not yet read on the client (first render), then user or null. */
export function useSessionUser(): SessionUser | null | undefined {
  return useSyncExternalStore(subscribe, getSessionUser, () => undefined);
}
