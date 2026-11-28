"use client";

/** Flat, sorted list of files grouped by folder; edited files are marked. */
export function FileTree({
  paths,
  active,
  modified,
  readOnly,
  onSelect,
}: {
  paths: string[];
  active: string | null;
  modified: Set<string>;
  readOnly: (path: string) => boolean;
  onSelect: (path: string) => void;
}) {
  const sorted = [...paths].sort((a, b) => {
    // src/ first, then by folder depth and name.
    const rank = (p: string) => (p.startsWith("src/") ? 0 : 1);
    return rank(a) - rank(b) || a.localeCompare(b);
  });

  return (
    <nav aria-label="Project files" className="h-full overflow-auto py-2 text-sm">
      <ul>
        {sorted.map((path) => {
          const name = path.split("/").pop();
          const folder = path.slice(0, path.lastIndexOf("/") + 1);
          return (
            <li key={path}>
              <button
                onClick={() => onSelect(path)}
                aria-current={active === path ? "true" : undefined}
                title={path}
                className={`flex w-full items-center gap-1 truncate py-1 pr-2 pl-3 text-left ${active === path
                  ? "bg-zinc-200 dark:bg-zinc-800"
                  : "hover:bg-zinc-100 dark:hover:bg-zinc-900"}`}
              >
                <span className="truncate">
                  {folder && <span className="text-zinc-400">{folder}</span>}
                  <span className={readOnly(path) ? "text-zinc-500" : ""}>{name}</span>
                </span>
                {modified.has(path) && <span className="ml-auto text-amber-600" aria-label="modified">●</span>}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
