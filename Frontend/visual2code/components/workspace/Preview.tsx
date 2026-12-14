"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { buildStackPreviewAsync, previewRoutes, routeLabel, type PreviewBuild } from "@/lib/preview";
import { withSiteAssets, type LoadedAsset } from "@/lib/siteAssets";
import { withCommentLayer, type CommentPin, type CommentPoint } from "@/lib/commentLayer";
import { sendRelayedForm, withFormRelay } from "@/lib/formRelay";
import { analyse, applyEdit, instrument, isEditStack, loadEditParser, withEditMode, type Edit } from "@/lib/visualEdit";
import { VisualInspector } from "./VisualInspector";

/** What the visual editor needs from the workspace. */
export type VisualEditing = {
  /** Why edits can't be made (view-only, AI running…), if so. */
  disabledReason: string | null;
  /** Why the AI can't be asked about an element right now, if so. */
  askBlockedReason: string | null;
  canEditFile: (path: string) => boolean;
  onChangeFile: (path: string, content: string) => void;
  onAskAi: (prompt: string) => Promise<boolean>;
};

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
export function Preview({ files, stack = "react", assets = [], editing, comments }: {
  files: Record<string, string> | null;
  stack?: string;
  /** The project's site files (logo, fonts…), shown where the code uses /assets/<name>. */
  assets?: LoadedAsset[];
  /** Turns on the visual editor (click an element, change it). */
  editing?: VisualEditing;
  /** Turns on feedback pins. */
  comments?: PreviewComments;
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
  const [editMode, setEditMode] = useState(false);
  const [parserFor, setParserFor] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const editing_ = canVisualEdit && editMode && parserFor === stack;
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
  }, [shownRoute]);
  const build = useMemo(
    () => {
      if (!debounced || !built) return null;
      const html = withFormRelay(withSiteAssets(built.html, assets));
      return { ...built, html: hasComments ? withCommentLayer(html) : html };
    },
    [debounced, built, assets, hasComments],
  );

  // A loaded build posts "ready" (clearing the error) or "error"; no reset needed here.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // A sandboxed iframe has an opaque origin, so match the window instead.
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { source?: string; type?: string; message?: string };
      if (data?.source !== "v2c-preview") return;
      if (data.type === "error") setRuntimeError(data.message ?? "Unknown error");
      if (data.type === "ready") setRuntimeError(null);
      if (data.type === "select" && typeof (data as { id?: unknown }).id === "string") {
        setSelectedId((data as { id: string }).id);
        setEditError(null);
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

  // Tell the page which element is selected (again after each reload).
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !editing_) return;
    const post = () => frame.contentWindow?.postMessage({ source: "v2c-editor", type: "select", id: selectedId }, "*");
    post();
    frame.addEventListener("load", post);
    return () => frame.removeEventListener("load", post);
  }, [selectedId, editing_, build]);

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
  }, [pinState, build, reloadKey]);

  function edit(change: Edit) {
    if (!editing || !files || !analysis || !selectedId) return;
    try {
      const element = analysis.elements.get(selectedId);
      if (element && !editing.canEditFile(element.file)) throw new Error(`${element.file} can't be edited.`);
      const { file, content } = applyEdit(files, analysis, selectedId, change);
      setEditError(null);
      if (content !== files[file]) editing.onChangeFile(file, content);
      if (change.type === "delete") setSelectedId(null);
    } catch (error) {
      setEditError(error instanceof Error ? error.message : String(error));
    }
  }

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
            }}
            aria-pressed={editMode}
            title="Click an element in the preview to change its text, look, image or link"
            className={`rounded px-2 py-0.5 text-xs ${editMode
              ? "bg-blue-600 text-white"
              : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"}`}
          >
            {editMode ? "Editing" : "Edit visually"}
          </button>
        )}
        <button
          onClick={() => setReloadKey((k) => k + 1)}
          className="rounded px-2 py-0.5 text-xs text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
        >
          Reload
        </button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto bg-zinc-100 dark:bg-zinc-950">
        {build ? (
          <iframe
            key={reloadKey}
            ref={frameRef}
            title="Generated website preview"
            sandbox="allow-scripts allow-forms allow-modals allow-popups"
            srcDoc={build.html}
            style={{ width: VIEWPORTS[viewport].width }}
            className="mx-auto block h-full border-0 bg-white"
          />
        ) : (
          <p className="p-6 text-sm text-zinc-500">The preview appears here once code is generated.</p>
        )}
        {editing_ && editing && selected && isEditStack(stack) && (
          <VisualInspector
            key={selected.id}
            element={selected}
            stack={stack}
            disabledReason={editing.disabledReason ?? (editing.canEditFile(selected.file) ? null : `${selected.file} can't be edited.`)}
            askBlockedReason={editing.askBlockedReason}
            images={assets.filter((a) => a.kind === "IMAGE" && a.url).map((a) => ({ url: a.url as string, label: a.label ? `${a.label} (${a.url})` : (a.url as string) }))}
            onEdit={edit}
            onAskAi={editing.onAskAi}
            error={editError}
            onClose={() => setSelectedId(null)}
          />
        )}
        {comments?.placing && (
          <p className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-full bg-violet-600 px-3 py-1 text-xs text-white shadow">
            Click the spot your feedback is about
          </p>
        )}
        {editMode && !selected && (
          <p className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-full bg-blue-600 px-3 py-1 text-xs text-white shadow">
            {editError ?? (editing_ ? "Click an element to change it" : "Loading the visual editor…")}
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
