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
  findDribbbleReferences,
  importFigma,
  downloadAsset,
  duplicateProject,
  cancelGeneration,
  getJob,
  getJobDrafts,
  getProject,
  getVersion,
  downloadVersionZip,
  listVersions,
  restoreVersion,
  saveVersion,
  startGeneration,
  getBrand,
  getProjectSkills,
  setProjectSkill,
  recordPhotoUse,
  searchStockPhotos,
  uploadAsset,
  isReference,
  isSiteAsset,
  type AiChoice,
  type Job,
  type ProjectSkills,
  type ProjectDetail,
  type Version,
  type VersionWithFiles,
} from "@/lib/api";
import { AppHeader } from "../AppHeader";
import { StatusBadge } from "../StatusBadge";
import { ChatPanel, type Attachment, type ReferenceUse } from "./ChatPanel";
import { FileTree } from "./FileTree";
import { Preview, type EditKind } from "./Preview";
import { ModeSwitch, ToolRail, type RailItem } from "./ToolRail";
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
import { ThemePanel } from "./ThemePanel";
import { OptionsPanel } from "./OptionsPanel";
import { PaymentsPanel } from "./PaymentsPanel";
import { ProjectSkillsPanel } from "./ProjectSkillsPanel";
import { SkillCheckPanel } from "./SkillCheckPanel";
import { SkillTrialBar, SkillTrialCompare, trialPrompt } from "./SkillTrial";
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
  const [themeOpen, setThemeOpen] = useState(false);
  // "3 options": open, with the request to start from ("" = type one).
  const [optionsFor, setOptionsFor] = useState<string | null>(null);
  // The workspace's skills as this project uses them (src/skills/ on the server).
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [projectSkills, setProjectSkills] = useState<ProjectSkills | null>(null);
  // "Check skills" for a version, and "Try it" (a skill applied to compare).
  const [checkFor, setCheckFor] = useState<{ id: string; number: number } | null>(null);
  const [trialCompareOpen, setTrialCompareOpen] = useState(false);
  const [trialBusy, setTrialBusy] = useState<"keeping" | "undoing" | null>(null);
  const [hiddenTrials, setHiddenTrials] = useState<string[]>(() => {
    try {
      return JSON.parse(window.localStorage.getItem("v2c:hidden-trials") ?? "[]");
    } catch {
      return [];
    }
  });
  const hideTrial = (versionId: string) => setHiddenTrials((list) => {
    const next = [...list.filter((id) => id !== versionId), versionId].slice(-50);
    try { window.localStorage.setItem("v2c:hidden-trials", JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  });
  const [timelapseOpen, setTimelapseOpen] = useState(false);
  // Messages from the site's forms: the panel, and how many are unread.
  const [inboxOpen, setInboxOpen] = useState(false);
  // Payments: open, and whether we just came back from Stripe's sign-up.
  const [paymentsOpen, setPaymentsOpen] = useState(false);
  const [paymentsBack, setPaymentsBack] = useState<"done" | "retry" | null>(null);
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
  // While the AI is still picking or using its pick for a new project, the
  // running build says which stack to draw the live preview in.
  const stack: ProjectStack = (project?.stack === "auto" || !project?.stack) && job?.live?.stack ? job.live.stack : project?.stack ?? "react";
  const isReadOnly = useCallback((path: string) => !isEditableFile(path, stack), [stack]);
  const original = useMemo(() => toMap(current), [current]);
  const files = useMemo(() => (current ? { ...original, ...drafts } : null), [current, original, drafts]);

  // Live preview while the AI works: the files it has finished so far, laid
  // over the current version, so the page changes on screen as it's written.
  const [liveCode, setLiveCode] = useState<{ jobId: string; rev: number; files: Record<string, string> } | null>(null);
  const liveRev = job?.live?.rev ?? 0;
  const liveJobId = job?.id ?? null;
  useEffect(() => {
    if (!liveJobId || liveRev === 0) return;
    let active = true;
    getJobDrafts(liveJobId).then(
      (next) => active && next.rev > 0 && setLiveCode((now) => (now?.jobId === liveJobId && now.rev >= next.rev ? now : { jobId: liveJobId, ...next })),
      () => {},
    );
    return () => { active = false; };
  }, [liveJobId, liveRev]);
  const liveFiles = liveCode && liveCode.jobId === liveJobId && Object.keys(liveCode.files).length > 0 ? liveCode.files : null;
  const previewFiles = useMemo(() => (liveFiles ? { ...(files ?? {}), ...liveFiles } : files), [files, liveFiles]);
  const writing = job?.live?.files.find((file) => !file.done)?.path.split("/").pop();
  const liveNote = job ? (writing ? `Live: the AI is writing ${writing}` : liveFiles ? "Live: the AI is updating your site" : null) : null;
  const modified = useMemo(
    () => new Set(Object.keys(drafts).filter((path) => drafts[path] !== original[path])),
    [drafts, original],
  );
  const dirty = modified.size > 0;
  // Design (the site, edited by clicking) or Code (files and editor); the
  // AI chat column can be folded away. Both are remembered in this browser.
  const [mode, setModeState] = useState<"design" | "code">("design");
  const [chatOpen, setChatOpenState] = useState(true);
  const [reveal, setReveal] = useState<{ line: number; n: number } | null>(null);
  useEffect(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem("v2c.workspace") ?? "{}");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring the saved layout once
      if (saved.mode === "code") setModeState("code");
      if (saved.chatOpen === false) setChatOpenState(false);
    } catch {
      // Nothing saved, or storage blocked: the defaults stay.
    }
  }, []);
  const remember = (next: { mode?: "design" | "code"; chatOpen?: boolean }) => {
    try {
      const saved = JSON.parse(window.localStorage.getItem("v2c.workspace") ?? "{}");
      window.localStorage.setItem("v2c.workspace", JSON.stringify({ ...saved, ...next }));
    } catch {
      // Storage blocked: the layout just isn't remembered.
    }
  };
  const setMode = (next: "design" | "code") => {
    setModeState(next);
    remember({ mode: next });
  };
  const setChatOpen = (next: boolean) => {
    setChatOpenState(next);
    remember({ chatOpen: next });
  };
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
        // Back from Stripe's sign-up (Payments).
        const stripeResult = back.get("payments");
        if (stripeResult === "done" || stripeResult === "retry") {
          setPaymentsBack(stripeResult);
          setPaymentsOpen(true);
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
      if (outcome === "failed") setError(message ?? "Generation failed");
      // Load the new version before the live view goes, so the page doesn't jump back to the old one.
      try {
        await refresh(outcome === "completed");
      } finally {
        setJob(null);
        setWatching(false);
      }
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
      const words: Record<EditKind, string> = { text: "text", photo: "photos", link: "links", style: "style", layout: "layout", theme: "theme", undo: "" };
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

  // The project's skills: loaded on open, again when the Skills window opens
  // and when the person comes back to this tab (they may have changed the
  // library on the Skills page meanwhile).
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const loadSkills = useCallback(() => {
    setSkillsError(null);
    return getProjectSkills(projectId).then(
      (data) => setProjectSkills(data),
      (err) => setSkillsError(err instanceof Error ? err.message : "Couldn't load the skills"),
    );
  }, [projectId]);
  useEffect(() => {
    let active = true;
    getProjectSkills(projectId).then((data) => active && setProjectSkills(data), () => undefined);
    const onFocus = () => document.visibilityState === "visible" && void getProjectSkills(projectId).then((data) => active && setProjectSkills(data), () => undefined);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [projectId]);

  async function send(
    prompt: string,
    attachments: Attachment[],
    ai: AiChoice | null,
    savedAssetIds: string[] = [],
    { skillIds = [], metadata, referenceUse }: { skillIds?: string[]; metadata?: { label?: string; trySkillId?: string }; referenceUse?: ReferenceUse } = {},
  ): Promise<boolean> {
    setError(null);
    try {
      const uploaded = await Promise.all(attachments.map((a) => (a.assetId ? { id: a.assetId } : uploadAsset(projectId, a.file, a.label || undefined))));
      const assets = [...savedAssetIds.map((id) => ({ id })), ...uploaded];
      const started = await startGeneration(projectId, {
        ...(prompt ? { prompt } : {}),
        ...(assets.length ? { assetIds: assets.map((a) => a.id) } : {}),
        ...(assets.length && referenceUse === "feel" ? { referenceUse } : {}),
        ...(current ? { baseVersionId: current.id } : {}),
        ...(ai ? { ai } : {}),
        ...(skillIds.length ? { skillIds } : {}),
        ...(metadata ? { metadata } : {}),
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

  /** "Find designs": the server picks designs from Awwwards, Made in Webflow, Aura, Lapa Ninja, v0, Lovable, SaaS Landing Page, Dribbble, Behance and galleries; they come back as attachments. */
  async function fromDribbble(prompt: string): Promise<Attachment[]> {
    const found = await findDribbbleReferences(projectId, prompt);
    return Promise.all(found.assets.map(async (asset, index) => {
      const blob = await downloadAsset(projectId, asset.id);
      const file = new File([blob], asset.originalName ?? "dribbble.jpg", { type: asset.mimeType });
      return { file, label: asset.label ?? "", url: URL.createObjectURL(file), assetId: asset.id, source: `${found.references.at(index)?.sourceLabel ?? "Dribbble"}: ${found.references.at(index)?.title || found.query}` };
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

  // "Try it": the newest version applied one skill; offer to compare, keep or go back.
  const trial = canEdit && current?.meta?.trial && current.id === project?.latestVersion?.id && !hiddenTrials.includes(current.id)
    && !projectSkills?.skills.some((s) => s.id === current.meta.trial?.skillId && s.active)
    ? current.meta.trial : null;
  const trialBlocked = job ? "Wait for the AI to finish first." : dirty ? "Save or discard your code edits first." : blockedReason;

  function trySkill(skillId: string, title: string) {
    if (!current) return Promise.resolve(false);
    return send(trialPrompt(title), [], savedAiChoice(), [], { skillIds: [skillId], metadata: { label: `Tried the skill: ${title}`, trySkillId: skillId } });
  }
  async function keepTrial() {
    if (!trial) return;
    setTrialBusy("keeping");
    setError(null);
    try {
      setProjectSkills(await setProjectSkill(projectId, trial.skillId, true));
      // Kept: the bar is done, even if the skill is switched off again later.
      if (current) hideTrial(current.id);
      setTrialCompareOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not keep the skill");
    } finally {
      setTrialBusy(null);
    }
  }
  async function undoTrial() {
    if (!trial?.beforeVersionId || !current) return;
    setTrialBusy("undoing");
    setError(null);
    try {
      const restored = await restoreVersion(projectId, trial.beforeVersionId);
      hideTrial(current.id);
      setCurrent(restored);
      setDrafts({});
      setTrialCompareOpen(false);
      await refresh(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not go back");
    } finally {
      setTrialBusy(null);
    }
  }

  // The tools, in the left rail; the rarely used ones under "More".
  const railItems: RailItem[] = [
    { id: "chat", label: "AI chat", hint: chatOpen ? "Hide the AI chat" : "Show the AI chat", icon: "chat", onClick: () => setChatOpen(!chatOpen), active: chatOpen },
    ...(project && canEdit && versions.length > 0 ? [{ id: "blocks", label: "Add section", hint: "Contact form, booking, menu, WhatsApp, map, reviews…", icon: "add" as const, onClick: () => setBlocksOpen(true) }] : []),
    ...(project && current ? [{ id: "photos", label: "Photos", hint: "Swap placeholder images for real photos, or change any photo", icon: "photo" as const, onClick: () => setPhotosOpen(true) }] : []),
    ...(project ? [{ id: "files", label: "Files", hint: "Your logo, photos, fonts and files for the site", icon: "files" as const, onClick: () => setFilesOpen(true), badge: project.assets.filter(isSiteAsset).length || undefined }] : []),
    ...(project && canEdit ? [{ id: "options", label: "3 options", hint: "See three different designs side by side, then pick one or mix two", icon: "options" as const, onClick: () => setOptionsFor(""), active: optionsFor !== null }] : []),
    ...(project && current ? [{ id: "theme", label: "Theme", hint: "Colour, fonts, corners and spacing for the whole site, instantly", icon: "sliders" as const, onClick: () => setThemeOpen(true), active: themeOpen }] : []),
    ...(project ? [{ id: "brand", label: "Brand", hint: "Your colours and fonts, made from your logo", icon: "brand" as const, onClick: () => setBrandOpen(true) }] : []),
    ...(project ? [{ id: "skills", label: "Skills", hint: "Design styles and rules the AI follows in this project", icon: "spark" as const, onClick: () => { setSkillsOpen(true); void loadSkills(); }, badge: projectSkills?.skills.filter((s) => s.active).length || undefined }] : []),
    ...(project && canEdit && versions.length > 0 ? [{ id: "languages", label: "Languages", hint: "Add languages to your site, or translate it", icon: "globe" as const, onClick: () => setTranslateOpen(true) }] : []),
    ...(project && canEdit && current ? [{ id: "ideas", label: "Ideas", hint: "The AI looks at your site and suggests improvements", icon: "bulb" as const, onClick: () => setIdeasOpen(true) }] : []),
    ...(current ? [{ id: "seo", label: "Google", hint: "Search, accessibility and speed score, and how the site appears in Google", icon: "search" as const, onClick: () => setSeoOpen(true) }] : []),
    ...(project && versions.length > 0 ? [{ id: "visitors", label: "Visitors", hint: "How many people visit your published site", icon: "chart" as const, onClick: () => setStatsOpen(true) }] : []),
    ...(project ? [{ id: "payments", label: "Payments", hint: "Sell things or take booking deposits, paid to your own Stripe", icon: "card" as const, onClick: () => setPaymentsOpen(true), active: paymentsOpen }] : []),
    ...(project && versions.length > 0 ? [{ id: "inbox", label: "Messages", hint: "Messages sent from your site's forms", icon: "inbox" as const, onClick: () => setInboxOpen(true), badge: inboxUnread || undefined }] : []),
    ...(project && (feedbackCount > 0 || feedbackOpen) ? [{ id: "feedback", label: "Feedback", hint: "Notes people left on your share link", icon: "note" as const, onClick: () => setFeedbackOpen(true), badge: feedbackCount || undefined }] : []),
    ...(project && versions.length > 1 ? [{ id: "history", label: "Time-lapse", hint: "Watch how your site grew, version by version", icon: "clock" as const, onClick: () => setTimelapseOpen(true) }] : []),
  ];
  const moreItems: RailItem[] = [
    ...(project ? [{ id: "compare", label: "Compare AIs", hint: "Send the same design to several AIs and compare the results", icon: "chart" as const, onClick: () => setCompareOpen(true) }] : []),
    ...(current && project?.assets.some((asset) => asset.kind === "REFERENCE_IMAGE") ? [{ id: "match", label: "Does it match?", hint: "Compare the page with the design it was made from", icon: "search" as const, onClick: () => setMatchOpen(true) }] : []),
    ...(project ? [{
      id: "github",
      label: "GitHub backup",
      hint: project.github?.problem ?? (project.github
        ? project.github.state === "backed_up" ? `Backed up to ${project.github.repository}` : `Backing up to ${project.github.repository}`
        : "Keep a safe copy of this project on GitHub"),
      icon: "files" as const,
      mark: project.github ? (project.github.state === "backed_up" ? "✓" : project.github.state === "attention" ? "!" : "…") : undefined,
      onClick: () => setGithubOpen(true),
    }] : []),
    ...(current && canExport ? [{
      id: "zip", label: busy === "downloading" ? "Preparing ZIP…" : "Download ZIP", hint: `Download v${current.number} as a ZIP`, icon: "files" as const,
      onClick: () => void download(), disabled: Boolean(busy || dirty), disabledHint: "Save your edits first: the ZIP contains the saved version",
    }] : []),
    ...(project?.permissions.includes("project:create") ? [{
      id: "copy", label: copying ? "Copying…" : "Make a copy", hint: "A copy of this project, to try something different without changing this one", icon: "add" as const,
      onClick: () => void makeCopy(), disabled: copying,
    }] : []),
  ];

  if (notFound) return <NotInWorkspace />;

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex flex-wrap items-center gap-3 border-b border-zinc-200 px-4 py-2 dark:border-zinc-800">
        <Link href="/" className="text-sm text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">← Projects</Link>
        <h1 className="truncate font-semibold">{project?.name ?? "Loading…"}</h1>
        {project && <StatusBadge status={job ? "GENERATING" : project.status} />}
        {project && <ModeSwitch mode={mode} onChange={setMode} />}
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
          {project && versions.length > 0 && (
            <button
              onClick={() => setShareOpen(true)}
              title="A link anyone can open to see the preview, without signing up"
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              Share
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
              className="rounded-md border border-zinc-300 px-3 py-1 text-sm font-medium hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              {saving ? "Saving…" : dirty ? `Save (${modified.size})` : "Saved"}
            </button>
          )}
          {project && versions.length > 0 && (
            <button
              onClick={() => setPublishOpen(true)}
              title="Put this project on the internet with its own address"
              className="rounded-md bg-blue-600 px-3 py-1 text-sm font-medium text-white hover:bg-blue-700"
            >
              Publish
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

      <main className="flex min-h-0 flex-1 flex-col overflow-auto lg:flex-row lg:overflow-hidden">
        <ToolRail items={railItems} more={moreItems} />

        <div className={`${chatOpen ? "" : "hidden"} h-[70vh] shrink-0 border-b border-zinc-200 lg:h-auto lg:w-[300px] lg:min-h-0 lg:border-r lg:border-b-0 dark:border-zinc-800`}>
          <ChatPanel
            versions={versions}
            currentVersionId={current?.id ?? null}
            job={job}
            blockedReason={blockedReason}
            onSend={(prompt, attachments, ai, skillIds, referenceUse) => send(prompt, attachments, ai, [], { skillIds, referenceUse })}
            onCheckSkills={canEdit ? (version) => {
              if (current?.id !== version.id) void selectVersion(version.id);
              setCheckFor({ id: version.id, number: version.number });
            } : undefined}
            skills={projectSkills}
            onOpenSkills={() => { setSkillsOpen(true); void loadSkills(); }}
            onSelectVersion={(id) => void selectVersion(id)}
            onCancel={canEdit ? cancel : undefined}
            onCaptureWebsite={canEdit ? captureSite : undefined}
            onFindDribbble={canEdit ? fromDribbble : undefined}
            onImportFigma={canEdit ? importFromFigma : undefined}
            onStartFromBusiness={canEdit && versions.length === 0 ? () => setBusinessOpen(true) : undefined}
          />
        </div>

        {mode === "code" && (
        <div className="flex h-[70vh] min-h-0 border-b border-zinc-200 lg:h-auto lg:min-w-0 lg:flex-1 lg:border-r lg:border-b-0 dark:border-zinc-800">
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
                      reveal={reveal}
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
        )}

        <div className="flex h-[70vh] flex-col lg:h-auto lg:min-h-0 lg:min-w-0 lg:flex-1">
          {trial && current && (
            <SkillTrialBar
              trial={trial}
              busy={trialBusy}
              onCompare={() => setTrialCompareOpen(true)}
              onKeep={() => void keepTrial()}
              onUndo={canEdit && trial.beforeVersionId && !trialBlocked ? () => void undoTrial() : undefined}
              onDismiss={() => hideTrial(current.id)}
            />
          )}
          <div className="min-h-0 flex-1">
          <Preview
            files={previewFiles}
            live={liveNote}
            autoEdit
            onShowCode={(file, line) => {
              setMode("code");
              setActivePath(file);
              setReveal((r) => ({ line, n: (r?.n ?? 0) + 1 }));
            }}
            stack={stack}
            assets={loadedAssets}
            editing={current ? {
              disabledReason: project && !canEdit ? "You have view-only access to this project." : job ? "Wait for the AI to finish first." : null,
              askBlockedReason: job ? "Wait for the AI to finish first." : blockedReason,
              onOptions: canEdit ? (prompt) => setOptionsFor(prompt) : undefined,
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
                used: async (photo) => {
                  try {
                    const result = await recordPhotoUse(projectId, photo);
                    // A copied photo is now one of the project's files: the preview needs it.
                    const asset = result.asset;
                    if (asset) setProject((p) => (p ? { ...p, assets: [...p.assets.filter((a) => a.id !== asset.id), asset] } : p));
                    return result.url;
                  } catch {
                    return null;
                  }
                },
              } : undefined,
              brandColors,
              save: canEdit ? { dirty, saving, onSave: () => void save() } : undefined,
              onOpenBlocks: project && canEdit && versions.length > 0 ? () => setBlocksOpen(true) : undefined,
            } : undefined}
          />
          </div>
        </div>
      </main>

      {trialCompareOpen && trial && current && project && (
        <SkillTrialCompare
          projectId={projectId}
          trial={trial}
          after={files}
          stack={stack}
          assets={loadedAssets}
          busy={trialBusy}
          onKeep={() => void keepTrial()}
          onUndo={canEdit && trial.beforeVersionId && !trialBlocked ? () => void undoTrial() : undefined}
          onClose={() => setTrialCompareOpen(false)}
        />
      )}

      {checkFor && project && (
        <SkillCheckPanel
          projectId={projectId}
          versionId={checkFor.id}
          versionNumber={checkFor.number}
          // Fixes go on top of the version that was checked.
          blockedReason={current?.id !== checkFor.id ? `Open v${checkFor.number} to fix it.` : trialBlocked}
          onApply={(prompt, label) => send(prompt, [], savedAiChoice(), [], { metadata: { label } })}
          onClose={() => {
            setCheckFor(null);
            // The check is kept on the version: show it in the chat.
            void refresh(false).catch(() => undefined);
          }}
        />
      )}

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

      {paymentsOpen && project && (
        <PaymentsPanel
          projectId={projectId}
          canEdit={canEdit}
          hasSite={versions.length > 0}
          aiBusyReason={job ? "Wait for the AI to finish first." : dirty ? "Save or discard your edits first." : null}
          justBack={paymentsBack}
          onJobStarted={followJob}
          onClose={() => { setPaymentsOpen(false); setPaymentsBack(null); }}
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

      {skillsOpen && project && (
        <ProjectSkillsPanel
          projectId={projectId}
          state={projectSkills}
          loadError={skillsError}
          onRetry={() => void loadSkills()}
          onChange={setProjectSkills}
          onClose={() => setSkillsOpen(false)}
          tryBlockedReason={!current ? "Build the site first, then try skills on it." : trialBlocked}
          onTry={async (skill) => {
            if (await trySkill(skill.id, skill.title)) setSkillsOpen(false);
          }}
          onCheck={current && canEdit ? () => { setSkillsOpen(false); setCheckFor({ id: current.id, number: current.number }); } : undefined}
        />
      )}

      {optionsFor !== null && project && (
        <OptionsPanel
          key={optionsFor}
          projectId={projectId}
          baseVersionId={versions[0]?.id ?? null}
          stack={stack}
          initialPrompt={optionsFor}
          canEdit={canEdit}
          blockedReason={dirty ? "Save or discard your edits first." : job ? "Wait for the AI to finish first." : null}
          onUsed={async () => { await refresh(true); }}
          onMixStarted={followJob}
          onClose={() => setOptionsFor(null)}
        />
      )}

      {themeOpen && project && current && files && (
        <ThemePanel
          key={current.id}
          projectId={projectId}
          files={files}
          blockedReason={!canEdit ? "You have view-only access to this project." : job ? "Wait for the AI to finish first." : viewingOld ? "Open the latest version to change its theme." : null}
          dirty={dirty}
          saving={saving}
          onDraft={(changes) => {
            setDrafts((d) => ({ ...d, ...changes }));
            setEditKinds((list) => (list.includes("theme") ? list : [...list, "theme"]));
          }}
          onSave={() => void save()}
          onClose={() => setThemeOpen(false)}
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
