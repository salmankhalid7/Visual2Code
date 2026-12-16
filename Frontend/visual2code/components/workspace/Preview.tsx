"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { buildStackPreviewAsync, previewRoutes, routeLabel, type PreviewBuild } from "@/lib/preview";
import { withSiteAssets, type LoadedAsset } from "@/lib/siteAssets";
import { withCommentLayer, type CommentPin, type CommentPoint } from "@/lib/commentLayer";
import { sendRelayedForm, withFormRelay } from "@/lib/formRelay";
import {
  analyse, ancestorsOf, applyEdit, classesOf, dragMap, elementAt, friendlyName, instrument, isEditStack, loadEditParser, moveTarget, parentOf, withEditMode,
  type Analysis, type Edit, type EditStack,
} from "@/lib/visualEdit";
import type { StockPhoto } from "@/lib/api";
import { VisualInspector, type InspectorFocus } from "./VisualInspector";

/** What kind of change a visual edit was (for the saved version's caption). */
export type EditKind = "text" | "photo" | "link" | "style" | "layout" | "undo";

/** What the visual editor needs from the workspace. */
export type VisualEditing = {
  /** Why edits can't be made (view-only, AI running…), if so. */
  disabledReason: string | null;
  /** Why the AI can't be asked about an element right now, if so. */
  askBlockedReason: string | null;
  canEditFile: (path: string) => boolean;
  onChangeFile: (path: string, content: string, kind?: EditKind) => void;
  onAskAi: (prompt: string) => Promise<boolean>;
  /** Photos: upload one (returns the address to use), search free ones, credit a picked one. */
  media?: {
    upload: (file: File) => Promise<string>;
    search: (query: string, size: { width: number | null; height: number | null }) => Promise<StockPhoto[]>;
    used: (photo: StockPhoto) => void;
  };
  /** The brand kit's colours, offered first in the colour controls. */
  brandColors?: string[];
  /** Saving from the editor (button and Ctrl+S). */
  save?: { dirty: boolean; saving: boolean; onSave: () => void };
};

type Step = { changes: { file: string; before: string; after: string }[]; key: string; at: number };

/** Free placement offsets (md: so phones keep the tidy layout). */
const OFFSET = /^md:translate-[xy]-\[-?\d+(\.\d+)?px\]$/;

/** A short fingerprint of a page, to tell builds apart. */
function fingerprint(text: string) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) | 0;
  return `${text.length}.${h >>> 0}`;
}

const kindOf = (edit: Edit): EditKind =>
  edit.type === "text" ? "text"
    : edit.type === "classes" ? "style"
      : edit.type === "attr" ? (edit.name === "src" || edit.name === "alt" ? "photo" : edit.name === "class" || edit.name === "className" ? "style" : "link")
        : "layout";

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
 */
export function Preview({ files, stack = "react", assets = [], editing, comments, autoEdit = false, onShowCode }: {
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
  // selected element, and the last edit's problem.
  const canVisualEdit = Boolean(editing) && isEditStack(stack);
  const [editMode, setEditMode] = useState(autoEdit);
  const [parserFor, setParserFor] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const editing_ = canVisualEdit && editMode && parserFor === stack;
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
  // Where the page was scrolled, so a rebuilt page opens at the same spot.
  const scrollRef = useRef(0);
  const revealRef = useRef(false);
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

  // After an edit lands in the code, select the element where it now is.
  useEffect(() => {
    if (!pending || !analysis || !files || files[pending.file] !== pending.content) return;
    const found = elementAt(analysis, pending.file, pending.start);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the code the edit produced
    setSelectedId(found?.id ?? null);
    setPending(null);
  }, [pending, analysis, files]);

  // What the selected element allows (the page's toolbar shows only these).
  const canChange = Boolean(editing && !editing.disabledReason && selected && editing.canEditFile(selected.file));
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
    text: canChange && Boolean(selected?.text),
    image: canChange && selected?.tag === "img",
    link: canChange && selected?.tag === "a",
    up: canChange && Boolean(structure?.up),
    down: canChange && Boolean(structure?.down),
    remove: canChange && Boolean(selected?.removable),
    parent: Boolean(structure?.parent),
    ask: Boolean(selected) && !editing?.askBlockedReason,
    dropImages: Boolean(editing?.media && !editing.disabledReason),
    drag: canChange && Boolean(selected?.removable),
    reset: canChange && Boolean(selected && analysis && classesOf(selected, analysis.stack)?.some((c) => OFFSET.test(c))),
  }), [canChange, selected, structure, editing, analysis]);
  // Where things can be dragged (sent to the page once per change).
  const dragInfo = useMemo(() => {
    if (!analysis || !files || !editing || editing.disabledReason) return { room: {}, movable: [], holders: [] };
    return dragMap(files, analysis, editing.canEditFile);
  }, [analysis, files, editing]);
  const textIds = useMemo(() => {
    if (!analysis || !editing || editing.disabledReason) return [];
    return [...analysis.elements.values()].filter((el) => el.text && editing.canEditFile(el.file)).map((el) => el.id);
  }, [analysis, editing]);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(files), 400);
    return () => clearTimeout(timer);
  }, [files]);

  const routes = useMemo(() => (debounced ? previewRoutes(debounced, stack) : []), [stack, debounced]);
  const shownRoute = routes.includes(route) ? route : "/";
  // Built asynchronously (a Vue project first loads Vue's compiler). The
  // last build stays on screen until the next one is ready.
  const [built, setBuilt] = useState<PreviewBuild | null>(null);
  useEffect(() => {
    if (!debounced) return;
    let active = true;
    // In edit mode the page is built from a copy whose elements carry ids.
    const source = editing_ && isEditStack(stack) ? instrument(debounced, analyse(debounced, stack)) : debounced;
    buildStackPreviewAsync(source, stack, shownRoute).then(
      (result) => active && setBuilt(editing_ ? { ...result, html: withEditMode(result.html) } : result),
      (error) => active && setBuilt({ html: `<pre style="color:#991b1b;padding:16px">${String(error?.message ?? error).replace(/</g, "&lt;")}</pre>`, errors: [String(error)] }),
    );
    return () => { active = false; };
  }, [debounced, stack, shownRoute, editing_]);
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
      const html = withFormRelay(withSiteAssets(built.html, assets));
      return { ...built, html: hasComments ? withCommentLayer(html) : html };
    },
    [debounced, built, assets, hasComments],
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
    const sync = () => win?.postMessage({ ...selectMessageRef.current, scroll: scrollRef.current }, "*");
    sync();
    setTimeout(sync, 60);
    if (swapTimer.current) clearTimeout(swapTimer.current);
    swapTimer.current = setTimeout(() => setFront(page), 180);
  };

  // A loaded build posts "ready" (clearing the error) or "error"; no reset needed here.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // A sandboxed iframe has an opaque origin, so match the window instead.
      const data = event.data as { source?: string; type?: string; message?: string };
      // A page still loading behind the shown one only reports errors.
      if (event.source === backRef.current?.contentWindow && data?.source === "v2c-preview" && (data.type === "error" || data.type === "ready")) {
        if (data.type === "error") setRuntimeError(data.message ?? "Unknown error");
        else setRuntimeError(null);
        return;
      }
      if (event.source !== frameRef.current?.contentWindow) return;
      if (data?.source !== "v2c-preview") return;
      if (data.type === "error") setRuntimeError(data.message ?? "Unknown error");
      if (data.type === "ready") setRuntimeError(null);
      if (["select", "text", "action", "drop-image", "move-to", "nudge", "scroll", "typing", "popups"].includes(data.type ?? "")) {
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

  // What the page's editor needs (sent on changes and to each new page).
  const freeOn = placement === "free" && viewport !== "mobile";
  const selectMessageRef = useRef<Record<string, unknown>>({});
  useEffect(() => {
    selectMessageRef.current = { source: "v2c-editor", type: "select", id: selectedId, caps, texts: textIds, drag: dragInfo, shownPopups, testing, free: freeOn };
  });

  // Tell the page which element is selected (again after each reload).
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
  }, [selectedId, editing_, shownKey, caps, textIds, dragInfo, shownPopups, testing, freeOn]);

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

  // The latest state, for handlers that run later (messages, uploads).
  const stateRef = useRef({ files, analysis, editing, selectedId, stack });
  useEffect(() => {
    stateRef.current = { files, analysis, editing, selectedId, stack };
  });

  /**
   * Applies one or more edits to an element, in order, as one change (one
   * undo step). Returns whether it worked.
   */
  function runEdits(changes: Edit[], id: string | null = stateRef.current.selectedId): boolean {
    const { files: current, analysis: first, editing: ed, stack: st } = stateRef.current;
    if (!ed || !current || !first || !id || changes.length === 0 || !isEditStack(st)) return false;
    try {
      if (ed.disabledReason) throw new Error(ed.disabledReason);
      const element = first.elements.get(id);
      if (!element) throw new Error("That element is no longer in the code. Click it again.");
      if (!ed.canEditFile(element.file)) throw new Error(`${element.file} can't be edited.`);
      let working = current;
      let pass: Analysis = first;
      let result = null;
      let targetId = id;
      for (const [index, change] of changes.entries()) {
        if (index > 0) {
          pass = analyse(working, st as EditStack);
          const again = result?.selectStart != null ? elementAt(pass, element.file, result.selectStart) : null;
          if (!again) break;
          targetId = again.id;
        }
        result = applyEdit(working, pass, targetId, change);
        working = { ...working, [result.file]: result.content, ...(result.also ? { [result.also.file]: result.also.content } : {}) };
      }
      if (!result) return false;
      setEditError(null);
      const after = working[result.file];
      const changed = Object.keys(working).filter((file) => working[file] !== current[file])
        .map((file) => ({ file, before: current[file], after: working[file] }));
      if (changed.length > 0) {
        const last = undoRef.current.at(-1);
        const key = `${id}:${changes.map((c) => c.type + ("name" in c ? c.name : "")).join(",")}`;
        const now = Date.now();
        const one = changed.length === 1 ? changed[0] : null;
        const lastOne = last?.changes.length === 1 ? last.changes[0] : null;
        // Typing in a box is one step, not one per letter.
        if (last && one && lastOne && last.key === key && lastOne.file === one.file && lastOne.after === one.before && now - last.at < 1500 && /text|classes/.test(key)) {
          lastOne.after = one.after;
          last.at = now;
        } else {
          undoRef.current = [...undoRef.current.slice(-99), { changes: changed, key, at: now }];
        }
        redoRef.current = [];
        syncHistory();
        for (const change of changed) ed.onChangeFile(change.file, change.after, kindOf(changes[0]));
      }
      if (changes.some((c) => c.type === "delete")) setSelectedId(null);
      else if (result.selectStart !== null) setPending({ file: result.file, content: after, start: result.selectStart });
      return true;
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
      return false;
    }
  }
  const edit = (change: Edit | Edit[]) => runEdits(Array.isArray(change) ? change : [change]);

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

  /** Free placement: shifts it on tablets and computers (md:), phones keep the layout. */
  function placeFreely(id: string, x: number, y: number, inline: boolean) {
    const { analysis: an } = stateRef.current;
    const el = an?.elements.get(id);
    if (!an || !el) return;
    const classes = classesOf(el, an.stack);
    const problem = classes === null
      ? "Its style is set in code, so it can't be placed freely. Switch to Snap, or ask the AI."
      : classes.some((c) => /(^|:)-?translate-/.test(c) && !OFFSET.test(c))
        ? "This one is already positioned by its design, so it can't be placed freely. Switch to Snap."
        : null;
    if (problem || !classes) {
      setEditError(problem);
      setReloadKey((k) => k + 1);
      return;
    }
    const next = classes.filter((c) => !OFFSET.test(c));
    if (x) next.push(`md:translate-x-[${x}px]`);
    if (y) next.push(`md:translate-y-[${y}px]`);
    if ((x || y) && inline && !next.includes("md:inline-block")) next.push("md:inline-block");
    if (!runEdits([{ type: "classes", value: next.join(" ") }], id)) setReloadKey((k) => k + 1);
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

  // Messages from the page's editor (clicks, typing, toolbar, drops).
  useEffect(() => {
    editorMessageRef.current = (data) => {
      const id = typeof data.id === "string" ? data.id : null;
      switch (data.type) {
        case "select":
          setSelectedId(id);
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
        case "text":
          if (id && typeof data.value === "string") runEdits([{ type: "text", value: data.value }], id);
          break;
        case "scroll":
          if (typeof data.y === "number") scrollRef.current = data.y;
          break;
        case "nudge":
          if (id && typeof data.x === "number" && typeof data.y === "number") placeFreely(id, data.x, data.y, Boolean(data.inline));
          break;
        case "move-to":
          if (id && typeof data.target === "string" && (data.position === "before" || data.position === "after" || data.position === "inside")) {
            runEdits([{ type: "moveTo", target: data.target, position: data.position }], id);
          }
          break;
        case "drop-image":
          if (id && data.file instanceof File) void placeDroppedImage(id, data.file);
          break;
        case "action": {
          const action = data.action;
          const current = stateRef.current;
          if (action === "undo" || action === "redo") travel(action);
          else if (action === "save") current.editing?.save?.onSave();
          else if (action === "not-an-image") setEditError("Drop a photo (JPG, PNG, WebP or GIF).");
          else if (action === "duplicate") runEdits([{ type: "duplicate" }]);
          else if (action === "delete") runEdits([{ type: "delete" }]);
          else if (action === "up" || action === "down") runEdits([{ type: "move", direction: action }]);
          else if (action === "reset") placeFreely(current.selectedId ?? "", 0, 0, false);
          else if (action === "free-narrow") setEditError("Free placement needs a wider preview (tablet size or more), so this one snapped into the layout. Close the side panel or widen the window.");
          else if (action === "cant-free") setEditError("This one is already positioned by its design, so it can't be placed freely. Switch to Snap.");
          else if (action === "cant-drag") setEditError("This one holds a whole part of the site, so it can't be dragged. Drag what's inside it, or ask the AI.");
          else if (action === "parent" && current.analysis && current.selectedId) {
            const parent = parentOf(current.analysis, current.selectedId);
            if (parent) {
              revealRef.current = true;
              setSelectedId(parent.id);
            }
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

  return (
    <section aria-label="Preview" className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-zinc-200 px-2 py-1.5 dark:border-zinc-800">
        <span className="px-1 text-xs font-medium text-zinc-500">Preview</span>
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
              setSelectedId(null);
              setEditError(null);
              setTesting(false);
              setPopups([]);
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
                setSelectedId(null);
              }}
              aria-pressed={testing}
              title={testing ? "Go back to editing" : "Use the page like a visitor: close popups, click links, try forms"}
              className={testing ? "rounded bg-violet-600 px-2 py-0.5 text-xs text-white" : toolbarButton}
            >
              {testing ? "Back to editing" : "Test"}
            </button>
            {!testing && (
              <span role="radiogroup" aria-label="When you drag something" className="inline-flex rounded border border-zinc-200 p-px dark:border-zinc-700">
                {(["snap", "free"] as const).map((mode) => (
                  <button
                    key={mode}
                    role="radio"
                    aria-checked={placement === mode}
                    disabled={mode === "free" && viewport === "mobile"}
                    onClick={() => setPlacement(mode)}
                    title={mode === "snap"
                      ? "Snap: dragged things drop into the layout (a blue line shows where). Works on every screen."
                      : viewport === "mobile"
                        ? "Free placement is for tablets and computers; on phones the page keeps its tidy layout."
                        : "Free: put it exactly where you drop it, with pink guides to line it up. Phones keep the tidy layout."}
                    className={`rounded-sm px-1.5 py-0.5 text-xs disabled:opacity-40 ${placement === mode && !(mode === "free" && viewport === "mobile")
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
                  >
                    {mode === "snap" ? "Snap" : "Free"}
                  </button>
                ))}
              </span>
            )}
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
      <div className="relative min-h-0 flex-1 overflow-auto bg-zinc-100 dark:bg-zinc-950">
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
        ) : (
          <p className="p-6 text-sm text-zinc-500">The preview appears here once code is generated.</p>
        )}
        {editOn && editing_ && !testing && popups.length > 0 && (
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
        {editing_ && editing && selected && !testing && isEditStack(stack) && (
          <VisualInspector
            key={selected.id}
            element={selected}
            stack={stack}
            name={friendlyName(selected, classesOf(selected, stack))}
            trail={structure?.trail ?? []}
            canMove={{ up: caps.up, down: caps.down }}
            onSelect={(id) => {
              revealRef.current = true;
              setSelectedId(id);
            }}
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
            onStartTyping={() => frameRef.current?.contentWindow?.postMessage({ source: "v2c-editor", type: "edit-text" }, "*")}
            onAskAi={editing.onAskAi}
            onShowCode={onShowCode ? () => onShowCode(selected.file, selected.line) : undefined}
            error={editError}
            onClose={() => setSelectedId(null)}
          />
        )}
        {comments?.placing && (
          <p className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-full bg-violet-600 px-3 py-1 text-xs text-white shadow">
            Click the spot your feedback is about
          </p>
        )}
        {editOn && build && (notice || typing || testing || !selected) && (
          <p role="status" className={`pointer-events-none absolute bottom-3 left-1/2 max-w-[90%] -translate-x-1/2 rounded-full px-3 py-1 text-center text-xs text-white shadow ${testing ? "bg-violet-600" : typing ? "bg-emerald-600" : "bg-blue-600"}`}>
            {notice ?? (testing
              ? "Testing: use the page like a visitor. Your edits are kept."
              : typing
              ? "Typing: press Enter to keep it, Esc to cancel"
              : !selected && editError ? editError
                : editing_ ? "Click anything to change it · drag it to move it · double-click text to type"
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
