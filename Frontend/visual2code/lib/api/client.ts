import { getToken } from "@clerk/nextjs";

const BROWSER_API_PREFIX = "/api";

// Relative URLs only resolve in the browser. Server-side callers (Server
// Components, Server Actions, Route Handlers) talk to the backend directly.
function buildUrl(path: string): string {
  const normalized = path.startsWith("/") ? path : `/${path}`;

  if (typeof window !== "undefined") {
    return `${BROWSER_API_PREFIX}${normalized}`;
  }

  const backendUrl = process.env.BACKEND_URL ?? "http://localhost:3000";
  return `${backendUrl.replace(/\/$/, "")}${normalized}`;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

type ErrorBody = { error?: unknown };

/**
 * Fetch JSON from the Express backend. In the browser this goes through the
 * `/api/*` rewrite in next.config.ts, so requests stay same-origin.
 */
export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await request(path, init);

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

/**
 * Fetch a file (e.g. a ZIP export) from the backend. Going through fetch
 * rather than a plain <a href> sends the session token and lets the page show
 * errors (401, 404) inline instead of navigating to a JSON error body.
 */
export async function apiDownload(path: string): Promise<{ blob: Blob; filename: string | null }> {
  const response = await request(path, { headers: { Accept: "*/*" } });
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? null;
  return { blob: await response.blob(), filename };
}

/**
 * The signed-in user's Clerk session token. It is short-lived (about a
 * minute); Clerk caches and refreshes it, so asking per request is cheap.
 * The token also names the team selected in the organization switcher,
 * which is how the backend knows which workspace a request is for.
 */
async function sessionToken(): Promise<string | null> {
  if (typeof window === "undefined") return null;
  try {
    return await getToken();
  } catch {
    // Clerk not loaded (offline, blocked script): the backend answers 401.
    return null;
  }
}

/** Sends the request with the session token; throws ApiError for non-2xx. */
async function request(path: string, init?: RequestInit): Promise<Response> {
  const token = await sessionToken();
  const response = await fetch(buildUrl(path), {
    ...init,
    headers: {
      Accept: "application/json",
      ...(typeof init?.body === "string" ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });

  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;

    try {
      const body = (await response.json()) as ErrorBody;
      if (typeof body?.error === "string" && body.error) {
        message = body.error;
      }
    } catch {
      // Non-JSON error bodies keep the status-based message.
    }

    throw new ApiError(response.status, message);
  }

  return response;
}
