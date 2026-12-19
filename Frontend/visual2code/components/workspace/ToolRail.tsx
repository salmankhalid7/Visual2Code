"use client";

import { useEffect, useRef, useState } from "react";

/** Simple line icons (24×24, drawn with the text colour). */
const ICONS = {
  chat: "M4 5h16v11H9l-5 4z",
  add: "M4 4h16v16H4zM12 8v8M8 12h8",
  photo: "M4 5h16v14H4zM4 16l4.5-4.5 4 4 3-3L20 17M15.5 9.5h.01",
  files: "M3 7h7l2 2h9v10H3z",
  brand: "M12 3a9 9 0 1 0 0 18c1.2 0 1.6-.9 1.6-1.6 0-1.1-.9-1.4-.9-2.3 0-.8.7-1.4 1.5-1.4h2.2A4.6 4.6 0 0 0 21 11c0-4.4-4-8-9-8zM7.5 11h.01M10 7.5h.01M14.5 7.5h.01",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c2.7 3 2.7 15 0 18M12 3c-2.7 3-2.7 15 0 18",
  bulb: "M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8V16h7.2v-2.2A6 6 0 0 0 12 3z",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  chart: "M5 20V11M11 20V5M17 20v-7M3 20h18",
  inbox: "M4 4h16v16H4zM4 13h5l1.5 2h3L15 13h5",
  note: "M5 4h14v12H9l-4 4zM9 9h6M9 12h4",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",
  spark: "M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9zM19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8z",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  options: "M3 5h5v14H3zM9.5 5h5v14h-5zM16 5h5v14h-5z",
  card: "M3 6h18v12H3zM3 10h18M7 15h4",
  sliders: "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4",
} as const;
export type IconName = keyof typeof ICONS;

export function Icon({ name, className = "size-5" }: { name: IconName; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === "more" ? 3 : 1.7} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d={ICONS[name]} />
    </svg>
  );
}

export type RailItem = {
  id: string;
  label: string;
  /** What it does, shown on hover. */
  hint: string;
  icon: IconName;
  onClick: () => void;
  active?: boolean;
  badge?: number;
  /** "!" or "✓" next to the label (e.g. GitHub backup state). */
  mark?: string;
  disabled?: boolean;
  disabledHint?: string;
};

/**
 * The workspace's tools as a column of labelled icons (a row on small
 * screens). The few rarely used ones sit under "More".
 */
export function ToolRail({ items, more }: { items: RailItem[]; more: RailItem[] }) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const button = (item: RailItem) => (
    <button
      key={item.id}
      type="button"
      onClick={item.onClick}
      disabled={item.disabled}
      title={item.disabled ? item.disabledHint ?? item.hint : item.hint}
      aria-pressed={item.active}
      className={`relative flex w-16 shrink-0 flex-col items-center gap-0.5 rounded-lg px-1 py-1.5 text-[10px] leading-tight disabled:opacity-40 ${item.active
        ? "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300"
        : "text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"}`}
    >
      <Icon name={item.icon} />
      <span className="text-center">{item.label}{item.mark ? ` ${item.mark}` : ""}</span>
      {Boolean(item.badge) && (
        <span className="absolute top-0.5 right-2 rounded-full bg-blue-600 px-1 text-[9px] leading-4 text-white">{item.badge}</span>
      )}
    </button>
  );

  return (
    <nav aria-label="Tools" className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-zinc-200 p-1 lg:flex-col lg:overflow-visible lg:border-r lg:border-b-0 dark:border-zinc-800">
      {items.map(button)}
      {more.length > 0 && (
        <div ref={menuRef} className="relative lg:mt-auto">
          {button({ id: "more", label: "More", hint: "More tools", icon: "more", onClick: () => setOpen((o) => !o), active: open })}
          {open && (
            <div role="menu" className="absolute right-0 top-full z-50 mt-1 w-60 rounded-lg border border-zinc-200 bg-white p-1 shadow-lg lg:right-auto lg:top-auto lg:bottom-0 lg:left-full lg:mt-0 lg:ml-1 dark:border-zinc-700 dark:bg-zinc-900">
              {more.map((item) => (
                <button
                  key={item.id}
                  role="menuitem"
                  type="button"
                  disabled={item.disabled}
                  onClick={() => {
                    setOpen(false);
                    item.onClick();
                  }}
                  className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800"
                >
                  <Icon name={item.icon} className="mt-0.5 size-4 shrink-0 text-zinc-500" />
                  <span>
                    <span className="block">{item.label}{item.mark ? ` ${item.mark}` : ""}</span>
                    <span className="block text-xs text-zinc-500">{item.disabled ? item.disabledHint ?? item.hint : item.hint}</span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </nav>
  );
}

/** Design (edit the site visually) or Code (files and the code editor). */
export function ModeSwitch({ mode, onChange }: { mode: "design" | "code"; onChange: (mode: "design" | "code") => void }) {
  return (
    <div role="radiogroup" aria-label="Workspace mode" className="flex rounded-lg border border-zinc-300 p-0.5 text-sm dark:border-zinc-700">
      {([["design", "Design", "Change your site by clicking on it"], ["code", "Code", "Files and the code editor"]] as const).map(([id, label, hint]) => (
        <button
          key={id}
          role="radio"
          aria-checked={mode === id}
          title={hint}
          onClick={() => onChange(id)}
          className={`rounded-md px-3 py-0.5 ${mode === id ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
