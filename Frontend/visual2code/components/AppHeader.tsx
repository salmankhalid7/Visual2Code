"use client";

import { OrganizationSwitcher, UserButton } from "@clerk/nextjs";
import Link from "next/link";

/**
 * Top bar for signed-in pages.
 * - The workspace switcher (Clerk Organizations) moves between the personal
 *   workspace and teams, and lets users create teams, invite members and
 *   manage roles. Switching goes back to the dashboard, because a project
 *   only opens inside the workspace it belongs to.
 * - The account menu holds profile, email, connected accounts (Google,
 *   GitHub...), password, security/2FA, active devices and sign-out.
 */
export function AppHeader({ children }: { children?: React.ReactNode }) {
  return (
    <header className="flex flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
      <Link href="/" className="font-semibold tracking-tight">Visual2Code</Link>
      <OrganizationSwitcher
        afterSelectOrganizationUrl="/"
        afterSelectPersonalUrl="/"
        afterCreateOrganizationUrl="/"
        afterLeaveOrganizationUrl="/"
      />
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {children}
        <UserButton />
      </div>
    </header>
  );
}
