"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { INSERT_ITEMS, type InsertKind } from "@/lib/visualEdit";

/** One element in the page's layer tree (from the preview page). */
export type LayerNode = { id: string; n: string; t: string; h: 0 | 1; c: LayerNode[] };

/** What the page needs to tell where a layer may be dropped. */
export type DropRules = { room: Record<string, string>; movable: string[]; free: string[]; holders: string[] };

const INSERT_TYPE = "application/x-v2c-insert";
const ROW = 26;

/**
 * The editor's left panel: Add (drag new parts onto the page, or click to
 * add after the selection) and Layers (everything on the page as a tree:
 * select, reorder by dragging, hide for now).
 */
export function EditorSidePanel({ tab, onTab, onClose, onInsert, onOpenBlocks, layers, selectedIds, hiddenIds, rules, onSelectLayer, onHoverLayer, onToggleHidden, onMoveLayer, disabled }: {
  tab: "add" | "layers";
  onTab: (tab: "add" | "layers") => void;
  onClose: () => void;
  /** Click on an Add item: add it after the selection (or where the page decides). */
  onInsert: (kind: InsertKind) => void;
  /** Opens the ready-made sections (working contact form, bookings…), when there are any. */
  onOpenBlocks?: () => void;
  layers: LayerNode[];
  selectedIds: string[];
  hiddenIds: string[];
  rules: DropRules;
  onSelectLayer: (id: string, add: boolean) => void;
  onHoverLayer: (id: string | null) => void;
  onToggleHidden: (id: string) => void;
  onMoveLayer: (id: string, target: string, position: "before" | "after" | "inside") => void;
  disabled: string | null;
}) {
  return (
    <aside aria-label="Add and layers" className="absolute inset-y-0 left-0 z-10 flex w-60 max-w-[80%] flex-col border-r border-zinc-200 bg-white text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-950">
      <header className="flex items-center gap-1 border-b border-zinc-200 px-2 py-1.5 dark:border-zinc-800">
        <div role="tablist" aria-label="Panel" className="flex gap-1">
          {(["add", "layers"] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => onTab(t)}
              className={`rounded px-2 py-0.5 text-xs font-medium ${tab === t ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
            >
              {t === "add" ? "Add" : "Layers"}
            </button>
          ))}
        </div>
        <button onClick={onClose} aria-label="Close panel" title="Close" className="ml-auto rounded px-1.5 text-base leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
      </header>
      {disabled && <p className="m-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">{disabled}</p>}
      {tab === "add"
        ? <AddTab onInsert={onInsert} onOpenBlocks={onOpenBlocks} disabled={Boolean(disabled)} />
        : <LayersTab layers={layers} selectedIds={selectedIds} hiddenIds={hiddenIds} rules={rules} onSelect={onSelectLayer} onHover={onHoverLayer} onToggleHidden={onToggleHidden} onMove={onMoveLayer} disabled={Boolean(disabled)} />}
    </aside>
  );
}

function AddTab({ onInsert, onOpenBlocks, disabled }: { onInsert: (kind: InsertKind) => void; onOpenBlocks?: () => void; disabled: boolean }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-2">
      <p className="mb-2 text-xs text-zinc-500">Drag onto the page (a blue line shows where), or click to add after what&apos;s selected.</p>
      <ul className="grid grid-cols-2 gap-1.5">
        {INSERT_ITEMS.map((item) => (
          <li key={item.kind}>
            <button
              type="button"
              draggable={!disabled}
              disabled={disabled}
              title={item.hint}
              onClick={() => onInsert(item.kind)}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "copy";
                event.dataTransfer.setData(INSERT_TYPE, item.kind);
                // The page can read types (not data) while dragging: the name for its label.
                event.dataTransfer.setData(`${INSERT_TYPE}-${encodeURIComponent(item.label.toLowerCase())}`, "1");
              }}
              className="flex w-full cursor-grab flex-col items-center gap-1 rounded-lg border border-zinc-200 px-1 py-2 text-xs hover:border-blue-400 hover:bg-blue-50 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-800 dark:hover:bg-blue-950"
            >
              <span aria-hidden className="text-lg leading-none">{item.icon}</span>
              {item.label}
            </button>
          </li>
        ))}
      </ul>
      {onOpenBlocks && (
        <div className="mt-3 rounded-lg border border-dashed border-zinc-300 p-2 text-xs dark:border-zinc-700">
          <p className="font-medium">Contact form, bookings, menu, reviews…</p>
          <p className="mt-0.5 text-zinc-500">Ready-made sections that really work (messages reach your Inbox).</p>
          <button type="button" onClick={onOpenBlocks} className="mt-1.5 rounded bg-zinc-900 px-2 py-1 text-white dark:bg-zinc-100 dark:text-zinc-900">Add a ready-made section</button>
        </div>
      )}
    </div>
  );
}

type Row = { node: LayerNode; depth: number; open: boolean; parentId: string | null };

function LayersTab({ layers, selectedIds, hiddenIds, rules, onSelect, onHover, onToggleHidden, onMove, disabled }: {
  layers: LayerNode[];
  selectedIds: string[];
  hiddenIds: string[];
  rules: DropRules;
  onSelect: (id: string, add: boolean) => void;
  onHover: (id: string | null) => void;
  onToggleHidden: (id: string) => void;
  onMove: (id: string, target: string, position: "before" | "after" | "inside") => void;
  disabled: boolean;
}) {
  // Opened by hand, plus the way down to whatever is selected.
  const [opened, setOpened] = useState<Set<string>>(() => new Set());
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const [dropAt, setDropAt] = useState<{ id: string; position: "before" | "after" | "inside" } | null>(null);
  const dragged = useRef<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const pathTo = useMemo(() => {
    const parents = new Map<string, string | null>();
    const walk = (list: LayerNode[], parent: string | null) => { for (const n of list) { parents.set(n.id, parent); walk(n.c, n.id); } };
    walk(layers, null);
    const open = new Set<string>();
    for (const id of selectedIds) {
      let p = parents.get(id) ?? null;
      while (p) { open.add(p); p = parents.get(p) ?? null; }
    }
    return open;
  }, [layers, selectedIds]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    const q = query.trim().toLowerCase();
    const matches = (n: LayerNode): boolean => !q || n.n.toLowerCase().includes(q) || n.t.toLowerCase().includes(q) || n.c.some(matches);
    const walk = (list: LayerNode[], depth: number, parentId: string | null) => {
      for (const node of list) {
        if (!matches(node)) continue;
        const open = Boolean(q) || ((opened.has(node.id) || pathTo.has(node.id) || depth === 0) && !closed.has(node.id));
        out.push({ node, depth, open, parentId });
        if (open && node.c.length) walk(node.c, depth + 1, node.id);
      }
    };
    walk(layers, 0, null);
    return out;
  }, [layers, opened, closed, pathTo, query]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // Keep the selected layer in view.
  const first = selectedIds[0];
  useEffect(() => {
    const el = listRef.current;
    if (!el || !first) return;
    const index = rows.findIndex((r) => r.node.id === first);
    if (index < 0) return;
    const top = index * ROW;
    if (top < el.scrollTop || top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = Math.max(0, top - el.clientHeight / 2);
    // Only when the selection changes, not on every tree update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first]);

  const movable = useMemo(() => new Set(rules.movable), [rules]);
  const free = useMemo(() => new Set(rules.free), [rules]);
  const holders = useMemo(() => new Set(rules.holders), [rules]);
  const fits = (dragId: string, room: string) => free.has(dragId) || rules.room[dragId] === room;
  const allowed = (dragId: string, row: Row, position: "before" | "after" | "inside") => {
    if (dragId === row.node.id) return false;
    // Not into itself.
    let p: string | null = row.node.id;
    const parentOf = new Map(rows.map((r) => [r.node.id, r.parentId]));
    while (p) { if (p === dragId) return false; p = parentOf.get(p) ?? null; }
    const id = row.node.id;
    if (position === "inside") return holders.has(id) && fits(dragId, movable.has(id) ? rules.room[id] : id);
    return movable.has(id) && fits(dragId, rules.room[id]);
  };

  const start = Math.max(0, Math.floor(scrollTop / ROW) - 10);
  const end = Math.min(rows.length, Math.ceil((scrollTop + height) / ROW) + 10);
  const selected = new Set(selectedIds);
  const hidden = new Set(hiddenIds);

  if (layers.length === 0) return <p className="p-3 text-xs text-zinc-500">Loading the page&apos;s layers…</p>;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <input
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Find a layer"
        aria-label="Find a layer"
        className="m-2 rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
      />
      <div
        ref={listRef}
        role="tree"
        aria-label="Layers"
        aria-multiselectable
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        onMouseLeave={() => onHover(null)}
        className="relative min-h-0 flex-1 overflow-y-auto"
      >
        <div style={{ height: rows.length * ROW }} className="relative">
          {rows.slice(start, end).map((row, i) => {
            const { node, depth, open } = row;
            const index = start + i;
            const isSel = selected.has(node.id);
            const isHidden = hidden.has(node.id);
            const drop = dropAt?.id === node.id ? dropAt.position : null;
            return (
              <div
                key={node.id}
                role="treeitem"
                aria-selected={isSel}
                aria-expanded={node.c.length ? open : undefined}
                aria-level={depth + 1}
                draggable={!disabled && movable.has(node.id)}
                onDragStart={(event) => { dragged.current = node.id; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", node.n); }}
                onDragEnd={() => { dragged.current = null; setDropAt(null); }}
                onDragOver={(event) => {
                  const d = dragged.current;
                  if (!d) return;
                  const r = event.currentTarget.getBoundingClientRect();
                  const t = (event.clientY - r.top) / r.height;
                  const order: ("before" | "after" | "inside")[] = t < 0.3 ? ["before", "inside"] : t > 0.7 ? ["after", "inside"] : ["inside", t < 0.5 ? "before" : "after"];
                  const position = order.find((p) => allowed(d, row, p));
                  if (!position) { setDropAt(null); return; }
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (dropAt?.id !== node.id || dropAt.position !== position) setDropAt({ id: node.id, position });
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const d = dragged.current;
                  if (d && dropAt) onMove(d, dropAt.id, dropAt.position);
                  dragged.current = null;
                  setDropAt(null);
                }}
                onMouseEnter={() => onHover(node.id)}
                onClick={(event) => onSelect(node.id, event.shiftKey || event.metaKey || event.ctrlKey)}
                style={{ top: index * ROW, height: ROW, paddingLeft: 6 + depth * 12 }}
                className={`group absolute inset-x-0 flex cursor-default items-center gap-1 pr-1 text-xs ${isSel ? "bg-blue-600 text-white" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"} ${node.h || isHidden ? "opacity-50" : ""} ${drop === "inside" ? "ring-2 ring-inset ring-blue-500" : ""}`}
              >
                {drop === "before" && <span aria-hidden className="pointer-events-none absolute inset-x-1 top-0 h-0.5 bg-blue-500" />}
                {drop === "after" && <span aria-hidden className="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 bg-blue-500" />}
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={open ? "Close" : "Open"}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!node.c.length) return;
                    if (open) { setClosed((s) => new Set(s).add(node.id)); setOpened((s) => { const n = new Set(s); n.delete(node.id); return n; }); }
                    else { setOpened((s) => new Set(s).add(node.id)); setClosed((s) => { const n = new Set(s); n.delete(node.id); return n; }); }
                  }}
                  className={`w-3 shrink-0 text-[10px] ${node.c.length ? "" : "invisible"}`}
                >
                  {open ? "▾" : "▸"}
                </button>
                <span className="shrink-0 font-medium">{node.n}</span>
                {node.t && <span className={`truncate ${isSel ? "text-blue-100" : "text-zinc-500"}`}>{node.t}</span>}
                <button
                  type="button"
                  onClick={(event) => { event.stopPropagation(); onToggleHidden(node.id); }}
                  title={isHidden ? "Show it again" : "Hide it for now (not saved; to edit what's behind it)"}
                  aria-label={isHidden ? `Show ${node.n}` : `Hide ${node.n} for now`}
                  aria-pressed={isHidden}
                  className={`ml-auto shrink-0 rounded px-1 ${isHidden ? "" : "invisible group-hover:visible"}`}
                >
                  {isHidden ? "◌" : "◉"}
                </button>
              </div>
            );
          })}
        </div>
      </div>
      <p className="border-t border-zinc-200 px-2 py-1 text-[11px] text-zinc-500 dark:border-zinc-800">Drag to reorder · Shift+click to select several</p>
    </div>
  );
}
