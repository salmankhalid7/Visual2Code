"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getTimelapse, getVersionFrame, type Timelapse } from "@/lib/api";

type Frame = { url: string; image: HTMLImageElement } | "failed";
const SPEEDS = [{ label: "Slow", ms: 2000 }, { label: "Normal", ms: 1000 }, { label: "Fast", ms: 450 }];

const dateOf = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function loadImage(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = url;
  });
}

/**
 * Version time-lapse: every version as a picture, played in order with what
 * changed, to see how the site grew. Can be saved as a video to share.
 */
export function TimelapsePanel({ projectId, onOpenVersion, onClose }: {
  projectId: string;
  onOpenVersion: (versionId: string) => void;
  onClose: () => void;
}) {
  const [data, setData] = useState<Timelapse | null>(null);
  const [frames, setFrames] = useState<Record<string, Frame>>({});
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(SPEEDS[1].ms);
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState<number | null>(null);
  const urls = useRef<string[]>([]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // The list, then each picture in order (one at a time: the server takes them one by one).
  useEffect(() => {
    let active = true;
    getTimelapse(projectId).then(async (result) => {
      if (!active) return;
      setData(result);
      for (const version of result.versions) {
        if (!active) return;
        if (!result.renderable && !version.ready) {
          setFrames((f) => ({ ...f, [version.id]: "failed" }));
          continue;
        }
        try {
          const url = URL.createObjectURL(await getVersionFrame(projectId, version.id));
          urls.current.push(url);
          const image = await loadImage(url);
          if (active) setFrames((f) => ({ ...f, [version.id]: { url, image } }));
        } catch {
          if (active) setFrames((f) => ({ ...f, [version.id]: "failed" }));
        }
      }
    }, (err) => active && setError(err instanceof Error ? err.message : "Couldn't load the versions"));
    const made = urls.current;
    return () => {
      active = false;
      made.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [projectId]);

  const versions = useMemo(() => data?.versions ?? [], [data]);
  const loaded = versions.filter((v) => frames[v.id]).length;
  const current = versions[index];
  const frame = current ? frames[current.id] : undefined;

  // Playing: next picture after `speed`, waiting while the next one is still being taken.
  useEffect(() => {
    if (!playing || !versions.length) return;
    const next = versions[index + 1];
    if (!next) {
      const stop = setTimeout(() => setPlaying(false), speed);
      return () => clearTimeout(stop);
    }
    if (!frames[next.id]) return;
    const timer = setTimeout(() => setIndex((i) => Math.min(i + 1, versions.length - 1)), speed);
    return () => clearTimeout(timer);
  }, [playing, index, speed, versions, frames]);

  function play() {
    if (index >= versions.length - 1) setIndex(0);
    setPlaying(true);
  }

  /** Draws every picture with its caption onto a canvas and records it as a video. */
  const saveVideo = useCallback(async () => {
    if (!data || typeof MediaRecorder === "undefined") return;
    const { width, height } = data.frame;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height + 96;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const type = ["video/webm;codecs=vp9", "video/webm", "video/mp4"].find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
    const recorder = new MediaRecorder(canvas.captureStream(30), type ? { mimeType: type, videoBitsPerSecond: 4_000_000 } : undefined);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => event.data.size && chunks.push(event.data);
    const done = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });
    recorder.start();
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < versions.length; i++) {
      setRecording(i + 1);
      const version = versions[i];
      const shot = frames[version.id];
      ctx.fillStyle = "#18181b";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      if (shot && shot !== "failed") ctx.drawImage(shot.image, 0, 0, width, height);
      else {
        ctx.fillStyle = "#a1a1aa";
        ctx.font = "28px system-ui, sans-serif";
        ctx.fillText(`Version ${version.number} couldn't be shown`, 40, height / 2);
      }
      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 30px system-ui, sans-serif";
      ctx.fillText(`v${version.number}`, 32, height + 58);
      ctx.font = "26px system-ui, sans-serif";
      const caption = version.caption.length > 70 ? `${version.caption.slice(0, 69)}…` : version.caption;
      ctx.fillText(caption, 120, height + 58);
      ctx.fillStyle = "#a1a1aa";
      ctx.font = "20px system-ui, sans-serif";
      const when = dateOf(version.createdAt);
      ctx.fillText(when, width - 32 - ctx.measureText(when).width, height + 58);
      // Hold each picture; the last one a little longer.
      await wait(i === versions.length - 1 ? speed * 2 : speed);
    }
    recorder.stop();
    await done;
    setRecording(null);
    const blob = new Blob(chunks, { type: type || "video/webm" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `time-lapse.${type.includes("mp4") ? "mp4" : "webm"}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  }, [data, versions, frames, speed]);

  const allLoaded = versions.length > 0 && loaded === versions.length;
  const button = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800";

  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-auto bg-black/40 p-4" onClick={onClose}>
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="timelapse-title"
        onClick={(event) => event.stopPropagation()}
        className="my-8 w-full max-w-4xl space-y-3 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950"
      >
        <div className="flex items-center gap-3">
          <h2 id="timelapse-title" className="text-lg font-semibold">Time-lapse</h2>
          {versions.length > 0 && <span className="text-xs text-zinc-500">{versions.length} versions</span>}
          <button onClick={onClose} aria-label="Close" className="ml-auto rounded-md px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
        </div>
        {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-red-800 dark:bg-red-950 dark:text-red-300">{error}</p>}
        {data && versions.length === 0 && <p className="text-zinc-500">No versions yet. Generate the site first.</p>}
        {data && !data.renderable && <p className="text-xs text-amber-700 dark:text-amber-400">This server can&apos;t take pictures of versions (no browser installed), so only versions already pictured are shown.</p>}

        {current && (
          <>
            <figure className="overflow-hidden rounded-lg border border-zinc-200 bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="relative aspect-[16/10] w-full">
                {versions.map((version, i) => {
                  const shot = frames[version.id];
                  if (!shot || shot === "failed" || Math.abs(i - index) > 1) return null;
                  // eslint-disable-next-line @next/next/no-img-element -- a picture made on the server
                  return <img key={version.id} src={shot.url} alt={i === index ? `Version ${version.number}` : ""} className={`absolute inset-0 h-full w-full object-cover object-top transition-opacity duration-300 ${i === index ? "opacity-100" : "opacity-0"}`} />;
                })}
                {!frame && <p role="status" className="absolute inset-0 flex items-center justify-center text-zinc-500">Taking a picture of version {current.number}…</p>}
                {frame === "failed" && <p className="absolute inset-0 flex items-center justify-center text-zinc-500">Version {current.number} couldn&apos;t be shown.</p>}
              </div>
              <figcaption className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-zinc-200 bg-white px-4 py-2 dark:border-zinc-800 dark:bg-zinc-950">
                <span className="font-semibold">v{current.number}</span>
                <span className="min-w-0 flex-1 truncate" title={current.caption}>{current.caption}</span>
                <span className="text-xs text-zinc-500">{current.by ? `${current.by} · ` : ""}{dateOf(current.createdAt)}</span>
              </figcaption>
            </figure>

            <input
              type="range"
              min={0}
              max={versions.length - 1}
              value={index}
              onChange={(e) => { setPlaying(false); setIndex(Number(e.target.value)); }}
              aria-label="Version"
              className="w-full accent-zinc-900 dark:accent-zinc-100"
            />

            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => { setPlaying(false); setIndex((i) => Math.max(0, i - 1)); }} disabled={index === 0} aria-label="Previous version" className={button}>←</button>
              {playing
                ? <button type="button" onClick={() => setPlaying(false)} className="rounded-md bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900">Pause</button>
                : <button type="button" onClick={play} disabled={versions.length < 2} className="rounded-md bg-zinc-900 px-4 py-1.5 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">▶ Play</button>}
              <button type="button" onClick={() => { setPlaying(false); setIndex((i) => Math.min(versions.length - 1, i + 1)); }} disabled={index >= versions.length - 1} aria-label="Next version" className={button}>→</button>
              <div role="group" aria-label="Speed" className="flex overflow-hidden rounded-md border border-zinc-300 dark:border-zinc-700">
                {SPEEDS.map((s) => (
                  <button key={s.ms} type="button" aria-pressed={speed === s.ms} onClick={() => setSpeed(s.ms)} className={`px-2.5 py-1.5 text-xs ${speed === s.ms ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900" : "hover:bg-zinc-100 dark:hover:bg-zinc-800"}`}>{s.label}</button>
                ))}
              </div>
              <button type="button" onClick={() => onOpenVersion(current.id)} className={`${button} ml-auto`}>Open this version</button>
              <button type="button" onClick={() => void saveVideo()} disabled={!allLoaded || recording !== null || typeof MediaRecorder === "undefined"} title="Save the time-lapse as a video to share" className={button}>
                {recording !== null ? `Recording ${recording}/${versions.length}…` : "Save as video"}
              </button>
            </div>
            {!allLoaded && <p role="status" className="text-xs text-zinc-500">Preparing pictures: {loaded} of {versions.length}. The first time takes a few seconds per version; after that it&apos;s instant.</p>}
          </>
        )}
      </section>
    </div>
  );
}
