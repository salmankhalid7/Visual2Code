"use client";

import { useCallback, useEffect, useState } from "react";
import { acknowledgeChatgptNotice, disconnectChatgpt, getChatgptStatus, resumeChatgpt, startChatgptConnect, type ChatgptStatus } from "@/lib/api";

const OUTCOME: Record<string, { kind: "ok" | "error"; text: string }> = {
  connected: { kind: "ok", text: "ChatGPT is connected." },
  no_plan: { kind: "error", text: "You signed in, but didn't allow using your ChatGPT plan, so it can't run your generations. Connect again and allow it." },
  denied: { kind: "error", text: "You didn't allow Visual2Code in ChatGPT, so nothing was connected." },
  expired: { kind: "error", text: "That sign-in link expired or was opened in another browser. Try again." },
  failed: { kind: "error", text: "ChatGPT didn't complete the connection. Try again." },
};

function ChatgptMark() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor">
      <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M8 12h8M12 8v8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** "Sign in with ChatGPT" (OpenAI's wording), sending the browser to OpenAI. */
export function SignInWithChatgptButton({ returnTo, label = "Sign in with ChatGPT", onError }: { returnTo: string; label?: string; onError?: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      data-oai-siwc-button=""
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          window.location.assign(await startChatgptConnect(returnTo));
        } catch (err) {
          onError?.(err instanceof Error ? err.message : "Couldn't start signing in with ChatGPT");
          setBusy(false);
        }
      }}
      className="inline-flex items-center gap-2 rounded-md bg-black px-4 py-2 text-sm font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-black dark:hover:bg-zinc-200"
    >
      <ChatgptMark />
      {busy ? "Opening ChatGPT…" : label}
    </button>
  );
}

/** The one-time "You're using your ChatGPT plan" confirmation. */
export function ChatgptPlanNotice({ status, onDone }: { status: ChatgptStatus; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <section role="dialog" aria-modal="true" aria-labelledby="chatgpt-notice" className="w-full max-w-md space-y-3 rounded-lg bg-white p-5 text-sm shadow-xl dark:bg-zinc-950">
        <h2 id="chatgpt-notice" className="text-lg font-semibold">You&apos;re using your ChatGPT plan</h2>
        <p className="text-zinc-600 dark:text-zinc-400">
          Generations and AI edits you run with &quot;ChatGPT plan&quot; use your ChatGPT{status.email ? ` (${status.email})` : ""} plan&apos;s included usage.
          Visual2Code doesn&apos;t see your ChatGPT conversations, and you can set a weekly limit for this app or disconnect any time.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={async () => { setBusy(true); await acknowledgeChatgptNotice().catch(() => undefined); onDone(); }}
            className="rounded-md bg-zinc-900 px-4 py-2 font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
          >
            Got it
          </button>
          <a href={status.usageUrl} target="_blank" rel="noreferrer" className="rounded-md px-3 py-2 text-zinc-600 underline hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100">Manage usage</a>
        </div>
      </section>
    </div>
  );
}

/**
 * "Use your ChatGPT plan" on the Connect an AI page: connect, see the status
 * (limit reached, sign in again), manage usage, disconnect. Personal: each
 * teammate connects their own ChatGPT.
 */
export function ChatgptCard() {
  const [status, setStatus] = useState<ChatgptStatus | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await getChatgptStatus());
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Couldn't load your ChatGPT connection" });
    }
  }, []);

  useEffect(() => {
    // Back from OpenAI: say what happened, then tidy the address.
    const params = new URLSearchParams(window.location.search);
    const outcome = params.get("chatgpt");
    if (outcome) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reading the redirect result once
      setMessage(OUTCOME[outcome] ?? OUTCOME.failed);
      params.delete("chatgpt");
      window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}`);
    }
    void load();
  }, [load]);

  if (!status?.enabled) return null;

  async function act(kind: string, action: () => Promise<unknown>) {
    setBusy(kind);
    setMessage(null);
    try {
      await action();
      await load();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong" });
    } finally {
      setBusy(null);
    }
  }

  const manage = (primary: boolean) => (
    <a
      href={status.usageUrl}
      target="_blank"
      rel="noreferrer"
      className={primary
        ? "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
        : "rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"}
    >
      Manage usage
    </a>
  );
  const usable = status.connected && status.planUsage;

  return (
    <li className="rounded-lg border-2 border-zinc-900 p-4 dark:border-zinc-100">
      {usable && !status.noticeSeen && status.status === "active" && <ChatgptPlanNotice status={status} onDone={() => void load()} />}
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">Use your ChatGPT plan</h2>
        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">No API key</span>
        {usable && status.status === "active" && <span className="ml-auto text-sm text-emerald-700 dark:text-emerald-400">Connected{status.email ? ` · ${status.email}` : ""}</span>}
      </div>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        Already pay for ChatGPT Plus or Pro? Sign in with ChatGPT and your generations run on your plan&apos;s included usage, with no extra AI cost.
        This connects only <strong>your</strong> ChatGPT; teammates connect their own.
      </p>
      {message && <p role={message.kind === "error" ? "alert" : "status"} className={`mt-2 text-sm ${message.kind === "error" ? "text-red-600" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}

      {usable && status.status === "limited" && (
        <div role="alert" className="mt-3 space-y-2 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <p>{status.statusMessage}</p>
          <div className="flex flex-wrap gap-2">
            {manage(true)}
            <button type="button" disabled={busy !== null} onClick={() => void act("resume", resumeChatgpt)} className="rounded-md border border-amber-400 px-3 py-1.5 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700 dark:hover:bg-amber-900">
              {busy === "resume" ? "…" : "I have usage again"}
            </button>
          </div>
        </div>
      )}
      {usable && status.status === "not_eligible" && (
        <p role="alert" className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">{status.statusMessage}</p>
      )}
      {status.status === "signin" && (
        <p role="alert" className="mt-3 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
          {status.statusMessage ?? "Sign in to ChatGPT again to keep using your plan."}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!usable && (
          <SignInWithChatgptButton
            returnTo="/settings/ai"
            label={status.status === "signin" || status.connected ? "Sign in with ChatGPT again" : "Sign in with ChatGPT"}
            onError={(text) => setMessage({ kind: "error", text })}
          />
        )}
        {usable && status.status === "active" && (
          <>
            <span className="text-xs text-zinc-500">Using ChatGPT plan</span>
            {manage(false)}
          </>
        )}
        {(status.connected || status.status) && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => { if (window.confirm("Disconnect ChatGPT? Generations then use your other AI choices.")) void act("disconnect", disconnectChatgpt); }}
            className="ml-auto rounded-md px-3 py-1.5 text-sm text-red-600 hover:bg-red-50 disabled:opacity-50 dark:hover:bg-red-950"
          >
            {busy === "disconnect" ? "Disconnecting…" : "Disconnect"}
          </button>
        )}
      </div>
      {usable && status.models.length > 0 && (
        <p className="mt-2 text-xs text-zinc-500">Models on your plan: {status.models.map((m) => m.label).join(", ")}</p>
      )}
      <p className="mt-2 text-xs text-zinc-500">
        Works with ChatGPT plans that allow use in other apps. Plus plans share a usage limit across apps; you can set a weekly limit for Visual2Code in ChatGPT.{" "}
        <a href="https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites" target="_blank" rel="noreferrer" className="underline">Learn more</a>
      </p>
    </li>
  );
}
