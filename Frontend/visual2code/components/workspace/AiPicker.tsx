"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getAiProviders, getLiveModels, type AiChoice, type AiModel, type AiProvider } from "@/lib/api";

const STORAGE_KEY = "v2c.ai";
const TIER_LABEL = { best: "best quality", balanced: "balanced", fast: "fastest" } as const;

/** The AI last picked in this browser (also used by "Fix with AI"). */
export function savedAiChoice(): AiChoice | null {
  return readSaved();
}

function readSaved(): AiChoice | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null");
    return saved && typeof saved.provider === "string" ? saved : null;
  } catch {
    return null;
  }
}

function save(choice: AiChoice) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // Storage blocked: the choice just isn't remembered.
  }
}

const valueOf = (choice: AiChoice | null) => (choice ? `${choice.provider}::${choice.model ?? ""}` : "");

/**
 * Picks which AI runs the next generation. Shows only connected providers,
 * remembers the last choice in this browser, and greys out models that
 * can't read images when screenshots are attached.
 */
export function AiPicker({
  needsVision,
  onChange,
}: {
  needsVision: boolean;
  onChange: (choice: AiChoice | null) => void;
}) {
  const [providers, setProviders] = useState<AiProvider[] | null>(null);
  const [choice, setChoice] = useState<AiChoice | null>(null);
  const [recommended, setRecommended] = useState<AiChoice | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getAiProviders().then(
      async ({ default: fallback, providers: all, recommended: best }) => {
        // OpenRouter has no fixed list: load its live one (image-capable first).
        const withModels = await Promise.all(all.filter((p) => p.available).map(async (provider) => {
          if (provider.models.length > 0) return provider;
          try {
            const live = await getLiveModels(provider.id);
            const sorted = [...live].sort((a, b) => Number(b.vision === true) - Number(a.vision === true));
            return { ...provider, models: sorted.slice(0, 60) };
          } catch {
            return provider;
          }
        }));
        if (!active) return;
        const usable = withModels.filter((p) => p.models.length > 0);
        setProviders(usable);
        setRecommended(best ? { provider: best.provider, model: best.model } : null);
        const saved = readSaved();
        const savedOk = saved && usable.some((p) => p.id === saved.provider && p.models.some((m) => m.id === saved.model));
        const initial = savedOk ? saved : fallback;
        setChoice(initial);
        onChange(initial);
      },
      (err) => active && setError(err instanceof Error ? err.message : "Couldn't load AI options"),
    );
    return () => {
      active = false;
    };
    // Loads once; onChange is the parent's state setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) return <p className="text-xs text-red-600">{error}</p>;
  if (!providers) return <p className="text-xs text-zinc-500">Loading AI options…</p>;
  if (providers.length === 0) {
    return (
      <p className="text-xs text-amber-700 dark:text-amber-400">
        No AI is connected yet. <Link href="/settings/ai" className="underline">Connect an AI</Link> to start generating.
      </p>
    );
  }

  const selected = providers.find((p) => p.id === choice?.provider)?.models.find((m) => m.id === choice?.model);
  const blind = (model: AiModel) => needsVision && model.vision === false;

  return (
    <div className="flex min-w-0 items-center gap-2">
      <label htmlFor="ai-model" className="shrink-0 text-xs text-zinc-500">AI</label>
      <select
        id="ai-model"
        value={valueOf(choice)}
        onChange={(event) => {
          const [provider, model] = event.target.value.split("::");
          const next = { provider, model };
          setChoice(next);
          save(next);
          onChange(next);
        }}
        className="min-w-0 flex-1 truncate rounded border border-zinc-300 bg-white px-1.5 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-900"
      >
        {providers.map((provider) => (
          <optgroup
            key={provider.id}
            label={`${provider.label} (${provider.company})${provider.keySource === "workspace" ? " · your key" : provider.keySource === "chatgpt_plan" ? " · your plan" : ""}`}
          >
            {provider.models.map((model) => (
              <option key={model.id} value={`${provider.id}::${model.id}`} disabled={blind(model)}>
                {model.label}
                {model.tier ? ` · ${TIER_LABEL[model.tier]}` : ""}
                {recommended?.provider === provider.id && recommended.model === model.id ? " · ★ recommended" : ""}
                {blind(model) ? " · can't read images" : ""}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {choice?.provider === "chatgpt" && (
        <span className="shrink-0 text-xs text-zinc-500">
          Using ChatGPT plan · <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer" className="underline">Manage usage</a>
        </span>
      )}
      {providers.find((p) => p.id === "chatgpt")?.status === "limited" && choice?.provider !== "chatgpt" && (
        <span className="shrink-0 text-xs text-amber-700 dark:text-amber-400">
          ChatGPT plan limit reached · <Link href="/settings/ai" className="underline">details</Link>
        </span>
      )}
      {selected && blind(selected) && (
        <span role="alert" className="shrink-0 text-xs text-amber-700 dark:text-amber-400">can’t read images</span>
      )}
    </div>
  );
}
