import type { ProjectStatus } from "@/lib/api";

const STYLES: Record<ProjectStatus, string> = {
  DRAFT: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  GENERATING: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  READY: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  FAILED: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
};

export function StatusBadge({ status }: { status: ProjectStatus }) {
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${STYLES[status]}`}>
      {status.toLowerCase()}
    </span>
  );
}
