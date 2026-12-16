"use client";

import { useAuth, UserButton } from "@clerk/nextjs";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ApiError,
  listSubmissions,
  listComments,
  captureWebsite,
  importFigma,
  downloadAsset,
  duplicateProject,
  cancelGeneration,
  getJob,
  getProject,
  getVersion,
  downloadVersionZip,
  listVersions,
  restoreVersion,
  saveVersion,
  startGeneration,
  getBrand,
  recordPhotoUse,
  searchStockPhotos,
  uploadAsset,
  isReference,
  isSiteAsset,
  type AiChoice,
  type Job,
  type ProjectDetail,
  type Version,
  type VersionWithFiles,
} from "@/lib/api";
import { AppHeader } from "../AppHeader";
import { StatusBadge } from "../StatusBadge";
import { ChatPanel, type Attachment } from "./ChatPanel";
import { FileTree } from "./FileTree";
import { Preview, type EditKind } from "./Preview";
import { StackPicker } from "./StackPicker";
import { isEditableFile, type ProjectStack } from "@/lib/stacks";
import { SeoPanel } from "./SeoPanel";
import { ComparePanel } from "./ComparePanel";
import { AssetsPanel } from "./AssetsPanel";
import { GithubPanel } from "./GithubPanel";
import { PublishPanel } from "./PublishPanel";
import { SharePanel } from "./SharePanel";
import { FeedbackPanel } from "./FeedbackPanel";
import { DesignCheckPanel } from "./DesignCheckPanel";
import { BlocksPanel } from "./BlocksPanel";
import { InboxPanel } from "./InboxPanel";
import { BusinessPanel } from "./BusinessPanel";
import { PhotosPanel } from "./PhotosPanel";
import { TranslatePanel } from "./TranslatePanel";
import { StatsPanel } from "./StatsPanel";
import { SuggestionsPanel } from "./SuggestionsPanel";
import { BrandPanel } from "./BrandPanel";
import { TimelapsePanel } from "./TimelapsePanel";
import { LiveBanner, PresenceFaces, useLivePresence } from "./LivePresence";
import { loadSiteAssets, type LoadedAsset } from "@/lib/siteAssets";
import { savedAiChoice } from "./AiPicker";

// Monaco touches `window` on import, so it only loads in the browser.
const CodeEditor = dynamic(() => import("./CodeEditor").then((m) => m.CodeEditor), {
  ssr: false,
  loading: () => <p className="p-4 text-sm text-zinc-500">Loading editor…</p>,
});

const POLL_MS = 1000;

/** The file to open first: the page component (React) or the home page (HTML). */
function firstFile(paths: string[]): string {
  return ["src/App.jsx", "src/App.vue", "index.html"].find((file) => paths.includes(file)) ?? paths[0] ?? "";
}

function toMap(version: VersionWithFiles | null): Record<string, string> {
  return Object.fromEntries((version?.files ?? []).map((file) => [file.path, file.content]));
}

export function Workspace({ projectId }: { projectId: string }) {
  // proxy.ts already requires sign-in for /projects. Keyed by user and
  // workspace so switching either starts from a clean state.
  const { isLoaded, userId, orgId } = useAuth();
  if (!isLoaded) return null;
  return <WorkspaceView key={`${userId}:${orgId ?? "personal"}`} projectId={projectId} />;
}

/** Shown when the project isn't in the workspace selected in the switcher. */
function NotInWorkspace() {
  return (
    <div className="flex flex-1 flex-col">
      <AppHeader />
      <div role="alert" className="mx-auto mt-24 w-full max-w-md space-y-3 px-4 text-sm">
        <h1 className="text-lg font-semibold">Project not found here</h1>
        <p className="text-zinc-600 dark:text-zinc-400">
          It may belong to another workspace: use the switcher above to pick the team (or your personal workspace)
          it was created in. It may also have been deleted, or you may no longer be a member of its team.
        </p>
        <Link href="/" className="inline-block underline">Back to projects</Link>
      </div>
    </div>
  );
}

function WorkspaceView({ projectId }: { projectId: string }) {
  const [notFound, setNotFound] = useState(false);
  const [project, setProject] = useState<ProjectDetail | null>(null);
  const [versions, setVersions] = useState<Version[]>([]);
  const [current, setCurrent] = useState<VersionWithFiles | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [activePath, setActivePath] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  // True while following a job this tab didn't start (see the polling effect).
  const [watching, setWatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<"restoring" | "downloading" | null>(null);
  const [seoOpen, setSeoOpen] = useState(false);
  const [matchOpen, setMatchOpen] = useState(false);
  const [blocksOpen, setBlocksOpen] = useState(false);
  const [businessOpen, setBusinessOpen] = useState(false);
  const [photosOpen, setPhotosOpen] = useState(false);
  const [translateOpen, setTranslateOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [ideasOpen, setIdeasOpen] = useState(false);
  const [brandOpen, setBrandOpen] = useState(false);
  const [timelapseOpen, setTimelapseOpen] = useState(false);
  // Messages from the site's forms: the panel, and how many are unread.
  const [inboxOpen, setInboxOpen] = useState(false);
  const [inboxUnread, setInboxUnread] = useState(0);
  const [compareOpen, setCompareOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [githubOpen, setGithubOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  // Feedback left on the share link: how many are waiting, and the panel.
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackCount, setFeedbackCount] = useState(0);
  const [copying, setCopying] = useState(false);
  const router = useRouter();
  const [publishIntent, setPublishIntent] = useState<"publish" | null>(null);
  const [publishNotice, setPublishNotice] = useState<string | null>(null);
  // Back from connecting GitHub after asking for a backup: the panel does it without another click.
  const [githubIntent, setGithubIntent] = useState<"backup" | null>(null);
  // The project's site files with their contents, for the preview.
  const [loadedAssets, setLoadedAssets] = useState<LoadedAsset[]>([]);

  // Scaffold files hold the project together; only the app's own code is edited.
  const stack: ProjectStack = project?.stack ?? "react";
  const isReadOnly = useCallback((path: string) => !isEditableFile(path, stack), [stack]);
  const original = useMemo(() => toMap(current), [current]);
  const files = useMemo(() => (current ? { ...original, ...drafts } : null), [current, original, drafts]);
  const modified = useMemo(
    () => new Set(Object.keys(drafts).filter((path) => drafts[path] !== original[path])),
    [drafts, original],
  );
  const dirty = modified.size > 0;
  // What the unsaved visual edits changed, for the saved version's caption.
  const [editKinds, setEditKinds] = useState<EditKind[]>([]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- nothing unsaved: start the list again
    if (!dirty) setEditKinds([]);
  }, [dirty]);
  // The brand kit's colours, offered first by the visual editor (again after the kit panel closes).
  const [brandColors, setBrandColors] = useState<string[]>([]);
  // versions come newest first.
  const viewingOld = Boolean(current && versions[0] && current.id !== versions[0].id);

  const openVersion = useCallback(async (versionId: string) => {
    const version = await getVersion(projectId, versionId);
    setCurrent(version);
    setDrafts({});
    setActivePath((path) => (path && version.files.some((f) => f.path === path) ? path : firstFile(version.files.map((f) => f.path))));
  }, [projectId]);

  const refresh = useCallback(async (openLatest: boolean) => {
    const [detail, list] = await Promise.all([getProject(projectId), listVersions(projectId)]);
    setProject(detail);
    setVersions(list);
    if (openLatest && detail.latestVersion) await openVersion(detail.latestVersion.id);
  }, [projectId, openVersion]);

  useEffect(() => {
    if (brandOpen) return;
    let active = true;
    getBrand(projectId).then(
      ({ brand }) => active && setBrandColors(brand ? [...new Set(Object.values(brand.colors).map((c) => c.toLowerCase()))] : []),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [projectId, brandOpen]);

  const projectAssets = project?.assets;
  useEffect(() => {
    let active = true;
    listComments(projectId).then((list) => active && setFeedbackCount(list.length), () => undefined);
    listSubmissions(projectId).then((inbox) => active && setInboxUnread(inbox.unread), () => undefined);
    return () => { active = false; };
  }, [projectId]);

  useEffect(() => {
    if (!projectAssets) return;
    let active = true;
    loadSiteAssets(projectId, projectAssets).then((loaded) => active && setLoadedAssets(loaded));
    return () => { active = false; };
  }, [projectId, projectAssets]);

  // First load, and resume a job that was running when the page was left.
  useEffect(() => {
    let active = true;
    Promise.all([getProject(projectId), listVersions(projectId)])
      .then(async ([detail, list]) => {
        if (!active) return;
        setProject(detail);
        setVersions(list);
        const back = new URLSearchParams(window.location.search);
        if (back.get("github") === "connected") {
          setGithubOpen(true);
          if (back.get("then") === "backup") setGithubIntent("backup");
          // So a reload doesn't do it again.
          window.history.replaceState(null, "", window.location.pathname);
        }
        // Back from Vercel (the one-click connect): carry on publishing, or say what happened.
        const vercelResult = back.get("vercel");
        if (vercelResult) {
          setPublishOpen(true);
          if (vercelResult === "connected") setPublishIntent(back.get("then") === "publish" ? "publish" : null);
          else setPublishNotice(vercelResult === "denied" ? "You didn't allow Visual2Code on Vercel, so nothing was connected." : vercelResult === "invalid_state" ? "That sign-in link expired. Start again." : "Vercel didn't complete the connection. Try again.");
          window.history.replaceState(null, "", window.location.pathname);
        }
        // A generation started earlier, in another tab, or by a teammate.
        if (detail.activeJob) {
          setJob(detail.activeJob);
          setWatching(true);
        }
        if (detail.latestVersion) await openVersion(detail.latestVersion.id);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 404) setNotFound(true);
        else setError(err instanceof Error ? err.message : "Could not load the project");
      });

    return () => {
      active = false;
    };
  }, [projectId, openVersion]);

  // Poll the running job until it finishes. A job this tab started is read
  // directly (it has the error message); one started elsewhere, e.g. by a
  // teammate, is followed through the project, since job details are only
  // readable by whoever started the job.
  const jobId = job?.id;
  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    const finish = async (outcome: "completed" | "failed" | "cancelled", message?: string | null) => {
      clearInterval(timer);
      setJob(null);
      setWatching(false);
      if (outcome === "failed") setError(message ?? "Generation failed");
      await refresh(outcome === "completed");
    };
    const timer = setInterval(async () => {
      try {
        if (watching) {
          const detail = await getProject(projectId);
          if (cancelled) return;
          if (detail.activeJob) setJob(detail.activeJob);
          else await finish(detail.status === "FAILED" ? "failed" : "completed", "The generation failed");
          return;
        }
        const next = await getJob(jobId);
        if (cancelled) return;
        if (next.status === "completed" || next.status === "failed" || next.status === "cancelled") {
          await finish(next.status, next.error);
        } else {
          setJob(next);
        }
      } catch (err) {
        if (cancelled) return;
        // Not ours to read (a teammate's job): follow it through the project.
        if (err instanceof ApiError && err.status === 404) setWatching(true);
        else setError(err instanceof Error ? err.message : "Lost track of the generation");
      }
    }, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [jobId, watching, projectId, refresh]);

  // Warn before leaving with unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  async function selectVersion(versionId: string) {
    if (versionId === current?.id) return;
    if (dirty && !window.confirm("Discard your unsaved edits?")) return;
    try {
      await openVersion(versionId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open that version");
    }
  }

  async function save() {
    if (!current || !files || !dirty || job) return;
    setSaving(true);
    setError(null);
    try {
      const source = Object.fromEntries(Object.entries(files).filter(([path]) => !isReadOnly(path)));
      const words: Record<EditKind, string> = { text: "text", photo: "photos", link: "links", style: "style", layout: "layout", undo: "" };
      const changed = editKinds.map((kind) => words[kind]).filter(Boolean);
      const saved = await saveVersion(projectId, { baseVersionId: current.id, files: source, ...(changed.length ? { label: `Visual edits: ${changed.join(", ")}` } : {}) });
      setCurrent(saved);
      setDrafts({});
      await refresh(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  async function restore() {
    if (!current || !viewingOld || job || dirty || busy) return;
    const ok = window.confirm(
      `Restore v${current.number}? Its code becomes a new latest version. Nothing is deleted, so you can switch back at any time.`,
    );
    if (!ok) return;
    setBusy("restoring");
    setError(null);
    try {
      const restored = await restoreVersion(projectId, current.id);
      setCurrent(restored);
      setDrafts({});
      await refresh(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not restore that version");
    } finally {
      setBusy(null);
    }
  }

  async function download() {
    if (!current || busy) return;
    setBusy("downloading");
    setError(null);
    try {
      await downloadVersionZip(projectId, current.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not download the project");
    } finally {
      setBusy(null);
    }
  }

  async function cancel() {
    if (!job) return;
    try {
      // The poll picks up the cancelled state and refreshes the page.
      setJob(await cancelGeneration(projectId, job.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel the generation");
    }
  }

  /** Shows a started AI run (from the chat, a block, a fix…) and follows it. */
  function followJob(started: Job) {
    setJob(started);
    setWatching(false);
    setProject((p) => (p ? { ...p, status: "GENERATING" } : p));
  }

  /** An AI edit of the current version that also shows the AI these saved pictures. */
  function startEdit(prompt: string, assetIds: string[]): Promise<boolean> {
    return send(prompt, [], savedAiChoice(), assetIds);
  }

  async function send(prompt: string, attachments: Attachment[], ai: AiChoice | null, savedAssetIds: string[] = []): Promise<boolean> {
    setError(null);
    try {
      const uploaded = await Promise.all(attachments.map((a) => (a.assetId ? { id: a.assetId } : uploadAsset(projectId, a.file, a.label || undefined))));
      const assets = [...savedAssetIds.map((id) => ({ id })), ...uploaded];
      const started = await startGeneration(projectId, {
        ...(prompt ? { prompt } : {}),
        ...(assets.length ? { assetIds: assets.map((a) => a.id) } : {}),
        ...(current ? { baseVersionId: current.id } : {}),
        ...(ai ? { ai } : {}),
      });
      followJob(started);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the generation");
      return false;
    }
  }

  // View-only team members (and anyone else without edit rights) can look,
  // preview and download, but not change anything. The API enforces the same.
  const canEdit = project?.permissions.includes("project:edit") ?? false;

  /** "From a website": the server takes the pictures; they come back as attachments. */
  async function captureSite(url: string): Promise<Attachment[]> {
    const captured = await captureWebsite(projectId, url);
    const host = new URL(captured.url).hostname.replace(/^www\./, "");
    return Promise.all(captured.assets.map(async (asset) => {
      const blob = await downloadAsset(projectId, asset.id);
      const file = new File([blob], asset.originalName ?? `${host}.jpg`, { type: asset.mimeType });
      return { file, label: asset.label ?? "", url: URL.createObjectURL(file), assetId: asset.id, source: host };
    }));
  }

  /** "From Figma": the server exports the frames; they come back as attachments. */
  async function importFromFigma(url: string, token: string | null): Promise<Attachment[]> {
    const imported = await importFigma(projectId, url, token);
    return Promise.all(imported.assets.map(async (asset) => {
      const blob = await downloadAsset(projectId, asset.id);
      const file = new File([blob], asset.originalName ?? "figma.jpg", { type: asset.mimeType });
      return { file, label: asset.label ?? "", url: URL.createObjectURL(file), assetId: asset.id, source: `Figma: ${imported.fileName}` };
    }));
  }

  /** Copies the project (its saved code, settings and files) and opens the copy. */
  async function makeCopy() {
    if (dirty && !window.confirm("The copy is made from the last saved version; your unsaved edits stay here. Make a copy?")) return;
    setCopying(true);
    setError(null);
    try {
      const copy = await duplicateProject(projectId);
      router.push(`/projects/${copy.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not copy the project");
      setCopying(false);
    }
  }
  const canExport = project?.permissions.includes("project:export") ?? false;
  // Live collaboration: who else has this project open, and what they're doing.
  const live = useLivePresence(projectId, {
    activity: job && !watching ? "asking" : dirty ? "editing" : "viewing",
    file: dirty ? activePath : null,
    dirty,
  }, Boolean(project));
  async function showLatest() {
    if (dirty && !window.confirm("Opening the newest version discards your unsaved code edits. Open it?")) return;
    await refresh(true).catch((err) => setError(err instanceof Error ? err.message : "Could not load the newest version"));
  }
  const blockedReason = project && !canEdit
    ? "You have view-only access to this project."
    : dirty ? "Save or discard your code edits before asking the AI for changes." : null;

  if (notFound) return <NotInWorkspace />;

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
        <Link href="/" className="text-sm text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">← Projects</Link>
        <h1 className="truncate font-semibold">{project?.name ?? "Loading…"}</h1>
        {project && <StatusBadge status={job ? "GENERATING" : project.status} />}
        {project && (
          <StackPicker
            project={project}
            editable={canEdit && versions.length === 0 && !job}
            onChanged={(updated) => setProject((p) => (p ? { ...p, ...updated } : p))}
          />
        )}
        {live && <PresenceFaces people={live.people} />}
        {project && !canEdit && (
          <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">view only</span>
        )}
        <div className="ml-auto flex items-center gap-2">
          {versions.length > 0 && (
            <>
              <label htmlFor="version" className="sr-only">Version</label>
              <select
                id="version"
                value={current?.id ?? ""}
                onChange={(e) => void selectVersion(e.target.value)}
                className="rounded-md border border-zinc-300 bg-white px-2 py-1 text-sm dark:border-zinc-700 dark:bg-zinc-900"
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.number}{v.id === versions[0]?.id ? " (latest)" : ""}
                  </option>
                ))}
              </select>
            </>
          )}
          {current && viewingOld && canEdit && (
            <button
              onClick={() => void restore()}
              disabled={Boolean(busy || job || dirty)}
              title={dirty ? "Save or discard your edits first" : `Make v${current.number} the latest version again`}
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              {busy === "restoring" ? "Restoring…" : `Restore v${current.number}`}
            </button>
          )}
          {project && (
            <button
              onClick={() => setCompareOpen(true)}
              title="Send the same design to several AIs and compare the results"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Compare AIs
            </button>
          )}
          {project && (
            <button
              onClick={() => setFilesOpen(true)}
              title="Your logo, photos, fonts and files for the site"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Files{project.assets.some(isSiteAsset) ? ` (${project.assets.filter(isSiteAsset).length})` : ""}
            </button>
          )}
          {project && (
            <button
              onClick={() => setGithubOpen(true)}
              title={project.github?.problem ?? (project.github
                ? project.github.state === "backed_up" ? `Backed up to ${project.github.repository}` : `Backing up to ${project.github.repository}`
                : "Keep a safe copy of this project on GitHub")}
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              GitHub
              {project.github && (
                <span
                  aria-label={project.github.state === "backed_up" ? "backed up" : project.github.state === "attention" ? "needs attention" : "backing up"}
                  className={`ml-1.5 ${project.github.state === "backed_up" ? "text-emerald-600" : project.github.state === "attention" ? "text-amber-600" : "text-zinc-400"}`}
                >
                  {project.github.state === "backed_up" ? "✓" : project.github.state === "attention" ? "!" : "…"}
                </span>
              )}
            </button>
          )}
          {project && canEdit && versions.length > 0 && (
            <button
              onClick={() => setBlocksOpen(true)}
              title="Contact form, booking, menu, WhatsApp, map, reviews…"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Add a section
            </button>
          )}
          {project && versions.length > 1 && (
            <button
              onClick={() => setTimelapseOpen(true)}
              title="Watch how your site grew, version by version"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Time-lapse
            </button>
          )}
          {project && (
            <button
              onClick={() => setBrandOpen(true)}
              title="Your colours and fonts, made from your logo"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Brand
            </button>
          )}
          {project && canEdit && current && (
            <button
              onClick={() => setIdeasOpen(true)}
              title="The AI looks at your site and suggests improvements"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              ✨ Ideas
            </button>
          )}
          {project && canEdit && versions.length > 0 && (
            <button
              onClick={() => setTranslateOpen(true)}
              title="Add languages to your site, or translate it"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Languages
            </button>
          )}
          {project && current && (
            <button
              onClick={() => setPhotosOpen(true)}
              title="Swap placeholder images for real photos, or change any photo"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Photos
            </button>
          )}
          {project && versions.length > 0 && (
            <button
              onClick={() => setStatsOpen(true)}
              title="How many people visit your published site"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Visitors
            </button>
          )}
          {project && versions.length > 0 && (
            <button
              onClick={() => setInboxOpen(true)}
              title="Messages sent from your site's forms"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Inbox{inboxUnread > 0 && <span className="ml-1 rounded-full bg-blue-600 px-1.5 text-xs text-white">{inboxUnread}</span>}
            </button>
          )}
          {project && (feedbackCount > 0 || feedbackOpen) && (
            <button
              onClick={() => setFeedbackOpen(true)}
              title="Notes people left on your share link"
              className="rounded-md border border-violet-300 px-3 py-1 text-sm text-violet-800 hover:bg-violet-50 dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-950"
            >
              Feedback <span className="ml-0.5 rounded-full bg-violet-600 px-1.5 text-xs text-white">{feedbackCount}</span>
            </button>
          )}
          {project && versions.length > 0 && (
            <button
              onClick={() => setShareOpen(true)}
              title="A link anyone can open to see the preview, without signing up"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Share
            </button>
          )}
          {project?.permissions.includes("project:create") && (
            <button
              disabled={copying}
              onClick={() => void makeCopy()}
              title="A copy of this project, to try something different without changing this one"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              {copying ? "Copying…" : "Make a copy"}
            </button>
          )}
          {project && versions.length > 0 && (
            <button
              onClick={() => setPublishOpen(true)}
              title="Put this project on the internet with its own address"
              className="rounded-md bg-zinc-900 px-3 py-1 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
            >
              Publish
            </button>
          )}
          {current && project?.assets.some((asset) => asset.kind === "REFERENCE_IMAGE") && (
            <button
              onClick={() => setMatchOpen(true)}
              title="Compare the page with the design it was made from"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Does it match?
            </button>
          )}
          {current && (
            <button
              onClick={() => setSeoOpen(true)}
              title="Search, accessibility and speed score, and how the site appears in Google"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              SEO &amp; speed
            </button>
          )}
          {current && canExport && (
            <button
              onClick={() => void download()}
              disabled={Boolean(busy || dirty)}
              title={dirty ? "Save your edits first: the ZIP contains the saved version" : `Download v${current.number} as a ZIP`}
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              {busy === "downloading" ? "Preparing…" : "Download ZIP"}
            </button>
          )}
          {dirty && canEdit && (
            <button
              onClick={() => setDrafts({})}
              className="rounded-md px-3 py-1 text-sm text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800"
            >
              Discard
            </button>
          )}
          {canEdit && (
            <button
              onClick={() => void save()}
              // The backend refuses saves while a generation is running.
              disabled={!dirty || saving || Boolean(job)}
              className="rounded-md bg-zinc-900 px-3 py-1 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
            >
              {saving ? "Saving…" : dirty ? `Save (${modified.size})` : "Saved"}
            </button>
          )}
          <UserButton />
        </div>
      </header>

      <LiveBanner live={live} knownLatest={versions[0]?.number ?? 0} jobIsMine={Boolean(job)} dirty={dirty} onShowLatest={() => void showLatest()} />

      {error && (
        <div role="alert" className="flex items-start gap-3 border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          <p className="flex-1">{error}</p>
          <button onClick={() => setError(null)} aria-label="Dismiss error">×</button>
        </div>
      )}

      <main className="grid min-h-0 flex-1 grid-cols-1 overflow-auto lg:grid-cols-[300px_minmax(0,1fr)_minmax(0,1fr)] lg:overflow-hidden">
        <div className="h-[70vh] border-b border-zinc-200 lg:h-auto lg:min-h-0 lg:border-r lg:border-b-0 dark:border-zinc-800">
          <ChatPanel
            versions={versions}
            currentVersionId={current?.id ?? null}
            job={job}
            blockedReason={blockedReason}
            onSend={send}
            onSelectVersion={(id) => void selectVersion(id)}
            onCancel={canEdit ? cancel : undefined}
            onCaptureWebsite={canEdit ? captureSite : undefined}
            onImportFigma={canEdit ? importFromFigma : undefined}
            onStartFromBusiness={canEdit && versions.length === 0 ? () => setBusinessOpen(true) : undefined}
          />
        </div>

        <div className="flex h-[70vh] min-h-0 border-b border-zinc-200 lg:h-auto lg:border-r lg:border-b-0 dark:border-zinc-800">
          {files ? (
            <>
              <div className="w-44 shrink-0 border-r border-zinc-200 dark:border-zinc-800">
                <FileTree
                  paths={Object.keys(files)}
                  active={activePath}
                  modified={modified}
                  readOnly={isReadOnly}
                  onSelect={setActivePath}
                />
              </div>
              <div className="flex min-w-0 flex-1 flex-col">
                <p className="border-b border-zinc-200 px-3 py-1.5 font-mono text-xs text-zinc-500 dark:border-zinc-800">
                  {activePath}
                  {activePath && (isReadOnly(activePath) || (project && !canEdit)) && " (read-only)"}
                </p>
                <div className="min-h-0 flex-1">
                  {activePath && activePath in files && (
                    <CodeEditor
                      path={activePath}
                      value={files[activePath]}
                      readOnly={isReadOnly(activePath) || Boolean(job) || !canEdit}
                      onChange={(path, value) => {
                        if (isReadOnly(path) || !canEdit || !(path in original)) return;
                        setDrafts((d) => ({ ...d, [path]: value }));
                      }}
                    />
                  )}
                </div>
              </div>
            </>
          ) : (
            <p className="p-6 text-sm text-zinc-500">The code appears here once it is generated.</p>
          )}
        </div>

        <div className="h-[70vh] lg:h-auto lg:min-h-0">
          <Preview
            files={files}
            stack={stack}
            assets={loadedAssets}
            editing={current ? {
              disabledReason: project && !canEdit ? "You have view-only access to this project." : job ? "Wait for the AI to finish first." : null,
              askBlockedReason: job ? "Wait for the AI to finish first." : blockedReason,
              canEditFile: (path) => !isReadOnly(path) && path in original,
              // Like typing in the code editor: an unsaved edit until Save.
              onChangeFile: (path, content, kind) => {
                setDrafts((d) => ({ ...d, [path]: content }));
                if (kind && kind !== "undo") setEditKinds((list) => (list.includes(kind) ? list : [...list, kind]));
              },
              onAskAi: (prompt) => send(prompt, [], savedAiChoice()),
              media: canEdit ? {
                upload: async (file) => {
                  const asset = await uploadAsset(projectId, file, undefined, "site");
                  setProject((p) => (p ? { ...p, assets: [...p.assets.filter((a) => a.id !== asset.id), asset] } : p));
                  return asset.fileName ? `/assets/${asset.fileName}` : (asset.url ?? "");
                },
                search: async (query, size) => (await searchStockPhotos(projectId, query, size)).photos,
                used: (photo) => void recordPhotoUse(projectId, photo).catch(() => undefined),
              } : undefined,
              brandColors,
              save: canEdit ? { dirty, saving, onSave: () => void save() } : undefined,
            } : undefined}
          />
        </div>
      </main>

      {compareOpen && project && (
        <ComparePanel
          projectId={projectId}
          assets={project.assets.filter(isReference)}
          canEdit={canEdit}
          useBlockedReason={dirty ? "Save or discard your code edits first." : null}
          onUsed={async () => {
            await refresh(true);
          }}
          onClose={() => setCompareOpen(false)}
        />
      )}

      {feedbackOpen && project && (
        <FeedbackPanel
          projectId={projectId}
          canEdit={canEdit}
          askBlockedReason={job ? "Wait for the AI to finish first." : blockedReason}
          onAskAi={(prompt) => send(prompt, [], savedAiChoice())}
          onCountChange={setFeedbackCount}
          onClose={() => setFeedbackOpen(false)}
        />
      )}

      {filesOpen && project && (
        <AssetsPanel
          projectId={projectId}
          assets={project.assets}
          loaded={loadedAssets}
          files={files}
          canEdit={canEdit}
          askBlockedReason={job ? "Wait for the AI to finish first." : blockedReason}
          onChange={(assets) => setProject((p) => (p ? { ...p, assets } : p))}
          onAskAi={(prompt) => send(prompt, [], savedAiChoice())}
          onClose={() => setFilesOpen(false)}
        />
      )}

      {githubOpen && project && (
        <GithubPanel
          projectId={projectId}
          projectName={project.name}
          hasCode={versions.length > 0}
          unsavedEdits={dirty}
          busyReason={job ? "The AI is working on this project: wait for it to finish." : null}
          intent={githubIntent}
          onChanged={() => { void refresh(false); }}
          onPulled={async () => { await refresh(true); }}
          onClose={() => { setGithubOpen(false); setGithubIntent(null); }}
        />
      )}

      {shareOpen && project && (
        <SharePanel projectId={projectId} canEdit={canEdit} onClose={() => setShareOpen(false)} />
      )}

      {publishOpen && project && (
        <PublishPanel
          projectId={projectId}
          busyReason={job ? "The AI is working on this project: wait for it to finish." : null}
          intent={publishIntent}
          notice={publishNotice}
          onClose={() => { setPublishOpen(false); setPublishIntent(null); setPublishNotice(null); }}
        />
      )}

      {blocksOpen && project && (
        <BlocksPanel
          projectId={projectId}
          blockedReason={job ? "Wait for the AI to finish first." : blockedReason}
          onStarted={followJob}
          onClose={() => setBlocksOpen(false)}
        />
      )}

      {businessOpen && project && (
        <BusinessPanel
          projectId={projectId}
          projectName={project.name}
          blockedReason={job ? "Wait for the AI to finish first." : blockedReason}
          onStarted={followJob}
          onClose={() => setBusinessOpen(false)}
        />
      )}

      {inboxOpen && project && (
        <InboxPanel projectId={projectId} canEdit={canEdit} onUnreadChange={setInboxUnread} onClose={() => setInboxOpen(false)} />
      )}

      {timelapseOpen && (
        <TimelapsePanel
          projectId={projectId}
          onOpenVersion={(id) => { setTimelapseOpen(false); void selectVersion(id); }}
          onClose={() => setTimelapseOpen(false)}
        />
      )}

      {brandOpen && project && (
        <BrandPanel
          projectId={projectId}
          images={loadedAssets.filter((a) => a.kind === "IMAGE")}
          canEdit={canEdit}
          blockedReason={job ? "Wait for the AI to finish first." : versions.length === 0 ? "Generate the site first, then apply the kit (saving works now)." : dirty ? "Save or discard your code changes first." : blockedReason}
          onAssetsChange={(asset) => setProject((p) => (p ? { ...p, assets: [...p.assets, asset] } : p))}
          onStarted={followJob}
          onClose={() => setBrandOpen(false)}
        />
      )}

      {ideasOpen && current && (
        <SuggestionsPanel
          projectId={projectId}
          versionId={current.id}
          versionNumber={current.number}
          blockedReason={job ? "Wait for the AI to finish first." : dirty ? "Save or discard your code changes first." : blockedReason}
          onApply={(prompt) => startEdit(prompt, [])}
          onClose={() => setIdeasOpen(false)}
        />
      )}

      {statsOpen && project && (
        <StatsPanel projectId={projectId} canEdit={canEdit} onClose={() => setStatsOpen(false)} />
      )}

      {translateOpen && project && (
        <TranslatePanel
          projectId={projectId}
          blockedReason={job ? "Wait for the AI to finish first." : blockedReason}
          onStarted={followJob}
          onClose={() => setTranslateOpen(false)}
        />
      )}

      {photosOpen && current && (
        <PhotosPanel
          projectId={projectId}
          versionId={current.id}
          canEdit={canEdit}
          blockedReason={job ? "Wait for the AI to finish first." : dirty ? "Save or discard your code changes first." : blockedReason}
          onNewVersion={(version) => {
            setCurrent(version);
            setDrafts({});
            void refresh(false);
          }}
          onClose={() => setPhotosOpen(false)}
        />
      )}

      {matchOpen && current && (
        <DesignCheckPanel
          projectId={projectId}
          versionId={current.id}
          canEdit={canEdit}
          fixBlockedReason={job ? "Wait for the AI to finish first." : blockedReason}
          onFix={(prompt, referenceId) => startEdit(prompt, [referenceId])}
          onClose={() => setMatchOpen(false)}
        />
      )}

      {seoOpen && current && (
        <SeoPanel
          projectId={projectId}
          versionId={current.id}
          canEdit={canEdit}
          fixBlockedReason={job ? "Wait for the AI to finish first." : blockedReason}
          // The AI picked in the chat; the server falls back to the default.
          onFixWithAi={(prompt) => send(prompt, [], savedAiChoice())}
          onClose={() => setSeoOpen(false)}
        />
      )}
    </div>
  );
}
