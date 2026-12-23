"use client";

import { useEffect, useState } from "react";
import type { LiveFile } from "@/lib/api/projects";

/** What the build view needs to know about the running build. */
export type BuildInfo = {
  status: string;
  progress: number;
  stage: string | null;
  chars: number;
  files: LiveFile[];
  tail: string | null;
  tailPath: string | null;
  /** The design it's built from; false: none was found (it designs on its own). */
  design?: { title: string; sourceLabel: string; url: string } | false | null;
  /** The page's sections as the AI writes them, top to bottom. */
  sections?: { name: string; done: boolean }[];
  /** What the AI read the site to be ("project management"), while searching designs. */
  designTopic?: string | null;
};

type Step = "read" | "design" | "plan" | "write" | "check" | "photos" | "save";
const ORDER: Step[] = ["read", "design", "plan", "write", "check", "photos", "save"];

/** Which step the build is on, from its stage or, before the AI starts, its progress. */
export function buildStep(info: Pick<BuildInfo, "progress" | "stage" | "chars">): Step {
  const { progress, stage } = info;
  if (progress >= 90) return "save";
  if (progress >= 88 || stage === "photos") return "photos";
  if (stage && ["checking", "repairing", "polishing", "comparing"].includes(stage)) return "check";
  if (progress >= 80) return "check";
  if (info.chars > 0 || stage === "continuing" || stage === "pages" || (stage === "generating" && progress >= 25)) return "write";
  if (progress >= 15 || stage === "planning") return "plan";
  if (stage === "designs" || progress >= 12) return "design";
  return "read";
}

// Words for the spinner line, a new one every few seconds, like a mind at work.
const VERBS: Record<Step, string[]> = {
  read: ["Reading", "Fathoming", "Pondering", "Musing"],
  design: ["Scouting", "Rummaging through galleries", "Sleuthing", "Hunting for a design", "Browsing"],
  plan: ["Reckoning", "Sketching", "Architecting", "Mulling", "Scheming"],
  write: ["Crafting", "Composing", "Weaving", "Conjuring", "Assembling", "Typesetting", "Brewing"],
  check: ["Inspecting", "Scrutinizing", "Tinkering", "Finessing", "Polishing"],
  photos: ["Curating photos", "Framing", "Developing"],
  save: ["Wrapping up", "Tidying", "Finishing"],
};
const STAGE_VERBS: Record<string, string[]> = {
  continuing: ["Continuing", "Pressing on", "Writing the next part"],
  pages: ["Writing the other pages at once", "Writing the pages side by side", "Filling in every page"],
  repairing: ["Mending", "Untangling", "Fixing"],
  comparing: ["Comparing with the design", "Squinting", "Eyeballing"],
};
const GLYPHS = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];

/** A ticking counter (every 120 ms): the spinner frame, the word and the time shown. */
function useTicker() {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 120);
    return () => clearInterval(timer);
  }, []);
  return tick;
}

const clock = (seconds: number) => (seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`);
const thousands = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** What the spinner says now: "Composing the Menu", "Scouting", … */
function activity(info: BuildInfo, tick: number): string {
  const step = buildStep(info);
  const words = (info.stage && STAGE_VERBS[info.stage]) || VERBS[step];
  const verb = words[Math.floor(tick / 28) % words.length];
  const writing = info.sections?.find((section) => !section.done)?.name
    ?? (step === "write" ? info.files.find((file) => !file.done)?.path.split("/").pop() : undefined);
  return step === "write" && writing ? `${verb} the ${writing}` : verb;
}

/** The newest line of code, for the dim line under the spinner. */
function lastCodeLine(tail: string | null): string | null {
  const line = tail?.split("\n").map((l) => l.trim()).filter(Boolean).at(-1);
  if (!line) return null;
  return line.length > 90 ? `${line.slice(0, 90)}…` : line;
}

/**
 * The spinner line: "✻ Composing the Menu… (42s · 12.3k chars)". `floating`
 * puts it in a small card over the page being built.
 */
export function ActivityLine({ info, floating = false, cancelling = false }: { info: BuildInfo; floating?: boolean; cancelling?: boolean }) {
  const tick = useTicker();
  const seconds = Math.floor(tick * 0.12);
  const text = cancelling ? "Stopping" : info.status === "queued" ? "Waiting for a free builder" : activity(info, tick);
  const meta = [clock(seconds), info.chars > 0 ? `${thousands(info.chars)} chars` : null].filter(Boolean).join(" · ");
  const line = (
    <p className="flex min-w-0 items-baseline gap-2 font-mono text-sm">
      <span className="w-3 shrink-0 text-center text-[#d97757]" aria-hidden>{GLYPHS[tick % GLYPHS.length]}</span>
      <span className="truncate text-[#d97757]">{text}…</span>
      <span className="shrink-0 text-xs text-zinc-400 dark:text-zinc-500">({meta})</span>
    </p>
  );
  if (!floating) return <div role="status" aria-live="polite">{line}</div>;
  return (
    <div role="status" aria-live="polite" className="pointer-events-none absolute bottom-4 left-1/2 z-30 max-w-[90%] -translate-x-1/2 rounded-full bg-white/95 px-4 py-2 shadow-lg ring-1 ring-zinc-200 backdrop-blur dark:bg-zinc-900/95 dark:ring-zinc-800">
      {line}
    </div>
  );
}

/** One finished thing in the log, with optional detail lines under it. */
function Done({ text, details = [] }: { text: string; details?: React.ReactNode[] }) {
  return (
    <li className="v2c-log-in">
      <p className="flex gap-2"><span className="text-emerald-500" aria-hidden>●</span><span className="text-zinc-800 dark:text-zinc-200">{text}</span></p>
      {details.map((detail, index) => (
        <p key={index} className="flex gap-2 pl-1 text-zinc-500"><span aria-hidden>⎿</span><span className="min-w-0">{detail}</span></p>
      ))}
    </li>
  );
}

/**
 * Shown in the preview while a new site is built and nothing can be drawn
 * yet: a short log of what's been done and one line saying what's happening
 * now, the way an assistant shows its work. The site takes over as soon as
 * its first section is written.
 */
export function BuildScreen({ info }: { info: BuildInfo }) {
  const step = buildStep(info);
  const at = ORDER.indexOf(step);
  const past = (s: Step) => at > ORDER.indexOf(s);
  const sections = info.sections ?? [];
  const finished = sections.filter((section) => section.done).map((section) => section.name);
  const code = lastCodeLine(info.tail);

  return (
    <div className="h-full min-h-[420px] w-full overflow-auto bg-white dark:bg-zinc-950">
      <style>{"@keyframes v2cLogIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}.v2c-log-in{animation:v2cLogIn .45s ease-out both}"}</style>
      <div className="mx-auto flex max-w-2xl flex-col gap-4 px-6 pt-[14vh] pb-10 font-mono text-sm leading-relaxed">
        <ul className="flex flex-col gap-3">
          {past("read") && <Done text="Read your request" />}
          {past("design") && info.design && (
            <Done text="Found a design to build from" details={[<>{info.design.title ? <>&ldquo;{info.design.title}&rdquo; on </> : null}{info.design.sourceLabel}</>]} />
          )}
          {past("design") && info.design === false && (
            <Done text="No close design match" details={["Designing it from scratch with your project's skills"]} />
          )}
          {past("plan") && <Done text="Planned the pages and style" />}
          {finished.length > 0 && (
            <Done text={`Built ${finished.length} section${finished.length === 1 ? "" : "s"}`} details={[finished.join(" · ")]} />
          )}
          {past("write") && <Done text="Wrote the code" />}
          {past("check") && <Done text="Checked it and fixed what was off" />}
          {past("photos") && <Done text="Added real photos" />}
        </ul>
        <div>
          <ActivityLine info={info} />
          {code && step === "write" && (
            <p className="mt-1 flex gap-2 truncate pl-1 text-xs text-zinc-400 dark:text-zinc-600"><span aria-hidden>⎿</span><span className="truncate">{code}</span></p>
          )}
          {step === "design" && (
            <p className="mt-1 flex gap-2 pl-1 text-xs text-zinc-400 dark:text-zinc-600"><span aria-hidden>⎿</span><span>{info.designTopic ? `Looking for ${info.designTopic} designs on Awwwards, Dribbble, Behance and 8 more galleries` : "Awwwards, Dribbble, Behance, v0, Lovable and 6 more galleries"}</span></p>
          )}
        </div>
      </div>
    </div>
  );
}

/** "Live: building Menu (2 sections done)" for screen readers and the label. */
export function sectionNote(sections: { name: string; done: boolean }[] | undefined): string | null {
  if (!sections?.length) return null;
  const writing = sections.find((section) => !section.done);
  const finished = sections.filter((section) => section.done).length;
  return writing ? `Live: building ${writing.name} (${finished} section${finished === 1 ? "" : "s"} done)` : null;
}
