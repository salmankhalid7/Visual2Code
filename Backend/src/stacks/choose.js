import { buildGenerationContent } from "../generation/prompt.js";
import { STACKS } from "./index.js";

/**
 * Beginner mode: the AI decides what to build with, from the design and the
 * request, before the first generation: the technology (HTML or React) and
 * whether the site needs a backend (a server and database that save what
 * visitors enter). One short call, billed like any other, and only for what
 * the user left to the AI. Unclear or failed answers fall back to the
 * simplest choices: HTML, and no backend.
 */

const STACK_PART = `- Technology: html or react.
  - html: a site that mostly presents information: landing pages, company, shop-front, restaurant, event or portfolio sites, blogs, documentation. Interaction is limited to menus, tabs, accordions and simple forms.
  - react: an interactive app: dashboards, sign-in and accounts, shopping carts, calculators, editors, multi-step forms, anything with a lot of changing data or many screens.
  When unsure, html: it is the simplest to host and change.`;

const BACKEND_PART = `- Server: backend or static.
  - backend: the site must save or look up data on a server: contact or booking forms whose messages are kept, sign-ups, comments or guestbooks, orders, anything that stores what visitors type or shows data that changes.
  - static: everything else. Most sites are static; a form that only opens an email app counts as static.
  When unsure, static: it is simpler and cheaper to host.`;

/** The instructions for deciding the technology, the backend, or both. */
export function chooseSystemPrompt({ stack = true, backend = true } = {}) {
  const parts = [stack && STACK_PART, backend && BACKEND_PART].filter(Boolean);
  const words = stack && backend ? "two words, the technology then the server (for example: react backend)" : "exactly one word";
  return `You decide how a website a beginner wants built from a design and/or a description should be made. Answer with ${words}.\n\n${parts.join("\n\n")}`;
}

/** The technology AND server instructions, as used when the AI decides both. */
export const CHOOSE_STACK_SYSTEM = chooseSystemPrompt();

const FALLBACK = "html";

/** Reads the stack id out of the answer, or null. */
export function parseStackChoice(text) {
  const match = /\b(html|react)\b/i.exec(String(text ?? ""));
  return match ? match[1].toLowerCase() : null;
}

/** Reads whether the site needs a backend out of the answer: true, false, or null. */
export function parseBackendChoice(text) {
  const match = /\b(backend|static)\b/i.exec(String(text ?? ""));
  return match ? match[1].toLowerCase() === "backend" : null;
}

/**
 * Returns { stack, backend, reason }. `decide` says what the user left to the
 * AI ({ stack, backend }, both by default); `stack` is a STACKS entry, or
 * null when it wasn't asked, and `backend` a boolean, or null when it wasn't
 * asked. `onCall` records the call's cost (see pipeline.js).
 */
export async function chooseStack({ provider, images = [], prompt, signal, onCall = async () => {}, decide = { stack: true, backend: true } }) {
  const wantStack = decide.stack !== false;
  const wantBackend = decide.backend !== false;
  const fallback = { stack: wantStack ? STACKS[FALLBACK] : null, backend: wantBackend ? false : null, reason: "fallback" };
  const startedAt = Date.now();
  let output;
  try {
    output = await provider.generate({
      system: chooseSystemPrompt({ stack: wantStack, backend: wantBackend }),
      content: buildGenerationContent({ images, instructions: prompt }),
      purpose: "choose_stack",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return fallback;
  }
  await onCall({ purpose: "choose_stack", model: output.model, usage: output.usage ?? {}, durationMs: Date.now() - startedAt });
  const id = wantStack ? parseStackChoice(output.text) : null;
  const backend = wantBackend ? parseBackendChoice(output.text) : null;
  return {
    stack: wantStack ? STACKS[id ?? FALLBACK] : null,
    backend: wantBackend ? backend ?? false : null,
    reason: (!wantStack || id) && (!wantBackend || backend !== null) ? "ai" : "fallback",
  };
}
