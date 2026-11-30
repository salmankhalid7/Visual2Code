import { buildGenerationContent } from "../generation/prompt.js";
import { STACKS } from "./index.js";

/**
 * Beginner mode: the AI picks the stack from the design and the request,
 * before the first generation. One short call (billed like any other).
 * Unclear or failed answers fall back to the simplest stack, HTML.
 */

export const CHOOSE_STACK_SYSTEM = `You choose the technology for a website a beginner wants built from a design and/or a description. Answer with exactly one word: html or react.

- html: a site that mostly presents information: landing pages, company, shop-front, restaurant, event or portfolio sites, blogs, documentation. Interaction is limited to menus, tabs, accordions and simple forms.
- react: an interactive app: dashboards, sign-in and accounts, shopping carts, calculators, editors, multi-step forms, anything with a lot of changing data or many screens.

When unsure, answer html: it is the simplest to host and change.`;

const FALLBACK = "html";

/** Reads the stack id out of the answer, or null. */
export function parseStackChoice(text) {
  const match = /\b(html|react)\b/i.exec(String(text ?? ""));
  return match ? match[1].toLowerCase() : null;
}

/**
 * Returns { stack, reason } where stack is a STACKS entry. `onCall` records
 * the call's cost (see pipeline.js).
 */
export async function chooseStack({ provider, images = [], prompt, signal, onCall = async () => {} }) {
  const startedAt = Date.now();
  let output;
  try {
    output = await provider.generate({
      system: CHOOSE_STACK_SYSTEM,
      content: buildGenerationContent({ images, instructions: prompt }),
      purpose: "choose_stack",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { stack: STACKS[FALLBACK], reason: "fallback" };
  }
  await onCall({ purpose: "choose_stack", model: output.model, usage: output.usage ?? {}, durationMs: Date.now() - startedAt });
  const id = parseStackChoice(output.text);
  return id ? { stack: STACKS[id], reason: "ai" } : { stack: STACKS[FALLBACK], reason: "fallback" };
}
