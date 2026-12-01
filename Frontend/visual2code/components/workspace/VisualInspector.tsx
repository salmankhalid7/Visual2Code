"use client";

import { useState } from "react";
import {
  attrValue,
  classesOf,
  CLASS_GROUPS,
  currentInGroup,
  setInGroup,
  SWATCHES,
  type ClassGroup,
  type Edit,
  type EditStack,
  type SourceElement,
} from "@/lib/visualEdit";

const field = "w-full rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900";
const button = "rounded border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";

type Props = {
  element: SourceElement;
  stack: EditStack;
  /** Why edits can't be made right now (no permission, AI running…), if so. */
  disabledReason: string | null;
  /** Why the AI can't be asked right now (unsaved edits…), if so. */
  askBlockedReason: string | null;
  /** Uploaded site images, offered for <img> sources. */
  images: { url: string; label: string }[];
  onEdit: (edit: Edit) => void;
  onAskAi: (request: string) => Promise<boolean>;
  error: string | null;
  onClose: () => void;
};

/**
 * The selected element's settings: its text, look (common Tailwind
 * classes), image or link, and actions. Every change is written straight
 * into the code as an unsaved edit, like typing in the editor.
 */
export function VisualInspector({ element, stack, disabledReason, askBlockedReason, images, onEdit, onAskAi, error, onClose }: Props) {
  const disabled = Boolean(disabledReason);
  const classes = classesOf(element, stack);
  const [text, setText] = useState(element.text?.value ?? "");
  // The box starts again from the code whenever the code's classes change
  // (a swatch here, an AI edit, the code editor), so it can never put an
  // older list back when it loses focus.
  const classLine = classes?.join(" ") ?? "";
  const [request, setRequest] = useState("");
  const [asking, setAsking] = useState(false);
  const setGroup = (group: ClassGroup, value: string) => {
    if (classes) onEdit({ type: "classes", value: setInGroup(classes, group, value).join(" ") });
  };

  const attrField = (name: string, label: string, placeholder: string) => {
    const value = attrValue(element, name);
    if (value === null) return <p className="text-xs text-zinc-500">{label}: set in code.</p>;
    return (
      <label className="block space-y-0.5">
        <span className="text-xs text-zinc-500">{label}</span>
        <input
          key={`${element.id}-${name}-${value ?? ""}`}
          defaultValue={value ?? ""}
          disabled={disabled}
          placeholder={placeholder}
          onBlur={(event) => event.target.value !== (value ?? "") && onEdit({ type: "attr", name, value: event.target.value || null })}
          onKeyDown={(event) => event.key === "Enter" && (event.target as HTMLInputElement).blur()}
          className={field}
        />
      </label>
    );
  };

  async function ask() {
    if (!request.trim()) return;
    setAsking(true);
    const where = `the <${element.tag}> in ${element.file} (line ${element.line}${element.text ? `, "${element.text.value.slice(0, 60)}"` : ""})`;
    if (await onAskAi(`Change ${where}: ${request.trim()}`)) setRequest("");
    setAsking(false);
  }

  return (
    <aside aria-label="Selected element" className="absolute inset-y-0 right-0 z-10 flex w-72 max-w-full flex-col border-l border-zinc-200 bg-white text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-950">
      <header className="flex items-center gap-2 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
        <code className="rounded bg-blue-600 px-1.5 text-xs text-white">&lt;{element.tag}&gt;</code>
        <span className="truncate font-mono text-xs text-zinc-500" title={`${element.file}:${element.line}`}>{element.file}:{element.line}</span>
        <button onClick={onClose} aria-label="Deselect" className="ml-auto rounded px-1.5 text-base leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
        {disabledReason && <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">{disabledReason}</p>}
        {error && <p role="alert" className="text-xs text-red-700 dark:text-red-400">{error}</p>}

        {element.text && (
          <label className="block space-y-0.5">
            <span className="text-xs font-medium">Text</span>
            <textarea
              rows={3}
              value={text}
              disabled={disabled}
              onChange={(event) => {
                setText(event.target.value);
                onEdit({ type: "text", value: event.target.value });
              }}
              className={field}
            />
          </label>
        )}

        {element.tag === "img" && (
          <section className="space-y-2">
            <h3 className="text-xs font-medium">Image</h3>
            {images.length > 0 && attrValue(element, "src") !== null && (
              <select
                aria-label="Use an uploaded image"
                disabled={disabled}
                value={images.some((i) => i.url === attrValue(element, "src")) ? attrValue(element, "src") ?? "" : ""}
                onChange={(event) => event.target.value && onEdit({ type: "attr", name: "src", value: event.target.value })}
                className={field}
              >
                <option value="">Use an uploaded image…</option>
                {images.map((image) => <option key={image.url} value={image.url}>{image.label}</option>)}
              </select>
            )}
            {attrField("src", "Address", "https://… or /assets/…")}
            {attrField("alt", "Description (alt text)", "What the image shows")}
          </section>
        )}

        {element.tag === "a" && (
          <section className="space-y-2">
            <h3 className="text-xs font-medium">Link</h3>
            {attrField("href", "Goes to", "https://… or /page")}
          </section>
        )}

        <section className="space-y-2">
          <h3 className="text-xs font-medium">Look</h3>
          {classes === null ? (
            <p className="text-xs text-zinc-500">This element&apos;s classes are worked out in code: change them in the code, or ask the AI below.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                {(["fontSize", "fontWeight", "textAlign", "padding", "rounded"] as const).map((group) => (
                  <label key={group} className="block space-y-0.5">
                    <span className="text-xs text-zinc-500">{CLASS_GROUPS[group].label}</span>
                    <select
                      value={currentInGroup(classes, group)}
                      disabled={disabled}
                      onChange={(event) => setGroup(group, event.target.value)}
                      className={field}
                    >
                      <option value="">—</option>
                      {[...new Set([currentInGroup(classes, group), ...CLASS_GROUPS[group].options].filter(Boolean))].map((option) => (
                        <option key={option} value={option}>{option}</option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              {(["textColor", "background"] as const).map((group) => {
                const prefix = group === "textColor" ? "text" : "bg";
                const current = currentInGroup(classes, group);
                return (
                  <div key={group} className="space-y-1">
                    <span className="text-xs text-zinc-500">{CLASS_GROUPS[group].label}{current ? `: ${current}` : ""}</span>
                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => setGroup(group, "")}
                        title="None"
                        aria-label={`No ${CLASS_GROUPS[group].label.toLowerCase()}`}
                        aria-pressed={!current}
                        className={`size-5 rounded border text-[10px] leading-none ${!current ? "ring-2 ring-blue-600" : ""} border-zinc-300 dark:border-zinc-700`}
                      >
                        ∅
                      </button>
                      {SWATCHES.map(([suffix, css]) => {
                        const value = `${prefix}-${suffix}`;
                        return (
                          <button
                            key={suffix}
                            type="button"
                            disabled={disabled}
                            onClick={() => setGroup(group, value)}
                            title={value}
                            aria-label={value}
                            aria-pressed={current === value}
                            style={{ background: css }}
                            className={`size-5 rounded border border-zinc-300 disabled:opacity-40 dark:border-zinc-700 ${current === value ? "ring-2 ring-blue-600 ring-offset-1" : ""}`}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })}
              <label className="block space-y-0.5">
                <span className="text-xs text-zinc-500">All classes</span>
                <textarea
                  key={classLine}
                  rows={2}
                  defaultValue={classLine}
                  disabled={disabled}
                  onBlur={(event) => event.target.value !== classLine && onEdit({ type: "classes", value: event.target.value })}
                  className={`${field} font-mono`}
                />
              </label>
            </>
          )}
        </section>

        <section className="flex flex-wrap gap-2">
          <button className={button} disabled={disabled || !element.removable} onClick={() => onEdit({ type: "duplicate" })} title={element.removable ? "Add a copy right after it" : "The outermost element of a component: copy it in the code"}>
            Duplicate
          </button>
          <button className={`${button} text-red-700 dark:text-red-400`} disabled={disabled || !element.removable} onClick={() => onEdit({ type: "delete" })} title={element.removable ? "Remove it from the code" : "The outermost element of a component: delete it in the code"}>
            Delete
          </button>
        </section>

        <section className="space-y-1">
          <label htmlFor="inspector-ask" className="text-xs font-medium">Ask the AI about this element</label>
          <textarea
            id="inspector-ask"
            rows={2}
            value={request}
            placeholder="e.g. make this a two-column grid"
            onChange={(event) => setRequest(event.target.value)}
            className={field}
          />
          <button className={button} disabled={Boolean(askBlockedReason) || asking || !request.trim()} onClick={() => void ask()} title={askBlockedReason ?? undefined}>
            {asking ? "Sending…" : "Ask the AI"}
          </button>
          {askBlockedReason && <p className="text-xs text-zinc-500">{askBlockedReason}</p>}
        </section>
      </div>
    </aside>
  );
}
