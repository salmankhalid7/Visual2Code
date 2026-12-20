"use client";

import { useEffect, useRef, useState } from "react";
import type { StockPhoto } from "@/lib/api";
import {
  attrValue,
  buildLink,
  classesOf,
  CLASS_GROUPS,
  colorOfClass,
  hexClass,
  LINK_KINDS,
  linkProblem,
  mapAddress,
  mapEmbed,
  parseLink,
  readGroup,
  setShownOn,
  shownOn,
  SWATCHES,
  videoEmbed,
  type ClassGroup,
  type Scope,
  type Edit,
  type EditStack,
  type LinkKind,
  type SourceElement,
} from "@/lib/visualEdit";

const field = "w-full rounded border border-zinc-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900";
const button = "rounded border border-zinc-300 px-2 py-1 text-xs hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";
const heading = "text-xs font-semibold uppercase tracking-wide text-zinc-500";

/** Which part of the panel to open and focus (from the page's toolbar). */
export type InspectorFocus = { section: "image" | "link" | "ask"; n: number };

/** Plain words for the style choices; anything else shows as written. */
const WORDS: Record<string, string> = {
  "text-xs": "Tiny", "text-sm": "Small", "text-base": "Normal", "text-lg": "Large", "text-xl": "Larger", "text-2xl": "Big",
  "text-3xl": "Bigger", "text-4xl": "Huge", "text-5xl": "Huger", "text-6xl": "Giant",
  "font-light": "Light", "font-normal": "Normal", "font-medium": "Medium", "font-semibold": "Semi-bold", "font-bold": "Bold", "font-extrabold": "Extra bold",
  "text-left": "Left", "text-center": "Center", "text-right": "Right",
  "p-0": "None", "p-1": "Tiny", "p-2": "Small", "p-3": "Small+", "p-4": "Medium", "p-6": "Medium+", "p-8": "Large", "p-10": "Large+", "p-12": "Huge", "p-16": "Huge+",
  "rounded-none": "Square", "rounded-sm": "Slight", rounded: "Small", "rounded-md": "Medium", "rounded-lg": "Rounded", "rounded-xl": "More rounded", "rounded-2xl": "Very rounded", "rounded-full": "Pill / circle",
  "mb-0": "None", "mb-2": "Tiny", "mb-4": "Small", "mb-6": "Medium", "mb-8": "Large", "mb-12": "Larger", "mb-16": "Huge", "mb-24": "Huge+",
  "shadow-none": "None", "shadow-sm": "Soft", shadow: "Small", "shadow-md": "Medium", "shadow-lg": "Large", "shadow-xl": "Larger", "shadow-2xl": "Huge",
  "mt-0": "None", "mt-2": "Tiny", "mt-4": "Small", "mt-6": "Medium", "mt-8": "Large", "mt-12": "Larger", "mt-16": "Huge", "mt-24": "Huge+",
  "border-0": "None", border: "Thin", "border-2": "Medium", "border-4": "Thick",
  "flex-row": "Side by side", "flex-col": "Stacked", "flex-row-reverse": "Side by side (reversed)", "flex-col-reverse": "Stacked (reversed)",
  "gap-0": "None", "gap-2": "Tiny", "gap-4": "Small", "gap-6": "Medium", "gap-8": "Large", "gap-12": "Larger", "gap-16": "Huge",
  "items-start": "Top / start", "items-center": "Middle", "items-end": "Bottom / end", "items-stretch": "Fill", "items-baseline": "Text line",
  "justify-start": "Start", "justify-center": "Centre", "justify-end": "End", "justify-between": "Spread out", "justify-around": "Even space", "justify-evenly": "Even space",
  "grid-cols-1": "1", "grid-cols-2": "2", "grid-cols-3": "3", "grid-cols-4": "4", "grid-cols-5": "5", "grid-cols-6": "6",
};
const LABELS: Partial<Record<ClassGroup, string>> = { fontSize: "Text size" };
const groupLabel = (group: ClassGroup) => LABELS[group] ?? CLASS_GROUPS[group].label;

/** One look setting as a dropdown, for the screens being edited. */
function GroupSelect({ group, classesList, scope, disabled, onPick }: {
  group: ClassGroup; classesList: (string[] | null)[]; scope: Scope; disabled: boolean; onPick: (group: ClassGroup, value: string) => void;
}) {
  const values = classesList.map((c) => (c ? readGroup(c, group, scope) : { value: "", inherited: false }));
  const same = values.every((v) => v.value === values[0].value);
  const current = same ? values[0].value : "";
  const inherited = values.length === 1 && values[0].inherited && scope === "phone";
  const options = [...new Set([current, ...CLASS_GROUPS[group].options].filter(Boolean))];
  return (
    <label className="block space-y-0.5">
      <span className="text-xs text-zinc-500">{groupLabel(group)}{inherited && current ? " (as computers)" : ""}</span>
      <select value={same ? current : "\u0000"} disabled={disabled} onChange={(event) => onPick(group, event.target.value)} className={field}>
        {!same && <option value={"\u0000"} disabled>Mixed</option>}
        <option value="">Default</option>
        {options.map((option) => <option key={option} value={option}>{word(option)}</option>)}
      </select>
    </label>
  );
}
const word = (value: string) => WORDS[value] ?? value;

/** One-tap requests for the selected part, by what it is. */
export function quickAsks(tag: string): string[] {
  const t = tag.toLowerCase();
  if (t === "img" || t === "picture" || t === "video" || t === "svg") return ["Make it bigger", "Rounded corners", "Add a soft shadow", "Fit it nicely on phones"];
  if (t === "a" || t === "button") return ["Make it stand out", "Rewrite the words to be more inviting", "Add an arrow icon", "Make it bigger on phones"];
  if (/^h[1-6]$/.test(t)) return ["Make it more catchy", "Bigger and bolder", "Shorter", "Add a highlight colour to a key word"];
  if (["p", "span", "li", "blockquote", "label", "small", "strong", "em"].includes(t)) return ["Shorter and clearer", "Friendlier tone", "Easier to read", "Fix spelling and grammar"];
  if (["nav", "header"].includes(t)) return ["Cleaner and simpler", "Make it stick to the top", "Better on phones", "Add a call-to-action button"];
  if (t === "footer") return ["Cleaner and simpler", "Add social links", "Add contact details", "Better on phones"];
  if (t === "form" || t === "input" || t === "textarea" || t === "select") return ["Cleaner fields", "Clearer labels", "Friendlier button", "Better on phones"];
  return ["Make it look more premium", "More space inside", "Better on phones", "Add a subtle animation"];
}

type Props = {
  element: SourceElement;
  stack: EditStack;
  /** Which screens look changes apply to (phones only on a phone-sized preview). */
  scope: Scope;
  /** Its text has bold, links or colours in it (typed on the page). */
  rich: boolean;
  /** Its plain name ("Heading") and the boxes around it, outermost first. */
  name: string;
  trail: { id: string; name: string }[];
  canMove: { up: boolean; down: boolean };
  onSelect: (id: string) => void;
  /** Why edits can't be made right now (no permission, AI running…), if so. */
  disabledReason: string | null;
  /** Why the AI can't be asked right now (unsaved edits…), if so. */
  askBlockedReason: string | null;
  /** The site's uploaded images: the address to use, a name, and a picture to show. */
  images: { url: string; label: string; preview: string | null }[];
  /** A picture for an image address (uploaded images and web addresses), when one can be shown. */
  resolveImage: (src: string) => string | null;
  media?: {
    upload: (file: File) => Promise<string>;
    search: (query: string, size: { width: number | null; height: number | null }) => Promise<StockPhoto[]>;
    /** Credits a picked photo; for one that must be copied (Pixabay), returns the project copy's address. */
    used: (photo: StockPhoto) => Promise<string | null>;
  };
  brandColors: string[];
  /** The site's pages, offered for links. */
  routes: string[];
  focus: InspectorFocus | null;
  onEdit: (edit: Edit | Edit[]) => boolean;
  /** A look setting, on the screens being edited. */
  onStyle: (group: ClassGroup, value: string) => void;
  /** How many others looked like it before the last look change (offered to change them too). */
  similarCount: number;
  onApplySimilar: () => void;
  onCopyStyle: () => void;
  onPasteStyle: () => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  /** Starts typing in the page itself. */
  onStartTyping: () => void;
  onAskAi: (request: string) => Promise<boolean>;
  /** "3 options" for the selected part. */
  onOptions?: (request: string) => void;
  /** Opens this element in the code editor, when there is one. */
  onShowCode?: () => void;
  error: string | null;
  onClose: () => void;
};

/**
 * The selected element's settings, in plain words: its text, photo, link,
 * look and place on the page. Every change is written straight into the
 * code as an unsaved edit, like typing in the code editor.
 */
export function VisualInspector(props: Props) {
  const { element, stack, scope, name, trail, canMove, onSelect, disabledReason, askBlockedReason, onEdit, onStyle, onAskAi, error, onClose, focus } = props;
  const disabled = Boolean(disabledReason);
  const classes = classesOf(element, stack);
  const [text, setText] = useState(element.text?.value ?? "");
  const [request, setRequest] = useState("");
  const [asking, setAsking] = useState(false);
  const imageRef = useRef<HTMLElement>(null);
  const linkRef = useRef<HTMLElement>(null);
  const askRef = useRef<HTMLElement>(null);

  // The page's toolbar asked for a section: show it and put the cursor there.
  useEffect(() => {
    if (!focus) return;
    const target = { image: imageRef, link: linkRef, ask: askRef }[focus.section].current;
    if (!target) return;
    target.scrollIntoView({ block: "start", behavior: "smooth" });
    target.querySelector<HTMLElement>("input, textarea, select, button")?.focus();
  }, [focus]);

  const shown = classes ? shownOn(classes) : null;
  const layout = classes ? layoutOf(classes) : null;

  async function ask(quick?: string) {
    const wanted = (quick ?? request).trim();
    if (!wanted) return;
    setAsking(true);
    const where = `the ${name.toLowerCase()} (<${element.tag}> in ${element.file}, line ${element.line}${element.text ? `, "${element.text.value.slice(0, 60)}"` : ""})`;
    const sent = await onAskAi(`Change only ${where}: ${wanted}. Leave the rest of the site exactly as it is.`);
    if (sent && !quick) setRequest("");
    setAsking(false);
  }

  return (
    <aside aria-label={`Selected: ${name}`} className="absolute inset-y-0 right-0 z-10 flex w-80 max-w-full flex-col border-l border-zinc-200 bg-white text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-950">
      <header className="border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
        <div className="flex items-center gap-2">
          <h2 className="font-semibold">{name}</h2>
          <button onClick={onClose} aria-label="Close" title="Close (Esc)" className="ml-auto rounded px-1.5 text-base leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>
        {trail.length > 0 && (
          <nav aria-label="Inside" className="mt-0.5 flex flex-wrap items-center gap-0.5 text-xs text-zinc-500">
            <span>Inside:</span>
            {trail.map((item, index) => (
              <span key={item.id} className="flex items-center gap-0.5">
                {index > 0 && <span aria-hidden>›</span>}
                <button onClick={() => onSelect(item.id)} className="rounded px-1 underline-offset-2 hover:bg-zinc-100 hover:underline dark:hover:bg-zinc-800">{item.name}</button>
              </span>
            ))}
          </nav>
        )}
      </header>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3">
        {disabledReason && <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">{disabledReason}</p>}
        {error && <p role="alert" className="rounded bg-red-50 px-2 py-1 text-xs text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}

        <section ref={askRef} className="space-y-1.5 rounded-lg bg-violet-50 p-2 dark:bg-violet-950/40">
          <label htmlFor="inspector-ask" className={heading}>✦ Ask the AI about this {name.toLowerCase()}</label>
          <div className="flex flex-wrap gap-1">
            {quickAsks(element.tag).map((quick) => (
              <button
                key={quick}
                type="button"
                disabled={Boolean(askBlockedReason) || asking}
                onClick={() => void ask(quick)}
                title={askBlockedReason ?? `Ask the AI: ${quick}`}
                className="rounded-full border border-violet-200 bg-white px-2 py-0.5 text-xs hover:border-violet-400 disabled:opacity-40 dark:border-violet-800 dark:bg-zinc-900"
              >
                {quick}
              </button>
            ))}
          </div>
          <textarea
            id="inspector-ask"
            rows={2}
            value={request}
            placeholder="Or say anything, e.g. make this a two-column grid with icons"
            onChange={(event) => setRequest(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void ask();
            }}
            className={field}
          />
          <button className={button} disabled={Boolean(askBlockedReason) || asking || !request.trim()} onClick={() => void ask()} title={askBlockedReason ?? undefined}>
            {asking ? "Sending…" : "Ask the AI"}
          </button>
          {props.onOptions && (
            <button
              type="button"
              disabled={Boolean(askBlockedReason)}
              onClick={() => props.onOptions?.(`Redesign the ${name.toLowerCase()} (<${element.tag}> in ${element.file}, line ${element.line}${element.text ? `, "${element.text.value.slice(0, 60)}"` : ""})${request.trim() ? `: ${request.trim()}` : ""}. Change only this part; leave the rest of the site exactly as it is.`)}
              className="ml-1 text-xs font-medium text-violet-700 underline disabled:opacity-40 dark:text-violet-300"
              title="See three different designs for this part side by side, then pick one"
            >
              Or show me 3 options
            </button>
          )}
          {askBlockedReason && <p className="text-xs text-zinc-500">{askBlockedReason}</p>}
          <p className="text-xs text-zinc-500">Only this part changes; the rest of the site stays as it is.</p>
        </section>

        {element.text ? (
          <section className="space-y-1">
            <label htmlFor="inspector-text" className={heading}>Text</label>
            <textarea
              id="inspector-text"
              rows={3}
              value={text}
              disabled={disabled}
              onChange={(event) => {
                setText(event.target.value);
                onEdit({ type: "text", value: event.target.value });
              }}
              className={field}
            />
            <p className="text-xs text-zinc-500">
              Or{" "}
              <button type="button" disabled={disabled} onClick={props.onStartTyping} className="underline hover:text-zinc-900 disabled:no-underline dark:hover:text-zinc-100">type on the page</button>
              {" "}(double-click the text).
            </p>
          </section>
        ) : props.rich ? (
          <section className="space-y-1">
            <h3 className={heading}>Text</h3>
            <p className="text-xs text-zinc-500">It has bold words, links or colours.</p>
            <button type="button" className={button} disabled={disabled} onClick={props.onStartTyping}>✎ Type on the page</button>
            <p className="text-xs text-zinc-500">Select words while typing to make them bold, italic, a link or a colour.</p>
          </section>
        ) : element.tag !== "img" && element.tag !== "iframe" && (
          <p className="text-xs text-zinc-500">
            Its text is mixed with other parts. Click the words themselves to change them, or ask the AI below.
          </p>
        )}

        {props.similarCount > 0 && (
          <p role="status" className="flex items-center gap-2 rounded bg-blue-50 px-2 py-1.5 text-xs text-blue-900 dark:bg-blue-950 dark:text-blue-200">
            <span>{props.similarCount} more {props.similarCount === 1 ? "looks" : "look"} like this one did.</span>
            <button type="button" disabled={disabled} onClick={props.onApplySimilar} className="ml-auto shrink-0 rounded bg-blue-600 px-2 py-0.5 font-medium text-white hover:bg-blue-700">Change them too</button>
          </p>
        )}

        {element.tag === "iframe" && <EmbedSection element={element} disabled={disabled} onEdit={onEdit} />}

        {element.tag === "img" && (
          <section ref={imageRef} className="space-y-2">
            <h3 className={heading}>Photo</h3>
            <ImageSection {...props} disabled={disabled} />
          </section>
        )}

        {element.tag === "a" && (
          <section ref={linkRef} className="space-y-2">
            <h3 className={heading}>When clicked</h3>
            <LinkSection element={element} routes={props.routes} disabled={disabled} onEdit={onEdit} />
          </section>
        )}

        <section className="space-y-2">
          <h3 className={heading}>Look{scope === "phone" && <span className="ml-1 rounded bg-amber-100 px-1 normal-case tracking-normal text-amber-900 dark:bg-amber-900 dark:text-amber-100">phones only</span>}</h3>
          {classes === null ? (
            <p className="text-xs text-zinc-500">Its look is worked out in code: ask the AI below, or change it in the code.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                {(["fontSize", "fontWeight", "textAlign", "padding", "spaceAbove", "spaceBelow", "rounded", "shadow", "borderWidth"] as const).map((group) => (
                  <GroupSelect key={group} group={group} classesList={[classes]} scope={scope} disabled={disabled} onPick={onStyle} />
                ))}
              </div>
              {(["textColor", "background", "borderColor"] as const).map((group) => (
                <ColorRow
                  key={group}
                  label={groupLabel(group)}
                  prefix={group === "textColor" ? "text" : group === "background" ? "bg" : "border"}
                  current={readGroup(classes, group, scope).value}
                  brandColors={props.brandColors}
                  disabled={disabled}
                  onPick={(value) => onStyle(group, value)}
                />
              ))}
              <div className="flex flex-wrap gap-1.5">
                <button className={button} disabled={disabled} onClick={props.onCopyStyle} title="Copy its look (Ctrl+Alt+C)">Copy style</button>
                <button className={button} disabled={disabled} onClick={props.onPasteStyle} title="Give it a copied look (Ctrl+Alt+V)">Paste style</button>
              </div>
            </>
          )}
        </section>

        {classes !== null && layout && (
          <section className="space-y-2">
            <h3 className={heading}>Layout of what&apos;s inside</h3>
            <div className="grid grid-cols-2 gap-2">
              {(layout === "grid" ? ["columns", "gap", "alignItems"] as const : ["direction", "gap", "alignItems", "justify"] as const).map((group) => (
                <GroupSelect key={group} group={group} classesList={[classes]} scope={scope} disabled={disabled} onPick={onStyle} />
              ))}
            </div>
            {scope === "all" && (
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={stacksOnPhones(classes, layout)}
                  onChange={(event) => onEdit({ type: "classes", value: setStackOnPhones(classes, layout, event.target.checked).join(" ") })}
                />
                Stack on phones (one under the other)
              </label>
            )}
          </section>
        )}

        {shown && (
          <section className="space-y-1">
            <h3 className={heading}>Show on</h3>
            <div className="flex gap-4 text-xs">
              {(["phone", "computer"] as const).map((device) => (
                <label key={device} className="flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    disabled={disabled || (shown[device] && !shown[device === "phone" ? "computer" : "phone"])}
                    checked={shown[device]}
                    onChange={(event) => onEdit({ type: "classes", value: setShownOn(classes!, device, event.target.checked).join(" ") })}
                  />
                  {device === "phone" ? "Phones" : "Tablets & computers"}
                </label>
              ))}
            </div>
            {(!shown.phone || !shown.computer) && <p className="text-xs text-zinc-500">Hidden on {shown.phone ? "tablets and computers" : "phones"}. Switch the preview size to see it.</p>}
          </section>
        )}

        <section className="space-y-2">
          <h3 className={heading}>Arrange</h3>
          <div className="flex flex-wrap gap-1.5">
            <button className={button} disabled={disabled || !canMove.up} onClick={() => onEdit({ type: "move", direction: "up" })} title="Swap with the one before it (Alt+↑)">↑ Move up</button>
            <button className={button} disabled={disabled || !canMove.down} onClick={() => onEdit({ type: "move", direction: "down" })} title="Swap with the one after it (Alt+↓)">↓ Move down</button>
            <button className={button} disabled={disabled || !element.removable} onClick={props.onCopy} title="Copy it, to paste on any page (Ctrl+C)">Copy</button>
            <button className={button} disabled={disabled || !element.removable} onClick={props.onCut} title="Cut it, to paste somewhere else (Ctrl+X)">Cut</button>
            <button className={button} disabled={disabled} onClick={props.onPaste} title="Paste what you copied after this (Ctrl+V)">Paste after</button>
            <button className={button} disabled={disabled || !element.removable} onClick={() => onEdit({ type: "duplicate" })} title={element.removable ? "Add a copy right after it (Ctrl+D)" : "This one holds a whole part of the site: copy it in the code"}>Duplicate</button>
            <button
              className={`${button} text-red-700 dark:text-red-400`}
              disabled={disabled || !element.removable}
              onClick={() => onEdit({ type: "delete" })}
              title={element.removable ? "Remove it (Delete). Undo with Ctrl+Z." : "This one holds a whole part of the site: delete it in the code"}
            >
              Delete
            </button>
          </div>
          {!canMove.up && !canMove.down && element.removable && (
            <p className="text-xs text-zinc-500">It can&apos;t be moved here: it&apos;s alone, or the code decides the order (ask the AI to move it).</p>
          )}
        </section>


        <details className="rounded border border-zinc-200 px-2 py-1 dark:border-zinc-800">
          <summary className="cursor-pointer text-xs text-zinc-500">Advanced (code)</summary>
          <div className="mt-2 space-y-2">
            <p className="flex items-center gap-2 font-mono text-xs text-zinc-500">
              &lt;{element.tag}&gt; · {element.file}:{element.line}
              {props.onShowCode && (
                <button type="button" onClick={props.onShowCode} className="ml-auto font-sans text-blue-700 underline dark:text-blue-400">View in code</button>
              )}
            </p>
            {classes !== null && (
              <label className="block space-y-0.5">
                <span className="text-xs text-zinc-500">All classes</span>
                <textarea
                  key={classes.join(" ")}
                  rows={2}
                  defaultValue={classes.join(" ")}
                  disabled={disabled}
                  onBlur={(event) => event.target.value !== classes.join(" ") && onEdit({ type: "classes", value: event.target.value })}
                  className={`${field} font-mono`}
                />
              </label>
            )}
            {element.tag === "img" && <AttrField element={element} name="src" label="Image address" placeholder="https://… or /assets/…" disabled={disabled} onEdit={onEdit} />}
            {element.tag === "a" && <AttrField element={element} name="href" label="Link address" placeholder="https://… or /page" disabled={disabled} onEdit={onEdit} />}
          </div>
        </details>
      </div>
    </aside>
  );
}

function AttrField({ element, name, label, placeholder, disabled, onEdit }: {
  element: SourceElement; name: string; label: string; placeholder: string; disabled: boolean; onEdit: Props["onEdit"];
}) {
  const value = attrValue(element, name);
  if (value === null) return <p className="text-xs text-zinc-500">{label}: worked out in code.</p>;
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
}

/** Text or background colour: brand colours, a few swatches, any colour. */
function ColorRow({ label, prefix, current, brandColors, disabled, onPick }: {
  label: string; prefix: "text" | "bg" | "border"; current: string; brandColors: string[]; disabled: boolean; onPick: (value: string) => void;
}) {
  const shown = current ? colorOfClass(current) : null;
  const swatch = (value: string, css: string, title: string) => (
    <button
      key={value}
      type="button"
      disabled={disabled}
      onClick={() => onPick(value)}
      title={title}
      aria-label={title}
      aria-pressed={current === value}
      style={{ background: css }}
      className={`size-6 rounded-full border border-zinc-300 disabled:opacity-40 dark:border-zinc-700 ${current === value ? "ring-2 ring-blue-600 ring-offset-1" : ""}`}
    />
  );
  return (
    <div className="space-y-1">
      <span className="text-xs text-zinc-500">{label}{current ? "" : ": default"}</span>
      {brandColors.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="w-12 text-[10px] uppercase text-zinc-500">Brand</span>
          {[...new Set(brandColors.map((c) => c.toLowerCase()))].map((hex) => swatch(hexClass(prefix, hex), hex, `Brand colour ${hex}`))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onPick("")}
          title="Default"
          aria-label={`Default ${label.toLowerCase()}`}
          aria-pressed={!current}
          className={`size-6 rounded-full border border-zinc-300 text-[10px] leading-none dark:border-zinc-700 ${!current ? "ring-2 ring-blue-600" : ""}`}
        >
          ∅
        </button>
        {SWATCHES.map(([suffix, css]) => swatch(`${prefix}-${suffix}`, css, `${prefix}-${suffix}`))}
        <label title="Any colour" className={`relative size-6 cursor-pointer overflow-hidden rounded-full border border-zinc-300 dark:border-zinc-700 ${disabled ? "pointer-events-none opacity-40" : ""}`}
          style={{ background: "conic-gradient(red, yellow, lime, cyan, blue, magenta, red)" }}>
          <span className="sr-only">Pick any {label.toLowerCase()}</span>
          <input
            type="color"
            disabled={disabled}
            value={shown && /^#[0-9a-f]{6}$/i.test(shown) ? shown : "#2563eb"}
            onChange={(event) => onPick(hexClass(prefix, event.target.value))}
            className="absolute inset-0 cursor-pointer opacity-0"
          />
        </label>
      </div>
    </div>
  );
}

/** Replace a photo: upload one, pick a free stock photo, or one already uploaded; and describe it. */
function ImageSection({ element, images, resolveImage, media, onEdit, disabled }: Props & { disabled: boolean }) {
  const src = attrValue(element, "src");
  const alt = attrValue(element, "alt");
  const picture = src ? resolveImage(src) : null;
  const fileRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<"free" | "mine">("free");
  const [query, setQuery] = useState(alt ?? "");
  const [photos, setPhotos] = useState<StockPhoto[] | null>(null);
  const [busy, setBusy] = useState<"upload" | "search" | "copy" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const computed = src === null;

  const applyImage = (url: string, description?: string) => {
    const changes: Edit[] = [{ type: "attr", name: "src", value: url }];
    if (description && !alt && attrValue(element, "alt") !== null) changes.push({ type: "attr", name: "alt", value: description });
    onEdit(changes);
  };

  async function upload(file: File | undefined) {
    if (!file || !media) return;
    if (!/^image\//.test(file.type)) return setProblem("Pick a photo (JPG, PNG, WebP or GIF).");
    setBusy("upload");
    setProblem(null);
    try {
      applyImage(await media.upload(file), file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " "));
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't upload that photo");
    } finally {
      setBusy(null);
    }
  }

  async function pick(photo: StockPhoto) {
    if (!media) return;
    const description = photo.alt || query.trim();
    if (photo.source !== "pixabay") {
      applyImage(photo.url, description);
      void media.used(photo);
      return;
    }
    // Pixabay photos are copied into the project first; the page uses the copy.
    setBusy("copy");
    setProblem(null);
    try {
      const url = await media.used(photo);
      if (url) applyImage(url, description);
      else setProblem("Couldn't add that photo. Try another one.");
    } finally {
      setBusy(null);
    }
  }

  async function search() {
    if (!media || !query.trim()) return;
    setBusy("search");
    setProblem(null);
    try {
      const width = Number(attrValue(element, "width")) || null;
      const height = Number(attrValue(element, "height")) || null;
      const found = await media.search(query.trim(), { width, height });
      setPhotos(found);
      if (found.length === 0) setProblem("No photos found. Try other words.");
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Couldn't search photos");
    } finally {
      setBusy(null);
    }
  }

  if (computed) return <p className="text-xs text-zinc-500">This photo is chosen in code: ask the AI below to change it.</p>;

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="flex h-14 w-20 shrink-0 items-center justify-center overflow-hidden rounded border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900">
          {/* eslint-disable-next-line @next/next/no-img-element -- any address, shown as is */}
          {picture ? <img src={picture} alt="" className="h-full w-full object-cover" /> : <span className="text-[10px] text-zinc-500">No preview</span>}
        </div>
        {media && (
          <div className="space-y-1">
            <button type="button" className={button} disabled={disabled || busy !== null} onClick={() => fileRef.current?.click()}>
              {busy === "upload" ? "Uploading…" : "Upload a photo"}
            </button>
            <p className="text-[11px] text-zinc-500">or drag one onto it in the preview</p>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(event) => { void upload(event.target.files?.[0]); event.target.value = ""; }} />
          </div>
        )}
      </div>

      {media && (
        <div className="space-y-2">
          <div role="tablist" className="flex gap-1 text-xs">
            {([["free", "Free photos"], ["mine", `Your images (${images.length})`]] as const).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}
                className={`rounded px-2 py-0.5 ${tab === id ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}>
                {label}
              </button>
            ))}
          </div>
          {tab === "free" ? (
            <div className="space-y-2">
              <form className="flex gap-1" onSubmit={(event) => { event.preventDefault(); void search(); }}>
                <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="e.g. fresh bread, smiling barber" aria-label="Search free photos" className={field} />
                <button type="submit" className={button} disabled={disabled || busy !== null || !query.trim()}>{busy === "search" ? "…" : "Search"}</button>
              </form>
              {photos && photos.length > 0 && (
                <div className="grid grid-cols-3 gap-1">
                  {photos.slice(0, 12).map((photo) => (
                    <button
                      key={photo.id}
                      type="button"
                      disabled={disabled || busy === "copy"}
                      title={`${photo.alt || "Photo"}, by ${photo.credit.name}`}
                      onClick={() => void pick(photo)}
                      className="aspect-square overflow-hidden rounded border border-zinc-200 hover:ring-2 hover:ring-blue-600 disabled:opacity-40 dark:border-zinc-800"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- stock photo thumbnail */}
                      <img src={photo.thumb} alt={photo.alt} className="h-full w-full object-cover" loading="lazy" />
                    </button>
                  ))}
                </div>
              )}
              {photos && photos.length > 0 && <p className="text-[11px] text-zinc-500">{busy === "copy" ? "Adding the photo to your site…" : "Free to use; the photographer is credited automatically."}</p>}
            </div>
          ) : images.length === 0 ? (
            <p className="text-xs text-zinc-500">Nothing uploaded yet. Upload a photo above.</p>
          ) : (
            <div className="grid grid-cols-3 gap-1">
              {images.map((image) => (
                <button
                  key={image.url}
                  type="button"
                  disabled={disabled}
                  title={image.label}
                  aria-pressed={src === image.url}
                  onClick={() => applyImage(image.url, image.label.replace(/\.[^.]+$/, ""))}
                  className={`aspect-square overflow-hidden rounded border border-zinc-200 hover:ring-2 hover:ring-blue-600 disabled:opacity-40 dark:border-zinc-800 ${src === image.url ? "ring-2 ring-blue-600" : ""}`}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- uploaded image */}
                  {image.preview ? <img src={image.preview} alt={image.label} className="h-full w-full object-cover" /> : <span className="p-1 text-[10px]">{image.label}</span>}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {problem && <p role="alert" className="text-xs text-red-700 dark:text-red-400">{problem}</p>}

      {alt !== null && (
        <label className="block space-y-0.5">
          <span className="text-xs text-zinc-500">Describe the photo (helps Google and blind visitors)</span>
          <input
            key={`${element.id}-alt-${alt ?? ""}`}
            defaultValue={alt ?? ""}
            disabled={disabled}
            placeholder="e.g. Fresh sourdough loaves on a wooden table"
            onBlur={(event) => event.target.value !== (alt ?? "") && onEdit({ type: "attr", name: "alt", value: event.target.value })}
            onKeyDown={(event) => event.key === "Enter" && (event.target as HTMLInputElement).blur()}
            className={field}
          />
        </label>
      )}
    </div>
  );
}

/** Where a link goes, in plain choices: a page, a part of the page, a website, a call, an email, WhatsApp. */
function LinkSection({ element, routes, disabled, onEdit }: { element: SourceElement; routes: string[]; disabled: boolean; onEdit: Props["onEdit"] }) {
  const href = attrValue(element, "href");
  const target = attrValue(element, "target");
  const parsed = parseLink(href ?? "");
  const [kind, setKind] = useState<LinkKind>(parsed.kind);
  const [value, setValue] = useState(kind === parsed.kind ? parsed.value : "");
  const [problem, setProblem] = useState<string | null>(null);
  if (href === null) return <p className="text-xs text-zinc-500">Where it goes is worked out in code: ask the AI below to change it.</p>;
  const info = LINK_KINDS.find((k) => k.id === kind)!;

  const apply = (nextKind = kind, nextValue = value) => {
    const issue = linkProblem(nextKind, nextValue);
    setProblem(issue);
    if (issue) return;
    const address = buildLink(nextKind, nextValue);
    if (address === href) return;
    onEdit({ type: "attr", name: "href", value: address });
  };

  return (
    <div className="space-y-2">
      <select
        aria-label="Link type"
        value={kind}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value as LinkKind;
          setKind(next);
          setProblem(null);
          const fresh = next === parsed.kind ? parsed.value : next === "page" ? (routes[0] ?? "/") : "";
          setValue(fresh);
          if (next === "page" && fresh) apply(next, fresh);
        }}
        className={field}
      >
        {LINK_KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
      </select>
      {kind === "page" && routes.length > 1 ? (
        <select aria-label="Page" value={value} disabled={disabled} onChange={(event) => { setValue(event.target.value); apply("page", event.target.value); }} className={field}>
          {!routes.includes(value) && <option value={value}>{value}</option>}
          {routes.map((route) => <option key={route} value={route}>{route === "/" ? "Home" : route}</option>)}
        </select>
      ) : (
        <input
          aria-label={info.label}
          value={value}
          disabled={disabled}
          placeholder={info.placeholder}
          inputMode={kind === "phone" || kind === "whatsapp" ? "tel" : kind === "email" ? "email" : "url"}
          onChange={(event) => setValue(event.target.value)}
          onBlur={() => apply()}
          onKeyDown={(event) => event.key === "Enter" && apply()}
          className={field}
        />
      )}
      {problem && <p role="alert" className="text-xs text-red-700 dark:text-red-400">{problem}</p>}
      {target !== null && (
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            disabled={disabled}
            checked={target === "_blank"}
            onChange={(event) => onEdit(event.target.checked
              ? [{ type: "attr", name: "target", value: "_blank" }, { type: "attr", name: "rel", value: "noopener noreferrer" }]
              : [{ type: "attr", name: "target", value: null }, { type: "attr", name: "rel", value: null }])}
          />
          Open in a new tab
        </label>
      )}
    </div>
  );
}

/** Whether its children are laid out as a flex row/column or a grid. */
function layoutOf(classes: string[]): "flex" | "grid" | null {
  const plain = classes.map((c) => c.replace(/^(sm|md|lg|xl|2xl|max-md):/, ""));
  if (plain.some((c) => c === "grid" || c === "inline-grid")) return "grid";
  if (plain.some((c) => c === "flex" || c === "inline-flex")) return "flex";
  return null;
}
const isStacked = (value: string, layout: "flex" | "grid") => (layout === "grid" ? value === "grid-cols-1" || value === "" : value.startsWith("flex-col"));
function stacksOnPhones(classes: string[], layout: "flex" | "grid") {
  return isStacked(readGroup(classes, layout === "grid" ? "columns" : "direction", "phone").value, layout);
}
function setStackOnPhones(classes: string[], layout: "flex" | "grid", stack: boolean): string[] {
  const group = layout === "grid" ? "columns" : "direction";
  const phone = layout === "grid" ? "grid-cols-1" : "flex-col";
  const without = classes.filter((c) => !(c.startsWith("max-md:") && CLASS_GROUPS[group].pattern.test(c.slice(7))));
  if (!stack) {
    // Phones follow computers: if the plain value is already stacked (mobile-first), put the computer value there.
    const base = readGroup(without, group, "phone").value;
    if (!isStacked(base, layout)) return without;
    const wide = readGroup(without, group, "all").value;
    return wide && !isStacked(wide, layout) ? [...without, `max-md:${wide}`] : [...without, `max-md:${layout === "grid" ? "grid-cols-2" : "flex-row"}`];
  }
  if (isStacked(readGroup(without, group, "phone").value, layout)) return without;
  return [...without, `max-md:${phone}`];
}

/** A video or map: its YouTube link or the address shown. */
function EmbedSection({ element, disabled, onEdit }: { element: SourceElement; disabled: boolean; onEdit: Props["onEdit"] }) {
  const src = attrValue(element, "src");
  const address = src ? mapAddress(src) : null;
  const isVideo = Boolean(src && /youtube|youtu\.be|vimeo/.test(src));
  const [value, setValue] = useState(address ?? (isVideo ? src ?? "" : ""));
  const [problem, setProblem] = useState<string | null>(null);
  if (src === null) return <p className="text-xs text-zinc-500">Its address is worked out in code.</p>;
  const kind = address !== null ? "map" : isVideo ? "video" : null;
  if (!kind) return null;
  const save = () => {
    if (kind === "map") {
      if (!value.trim()) return setProblem("Type an address.");
      setProblem(null);
      onEdit({ type: "attr", name: "src", value: mapEmbed(value) });
    } else {
      const embed = videoEmbed(value);
      if (!embed) return setProblem("Paste a YouTube link, like https://youtu.be/…");
      setProblem(null);
      onEdit({ type: "attr", name: "src", value: embed });
    }
  };
  return (
    <section className="space-y-1">
      <label htmlFor="inspector-embed" className={heading}>{kind === "map" ? "Map address" : "YouTube video"}</label>
      <input
        id="inspector-embed"
        value={value}
        disabled={disabled}
        placeholder={kind === "map" ? "12 High Street, London" : "https://youtu.be/…"}
        onChange={(event) => setValue(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => event.key === "Enter" && save()}
        className={field}
      />
      {problem && <p role="alert" className="text-xs text-red-700 dark:text-red-400">{problem}</p>}
    </section>
  );
}

/** Several things selected (Shift+click): change their look together, group, line up. */
export function MultiInspector({ count, classesList, scope, free, brandColors, disabledReason, error, onStyle, onGroup, onDuplicate, onDelete, onAlign, onCopy, onPasteStyle, onClose }: {
  count: number;
  classesList: (string[] | null)[];
  scope: Scope;
  /** Free placement is on: they can be lined up exactly. */
  free: boolean;
  brandColors: string[];
  disabledReason: string | null;
  error: string | null;
  onStyle: (group: ClassGroup, value: string) => void;
  onGroup: (kind: "row" | "column") => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onAlign: (how: string) => void;
  onCopy: () => void;
  onPasteStyle: () => void;
  onClose: () => void;
}) {
  const disabled = Boolean(disabledReason);
  const styled = classesList.filter((c): c is string[] => c !== null);
  const ALIGN: [string, string, string][] = [
    ["left", "⇤", "Line up left edges"], ["center", "↔", "Line up centres (across)"], ["right", "⇥", "Line up right edges"],
    ["top", "⤒", "Line up tops"], ["middle", "↕", "Line up middles"], ["bottom", "⤓", "Line up bottoms"],
    ["spread-x", "⋯", "Space evenly across"], ["spread-y", "⋮", "Space evenly down"],
  ];
  return (
    <aside aria-label={`${count} selected`} className="absolute inset-y-0 right-0 z-10 flex w-80 max-w-full flex-col border-l border-zinc-200 bg-white text-sm shadow-lg dark:border-zinc-800 dark:bg-zinc-950">
      <header className="flex items-center gap-2 border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
        <h2 className="font-semibold">{count} selected</h2>
        <button onClick={onClose} aria-label="Close" title="Close (Esc)" className="ml-auto rounded px-1.5 text-base leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
      </header>
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-3">
        <p className="text-xs text-zinc-500">Shift+click to add or remove one. Changes apply to all of them.</p>
        {disabledReason && <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">{disabledReason}</p>}
        {error && <p role="alert" className="rounded bg-red-50 px-2 py-1 text-xs text-red-700 dark:bg-red-950 dark:text-red-300">{error}</p>}
        <section className="space-y-2">
          <h3 className={heading}>Together</h3>
          <div className="flex flex-wrap gap-1.5">
            <button className={button} disabled={disabled} onClick={() => onGroup("row")} title="Put them side by side in a new row (they must be next to each other)">⇆ Make a row</button>
            <button className={button} disabled={disabled} onClick={() => onGroup("column")} title="Stack them in a new column (they must be next to each other)">⇅ Make a column</button>
            <button className={button} disabled={disabled} onClick={onDuplicate} title="Duplicate them (Ctrl+D)">Duplicate</button>
            <button className={button} disabled={disabled} onClick={onCopy} title="Copy them (Ctrl+C)">Copy</button>
            <button className={`${button} text-red-700 dark:text-red-400`} disabled={disabled} onClick={onDelete} title="Delete them (Delete)">Delete</button>
          </div>
        </section>
        <section className="space-y-2">
          <h3 className={heading}>Line up</h3>
          {free ? (
            <div className="flex flex-wrap gap-1">
              {ALIGN.map(([how, icon, title]) => (
                <button key={how} className={`${button} min-w-8`} disabled={disabled || (how.startsWith("spread") && count < 3)} onClick={() => onAlign(how)} title={title} aria-label={title}>{icon}</button>
              ))}
            </div>
          ) : (
            <p className="text-xs text-zinc-500">Switch the preview to <strong>Free</strong> to line them up exactly. Or make them a row or column above.</p>
          )}
        </section>
        <section className="space-y-2">
          <h3 className={heading}>Look{scope === "phone" && <span className="ml-1 rounded bg-amber-100 px-1 normal-case tracking-normal text-amber-900 dark:bg-amber-900 dark:text-amber-100">phones only</span>}</h3>
          {styled.length === 0 ? (
            <p className="text-xs text-zinc-500">Their look is worked out in code.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                {(["fontSize", "fontWeight", "textAlign", "padding", "rounded", "shadow"] as const).map((group) => (
                  <GroupSelect key={group} group={group} classesList={styled} scope={scope} disabled={disabled} onPick={onStyle} />
                ))}
              </div>
              {(["textColor", "background"] as const).map((group) => {
                const values = styled.map((c) => readGroup(c, group, scope).value);
                return (
                  <ColorRow
                    key={group}
                    label={groupLabel(group)}
                    prefix={group === "textColor" ? "text" : "bg"}
                    current={values.every((v) => v === values[0]) ? values[0] : "\u0000"}
                    brandColors={brandColors}
                    disabled={disabled}
                    onPick={(value) => onStyle(group, value)}
                  />
                );
              })}
              <button className={button} disabled={disabled} onClick={onPasteStyle} title="Give them a copied look (Ctrl+Alt+V)">Paste style</button>
            </>
          )}
        </section>
      </div>
    </aside>
  );
}
