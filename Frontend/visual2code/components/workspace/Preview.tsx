"use client";

import { ActivityLine, BuildScreen, type BuildInfo } from "./BuildScreen";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildStackPreviewAsync, previewRoutes, routeLabel, type PreviewBuild } from "@/lib/preview";
import { withSiteAssets, type LoadedAsset } from "@/lib/siteAssets";
import { withCommentLayer, type CommentPin, type CommentPoint } from "@/lib/commentLayer";
import { sendRelayedForm, withFormRelay } from "@/lib/formRelay";
import {
  analyse, ancestorsOf, applyEdit, applyStyle, applyToMany, classesOf, convertMarkup, copyMarkup, dragMap, elementAt, friendlyName, INSERT_ITEMS,
  instrument, isEditStack, isOffsetClass, loadEditParser, moveTarget, offsetClasses, parentOf, richRange, sizeClasses, snippet, styleOf,
  withEditMode, wrapElements, writeGroup,
  type Analysis, type ClassGroup, type Edit, type EditStack, type InsertKind, type RichNode, type Scope, type SizeChange,
} from "@/lib/visualEdit";
import type { StockPhoto } from "@/lib/api";
import { VisualInspector, MultiInspector, type InspectorFocus } from "./VisualInspector";
import { EditorSidePanel, type LayerNode } from "./EditorSidePanel";

/** What kind of change a visual edit was (for the saved version's caption). */
export type EditKind = "text" | "photo" | "link" | "style" | "layout" | "theme" | "undo";

/** What the visual editor needs from the workspace. */
export type VisualEditing = {
  /** Why edits can't be made (view-only, AI running…), if so. */
  disabledReason: string | null;
  /** Why the AI can't be asked about an element right now, if so. */
  askBlockedReason: string | null;
  canEditFile: (path: string) => boolean;
  onChangeFile: (path: string, content: string, kind?: EditKind) => void;
  onAskAi: (prompt: string) => Promise<boolean>;
  /** "3 options": opens three designs of the given request side by side. */
  onOptions?: (prompt: string) => void;
  /** Photos: upload one (returns the address to use), search free ones, credit a picked one. */
  media?: {
    upload: (file: File) => Promise<string>;
    search: (query: string, size: { width: number | null; height: number | null }) => Promise<StockPhoto[]>;
    /** Credits a picked photo; for one that must be copied (Pixabay), returns the project copy's address. */
    used: (photo: StockPhoto) => Promise<string | null>;
  };
  /** The brand kit's colours, offered first in the colour controls. */
  brandColors?: string[];
  /** Saving from the editor (button and Ctrl+S). */
  save?: { dirty: boolean; saving: boolean; onSave: () => void };
  /** Opens the ready-made sections (working contact form, bookings…). */
  onOpenBlocks?: () => void;
};

type Step = { changes: { file: string; before: string; after: string }[]; key: string; at: number };
type Commit = { key: string; kind: EditKind; select?: { file: string; start: number } | null; clear?: boolean };

/** A short fingerprint of a page, to tell builds apart. */
function fingerprint(text: string) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) | 0;
  return `${text.length}.${h >>> 0}`;
}

const kindOf = (edit: Edit): EditKind =>
  edit.type === "text" || edit.type === "rich" ? "text"
    : edit.type === "classes" ? "style"
      : edit.type === "attr" ? (edit.name === "src" || edit.name === "alt" ? "photo" : edit.name === "class" || edit.name === "className" ? "style" : "link")
        : "layout";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
const CLIPBOARD = "v2c.clipboard";
const STYLE_CLIPBOARD = "v2c.style";
const readStore = <T,>(key: string): T | null => {
  try { return JSON.parse(localStorage.getItem(key) ?? "null") as T | null; } catch { return null; }
};
const isRichNodes = (value: unknown): value is RichNode[] => Array.isArray(value) && value.length < 2000;

/** Feedback pins on the preview, and placing a new one. */
export type PreviewComments = {
  pins: CommentPin[];
  /** Clicking the page places a note (instead of using the page). */
  placing: boolean;
  onPlace: (point: CommentPoint) => void;
  onOpen?: (id: string) => void;
};

const VIEWPORTS = {
  desktop: { label: "Desktop", width: "100%" },
  tablet: { label: "Tablet", width: "768px" },
  mobile: { label: "Mobile", width: "390px" },
} as const;
type Viewport = keyof typeof VIEWPORTS;

/**
 * Live preview of the current (possibly unsaved) files. Rebuilds after a
 * short pause in typing so the iframe does not reload on every keystroke.
 * In edit mode it's a visual editor: click, type, drag, resize, add and
 * arrange things on the page, and every change is written into the code.
 */
// How long a new page may take to say it's drawn before it's shown anyway.
const BACK_PAGE_WAIT_MS = 6000;

/**
 * While a site is being built: the sections the page didn't have last time
 * fade and slide in, one after another, and the view follows the newest
 * one. The page reports how many sections it has ("live-sections").
 */
function withLiveReveal(html: string, seen: number): string {
  const script = `<script>
(() => {
  const seen = ${Math.max(0, Math.floor(seen))};
  const SECTIONS = "header,nav,section,footer";
  const style = document.createElement("style");
  style.textContent = "@keyframes v2cIn{from{opacity:0;transform:translateY(32px)}to{opacity:1;transform:none}}"
    + ".v2c-new{animation:v2cIn .8s cubic-bezier(.2,.7,.2,1) both}";
  document.head.appendChild(style);
  let done = false;
  const run = () => {
    if (done || !document.body) return;
    const list = [...document.querySelectorAll(SECTIONS)].filter((el) => !el.parentElement || !el.parentElement.closest(SECTIONS));
    if (!list.length) return;
    done = true;
    observer.disconnect();
    parent.postMessage({ source: "v2c-preview", type: "live-sections", count: list.length }, "*");
    const fresh = list.slice(seen);
    fresh.forEach((el, i) => { el.classList.add("v2c-new"); el.style.animationDelay = (0.2 + i * 0.18) + "s"; });
    const newest = fresh[fresh.length - 1];
    if (newest && seen > 0) {
      setTimeout(() => {
        const top = newest.getBoundingClientRect().top;
        if (top > innerHeight * 0.55 || top < 0) window.scrollTo({ top: Math.max(0, top + scrollY - 80), behavior: "smooth" });
      }, 350);
    }
  };
  const observer = new MutationObserver(run);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", run);
  window.addEventListener("load", run);
})();
</script>`;
  return /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, `${script}</body>`) : html + script;
}

export function Preview({ files, stack = "react", assets = [], editing, comments, autoEdit = false, onShowCode, live = null, building = null }: {
  files: Record<string, string> | null;
  stack?: string;
  /** The project's site files (logo, fonts…), shown where the code uses /assets/<name>. */
  assets?: LoadedAsset[];
  /** Turns on the visual editor (click an element, change it). */
  editing?: VisualEditing;
  /** Turns on feedback pins. */
  comments?: PreviewComments;
  /** Start with visual editing on (Design mode). */
  autoEdit?: boolean;
  /** "View in code": open the element's file at its line. */
  onShowCode?: (file: string, line: number) => void;
  /** While the AI is writing: what it's doing ("Writing Hero.jsx"). The page redraws as each file is finished. */
  live?: string | null;
  /** A build is running: shows the build screen while there's no page yet, and the live code over the page. */
  building?: BuildInfo | null;
}) {
  const [debounced, setDebounced] = useState(files);
  const [viewport, setViewport] = useState<Viewport>("desktop");
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  // Sites with several pages: which one is shown ("/", "/about", or for
  // HTML "/about.html"). Links between HTML pages switch it too.
  const [route, setRoute] = useState("/");
  const frameRef = useRef<HTMLIFrameElement>(null);
  // Visual editing: on/off, the parser it needs (loaded on first use), the
  // selection (one, plus more with Shift+click), and the last edit's problem.
  const canVisualEdit = Boolean(editing) && isEditStack(stack);
  const [editMode, setEditMode] = useState(autoEdit);
  const [parserFor, setParserFor] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [extraIds, setExtraIds] = useState<string[]>([]);
  const [editError, setEditError] = useState<string | null>(null);
  // Editing pauses while the AI rewrites the page live.
  const editing_ = canVisualEdit && editMode && parserFor === stack && !live;
  const editOn = canVisualEdit && editMode;
  // Undo/redo of visual edits, the element to select once an edit lands,
  // typing in the page, which inspector section to open, and short notes.
  const undoRef = useRef<Step[]>([]);
  const redoRef = useRef<Step[]>([]);
  const [history, setHistory] = useState({ undo: 0, redo: 0 });
  const syncHistory = () => setHistory({ undo: undoRef.current.length, redo: redoRef.current.length });
  const [pending, setPending] = useState<{ file: string; content: string; start: number } | null>(null);
  const [typing, setTyping] = useState(false);
  const [focus, setFocus] = useState<InspectorFocus | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Popups in the page (hidden while editing unless shown to edit), and test mode.
  const [popups, setPopups] = useState<{ key: string; label: string; shown: boolean }[]>([]);
  const [shownPopups, setShownPopups] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  // Dragging: Snap (into the layout) or Free (exactly where dropped; phones keep the layout).
  const [placement, setPlacement] = useState<"snap" | "free">("snap");
  // The left panel (Add / Layers), the page's layer tree, and layers hidden for now.
  const [panel, setPanel] = useState<"add" | "layers" | null>(null);
  const [layers, setLayers] = useState<LayerNode[]>([]);
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  // A look change on one element, offered for the others that looked the same.
  const [styleSession, setStyleSession] = useState<{ id: string; tag: string; original: string; changes: Partial<Record<ClassGroup, { value: string; scope: Scope }>> } | null>(null);
  // Where the page was scrolled, so a rebuilt page opens at the same spot.
  const scrollRef = useRef(0);
  const revealRef = useRef(false);
  // Style changes on a phone-sized preview apply to phones only.
  const scope: Scope = viewport === "mobile" ? "phone" : "all";
  // Handles the page editor's messages (set below with the latest state).
  const editorMessageRef = useRef<((data: Record<string, unknown>) => void) | null>(null);
  useEffect(() => {
    if (!canVisualEdit || !editMode || !isEditStack(stack)) return;
    let active = true;
    loadEditParser(stack).then(() => active && setParserFor(stack), (error) => active && setEditError(`The visual editor couldn't load: ${error?.message ?? error}`));
    return () => { active = false; };
  }, [canVisualEdit, editMode, stack]);
  // The elements of the current (latest typed) code: what edits apply to.
  const analysis = useMemo(
    () => (editing_ && files && isEditStack(stack) ? analyse(files, stack) : null),
    [editing_, files, stack],
  );
  const selected = selectedId ? analysis?.elements.get(selectedId) ?? null : null;
  const extras = useMemo(() => extraIds.filter((id) => analysis?.elements.has(id)), [extraIds, analysis]);

  // After an edit lands in the code, select the element where it now is.
  useEffect(() => {
    if (!pending || !analysis || !files || files[pending.file] !== pending.content) return;
    const found = elementAt(analysis, pending.file, pending.start);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the code the edit produced
    setSelectedId(found?.id ?? null);
    setExtraIds([]);
    setPending(null);
  }, [pending, analysis, files]);

  // What the selection allows (the page's toolbar shows only these).
  const canEdit = Boolean(editing && !editing.disabledReason);
  const canChange = Boolean(canEdit && selected && editing?.canEditFile(selected.file));
  const selectedClasses = selected && analysis ? classesOf(selected, analysis.stack) : null;
  const isRich = Boolean(selected && analysis && files && richRange(files, analysis, selected));
  const structure = useMemo(() => {
    if (!analysis || !selectedId || !files || !analysis.elements.has(selectedId)) return null;
    return {
      up: Boolean(moveTarget(files, analysis, selectedId, "up")),
      down: Boolean(moveTarget(files, analysis, selectedId, "down")),
      parent: parentOf(analysis, selectedId)?.id ?? null,
      trail: ancestorsOf(analysis, selectedId).map((el) => ({ id: el.id, name: friendlyName(el, classesOf(el, analysis.stack)) })),
    };
  }, [analysis, selectedId, files]);
  const caps = useMemo(() => ({
    text: canChange && Boolean(selected?.text || isRich),
    image: canChange && selected?.tag === "img",
    link: canChange && selected?.tag === "a",
    up: canChange && Boolean(structure?.up),
    down: canChange && Boolean(structure?.down),
    remove: canChange && Boolean(selected?.removable),
    parent: Boolean(structure?.parent),
    ask: Boolean(selected) && !editing?.askBlockedReason,
    dropImages: Boolean(editing?.media && !editing.disabledReason),
    drag: canChange && Boolean(selected?.removable),
    reset: canChange && Boolean(selectedClasses?.some(isOffsetClass)),
    resize: canChange && selectedClasses !== null && !/^(html|body|br|path|g|use)$/.test(selected?.tag ?? ""),
    multiEdit: canEdit && extras.length > 0 && extras.every((id) => editing?.canEditFile(analysis?.elements.get(id)?.file ?? "")),
  }), [canChange, canEdit, selected, selectedClasses, isRich, structure, editing, extras, analysis]);
  // Where things can be dragged, what can be typed into (sent to the page once per change).
  const dragInfo = useMemo(() => {
    if (!analysis || !files || !editing || editing.disabledReason) return { room: {}, movable: [], free: [], holders: [] };
    return dragMap(files, analysis, editing.canEditFile);
  }, [analysis, files, editing]);
  const textIds = useMemo(() => {
    if (!analysis || !files || !editing || editing.disabledReason) return { texts: [], rich: [] };
    const editable = [...analysis.elements.values()].filter((el) => editing.canEditFile(el.file));
    return {
      texts: editable.filter((el) => el.text).map((el) => el.id),
      rich: editable.filter((el) => !el.text && richRange(files, analysis, el)).map((el) => el.id),
    };
  }, [analysis, files, editing]);
  // Others that look like the element whose look was just changed.
  const similar = useMemo(() => {
    if (!styleSession || !analysis || !editing) return [];
    return [...analysis.elements.values()].filter((el) => el.id !== styleSession.id && el.tag === styleSession.tag && editing.canEditFile(el.file)
      && (classesOf(el, analysis.stack) ?? ["\u0000"]).slice().sort().join(" ") === styleSession.original).map((el) => el.id);
  }, [styleSession, analysis, editing]);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(files), 400);
    return () => clearTimeout(timer);
  }, [files]);

  const routes = useMemo(() => (debounced ? previewRoutes(debounced, stack) : []), [stack, debounced]);
  const shownRoute = routes.includes(route) ? route : "/";
  // Built asynchronously (a Vue project first loads Vue's compiler). The
  // last build stays on screen until the next one is ready.
  // seen: how many sections the live page had when this build was made (newer ones fade in).
  const [built, setBuilt] = useState<(PreviewBuild & { seen?: number }) | null>(null);
  const isLive = Boolean(live);
  // How many sections the live page had last time: newer ones fade in.
  const liveSeen = useRef(0);
  useEffect(() => {
    if (!isLive) liveSeen.current = 0;
  }, [isLive]);
  useEffect(() => {
    if (!debounced) return;
    let active = true;
    // In edit mode the page is built from a copy whose elements carry ids.
    const source = editing_ && isEditStack(stack) ? instrument(debounced, analyse(debounced, stack)) : debounced;
    buildStackPreviewAsync(source, stack, shownRoute, { live: isLive }).then(
      // A live step that doesn't compile yet keeps the last page on screen.
      (result) => active && !(isLive && result.errors.length) && setBuilt({ ...result, html: editing_ ? withEditMode(result.html) : result.html, seen: liveSeen.current }),
      (error) => active && setBuilt({ html: `<pre style="color:#991b1b;padding:16px">${String(error?.message ?? error).replace(/</g, "&lt;")}</pre>`, errors: [String(error)] }),
    );
    return () => { active = false; };
  }, [debounced, stack, shownRoute, editing_, isLive]);
  const hasComments = Boolean(comments);
  // The latest handlers, for the message listener below.
  const commentsRef = useRef(comments);
  useEffect(() => {
    commentsRef.current = comments;
  });
  const routeRef = useRef(shownRoute);
  useEffect(() => {
    routeRef.current = shownRoute;
    scrollRef.current = 0;
  }, [shownRoute]);
  const build = useMemo(
    () => {
      if (!debounced || !built) return null;
      const plain = withFormRelay(withSiteAssets(built.html, assets));
      const html = isLive ? withLiveReveal(plain, built.seen ?? 0) : plain;
      return { ...built, html: hasComments ? withCommentLayer(html) : html };
    },
    [debounced, built, assets, hasComments, isLive],
  );
  // A new build loads hidden behind the one on screen and swaps in once
  // it's ready (back at the same scroll spot): no white flash, no jump.
  const next = useMemo(() => (build ? { key: `${reloadKey}:${fingerprint(build.html)}`, html: build.html } : null), [build, reloadKey]);
  const [front, setFront] = useState<{ key: string; html: string } | null>(null);
  const shown = front ?? next;
  const loading = next && shown && next.key !== shown.key ? next : null;
  const shownKey = shown?.key ?? "";
  const backRef = useRef<HTMLIFrameElement>(null);
  const swapTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (swapTimer.current) clearTimeout(swapTimer.current); }, []);
  const loadingRef = useRef(loading);
  useEffect(() => { loadingRef.current = loading; });
  const onBackLoad = (event: React.SyntheticEvent<HTMLIFrameElement>) => {
    const page = loadingRef.current;
    const win = event.currentTarget.contentWindow;
    if (!page) return;
    const sync = () => {
      win?.postMessage(mapMessageRef.current, "*");
      win?.postMessage({ ...selectMessageRef.current, scroll: scrollRef.current }, "*");
    };
    sync();
    setTimeout(sync, 60);
    // Swapped in when the page says it has drawn ("ready", below), or after
    // a while anyway: the file loading isn't the site being drawn yet.
    if (swapTimer.current) clearTimeout(swapTimer.current);
    swapTimer.current = setTimeout(() => setFront(page), BACK_PAGE_WAIT_MS);
  };

  // A loaded build posts "ready" (clearing the error) or "error"; no reset needed here.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // A sandboxed iframe has an opaque origin, so match the window instead.
      const data = event.data as { source?: string; type?: string; message?: string; count?: unknown };
      // A live page (shown or loading) says how many sections it has.
      if (data?.source === "v2c-preview" && data.type === "live-sections" && typeof data.count === "number"
        && (event.source === backRef.current?.contentWindow || event.source === frameRef.current?.contentWindow)) {
        liveSeen.current = Math.max(liveSeen.current, Math.min(200, Math.floor(data.count)));
        return;
      }
      // A page still loading behind the shown one only reports errors.
      if (event.source === backRef.current?.contentWindow && data?.source === "v2c-preview" && (data.type === "error" || data.type === "ready")) {
        if (data.type === "error") setRuntimeError(data.message ?? "Unknown error");
        else setRuntimeError(null);
        const page = loadingRef.current;
        if (page) {
          if (swapTimer.current) clearTimeout(swapTimer.current);
          swapTimer.current = setTimeout(() => setFront(page), 120);
        }
        return;
      }
      if (event.source !== frameRef.current?.contentWindow) return;
      if (data?.source !== "v2c-preview") return;
      if (data.type === "error") setRuntimeError(data.message ?? "Unknown error");
      if (data.type === "ready") setRuntimeError(null);
      if (["select", "text", "rich", "action", "drop-image", "move-to", "insert", "nudge", "resize", "layers", "scroll", "typing", "popups"].includes(data.type ?? "")) {
        editorMessageRef.current?.(data as Record<string, unknown>);
        return;
      }
      if (data.type === "form-send") {
        const request = data as unknown as { id?: unknown; url?: unknown; body?: unknown; contentType?: unknown };
        const frame = frameRef.current;
        void sendRelayedForm(request).then((answer) => frame?.contentWindow?.postMessage({ source: "v2c-forms", id: request.id, ...answer }, "*"));
      }
      if (data.type === "comment-point") {
        const point = data as unknown as { x?: unknown; y?: unknown; width?: unknown; element?: unknown };
        if (typeof point.x === "number" && typeof point.y === "number") {
          commentsRef.current?.onPlace({
            x: point.x,
            y: point.y,
            width: typeof point.width === "number" ? Math.round(point.width) : 0,
            element: typeof point.element === "string" ? point.element : "",
            route: routeRef.current,
          });
        }
      }
      if (data.type === "comment-open" && typeof (data as { id?: unknown }).id === "string") {
        commentsRef.current?.onOpen?.((data as { id: string }).id);
      }
      if (data.type === "navigate" && typeof (data as { page?: unknown }).page === "string") {
        const page = (data as { page: string }).page;
        setRoute(page === "index.html" ? "/" : `/${page}`);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // What the page's editor needs. The map (what can be typed, dragged,
  // where) changes with the code; the selection changes with clicks.
  const freeOn = placement === "free" && viewport !== "mobile";
  const brandColors = editing?.brandColors;
  const mapMessageRef = useRef<Record<string, unknown>>({});
  const selectMessageRef = useRef<Record<string, unknown>>({});
  useEffect(() => {
    mapMessageRef.current = { source: "v2c-editor", type: "map", texts: textIds.texts, rich: textIds.rich, brand: brandColors ?? [], drag: dragInfo, layers: panel === "layers", hidden: hiddenIds };
    selectMessageRef.current = { source: "v2c-editor", type: "select", id: selectedId, ids: extras, caps, shownPopups, testing, free: freeOn };
  });
  const postToPage = (message: Record<string, unknown>) => frameRef.current?.contentWindow?.postMessage({ source: "v2c-editor", ...message }, "*");
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !editing_) return;
    const post = () => frame.contentWindow?.postMessage(mapMessageRef.current, "*");
    post();
    const later = setTimeout(post, 500);
    frame.addEventListener("load", post);
    return () => {
      clearTimeout(later);
      frame.removeEventListener("load", post);
    };
  }, [editing_, shownKey, textIds, dragInfo, brandColors, panel, hiddenIds]);
  // Tell the page what is selected (again after each reload).
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !editing_) return;
    const reveal = revealRef.current;
    revealRef.current = false;
    const post = () => frame.contentWindow?.postMessage({ ...selectMessageRef.current, reveal }, "*");
    post();
    // Pages render after load; send again shortly after.
    const later = setTimeout(post, 500);
    frame.addEventListener("load", post);
    return () => {
      clearTimeout(later);
      frame.removeEventListener("load", post);
    };
  }, [selectedId, extras, editing_, shownKey, caps, shownPopups, testing, freeOn]);

  // Tell the page where the pins are and whether a click places one (again after each reload).
  const pinState = useMemo(
    () => comments ? { placing: comments.placing, pins: comments.pins.filter((pin) => pin.route === shownRoute).map(({ id, n, x, y }) => ({ id, n, x, y })) } : null,
    [comments, shownRoute],
  );
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !pinState) return;
    const post = () => frame.contentWindow?.postMessage({ source: "v2c-comments", type: "state", ...pinState }, "*");
    post();
    // Pages render after load; send again shortly after.
    const later = setTimeout(post, 600);
    frame.addEventListener("load", post);
    return () => {
      clearTimeout(later);
      frame.removeEventListener("load", post);
    };
  }, [pinState, shownKey]);

  // A new selection starts a new "look like this" offer.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the offer belongs to one selection
    setStyleSession((s) => (s && s.id === selectedId ? s : null));
  }, [selectedId]);

  // The latest state, for handlers that run later (messages, uploads).
  const stateRef = useRef({ files, analysis, editing, selectedId, extras, stack, scope, styleSession, similar });
  useEffect(() => {
    stateRef.current = { files, analysis, editing, selectedId, extras, stack, scope, styleSession, similar };
  });

  const selectOnly = (id: string | null, reveal = false) => {
    revealRef.current = reveal;
    setSelectedId(id);
    setExtraIds([]);
    setEditError(null);
  };

  /**
   * Writes changed files as one step (one undo), and selects what the edit
   * points at. Typing in a box within 1.5 s of the last change is one step.
   */
  function commit(changedFiles: Record<string, string>, opts: Commit) {
    const { files: current, editing: ed } = stateRef.current;
    if (!current || !ed) return;
    const changed = Object.keys(changedFiles).filter((file) => changedFiles[file] !== current[file])
      .map((file) => ({ file, before: current[file], after: changedFiles[file] }));
    setEditError(null);
    if (changed.length > 0) {
      const last = undoRef.current.at(-1);
      const now = Date.now();
      const one = changed.length === 1 ? changed[0] : null;
      const lastOne = last?.changes.length === 1 ? last.changes[0] : null;
      if (last && one && lastOne && last.key === opts.key && lastOne.file === one.file && lastOne.after === one.before && now - last.at < 1500 && /text|classes/.test(opts.key)) {
        lastOne.after = one.after;
        last.at = now;
      } else {
        undoRef.current = [...undoRef.current.slice(-99), { changes: changed, key: opts.key, at: now }];
      }
      redoRef.current = [];
      syncHistory();
      for (const change of changed) ed.onChangeFile(change.file, change.after, opts.kind);
    }
    if (opts.clear) { setSelectedId(null); setExtraIds([]); }
    else if (opts.select) setPending({ file: opts.select.file, content: changedFiles[opts.select.file] ?? current[opts.select.file], start: opts.select.start });
  }

  /** Checks that edits can be made now (and to these elements' files). */
  function guard(ids: string[]) {
    const { editing: ed, analysis: an } = stateRef.current;
    if (!ed || !an) throw new Error("The visual editor is still loading.");
    if (ed.disabledReason) throw new Error(ed.disabledReason);
    for (const id of ids) {
      const el = an.elements.get(id);
      if (!el) throw new Error("That element is no longer in the code. Click it again.");
      if (!ed.canEditFile(el.file)) throw new Error(`${el.file} can't be edited.`);
    }
  }

  /**
   * Applies one or more edits to an element, in order, as one change (one
   * undo step). Returns whether it worked.
   */
  function runEdits(changes: Edit[], id: string | null = stateRef.current.selectedId): boolean {
    const { files: current, analysis: first, stack: st } = stateRef.current;
    if (!current || !first || !id || changes.length === 0 || !isEditStack(st)) return false;
    try {
      guard([id]);
      const element = first.elements.get(id)!;
      let working = current;
      let pass: Analysis = first;
      let result = null;
      let targetId = id;
      for (const [index, change] of changes.entries()) {
        if (index > 0) {
          pass = analyse(working, st as EditStack);
          const again = result?.selectStart != null ? elementAt(pass, result.file, result.selectStart) : null;
          if (!again) break;
          targetId = again.id;
        }
        result = applyEdit(working, pass, targetId, change);
        working = { ...working, [result.file]: result.content, ...(result.also ?? {}) };
      }
      if (!result) return false;
      const deleted = changes.some((c) => c.type === "delete");
      commit(working, {
        key: `${id}:${changes.map((c) => c.type + ("name" in c ? c.name : "")).join(",")}`,
        kind: kindOf(changes[0]),
        clear: deleted,
        select: deleted || result.selectStart === null ? null : { file: result.file || element.file, start: result.selectStart },
      });
      return true;
    } catch (error) {
      setEditError(errorText(error));
      return false;
    }
  }
  const edit = (change: Edit | Edit[]) => runEdits(Array.isArray(change) ? change : [change]);

  /** The same kind of edit on every selected element, as one step. */
  function runOnAll(make: (id: string) => Edit | null, kind: EditKind, key: string, clear = false): boolean {
    const { files: current, analysis: an, selectedId: id, extras: more } = stateRef.current;
    if (!current || !an || !id) return false;
    const ids = [id, ...more];
    try {
      guard(ids);
      const items = ids.map((x) => ({ id: x, edit: make(x) })).filter((x): x is { id: string; edit: Edit } => Boolean(x.edit));
      if (items.length === 0) return false;
      const changed = applyToMany(current, an, items);
      commit({ ...current, ...changed }, { key, kind, clear });
      return true;
    } catch (error) {
      setEditError(errorText(error));
      return false;
    }
  }

  function travel(direction: "undo" | "redo") {
    const { files: current, editing: ed } = stateRef.current;
    const from = direction === "undo" ? undoRef.current : redoRef.current;
    const step = from.at(-1);
    if (!step || !current || !ed) return;
    if (step.changes.some((c) => current[c.file] !== (direction === "undo" ? c.after : c.before))) {
      // The code changed some other way (typed in the editor, discarded…).
      undoRef.current = [];
      redoRef.current = [];
      syncHistory();
      setEditError("The code changed since, so there's nothing to undo here.");
      return;
    }
    if (direction === "undo") {
      undoRef.current = undoRef.current.slice(0, -1);
      redoRef.current = [...redoRef.current, step];
    } else {
      redoRef.current = redoRef.current.slice(0, -1);
      undoRef.current = [...undoRef.current, step];
    }
    syncHistory();
    setEditError(null);
    for (const c of step.changes) ed.onChangeFile(c.file, direction === "undo" ? c.before : c.after, "undo");
  }

  /** Free placement: shifts things on tablets and computers (md:); phones keep the layout. */
  function placeFreely(items: { id: string; x: number; y: number; inline: boolean }[]) {
    const { files: current, analysis: an } = stateRef.current;
    if (!current || !an || items.length === 0) return;
    try {
      guard(items.map((i) => i.id));
      const edits = items.map((item) => {
        const classes = classesOf(an.elements.get(item.id)!, an.stack);
        if (classes === null) throw new Error("Its style is set in code, so it can't be placed freely. Switch to Snap, or ask the AI.");
        const next = offsetClasses(classes, item.x, item.y, item.inline);
        if (!next) throw new Error("This one is already positioned by its design, so it can't be placed freely. Switch to Snap.");
        return { id: item.id, edit: { type: "classes", value: next.join(" ") } as Edit };
      });
      commit({ ...current, ...applyToMany(current, an, edits) }, { key: `${items.map((i) => i.id).join("+")}:place`, kind: "layout" });
    } catch (error) {
      setEditError(errorText(error));
      // The page shows it moved; put it back.
      setReloadKey((k) => k + 1);
    }
  }

  /** A new size from the resize handles (phones only on a phone-sized preview). */
  function resizeTo(id: string, change: SizeChange) {
    const { analysis: an, scope: sc } = stateRef.current;
    const el = an?.elements.get(id);
    const classes = el && an ? classesOf(el, an.stack) : null;
    if (!classes) {
      setEditError("Its size is set in code, so it can't be resized here. Ask the AI.");
      setReloadKey((k) => k + 1);
      return;
    }
    if (!runEdits([{ type: "classes", value: sizeClasses(classes, change, sc).join(" ") }], id)) setReloadKey((k) => k + 1);
  }

  /** A look setting from the panel, on the screens being edited; remembered to offer it for look-alikes. */
  function setStyle(group: ClassGroup, value: string) {
    const { analysis: an, selectedId: id, scope: sc, styleSession: session } = stateRef.current;
    const el = id ? an?.elements.get(id) : null;
    const classes = el && an ? classesOf(el, an.stack) : null;
    if (!el || !classes || !id) return;
    if (!runEdits([{ type: "classes", value: writeGroup(classes, group, value, sc).join(" ") }], id)) return;
    const base = session && session.id === id ? session : { id, tag: el.tag, original: classes.slice().sort().join(" "), changes: {} };
    setStyleSession({ ...base, changes: { ...base.changes, [group]: { value, scope: sc } } });
  }
  function applyToSimilar() {
    const { files: current, analysis: an, styleSession: session, similar: ids } = stateRef.current;
    if (!current || !an || !session || ids.length === 0) return;
    try {
      guard(ids);
      const items = ids.map((x) => {
        let classes = classesOf(an.elements.get(x)!, an.stack) ?? [];
        for (const [group, change] of Object.entries(session.changes)) if (change) classes = writeGroup(classes, group as ClassGroup, change.value, change.scope);
        return { id: x, edit: { type: "classes", value: classes.join(" ") } as Edit };
      });
      commit({ ...current, ...applyToMany(current, an, items) }, { key: "similar", kind: "style" });
      setNotice(`Changed ${ids.length} more`);
      setTimeout(() => setNotice(null), 1800);
      setStyleSession(null);
    } catch (error) {
      setEditError(errorText(error));
    }
  }

  /** Copies the selection's code (plain markup) to the editor's clipboard, for any page or project. */
  function copySelection(cut: boolean) {
    const { files: current, analysis: an, selectedId: id, extras: more, stack: st } = stateRef.current;
    if (!current || !an || !id) return;
    try {
      const markup = copyMarkup(current, an, [id, ...more]);
      localStorage.setItem(CLIPBOARD, JSON.stringify({ stack: st, markup }));
      if (cut) runOnAll(() => ({ type: "delete" }), "layout", "cut", true);
      flash(cut ? "Cut. Select a spot and press Ctrl+V." : "Copied. Select a spot and press Ctrl+V.");
    } catch (error) {
      setEditError(errorText(error));
    }
  }
  function flash(text: string) {
    setNotice(text);
    setTimeout(() => setNotice((n) => (n === text ? null : n)), 2000);
  }

  /** Adds new markup (Add panel or clipboard) before/after/inside an element and selects it. */
  function insertAt(kind: string, target: string, position: "before" | "after" | "inside") {
    const { stack: st } = stateRef.current;
    if (!isEditStack(st)) return;
    let markup: string | null = null;
    if (kind === "clipboard") {
      const clip = readStore<{ stack: string; markup: string }>(CLIPBOARD);
      if (!clip || typeof clip.markup !== "string" || !isEditStack(clip.stack)) { setEditError("Nothing copied yet: select something and press Ctrl+C."); return; }
      markup = convertMarkup(clip.markup, clip.stack, st);
      if (markup === null) { setEditError("That can't be pasted into this project (it has inline styles or scripts)."); return; }
    } else if (INSERT_ITEMS.some((item) => item.kind === kind)) {
      markup = snippet(kind as InsertKind, st);
    }
    if (!markup) return;
    revealRef.current = true;
    runEdits([{ type: "insert", markup, position }], target);
  }

  async function placeDroppedImage(id: string, file: File) {
    const ed = stateRef.current.editing;
    if (!ed?.media) return;
    setNotice("Uploading your photo…");
    try {
      const url = await ed.media.upload(file);
      runEdits([{ type: "attr", name: "src", value: url }], id);
      setNotice(null);
    } catch (error) {
      setNotice(null);
      setEditError(error instanceof Error ? error.message : "Couldn't upload that photo");
    }
  }

  function groupSelection(kind: "row" | "column") {
    const { files: current, analysis: an, selectedId: id, extras: more } = stateRef.current;
    if (!current || !an || !id) return;
    try {
      guard([id, ...more]);
      const result = wrapElements(current, an, [id, ...more], kind);
      commit({ ...current, [result.file]: result.content }, { key: "group", kind: "layout", select: { file: result.file, start: result.selectStart ?? 0 } });
    } catch (error) {
      setEditError(errorText(error));
    }
  }

  function pasteStyle() {
    const style = readStore<Record<string, string>>(STYLE_CLIPBOARD);
    const { analysis: an } = stateRef.current;
    if (!style || !an) { setEditError("No style copied yet: select something and press Ctrl+Alt+C."); return; }
    const ok = runOnAll((x) => {
      const classes = classesOf(an.elements.get(x)!, an.stack);
      return classes === null ? null : { type: "classes", value: applyStyle(classes, style).join(" ") };
    }, "style", "paste-style");
    if (ok) flash("Style pasted");
  }
  function copyStyle() {
    if (!selectedClasses) { setEditError("Its look is worked out in code, so it can't be copied."); return; }
    localStorage.setItem(STYLE_CLIPBOARD, JSON.stringify(styleOf(selectedClasses)));
    flash("Style copied. Select something and press Ctrl+Alt+V.");
  }

  // Messages from the page's editor (clicks, typing, toolbar, drops).
  useEffect(() => {
    editorMessageRef.current = (data) => {
      const id = typeof data.id === "string" ? data.id : null;
      const current = stateRef.current;
      switch (data.type) {
        case "select":
          setSelectedId(id);
          setExtraIds(Array.isArray(data.ids) ? data.ids.filter((x): x is string => typeof x === "string").slice(0, 200) : []);
          setEditError(null);
          setFocus(null);
          break;
        case "typing":
          setTyping(Boolean(data.on));
          break;
        case "popups":
          if (Array.isArray(data.items)) {
            setPopups((data.items as { key?: unknown; label?: unknown; shown?: unknown }[])
              .filter((item) => typeof item.key === "string")
              .slice(0, 5)
              .map((item) => ({ key: String(item.key), label: typeof item.label === "string" ? item.label : "Popup", shown: Boolean(item.shown) })));
          }
          break;
        case "layers":
          if (Array.isArray(data.tree)) setLayers(data.tree as LayerNode[]);
          break;
        case "text":
          if (id && typeof data.value === "string") runEdits([{ type: "text", value: data.value }], id);
          break;
        case "rich":
          if (id && isRichNodes(data.nodes)) runEdits([{ type: "rich", nodes: data.nodes }], id);
          break;
        case "scroll":
          if (typeof data.y === "number") scrollRef.current = data.y;
          break;
        case "nudge":
          if (Array.isArray(data.items)) {
            placeFreely((data.items as { id?: unknown; x?: unknown; y?: unknown; inline?: unknown }[])
              .filter((i) => typeof i.id === "string" && typeof i.x === "number" && typeof i.y === "number" && Number.isFinite(i.x) && Number.isFinite(i.y))
              .map((i) => ({ id: i.id as string, x: i.x as number, y: i.y as number, inline: Boolean(i.inline) })));
          }
          break;
        case "resize":
          if (id) {
            const width = data.width === "full" ? "full" : typeof data.width === "number" && data.width > 0 ? data.width : undefined;
            const height = typeof data.height === "number" && data.height > 0 ? data.height : undefined;
            const cur = data.current as { width?: unknown; height?: unknown } | undefined;
            resizeTo(id, { width, height, inline: Boolean(data.inline), image: Boolean(data.image), current: typeof cur?.width === "number" && typeof cur?.height === "number" ? { width: cur.width, height: cur.height } : undefined });
          }
          break;
        case "move-to":
          if (id && typeof data.target === "string" && (data.position === "before" || data.position === "after" || data.position === "inside")) {
            const others = Array.isArray(data.others) ? data.others.filter((x): x is string => typeof x === "string") : [];
            runEdits([{ type: "moveTo", target: data.target, position: data.position, others }], id);
          }
          break;
        case "insert":
          if (typeof data.kind === "string" && typeof data.target === "string" && (data.position === "before" || data.position === "after" || data.position === "inside")) {
            insertAt(data.kind, data.target, data.position);
          }
          break;
        case "drop-image":
          if (id && data.file instanceof File) void placeDroppedImage(id, data.file);
          break;
        case "action": {
          const action = data.action;
          const multi = current.extras.length > 0;
          if (action === "undo" || action === "redo") travel(action);
          else if (action === "save") current.editing?.save?.onSave();
          else if (action === "reload") setReloadKey((k) => k + 1);
          else if (action === "not-an-image") setEditError("Drop a photo (JPG, PNG, WebP or GIF).");
          else if (action === "no-spot") setEditError("There's no spot for it there. Drop it next to something on the page.");
          else if (action === "select-words") setEditError("Select the words to link first.");
          else if (action === "bad-link") setEditError("Links can go to https://…, /a-page, #a-section, mailto: or tel:.");
          else if (action === "duplicate") { if (multi) runOnAll(() => ({ type: "duplicate" }), "layout", "duplicate", true); else runEdits([{ type: "duplicate" }]); }
          else if (action === "delete") { if (multi) runOnAll(() => ({ type: "delete" }), "layout", "delete", true); else runEdits([{ type: "delete" }]); }
          else if (action === "row" || action === "column") groupSelection(action);
          else if (action === "copy" || action === "cut") copySelection(action === "cut");
          else if (action === "paste") postToPage({ type: "place", kind: "clipboard" });
          else if (action === "copy-style") copyStyle();
          else if (action === "paste-style") pasteStyle();
          else if (action === "up" || action === "down") runEdits([{ type: "move", direction: action }]);
          else if (action === "reset" && current.selectedId) placeFreely([{ id: current.selectedId, x: 0, y: 0, inline: false }]);
          else if (action === "free-narrow") setEditError("Free placement needs a wider preview (tablet size or more), so this snapped into the layout. Close the side panels or widen the window.");
          else if (action === "cant-free") setEditError("This one is already positioned by its design, so it can't be placed freely. Switch to Snap.");
          else if (action === "cant-drag") setEditError("This one holds a whole part of the site, so it can't be dragged. Drag what's inside it, or ask the AI.");
          else if (action === "parent" && current.analysis && current.selectedId) {
            const parent = parentOf(current.analysis, current.selectedId);
            if (parent) selectOnly(parent.id, true);
          } else if (action === "image" || action === "link" || action === "ask") {
            setFocus((f) => ({ section: action, n: (f?.n ?? 0) + 1 }));
          }
          break;
        }
      }
    };
  });

  const canUndo = history.undo > 0;
  const canRedo = history.redo > 0;
  const toolbarButton = "rounded px-2 py-0.5 text-xs text-zinc-600 hover:bg-zinc-100 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800";
  const toggleOn = "rounded bg-zinc-900 px-2 py-0.5 text-xs text-white dark:bg-zinc-100 dark:text-zinc-900";
  const showEditor = editOn && editing_ && !testing;

  return (
    <section aria-label="Preview" className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b border-zinc-200 px-2 py-1.5 dark:border-zinc-800">
        <span className="px-1 text-xs font-medium text-zinc-500">Preview</span>
        {/* While testing, the editing tools stay in place (greyed out) so the toolbar doesn't jump. */}
        {editOn && editing_ && (
          <>
            <button onClick={() => setPanel((p) => (p === "add" ? null : "add"))} disabled={testing} aria-pressed={showEditor && panel === "add"} title={testing ? "Press “Back to editing” to add things" : "Add text, buttons, photos, columns…"} className={`${showEditor && panel === "add" ? toggleOn : toolbarButton} disabled:cursor-not-allowed disabled:opacity-40`}>＋ Add</button>
            <button onClick={() => setPanel((p) => (p === "layers" ? null : "layers"))} disabled={testing} aria-pressed={showEditor && panel === "layers"} title={testing ? "Press “Back to editing” to see the layers" : "Everything on the page as a list"} className={`${showEditor && panel === "layers" ? toggleOn : toolbarButton} disabled:cursor-not-allowed disabled:opacity-40`}>Layers</button>
          </>
        )}
        {routes.length > 1 ? (
          <select
            aria-label="Page"
            value={shownRoute}
            onChange={(e) => setRoute(e.target.value)}
            className="mr-auto rounded border border-zinc-300 bg-white px-1 py-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
          >
            {routes.map((r) => <option key={r} value={r}>{routeLabel(r)} ({r})</option>)}
          </select>
        ) : <span className="mr-auto" />}
        {(Object.keys(VIEWPORTS) as Viewport[]).map((key) => (
          <button
            key={key}
            onClick={() => setViewport(key)}
            aria-pressed={viewport === key}
            title={key === "mobile" && editOn ? "Phone size: look changes apply to phones only" : undefined}
            className={`rounded px-2 py-0.5 text-xs ${viewport === key
              ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
              : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
          >
            {VIEWPORTS[key].label}
          </button>
        ))}
        {canVisualEdit && (
          <button
            onClick={() => {
              setEditMode((on) => !on);
              selectOnly(null);
              setTesting(false);
              setPopups([]);
              setPanel(null);
            }}
            aria-pressed={editOn}
            title="Click an element in the preview to change its text, look, image or link"
            className={`rounded px-2 py-0.5 text-xs ${editOn
              ? "bg-blue-600 text-white"
              : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
          >
            {editOn ? "Editing" : "Edit visually"}
          </button>
        )}
        {editOn && editing_ && (
          <>
            <button
              onClick={() => {
                setTesting((on) => !on);
                selectOnly(null);
              }}
              aria-pressed={testing}
              title={testing ? "Go back to editing" : "Use the page like a visitor: close popups, click links, try forms"}
              className={testing ? "rounded bg-violet-600 px-2 py-0.5 text-xs text-white" : toolbarButton}
            >
              {testing ? "Back to editing" : "Test"}
            </button>
            <span role="radiogroup" aria-label="When you drag something" className="inline-flex rounded border border-zinc-200 p-px dark:border-zinc-700">
                {(["snap", "free"] as const).map((mode) => (
                  <button
                    key={mode}
                    role="radio"
                    aria-checked={placement === mode}
                    disabled={testing || (mode === "free" && viewport === "mobile")}
                    onClick={() => setPlacement(mode)}
                    title={mode === "snap"
                      ? "Snap: dragged things drop into the layout (a blue line shows where). Works on every screen."
                      : viewport === "mobile"
                        ? "Free placement is for tablets and computers; on phones the page keeps its tidy layout."
                        : "Free: put it exactly where you drop it, with pink guides to line it up; arrow keys nudge it. Phones keep the tidy layout."}
                    className={`rounded-sm px-1.5 py-0.5 text-xs disabled:opacity-40 ${placement === mode && !(mode === "free" && viewport === "mobile")
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
                  >
                    {mode === "snap" ? "Snap" : "Free"}
                  </button>
                ))}
              </span>
            <button onClick={() => travel("undo")} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo" className={toolbarButton}>↶</button>
            <button onClick={() => travel("redo")} disabled={!canRedo} title="Redo (Ctrl+Shift+Z)" aria-label="Redo" className={toolbarButton}>↷</button>
            {editing?.save && (
              <button
                onClick={editing.save.onSave}
                disabled={!editing.save.dirty || editing.save.saving}
                title="Save your changes as a new version (Ctrl+S)"
                className="rounded bg-emerald-600 px-2 py-0.5 text-xs font-medium text-white disabled:bg-zinc-300 disabled:text-zinc-600 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-400"
              >
                {editing.save.saving ? "Saving…" : editing.save.dirty ? "Save changes" : "Saved"}
              </button>
            )}
          </>
        )}
        <button
          onClick={() => setReloadKey((k) => k + 1)}
          className="rounded px-2 py-0.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
        >
          Reload
        </button>
      </div>
      {showEditor && scope === "phone" && (
        <p role="status" className="border-b border-amber-200 bg-amber-50 px-3 py-1 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          Phone view: look and size changes apply to <strong>phones only</strong>. Switch to Desktop to change every screen.
        </p>
      )}
      <div className="relative min-h-0 flex-1 overflow-auto bg-zinc-100 dark:bg-zinc-950">
        {live && !building && (
          <p role="status" className="pointer-events-none sticky top-2 z-30 mx-auto -mb-8 flex w-fit items-center gap-2 rounded-full bg-violet-600 px-3 py-1 text-xs font-medium text-white shadow-lg">
            <span className="size-2 animate-pulse rounded-full bg-white" aria-hidden />
            {live}
          </p>
        )}
        {shown ? (
          (loading ? [shown, loading] : [shown]).map((page) => (
            <iframe
              key={page.key}
              ref={page === shown ? frameRef : backRef}
              title={page === shown ? "Generated website preview" : "Next preview (loading)"}
              aria-hidden={page === shown ? undefined : true}
              tabIndex={page === shown ? undefined : -1}
              sandbox="allow-scripts allow-forms allow-modals allow-popups"
              srcDoc={page.html}
              onLoad={page === shown ? (front ? undefined : () => setFront(page)) : onBackLoad}
              style={{ width: VIEWPORTS[viewport].width }}
              className={page === shown
                ? "relative z-[1] mx-auto block h-full border-0 bg-white"
                : "pointer-events-none absolute top-0 left-1/2 h-full -translate-x-1/2 border-0 bg-white opacity-0"}
            />
          ))
        ) : building ? (
          <BuildScreen info={building} />
        ) : (
          <p className="p-6 text-sm text-zinc-500">The preview appears here once code is generated.</p>
        )}
        {shown && building && <ActivityLine info={building} floating />}
        {showEditor && popups.length > 0 && (
          <div role="status" className="absolute top-2 left-1/2 z-20 flex max-w-[92%] -translate-x-1/2 flex-col gap-1">
            {popups.map((popup) => (
              <p key={popup.key} className="flex items-center gap-2 rounded-full bg-zinc-900/90 px-3 py-1 text-xs text-white shadow">
                <span className="truncate">
                  {popup.shown ? "Editing popup" : "Popup hidden while you edit"}: <q>{popup.label}</q>
                </span>
                <button
                  onClick={() => setShownPopups((list) => (popup.shown ? list.filter((k) => k !== popup.key) : [...list, popup.key]))}
                  className="shrink-0 rounded-full bg-white/15 px-2 py-0.5 font-medium hover:bg-white/25"
                >
                  {popup.shown ? "Hide it" : "Show it to edit"}
                </button>
              </p>
            ))}
          </div>
        )}
        {showEditor && panel && (
          <EditorSidePanel
            tab={panel}
            onTab={setPanel}
            onClose={() => setPanel(null)}
            onInsert={(kind) => postToPage({ type: "place", kind })}
            onOpenBlocks={editing?.onOpenBlocks}
            layers={layers}
            selectedIds={selectedId ? [selectedId, ...extras] : []}
            hiddenIds={hiddenIds}
            rules={dragInfo}
            onSelectLayer={(id, add) => {
              if (!add) { selectOnly(id, true); return; }
              if (!selectedId) { selectOnly(id, true); return; }
              if (id === selectedId) return;
              setExtraIds((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
            }}
            onHoverLayer={(id) => postToPage({ type: "hover", id })}
            onToggleHidden={(id) => setHiddenIds((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]))}
            onMoveLayer={(id, target, position) => runEdits([{ type: "moveTo", target, position }], id)}
            disabled={editing?.disabledReason ?? null}
          />
        )}
        {showEditor && editing && selected && isEditStack(stack) && extras.length > 0 && (
          <MultiInspector
            count={extras.length + 1}
            classesList={[selected, ...extras.map((x) => analysis!.elements.get(x)!)].map((el) => classesOf(el, stack))}
            scope={scope}
            free={freeOn}
            brandColors={editing.brandColors ?? []}
            disabledReason={editing.disabledReason}
            error={editError}
            onStyle={(group, value) => runOnAll((x) => {
              const classes = classesOf(analysis!.elements.get(x)!, stack);
              return classes === null ? null : { type: "classes", value: writeGroup(classes, group, value, scope).join(" ") };
            }, "style", `many:${group}`)}
            onGroup={groupSelection}
            onDuplicate={() => runOnAll(() => ({ type: "duplicate" }), "layout", "duplicate", true)}
            onDelete={() => runOnAll(() => ({ type: "delete" }), "layout", "delete", true)}
            onAlign={(how) => postToPage({ type: "align", how })}
            onCopy={() => copySelection(false)}
            onPasteStyle={pasteStyle}
            onClose={() => selectOnly(null)}
          />
        )}
        {showEditor && editing && selected && isEditStack(stack) && extras.length === 0 && (
          <VisualInspector
            key={selected.id}
            element={selected}
            stack={stack}
            scope={scope}
            rich={isRich}
            name={friendlyName(selected, selectedClasses)}
            trail={structure?.trail ?? []}
            canMove={{ up: caps.up, down: caps.down }}
            onSelect={(id) => selectOnly(id, true)}
            disabledReason={editing.disabledReason ?? (editing.canEditFile(selected.file) ? null : `${selected.file} can't be edited.`)}
            askBlockedReason={editing.askBlockedReason}
            images={assets.filter((a) => a.kind === "IMAGE" && a.fileName).map((a) => ({ url: `/assets/${a.fileName}`, label: a.label ?? a.originalName ?? (a.fileName as string), preview: a.dataUrl ?? a.url }))}
            resolveImage={(src) => {
              const asset = assets.find((a) => a.fileName && src === `/assets/${a.fileName}`);
              return asset ? asset.dataUrl ?? asset.url : /^(https?:|data:)/.test(src) ? src : null;
            }}
            media={editing.media}
            brandColors={editing.brandColors ?? []}
            routes={routes}
            focus={focus}
            onEdit={edit}
            onStyle={setStyle}
            similarCount={styleSession?.id === selected.id ? similar.length : 0}
            onApplySimilar={applyToSimilar}
            onCopyStyle={copyStyle}
            onPasteStyle={pasteStyle}
            onCopy={() => copySelection(false)}
            onCut={() => copySelection(true)}
            onPaste={() => postToPage({ type: "place", kind: "clipboard" })}
            onStartTyping={() => postToPage({ type: "edit-text" })}
            onAskAi={editing.onAskAi}
            onOptions={editing.onOptions}
            onShowCode={onShowCode ? () => onShowCode(selected.file, selected.line) : undefined}
            error={editError}
            onClose={() => selectOnly(null)}
          />
        )}
        {comments?.placing && (
          <p className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-full bg-violet-600 px-3 py-1 text-xs text-white shadow">
            Click the spot your feedback is about
          </p>
        )}
        {editOn && build && (notice || typing || testing || !selected) && (
          <p role="status" className={`pointer-events-none absolute bottom-3 left-1/2 z-20 max-w-[90%] -translate-x-1/2 rounded-full px-3 py-1 text-center text-xs text-white shadow ${testing ? "bg-violet-600" : typing ? "bg-emerald-600" : "bg-blue-600"}`}>
            {notice ?? (testing
              ? "Testing: use the page like a visitor. Your edits are kept."
              : typing
              ? "Typing: Enter keeps it, Esc cancels · select words to make them bold, a link or a colour"
              : !selected && editError ? editError
                : editing_ ? "Click anything to change it · drag to move · Shift+click for several · ＋ Add for new parts"
                  : "Loading the visual editor…")}
          </p>
        )}
      </div>
      {runtimeError && (
        <p role="status" className="max-h-24 overflow-auto border-t border-red-200 bg-red-50 px-3 py-2 font-mono text-xs text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          {runtimeError.split("\n")[0]}
        </p>
      )}
    </section>
  );
}
