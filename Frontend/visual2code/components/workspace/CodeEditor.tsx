"use client";

import Editor, { type OnMount } from "@monaco-editor/react";
import { useEffect, useRef, useSyncExternalStore } from "react";

function languageFor(path: string): string {
  if (path.endsWith(".css")) return "css";
  if (path.endsWith(".json")) return "json";
  // Monaco has no Vue mode; a .vue file is HTML with <script> and <style>.
  if (path.endsWith(".html") || path.endsWith(".vue")) return "html";
  if (path.endsWith(".ts")) return "typescript";
  if (path.endsWith(".sql")) return "sql";
  return "javascript"; // .js and .jsx
}

const darkQuery = "(prefers-color-scheme: dark)";
function subscribeTheme(callback: () => void) {
  const query = window.matchMedia(darkQuery);
  query.addEventListener("change", callback);
  return () => query.removeEventListener("change", callback);
}

/**
 * Monaco editor for one file. Monaco itself is loaded from the jsDelivr
 * CDN by @monaco-editor/react on first use.
 */
export function CodeEditor({
  path,
  value,
  readOnly,
  onChange,
  reveal,
}: {
  path: string;
  value: string;
  readOnly: boolean;
  /** A line to show and put the cursor on (n changes for each new request). */
  reveal?: { line: number; n: number } | null;
  /** Called with the path of the file that actually changed. */
  onChange: (path: string, value: string) => void;
}) {
  const dark = useSyncExternalStore(subscribeTheme, () => window.matchMedia(darkQuery).matches, () => false);
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const goTo = (line: number) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.revealLineInCenter(line);
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.focus();
  };
  const revealRef = useRef(reveal);
  useEffect(() => {
    revealRef.current = reveal;
    if (reveal) goTo(reveal.line);
  }, [reveal]);

  return (
    <Editor
      // Monaco keeps one model per path, so undo history survives switching files.
      path={path}
      value={value}
      language={languageFor(path)}
      theme={dark ? "vs-dark" : "light"}
      onMount={(editor) => {
        editorRef.current = editor;
        if (revealRef.current) goTo(revealRef.current.line);
      }}
      // While switching files, Monaco can report a change before React has
      // passed the new `path`, so read the path from the model that changed.
      onChange={(next) => {
        const changedPath = editorRef.current?.getModel()?.uri.path.replace(/^\//, "");
        if (changedPath) onChange(changedPath, next ?? "");
      }}
      loading={<p className="p-4 text-sm text-zinc-500">Loading editor…</p>}
      options={{
        readOnly,
        minimap: { enabled: false },
        fontSize: 13,
        tabSize: 2,
        wordWrap: "on",
        scrollBeyondLastLine: false,
        automaticLayout: true,
      }}
    />
  );
}
