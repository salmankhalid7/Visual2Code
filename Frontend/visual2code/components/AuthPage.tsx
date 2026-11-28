import Link from "next/link";
import { Suspense } from "react";

/**
 * Frame for Clerk's sign-in and sign-up cards. The cards read the URL (their
 * sub-steps live under /sign-in/...), which with Cache Components must happen
 * inside a Suspense boundary so the rest of the page can still be prerendered.
 */
export function AuthPage({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex flex-1 flex-col items-center gap-8 px-4 py-12">
      <Link href="/" className="text-lg font-semibold tracking-tight">Visual2Code</Link>
      <Suspense fallback={<p className="text-sm text-zinc-500">Loading…</p>}>{children}</Suspense>
    </main>
  );
}
