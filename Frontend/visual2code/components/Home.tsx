"use client";

import { useAuth } from "@clerk/nextjs";
import { Dashboard } from "./Dashboard";
import { Landing } from "./Landing";

/** "/": the landing page for visitors, the project dashboard once signed in. */
export function Home() {
  const { isLoaded, isSignedIn } = useAuth();
  if (!isLoaded) return null;
  return isSignedIn ? <Dashboard /> : <Landing />;
}
