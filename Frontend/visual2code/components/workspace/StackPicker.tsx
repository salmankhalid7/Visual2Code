"use client";

import { useEffect, useState } from "react";
import { listStacks, setProjectStack, type Project, type StackChoice } from "@/lib/api";
import { STACK_LABEL, type ProjectStack } from "@/lib/stacks";

/**
 * The project's technology. Until the first version exists it can be
 * changed (or left to the AI); after that it's fixed and shown as a badge.
 */
export function StackPicker({ project, editable, onChanged }: {
  project: Project;
  editable: boolean;
  onChanged: (project: Project) => void;
}) {
  const [choices, setChoices] = useState<StackChoice[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!editable) return;
    let active = true;
    listStacks().then((list) => active && setChoices(list), () => {});
    return () => { active = false; };
  }, [editable]);

  const label = STACK_LABEL[project.stack as ProjectStack] ?? project.stack;

  if (!editable || !choices) {
    return (
      <span
        className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
        title={project.stackChosenBy === "ai" ? "The AI picked this for your design" : undefined}
      >
        {project.stack === "auto" ? "Stack: AI will choose" : `${label}${project.stackChosenBy === "ai" ? " · picked by AI" : ""}`}
      </span>
    );
  }

  async function change(stack: string) {
    setSaving(true);
    setError(null);
    try {
      onChanged(await setProjectStack(project.id, stack as ProjectStack));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't change the stack");
    } finally {
      setSaving(false);
    }
  }

  return (
    <span className="flex items-center gap-1">
      <label htmlFor="project-stack" className="text-xs text-zinc-500">Stack</label>
      <select
        id="project-stack"
        value={project.stack}
        disabled={saving}
        onChange={(e) => void change(e.target.value)}
        title="You can change this until the first version is generated"
        className="rounded border border-zinc-300 bg-white px-1.5 py-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-900"
      >
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id} disabled={!choice.available}>
            {choice.label}{choice.available ? "" : " (soon)"}
          </option>
        ))}
      </select>
      {error && <span role="alert" className="text-xs text-red-600">{error}</span>}
    </span>
  );
}
