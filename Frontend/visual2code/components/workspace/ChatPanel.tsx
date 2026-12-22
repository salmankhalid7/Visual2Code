"use client";

import { FigmaImport } from "./FigmaImport";
import { useEffect, useRef, useState } from "react";
import type { AiChoice, Job, ProjectSkills, Version } from "@/lib/api";
import { VoiceButton } from "./VoiceButton";
import { AiPicker } from "./AiPicker";

/** A picture or PDF for the next request. `assetId`: already saved (a captured website). */
export type Attachment = { file: File; label: string; url: string; assetId?: string; source?: string };
/** What attached pictures are for: copy the design, or only borrow its feel. */
export type ReferenceUse = "copy" | "feel";

const isPdfFile = (file: File) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

const MAX_ATTACHMENTS = 6;

const SOURCE_LABEL: Record<Version["source"], string> = {
  GENERATION: "Generated",
  CHAT_EDIT: "Edited by AI",
  MANUAL_EDIT: "Edited by hand",
  ROLLBACK: "Restored",
  GITHUB_PULL: "Pulled from GitHub",
  GITHUB_IMPORT: "Imported from GitHub",
  DUPLICATE: "Copied from another project",
};

// Matches the backend's progress per pipeline stage (generationProcessor STAGE_PROGRESS).
function stageFor(job: Job): string {
  if (job.status === "queued") return "Waiting in queue";
  if (job.status === "retrying") return "The AI had a hiccup, trying again";
  if (job.progress >= 15 && job.progress < 25) return "Picking the best technology for your site";
  if (job.progress < 25) return "Reading your screenshots";
  if (job.progress < 55) return "Writing the code";
  if (job.progress < 80) return "Writing the rest of the page";
  if (job.progress < 83) return "Checking the code works";
  if (job.progress < 86) return "Fixing a few problems in the code";
  if (job.progress < 90) return "Comparing with your screenshot and polishing";
  return "Saving the new version";
}

/** "≈ $0.04 AI cost" (estimate), noting when the workspace's own key paid. */
function costLabel(version: Version): string | null {
  const { costMicros, keySource } = version.meta ?? {};
  if (keySource === "demo" || costMicros === undefined) return null;
  if (keySource === "chatgpt_plan") return "on your ChatGPT plan";
  if (costMicros === null) return "AI cost unknown";
  const usd = costMicros / 1_000_000;
  const amount = usd > 0 && usd < 0.01 ? "<$0.01" : `≈ $${usd.toFixed(2)}`;
  return `${amount}${keySource === "workspace" ? " on your key" : " AI cost"}`;
}

/** "Built with UI/UX Pro Max, Mobile-first (+ Taste Skill for this build)". */
function skillsSummary(version: Version): string | null {
  const used = version.meta?.skills ?? [];
  const parts = version.meta?.components ?? [];
  if (!used.length && !parts.length) return null;
  const always = used.filter((s) => !s.oneBuild && !s.auto).map((s) => s.title);
  const once = used.filter((s) => s.oneBuild).map((s) => s.title);
  const auto = used.filter((s) => s.auto).map((s) => s.title);
  const names = [...always, ...once.map((t) => `${t} (this build)`), ...auto.map((t) => `${t} (AI's pick)`)];
  const libraryTitle: Record<string, string> = { kokonutui: "Kokonut UI", smoothui: "SmoothUI", bklit: "Bklit UI" };
  const added = parts.map((c) => `${c.title} (${libraryTitle[c.library] ?? c.library})`);
  return [names.length ? `Built with ${names.join(", ")}` : null, added.length ? `Added ${added.join(", ")}` : null].filter(Boolean).join(". ");
}

/** "Check skills", or how the kept check went. */
function checkLabel(version: Version): string {
  const results = version.meta?.skillCheck?.results;
  if (!results) return "Check skills";
  const off = results.filter((r) => r.verdict !== "follows").length;
  return off ? `Skills: ${off} to fix` : "Skills: all followed ✓";
}

function changeSummary(version: Version): string | null {
  const changed = version.meta?.changedFiles?.length ?? 0;
  const deleted = version.meta?.deletedFiles?.length ?? 0;
  const fixed = version.meta?.pipeline?.repairs ? version.meta.pipeline.fixedProblems.length : 0;
  const parts = [
    changed && `${changed} file${changed === 1 ? "" : "s"} written`,
    deleted && `${deleted} deleted`,
    fixed && `auto-fixed ${fixed} problem${fixed === 1 ? "" : "s"}`,
    costLabel(version),
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

/**
 * Conversation with the AI: the version history as a chat log, plus a
 * composer that starts a generation (first time) or an edit (afterwards).
 */
export function ChatPanel({
  versions,
  currentVersionId,
  job,
  blockedReason,
  onSend,
  onSelectVersion,
  onCancel,
  onCaptureWebsite,
  onFindDribbble,
  onImportFigma,
  onStartFromBusiness,
  skills = null,
  onOpenSkills,
  onCheckSkills,
}: {
  versions: Version[];
  currentVersionId: string | null;
  job: Job | null;
  blockedReason: string | null;
  /** Resolves to whether the request was accepted; errors are shown by the caller. */
  onSend: (prompt: string, attachments: Attachment[], ai: AiChoice | null, skillIds: string[], referenceUse: ReferenceUse) => Promise<boolean>;
  onSelectVersion: (id: string) => void;
  /** Stops the running generation; absent for people who can't edit. */
  onCancel?: () => Promise<void>;
  /** "Start from a website": captures the page and returns its pictures. */
  onCaptureWebsite?: (url: string) => Promise<Attachment[]>;
  /** "Find designs": picks designs from Awwwards, Made in Webflow, Aura, Lapa Ninja, v0, Lovable, SaaS Landing Page, Dribbble, Behance and galleries for the kind of site described. */
  onFindDribbble?: (prompt: string) => Promise<Attachment[]>;
  /** "From Figma": imports a frame link (a token the first time) and returns its pictures. */
  onImportFigma?: (url: string, token: string | null) => Promise<Attachment[]>;
  /** Opens "Start from your business" (a whole site from a few questions), for a project with no site yet. */
  onStartFromBusiness?: () => void;
  /** The workspace's skills as this project uses them. */
  skills?: ProjectSkills | null;
  /** Opens "Skills for this project". */
  onOpenSkills?: () => void;
  /** Opens "Does it follow its skills?" for a version built with skills. */
  onCheckSkills?: (version: Version) => void;
}) {
  // Skills picked for the next build only.
  const [oneBuild, setOneBuild] = useState<string[]>([]);
  const [pickingSkill, setPickingSkill] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [referenceUse, setReferenceUse] = useState<ReferenceUse>("copy");
  const hasPictures = attachments.some((a) => !isPdfFile(a.file));
  const feel = hasPictures && referenceUse === "feel";
  const [sending, setSending] = useState(false);
  // "From a website": the address box, while open.
  const [siteUrl, setSiteUrl] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  // "From Dribbble": what to search for, while the box is open.
  const [dribbbleQuery, setDribbbleQuery] = useState<string | null>(null);
  const [searchingDribbble, setSearchingDribbble] = useState(false);
  const [dribbbleError, setDribbbleError] = useState<string | null>(null);

  async function findDribbble(event?: React.SyntheticEvent) {
    event?.preventDefault();
    if (!onFindDribbble || !dribbbleQuery?.trim() || searchingDribbble) return;
    setSearchingDribbble(true);
    setDribbbleError(null);
    try {
      const pictures = await onFindDribbble(dribbbleQuery.trim());
      setAttachments((current) => [...current, ...pictures].slice(0, MAX_ATTACHMENTS));
      setDribbbleQuery(null);
    } catch (err) {
      setDribbbleError(err instanceof Error ? err.message : "Couldn't find designs");
    } finally {
      setSearchingDribbble(false);
    }
  }
  // Which AI runs the next generation (null: the server default).
  const [ai, setAi] = useState<AiChoice | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const logEnd = useRef<HTMLDivElement>(null);
  const history = [...versions].sort((a, b) => a.number - b.number);
  const isEdit = versions.length > 0;

  useEffect(() => {
    logEnd.current?.scrollIntoView({ block: "end" });
  }, [versions.length, job?.status]);

  // Free the object URLs used for thumbnails when they leave the composer.
  const attachmentsRef = useRef(attachments);
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);
  useEffect(() => () => attachmentsRef.current.forEach((a) => URL.revokeObjectURL(a.url)), []);

  function addFiles(list: FileList | null) {
    if (!list) return;
    // Images, and PDFs (their pages are sent to the AI as pictures, their text as text).
    const accepted = [...list].filter((file) => file.type.startsWith("image/") || isPdfFile(file));
    setAttachments((current) => [
      ...current,
      // Guess "desktop" only for the very first image; the user labels the rest.
      ...accepted.map((file, i) => ({
        file,
        label: current.length === 0 && i === 0 && !isPdfFile(file) ? "desktop" : "",
        url: URL.createObjectURL(file),
      })),
    ].slice(0, MAX_ATTACHMENTS));
  }

  async function capture(event?: React.SyntheticEvent) {
    event?.preventDefault();
    if (!onCaptureWebsite || !siteUrl?.trim() || capturing) return;
    setCapturing(true);
    setCaptureError(null);
    try {
      const pictures = await onCaptureWebsite(siteUrl.trim());
      setAttachments((current) => [...current, ...pictures].slice(0, MAX_ATTACHMENTS));
      setSiteUrl(null);
    } catch (err) {
      setCaptureError(err instanceof Error ? err.message : "Couldn't get that website");
    } finally {
      setCapturing(false);
    }
  }

  const canSend = !sending && !capturing && !searchingDribbble && !job && !blockedReason &&
    (isEdit ? prompt.trim().length > 0 : prompt.trim().length > 0 || attachments.length > 0);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSend) return;
    setSending(true);
    try {
      // On failure keep the prompt and images so the user can retry.
      const library = new Set(skills?.skills.map((skill) => skill.id) ?? []);
      if (!(await onSend(prompt.trim(), attachments, ai, oneBuild.filter((id) => library.has(id)), feel ? "feel" : "copy"))) return;
      attachments.forEach((a) => URL.revokeObjectURL(a.url));
      setAttachments([]);
      setPrompt("");
      setOneBuild([]);
      setPickingSkill(false);
    } finally {
      setSending(false);
    }
  }

  return (
    <section aria-label="Chat" className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-sm">
        {history.length === 0 && !job && (
          <p className="text-zinc-500">
            Attach one or more screenshots of a website (desktop and mobile both help) or a PDF (a design export,
            brochure or menu), add any notes, and press Generate.
          </p>
        )}
        {history.length === 0 && !job && onStartFromBusiness && (
          <div className="space-y-2 rounded-lg border border-dashed border-zinc-300 p-3 dark:border-zinc-700">
            <p className="font-medium">No design? No problem.</p>
            <p className="text-zinc-500">Answer a few questions about your business and the AI builds the whole site: pages, text, colours and a working contact form.</p>
            <button type="button" onClick={onStartFromBusiness} disabled={blockedReason !== null} className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
              Start from your business
            </button>
          </div>
        )}
        {history.map((version) => (
          <div key={version.id} className="space-y-1.5">
            {version.prompt && (
              <p className="ml-6 whitespace-pre-wrap rounded-lg bg-zinc-900 px-3 py-2 text-white dark:bg-zinc-100 dark:text-zinc-900">
                {version.prompt}
              </p>
            )}
            <button
              onClick={() => onSelectVersion(version.id)}
              className={`block w-full rounded-lg border px-3 py-2 text-left ${version.id === currentVersionId
                ? "border-zinc-900 dark:border-zinc-200"
                : "border-zinc-200 hover:border-zinc-400 dark:border-zinc-800 dark:hover:border-zinc-600"}`}
            >
              <span className="font-medium">v{version.number}</span>{" "}
              <span className="text-zinc-500">· {SOURCE_LABEL[version.source]}</span>
              {version.source === "GENERATION" && !!version.meta?.imageCount && (
                <span className="text-zinc-500"> from {version.meta.imageCount} image{version.meta.imageCount === 1 ? "" : "s"}</span>
              )}
              {version.source === "ROLLBACK" && version.meta?.restoredFromNumber !== undefined && (
                <span className="text-zinc-500"> from v{version.meta.restoredFromNumber}</span>
              )}
              {changeSummary(version) &&<span className="block text-xs text-zinc-500">{changeSummary(version)}</span>}
              {skillsSummary(version) && <span className="block text-xs text-violet-700 dark:text-violet-300">✦ {skillsSummary(version)}</span>}
            </button>
            {onCheckSkills && skillsSummary(version) && (version.id === currentVersionId || version.meta?.skillCheck) && (
              <button type="button" onClick={() => onCheckSkills(version)} className="text-xs text-zinc-500 underline hover:text-zinc-900 dark:hover:text-zinc-100">
                {checkLabel(version)}
              </button>
            )}
          </div>
        ))}
        {job && (
          <div role="status" className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="flex items-center gap-2">
              <p className="flex-1 text-zinc-600 dark:text-zinc-400">
                {job.cancelRequested ? "Cancelling" : stageFor(job)}…
              </p>
              {onCancel && !job.cancelRequested && (
                <button
                  type="button"
                  onClick={() => void onCancel()}
                  className="rounded px-2 py-0.5 text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  Cancel
                </button>
              )}
            </div>
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
              <div className="h-full bg-zinc-900 transition-all dark:bg-zinc-100" style={{ width: `${Math.max(job.progress, 4)}%` }} />
            </div>
            {/* Files appear here as the AI writes them. */}
            {job.live && job.live.files.length > 0 && (
              <ul className="mt-2 space-y-0.5 font-mono text-xs" aria-label="Files being written">
                {job.live.files.map((file) => (
                  <li key={file.path} className={file.done ? "text-zinc-500" : "text-zinc-900 dark:text-zinc-100"}>
                    <span aria-hidden="true">{file.done ? "✓" : "…"}</span>{" "}
                    {file.path.replace(/^src\//, "")}
                    <span className="sr-only">{file.done ? " written" : " being written"}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div ref={logEnd} />
      </div>

      <form onSubmit={submit} className="space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
        {attachments.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {attachments.map((attachment, index) => (
              <li key={attachment.url} className="w-24 space-y-1">
                <div className="relative">
                  {isPdfFile(attachment.file) ? (
                    <div className="flex h-16 w-24 flex-col items-center justify-center rounded border border-zinc-200 bg-zinc-50 px-1 text-center dark:border-zinc-700 dark:bg-zinc-900">
                      <span className="rounded bg-red-700 px-1 text-[10px] font-bold text-white">PDF</span>
                      <span className="mt-1 w-full truncate text-[10px] text-zinc-600 dark:text-zinc-400" title={attachment.file.name}>{attachment.file.name}</span>
                    </div>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element -- local object URL
                    <img src={attachment.url} alt={attachment.file.name} className="h-16 w-24 rounded border border-zinc-200 object-cover dark:border-zinc-700" />
                  )}
                  <button
                    type="button"
                    onClick={() => setAttachments((all) => all.filter((_, i) => i !== index))}
                    aria-label={`Remove ${attachment.file.name}`}
                    className="absolute -right-1.5 -top-1.5 rounded-full bg-zinc-900 px-1.5 text-xs text-white"
                  >
                    ×
                  </button>
                </div>
                {attachment.source && <p className="truncate text-[10px] text-zinc-500" title={attachment.source}>{attachment.label === "mobile" ? "Phone" : "Desktop"} · {attachment.source}</p>}
                {!isPdfFile(attachment.file) && !attachment.assetId && <select
                  aria-label={`What ${attachment.file.name} shows`}
                  value={attachment.label}
                  onChange={(e) => setAttachments((all) => all.map((a, i) => (i === index ? { ...a, label: e.target.value } : a)))}
                  className="w-full rounded border border-zinc-300 bg-white text-xs dark:border-zinc-700 dark:bg-zinc-900"
                >
                  <option value="">Section</option>
                  <option value="desktop">Desktop</option>
                  <option value="mobile">Mobile</option>
                  <option value="tablet">Tablet</option>
                </select>}
              </li>
            ))}
          </ul>
        )}
        {hasPictures && (
          <div className="space-y-1">
            <div role="radiogroup" aria-label="What the pictures are for" className="grid grid-cols-2 gap-1 rounded-md bg-zinc-100 p-0.5 text-xs dark:bg-zinc-900">
              {([["copy", "Copy this design"], ["feel", "Borrow the feel"]] as const).map(([value, text]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={referenceUse === value}
                  onClick={() => setReferenceUse(value)}
                  className={`rounded px-2 py-1 ${referenceUse === value ? "bg-white font-medium shadow-sm dark:bg-zinc-700" : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400"}`}
                >
                  {text}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-zinc-500">
              {feel
                ? "Keeps the look (layout, colours and fonts) and changes only the text, photos and logo to yours. Say what your business is below, or leave it empty."
                : "Rebuilds the picture as closely as it can."}
            </p>
          </div>
        )}
        {siteUrl !== null && (
          <div className="space-y-1 rounded-md border border-zinc-200 p-2 dark:border-zinc-800">
            <label htmlFor="site-url" className="block text-xs font-medium">Website address</label>
            <div className="flex gap-2">
              <input
                id="site-url"
                autoFocus
                value={siteUrl}
                onChange={(e) => setSiteUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void capture(e);
                  if (e.key === "Escape") setSiteUrl(null);
                }}
                placeholder="example.com"
                inputMode="url"
                className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
              />
              <button type="button" onClick={() => void capture()} disabled={capturing || !siteUrl.trim()} className="rounded-md bg-zinc-900 px-3 py-1 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
                {capturing ? "Taking pictures…" : "Get it"}
              </button>
              <button type="button" onClick={() => setSiteUrl(null)} aria-label="Cancel" className="rounded-md px-2 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
            </div>
            <p className="text-xs text-zinc-500">
              {capturing ? "Opening the site and taking pictures on a computer and a phone. This takes up to a minute." : "We take pictures of the page on a computer and a phone, and read its text, then build it like from screenshots. Only use sites you have the right to copy."}
            </p>
            {captureError && <p role="alert" className="text-xs text-red-600">{captureError}</p>}
          </div>
        )}
        {dribbbleQuery !== null && (
          <div className="space-y-1 rounded-md border border-zinc-200 p-2 dark:border-zinc-800">
            <label htmlFor="dribbble-query" className="block text-xs font-medium">What kind of site?</label>
            <div className="flex gap-2">
              <input
                id="dribbble-query"
                autoFocus
                value={dribbbleQuery}
                onChange={(e) => setDribbbleQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void findDribbble(e);
                  if (e.key === "Escape") setDribbbleQuery(null);
                }}
                placeholder="e.g. bakery website"
                className="min-w-0 flex-1 rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
              />
              <button type="button" onClick={() => void findDribbble()} disabled={searchingDribbble || !dribbbleQuery.trim()} className="rounded-md bg-zinc-900 px-3 py-1 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900">
                {searchingDribbble ? "Searching…" : "Find designs"}
              </button>
              <button type="button" onClick={() => setDribbbleQuery(null)} aria-label="Cancel" className="rounded-md px-2 text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800">×</button>
            </div>
            <p className="text-xs text-zinc-500">
              {searchingDribbble ? "Searching Awwwards, Made in Webflow, Aura, Lapa Ninja, v0, Lovable, SaaS Landing Page, Dribbble, Behance and live-site galleries, and downloading the best designs. This takes about 20 seconds." : "Picks matching designs from Awwwards, Made in Webflow, Aura, Lapa Ninja, v0, Lovable, SaaS Landing Page, Dribbble, Behance and live-site galleries, different ones each time. Your site keeps their look, with your own text, photos and logo."}
            </p>
            {dribbbleError && <p role="alert" className="text-xs text-red-600">{dribbbleError}</p>}
          </div>
        )}
        <label htmlFor="chat-prompt" className="sr-only">Message</label>
        <textarea
          id="chat-prompt"
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit(e);
          }}
          onPaste={(e) => addFiles(e.clipboardData.files)}
          placeholder={isEdit ? "Describe a change, e.g. make the header sticky (or press Talk and say it)" : feel ? "Your business, e.g. Wickfield Bakehouse in Lahore, sourdough and pastries, open 7am to 9pm" : "Optional notes about the design"}
          className="w-full resize-none rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:focus:border-zinc-300"
        />
        {!blockedReason && <AiPicker needsVision={attachments.length > 0} onChange={setAi} />}
        {!blockedReason && skills && (
          <SkillsRow
            skills={skills}
            picked={oneBuild}
            picking={pickingSkill}
            onPicking={setPickingSkill}
            onPick={(id) => setOneBuild((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id].slice(0, skills.limits.oneBuild)))}
            onOpenSkills={onOpenSkills}
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          <VoiceButton value={prompt} onChange={setPrompt} disabled={sending || !!job || !!blockedReason} />
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,application/pdf,.pdf"
            multiple
            hidden
            onChange={(e) => {
              addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
          >
            Attach images or PDF
          </button>
          {onCaptureWebsite && siteUrl === null && (
            <button
              type="button"
              onClick={() => { setSiteUrl(""); setCaptureError(null); }}
              title="Paste a website's address to start from how it looks"
              className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              From a website
            </button>
          )}
          {onFindDribbble && dribbbleQuery === null && (
            <button
              type="button"
              onClick={() => { setDribbbleQuery(prompt.trim().slice(0, 80)); setDribbbleError(null); }}
              title="Find award-winning designs on Awwwards, Made in Webflow, Aura, Lapa Ninja, v0, Lovable, SaaS Landing Page, Dribbble and Behance to borrow"
              className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Find designs
            </button>
          )}
          {onImportFigma && (
            <FigmaImport onImport={onImportFigma} onAdded={(pictures) => setAttachments((current) => [...current, ...pictures].slice(0, MAX_ATTACHMENTS))} />
          )}
          <button
            type="submit"
            disabled={!canSend}
            className="ml-auto rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
          >
            {sending ? "Sending…" : isEdit ? "Send" : "Generate"}
          </button>
        </div>
        {blockedReason && <p className="text-xs text-amber-700 dark:text-amber-400">{blockedReason}</p>}
      </form>
    </section>
  );
}

/**
 * Under the message box: the skills this project uses, and skills picked for
 * the next build only (up to the limit).
 */
function SkillsRow({ skills, picked, picking, onPicking, onPick, onOpenSkills }: {
  skills: ProjectSkills;
  picked: string[];
  picking: boolean;
  onPicking: (open: boolean) => void;
  onPick: (id: string) => void;
  onOpenSkills?: () => void;
}) {
  const active = skills.skills.filter((s) => s.active);
  const extra = skills.skills.filter((s) => !s.active);
  const chosen = extra.filter((s) => picked.includes(s.id));
  const full = picked.length >= skills.limits.oneBuild;
  return (
    <div className="space-y-1.5 text-xs">
      <p className="text-zinc-500">
        <span aria-hidden>✦ </span>
        {active.length ? (
          <span title={active.map((s) => s.title).join(", ")}>
            Skills: {active.slice(0, 2).map((s) => s.title).join(", ")}{active.length > 2 && ` +${active.length - 2} more`}
          </span>
        ) : "No skills in use"}
        {onOpenSkills && (
          <>
            {" · "}
            <button type="button" onClick={onOpenSkills} className="underline hover:text-zinc-900 dark:hover:text-zinc-100">
              {active.length ? "Change" : "Add"}
            </button>
          </>
        )}
      </p>
      {(chosen.length > 0 || extra.length > 0) && (
        <div className="flex flex-wrap items-center gap-1">
          {chosen.map((s) => (
            <span key={s.id} className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-violet-800 dark:bg-violet-950 dark:text-violet-200">
              {s.title}
              <button type="button" onClick={() => onPick(s.id)} aria-label={`Don't use ${s.title} for this build`} className="leading-none">×</button>
            </span>
          ))}
          {extra.length > 0 && !full && (
            <button type="button" onClick={() => onPicking(!picking)} aria-expanded={picking} className="rounded-full border border-dashed border-zinc-300 px-2 py-0.5 text-zinc-600 hover:border-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
              + Skill for this build
            </button>
          )}
        </div>
      )}
      {picking && (
        <ul
          role="listbox"
          aria-label="Skills for this build"
          aria-multiselectable="true"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              onPicking(false);
            }
          }}
          className="max-h-48 overflow-auto rounded-md border border-zinc-200 bg-white p-1 dark:border-zinc-800 dark:bg-zinc-900">
          {extra.map((s) => {
            const on = picked.includes(s.id);
            return (
              <li key={s.id} role="none">
                <button
                  type="button"
                  role="option"
                  aria-selected={on}
                  disabled={!on && full}
                  onClick={() => onPick(s.id)}
                  className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800"
                >
                  <span aria-hidden className="mt-px w-3">{on ? "✓" : ""}</span>
                  <span className="min-w-0">
                    <span className="block font-medium text-zinc-900 dark:text-zinc-100">{s.title}</span>
                    <span className="line-clamp-1 text-zinc-500">{s.description}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
