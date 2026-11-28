"use client";

import { useState } from "react";
import { ApiError, createUser, listUsers } from "@/lib/api";
import { setSessionUser } from "@/lib/session";

/**
 * Development sign-in: picks (or creates) a user by email. There is no
 * password yet; real authentication arrives in Milestone 4.
 */
export function SignIn() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      let user;
      try {
        user = await createUser({ email: email.trim() });
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 409) throw err;
        user = (await listUsers()).find((u) => u.email === email.trim().toLowerCase());
        if (!user) throw err;
      }
      setSessionUser({ id: user.id, email: user.email });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mx-auto mt-24 w-full max-w-sm px-4">
      <h1 className="text-2xl font-semibold tracking-tight">Visual2Code</h1>
      <p className="mt-2 text-sm text-zinc-500">Turn screenshots into working React code.</p>
      <form onSubmit={onSubmit} className="mt-8 space-y-3">
        <label className="block text-sm font-medium" htmlFor="email">Email</label>
        <input
          id="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:focus:border-zinc-300"
        />
        <button
          type="submit"
          disabled={pending}
          className="w-full rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {pending ? "Signing in…" : "Continue"}
        </button>
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        <p className="text-xs text-zinc-500">Development sign-in: no password yet.</p>
      </form>
    </div>
  );
}
