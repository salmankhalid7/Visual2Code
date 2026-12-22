import { runGeneration } from "../generation/pipeline.js";
import { DEFAULT_STACK, stackById } from "../stacks/index.js";
import { designSystemInstructions } from "./designExtract.js";
import { badRequest } from "../lib/httpError.js";

/**
 * Rebuild (step 4): generate a brand-new, responsive website for the user's
 * request using the extracted design system. The reference screenshots are
 * passed with referenceUse "feel", so the pipeline borrows their mood,
 * colours, type and space — never their words, logo or photos — and the
 * extracted design system is spelled out in the prompt as explicit guidance.
 */

/** The stack to build in ("react", "html", "vue", "angular"); default React. */
export function resolveStack(stackId) {
  if (stackId === undefined || stackId === null) return DEFAULT_STACK;
  const stack = stackById(String(stackId));
  if (!stack || !stack.available) throw badRequest(`Unknown stack "${String(stackId).slice(0, 40)}".`);
  return stack;
}

/**
 * Builds the final prompt: the user's own request, then the design system as
 * instructions. The "feel" note (added by the pipeline) is appended on top of
 * this when the reference images are present.
 */
export function buildSitePrompt({ prompt, designSystem }) {
  const request = String(prompt ?? "").trim();
  const system = designSystemInstructions(designSystem);
  return [request, system].filter(Boolean).join("\n\n");
}

/**
 * Generates the site. `images` are the captured reference screenshots,
 * `designSystem` the extracted design system, `provider` a resolved provider
 * client, and `onCall` records each AI call for billing. Returns what
 * runGeneration returns (files, model, usage, pipeline, seo).
 */
export async function generateSite({
  prompt,
  designSystem,
  images = [],
  provider,
  stack = DEFAULT_STACK,
  onCall = async () => {},
  signal,
}) {
  return runGeneration({
    provider,
    stack,
    images,
    prompt: buildSitePrompt({ prompt, designSystem }),
    referenceUse: "feel",
    onCall,
    signal,
  });
}
