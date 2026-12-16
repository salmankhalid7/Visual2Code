"use client";

import { useEffect, useRef, useState } from "react";
import type { StockPhoto } from "@/lib/api";
import {
  attrValue,
  buildLink,
  classesOf,
  CLASS_GROUPS,
  colorOfClass,
  currentInGroup,
  hexClass,
  LINK_KINDS,
  linkProblem,
  parseLink,
  setInGroup,
  SWATCHES,
  type ClassGroup,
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
};
const word = (value: string) => WORDS[value] ?? value;

type Props = {
  element: SourceElement;
  stack: EditStack;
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
    used: (photo: StockPhoto) => void;
  };
  brandColors: string[];
  /** The site's pages, offered for links. */
  routes: string[];
  focus: InspectorFocus | null;
  onEdit: (edit: Edit | Edit[]) => boolean;
  /** Starts typing in the page itself. */
  onStartTyping: () => void;
  onAskAi: (request: string) => Promise<boolean>;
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
  const { element, stack, name, trail, canMove, onSelect, disabledReason, askBlockedReason, onEdit, onAskAi, error, onClose, focus } = props;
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

  const setGroup = (group: ClassGroup, value: string) => {
    if (classes) onEdit({ type: "classes", value: setInGroup(classes, group, value).join(" ") });
  };

  async function ask() {
    if (!request.trim()) return;
    setAsking(true);
    const where = `the ${name.toLowerCase()} (<${element.tag}> in ${element.file}, line ${element.line}${element.text ? `, "${element.text.value.slice(0, 60)}"` : ""})`;
    if (await onAskAi(`Change ${where}: ${request.trim()}`)) setRequest("");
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
        ) : element.tag !== "img" && (
          <p className="text-xs text-zinc-500">
            Its text is mixed with other parts. Click the words themselves to change them, or ask the AI below.
          </p>
        )}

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
          <h3 className={heading}>Look</h3>
          {classes === null ? (
            <p className="text-xs text-zinc-500">Its look is worked out in code: ask the AI below, or change it in the code.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                {(["fontSize", "fontWeight", "textAlign", "spaceBelow", "padding", "rounded", "shadow"] as const).map((group) => (
                  <label key={group} className="block space-y-0.5">
                    <span className="text-xs text-zinc-500">{group === "fontSize" ? "Text size" : CLASS_GROUPS[group].label}</span>
                    <select
                      value={currentInGroup(classes, group)}
                      disabled={disabled}
                      onChange={(event) => setGroup(group, event.target.value)}
                      className={field}
                    >
                      <option value="">Default</option>
                      {[...new Set([currentInGroup(classes, group), ...CLASS_GROUPS[group].options].filter(Boolean))].map((option) => (
                        <option key={option} value={option}>{word(option)}</option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              {(["textColor", "background"] as const).map((group) => (
                <ColorRow
                  key={group}
                  label={group === "textColor" ? "Text colour" : "Background"}
                  prefix={group === "textColor" ? "text" : "bg"}
                  current={currentInGroup(classes, group)}
                  brandColors={props.brandColors}
                  disabled={disabled}
                  onPick={(value) => setGroup(group, value)}
                />
              ))}
            </>
          )}
        </section>

        <section className="space-y-2">
          <h3 className={heading}>Arrange</h3>
          <div className="flex flex-wrap gap-1.5">
            <button className={button} disabled={disabled || !canMove.up} onClick={() => onEdit({ type: "move", direction: "up" })} title="Swap with the one before it (Alt+↑)">↑ Move up</button>
            <button className={button} disabled={disabled || !canMove.down} onClick={() => onEdit({ type: "move", direction: "down" })} title="Swap with the one after it (Alt+↓)">↓ Move down</button>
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

        <section ref={askRef} className="space-y-1">
          <label htmlFor="inspector-ask" className={heading}>Ask the AI</label>
          <textarea
            id="inspector-ask"
            rows={2}
            value={request}
            placeholder="e.g. make this a two-column grid with icons"
            onChange={(event) => setRequest(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void ask();
            }}
            className={field}
          />
          <button className={button} disabled={Boolean(askBlockedReason) || asking || !request.trim()} onClick={() => void ask()} title={askBlockedReason ?? undefined}>
            {asking ? "Sending…" : "Ask the AI"}
          </button>
          {askBlockedReason && <p className="text-xs text-zinc-500">{askBlockedReason}</p>}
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
  label: string; prefix: "text" | "bg"; current: string; brandColors: string[]; disabled: boolean; onPick: (value: string) => void;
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
  const [busy, setBusy] = useState<"upload" | "search" | null>(null);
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
                      disabled={disabled}
                      title={`${photo.alt || "Photo"}, by ${photo.credit.name}`}
                      onClick={() => {
                        applyImage(photo.url, photo.alt || query.trim());
                        media.used(photo);
                      }}
                      className="aspect-square overflow-hidden rounded border border-zinc-200 hover:ring-2 hover:ring-blue-600 disabled:opacity-40 dark:border-zinc-800"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element -- stock photo thumbnail */}
                      <img src={photo.thumb} alt={photo.alt} className="h-full w-full object-cover" loading="lazy" />
                    </button>
                  ))}
                </div>
              )}
              {photos && photos.length > 0 && <p className="text-[11px] text-zinc-500">Free to use; the photographer is credited automatically.</p>}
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
