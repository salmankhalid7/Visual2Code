"use client";

import { useAuth, useOrganization } from "@clerk/nextjs";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  connectAiKey,
  getAiProviders,
  listAiCredentials,
  removeAiKey,
  testAiKey,
  type AiCredential,
  type AiProvider,
  type AiProviders,
} from "@/lib/api";
import { AppHeader } from "./AppHeader";
import { ChatgptCard } from "./ChatgptConnect";

/** How to get a key, per provider, in plain steps. */
const KEY_STEPS: Record<string, string[]> = {
  anthropic: [
    "Sign in (or sign up) at the Claude Console.",
    "Open Settings → API keys and click “Create key”. Give it any name.",
    "Copy the key (it starts with sk-ant-) and paste it below.",
    "Add a little credit under Settings → Billing, or generations will fail.",
  ],
  openai: [
    "Sign in at the OpenAI platform.",
    "Open API keys and click “Create new secret key”.",
    "Copy the key (it starts with sk-) and paste it below.",
    "Add credit under Settings → Billing.",
  ],
  gemini: [
    "Sign in to Google AI Studio with your Google account.",
    "Click “Create API key” (you may need to pick or create a Google Cloud project).",
    "Copy the key (it starts with AIza) and paste it below. There's a free tier to start with.",
  ],
  deepseek: [
    "Sign in at the DeepSeek platform.",
    "Open API keys and click “Create new API key”.",
    "Copy the key (it starts with sk-) and paste it below.",
    "Top up your balance, or generations will fail.",
  ],
  openrouter: [
    "Sign in at OpenRouter.",
    "Open Keys and click “Create key”.",
    "Copy the key (it starts with sk-or-) and paste it below.",
    "Add credits; one key then works with hundreds of models.",
  ],
};

const formatDate = (value: string | null) => (value ? new Date(value).toLocaleString() : null);

/** "Connect an AI": add, test and remove the workspace's own AI keys. */
export function ConnectAi() {
  const { isLoaded, userId, orgId } = useAuth();
  if (!isLoaded) return null;
  return (
    <div className="flex flex-1 flex-col">
      <AppHeader />
      <Settings key={`${userId}:${orgId ?? "personal"}`} />
    </div>
  );
}

function Settings() {
  const { organization } = useOrganization();
  const [info, setInfo] = useState<AiProviders | null>(null);
  const [credentials, setCredentials] = useState<AiCredential[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [providers, saved] = await Promise.all([getAiProviders(), listAiCredentials()]);
      setInfo(providers);
      setCredentials(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load AI settings");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- data fetch on mount
    void load();
  }, [load]);

  // ChatGPT plans connect by signing in (their own card, above the keys).
  const providers = info?.providers.filter((p) => p.id !== "mock" && p.id !== "chatgpt") ?? [];

  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10">
      <Link href="/" className="text-sm text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">← Projects</Link>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Connect an AI</h1>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
        Visual2Code uses an AI to turn your screenshots into code. Connect your own account with one of these
        providers: generations then run on your key and are billed by that provider.
        {organization ? ` Keys you add here are shared by everyone in ${organization.name}.` : ""}
      </p>
      <p className="mt-2 text-xs text-zinc-500">
        Your key is checked with the provider, stored encrypted, and never shown again. Only its last four
        characters are displayed.
      </p>

      {error && <p role="alert" className="mt-6 text-sm text-red-600">{error}</p>}
      {info && !info.canManageKeys && (
        <p className="mt-6 rounded-md bg-zinc-100 p-3 text-sm text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
          Only team admins can connect or change this team’s AI keys. You can still use the ones connected below.
        </p>
      )}
      {info && info.canManageKeys && !info.keyStorageReady && (
        <p role="alert" className="mt-6 rounded-md bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300">
          Saving keys isn’t set up on this server yet (missing encryption key). Ask the site owner.
        </p>
      )}
      {!info && !error && <p className="mt-8 text-sm text-zinc-500">Loading…</p>}

      <ul className="mt-8 space-y-4">
        <ChatgptCard />
        {providers.map((provider) => (
          <ProviderCard
            key={provider.id}
            provider={provider}
            credential={credentials.find((c) => c.provider === provider.id) ?? null}
            canManage={Boolean(info?.canManageKeys && info.keyStorageReady)}
            onChanged={load}
          />
        ))}
      </ul>
    </main>
  );
}

function ProviderCard({
  provider,
  credential,
  canManage,
  onChanged,
}: {
  provider: AiProvider;
  credential: AiCredential | null;
  canManage: boolean;
  onChanged: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState<"saving" | "testing" | "removing" | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const steps = KEY_STEPS[provider.id] ?? [];

  async function run(kind: "saving" | "testing" | "removing", action: () => Promise<string>) {
    setBusy(kind);
    setMessage(null);
    try {
      const text = await action();
      setMessage({ kind: "ok", text });
      await onChanged();
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof Error ? err.message : "Something went wrong" });
    } finally {
      setBusy(null);
    }
  }

  const save = () => run("saving", async () => {
    await connectAiKey(provider.id, apiKey);
    setApiKey("");
    setOpen(false);
    return `Connected to ${provider.label} ✓`;
  });

  const status = credential
    ? <span className="text-emerald-700 dark:text-emerald-400">Connected · {credential.keyHint}</span>
    : provider.keySource === "platform"
      ? <span className="text-zinc-600 dark:text-zinc-400">Available through Visual2Code</span>
      : <span className="text-zinc-500">Not connected</span>;

  return (
    <li className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="font-medium">
            {provider.label} <span className="font-normal text-zinc-500">by {provider.company}</span>
          </h2>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{provider.description}</p>
          <p className="mt-1 text-sm">{status}</p>
          {credential && (
            <p className="text-xs text-zinc-500">
              Added by {credential.addedBy?.name ?? credential.addedBy?.email ?? "a former member"}
              {credential.lastVerifiedAt && ` · checked ${formatDate(credential.lastVerifiedAt)}`}
              {credential.lastUsedAt && ` · last used ${formatDate(credential.lastUsedAt)}`}
            </p>
          )}
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-2">
            {credential && (
              <>
                <button
                  onClick={() => void run("testing", async () => {
                    await testAiKey(provider.id);
                    return `${provider.label} key works ✓`;
                  })}
                  disabled={busy !== null}
                  className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800"
                >
                  {busy === "testing" ? "Testing…" : "Test"}
                </button>
                <button
                  onClick={() => {
                    if (!window.confirm(`Remove the ${provider.label} key? Generations using it will stop working.`)) return;
                    void run("removing", async () => {
                      await removeAiKey(provider.id);
                      return `${provider.label} key removed`;
                    });
                  }}
                  disabled={busy !== null}
                  className="rounded-md px-3 py-1.5 text-sm text-zinc-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-40 dark:hover:bg-red-950 dark:hover:text-red-300"
                >
                  {busy === "removing" ? "Removing…" : "Remove"}
                </button>
              </>
            )}
            <button
              onClick={() => setOpen((value) => !value)}
              aria-expanded={open}
              className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
            >
              {credential ? "Replace key" : "Connect"}
            </button>
          </div>
        )}
      </div>

      {open && canManage && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
          className="mt-4 space-y-3 border-t border-zinc-200 pt-4 dark:border-zinc-800"
        >
          <details className="text-sm" open={!credential}>
            <summary className="cursor-pointer font-medium">How do I get a {provider.label} key?</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5 text-zinc-600 dark:text-zinc-400">
              {steps.map((step) => <li key={step}>{step}</li>)}
            </ol>
            {provider.keyUrl && (
              <a
                href={provider.keyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-block underline"
              >
                Open {provider.company}’s key page ↗
              </a>
            )}
          </details>
          <label htmlFor={`key-${provider.id}`} className="block text-sm font-medium">Your {provider.label} API key</label>
          <input
            id={`key-${provider.id}`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            required
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder="Paste your key here"
            className="w-full rounded-md border border-zinc-300 bg-white px-3 py-2 font-mono text-sm outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:focus:border-zinc-300"
          />
          <button
            type="submit"
            disabled={busy !== null || apiKey.trim().length === 0}
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
          >
            {busy === "saving" ? "Checking the key…" : "Test & save"}
          </button>
        </form>
      )}

      {message && (
        <p
          role={message.kind === "error" ? "alert" : "status"}
          className={`mt-3 text-sm ${message.kind === "error" ? "text-red-600" : "text-emerald-700 dark:text-emerald-400"}`}
        >
          {message.text}
        </p>
      )}
    </li>
  );
}
