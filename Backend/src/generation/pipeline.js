import { findSlop, slopInstructions } from "./slopCheck.js";
import { GenerationCancelledError, permanentProviderError } from "../ai/errors.js";
import { GeneratedOutputError, applyModelEdit as applyEdit, finishFileText, joinParts, parseModelOutput as parseOutput, readContinuation, splitSourceFiles, unfinishedFile, validateSourceFiles } from "./parseFiles.js";
import { formatProblems } from "./checkProject.js";
import {
  buildEditContent,
  buildGenerationContent,
  buildVisualCheckContent,
  continuationInstructions,
  editSystemPromptFor,
  isRedesignRequest,
  REDESIGN_NOTE,
  repairInstructions,
  systemPromptFor,
} from "./prompt.js";
import { DEFAULT_STACK } from "../stacks/index.js";
import { assetReferenceProblems, assetsPromptText } from "../assets/siteAssets.js";
import { pdfTextNote } from "../assets/pdfPages.js";
import { websiteTextNote } from "../assets/websiteCapture.js";
import { brandPromptText } from "../brand/brandService.js";
import { figmaTextNote } from "../figma/figmaDesign.js";
import { skillsPromptText } from "../skills/skillFormat.js";
import { installedComponentsNote, keepLibraryCss } from "../library/componentLibrary.js";
import { logger } from "../lib/logger.js";
import { MOTION_KIT_NOTE, MOTION_PATH, motionNote } from "./motionKit.js";
import { motionFacts } from "../assets/motionReader.js";
import { homeFirstNote, inBatches, missingPages, pageInstructions, plannedPages } from "./parallelPages.js";

const log = logger.child({ component: "generation-pipeline" });
// How many pages are written at the same time.
const PAGES_AT_ONCE = 4;

/**
 * One generation or edit, start to finish, so that only working code is
 * ever saved:
 *
 *   1. ask the model (a new page, or a change to an existing version);
 *   2. if the answer was cut off at the output limit, keep the files that
 *      arrived complete and ask for the rest (up to `maxContinuations`);
 *   3. check the project builds (checkProject.js);
 *   4. if it doesn't, show the model the compiler's errors and let it fix
 *      them (up to `maxRepairs`), then check again.
 *
 * `base` is { source, scaffold } of the version being edited, or null for a
 * new page. `onStage(stage)` reports "generating" | "continuing" |
 * "checking" | "repairing" for progress. Returns the complete file set
 * (scaffold included) and what it took.
 */
export async function runGeneration({
  provider,
  // The technology to generate in (src/stacks/); React by default.
  stack = DEFAULT_STACK,
  base,
  images,
  prompt,
  onStage: reportStage = () => {},
  // Optional live view (liveTracker.js) and the user's Cancel (AbortSignal).
  live,
  signal,
  // Optional visual check: { render(files) -> { shots, runtimeErrors }, rounds }.
  visual,
  // Called after every AI call with { purpose, model, usage, durationMs }, so
  // each call is billed even if the run fails later (src/usage/).
  onCall = async () => {},
  // The project's site files ({ kind, fileName, label, details, mimeType }):
  // the AI is told about them, and code using missing ones is repaired.
  assets = [],
  // Reference PDFs' text ({ name, pageCount, shownPages, text }), and
  // captured websites' text ({ kind: "website", url, title, text }); their
  // pictures are among `images`.
  documents = [],
  // The project's brand kit (src/brand/): its colours, fonts and logo.
  brand = null,
  // The workspace's switched-on skills (src/skills/): { name, description, instructions }.
  skills = [],
  // Components installed for this build (src/library/componentLibrary.js):
  // { files, installed: [{ id, title, library, path, source }] }.
  components = { files: {}, installed: [] },
  // New multi-page HTML sites write their other pages side by side (parallelPages.js).
  parallelPages = true,
  // How many times a cut-off answer is carried on, part by part.
  maxContinuations = 8,
  maxRepairs = 1,
  // One AI pass to remove generic-AI design tells (src/generation/slopCheck.js).
  polishSlop = true,
  // "feel" ("Borrow"): keep the pictures' design, with this business's own text and images.
  referenceUse = "copy",
}) {
  const feel = referenceUse === "feel" && images.length > 0;
  const onStage = (stage) => {
    live?.setStage(stage);
    return reportStage(stage);
  };
  const { rules } = stack;
  const SYSTEM = systemPromptFor(stack.prompt);
  const EDIT_SYSTEM = editSystemPromptFor(stack.prompt);
  const hasMotionKit = typeof stack.scaffold?.[MOTION_PATH] === "string";
  const notes = [
    // The animation kit (src/motion.js in the scaffold): new sites and redesigns
    // use it, copying how the design reference moves when that was read.
    ...(hasMotionKit && (!base || isRedesignRequest(prompt))
      ? [MOTION_KIT_NOTE, motionNote(documents.filter((doc) => doc.kind === "motion").map((doc) => ({ url: doc.url, facts: motionFacts(doc.motion) })))]
      : []),
    pdfTextNote(documents.filter((doc) => !doc.kind)),
    websiteTextNote(documents.filter((doc) => doc.kind === "website")),
    figmaTextNote(documents.filter((doc) => doc.kind === "figma")),
    assetsPromptText(assets),
    brandPromptText(brand),
    skillsPromptText(skills),
    // Their code is shown here: edits list library files by name only.
    installedComponentsNote(components.installed),
  ].filter(Boolean);
  const checkProject = async (files) => {
    const check = await stack.check(files);
    const missing = assetReferenceProblems(files, assets);
    if (missing.length === 0) return check;
    return { ok: false, errors: [...(check.ok ? [] : check.errors), ...missing] };
  };
  const applyModelEdit = (files, text) => applyEdit(files, text, rules);
  const parseModelOutput = (text) => parseOutput(text, rules);
  // The components' CSS in src/index.css survives an AI rewrite of that file.
  const validateOrThrow = (source) => keepLibraryCss(start.source, validateSourceFiles(source, { complete: true, rules }));
  const applyLeniently = (files, text, options) => applyLenientlyWith(files, text, { ...options, rules });
  // New versions always get the stack's current fixed files (package.json,
  // main.jsx…), so older projects pick up improvements such as routing.
  const fresh = splitSourceFiles(stack.scaffold, rules);
  const initial = base ? { source: base.source, scaffold: fresh.scaffold } : fresh;
  const start = { ...initial, source: { ...initial.source, ...components.files } };
  const usage = { inputTokens: 0, outputTokens: 0 };
  const calls = [];
  // `stream: false` for calls running side by side (their text would mix in the live view).
  const call = async (purpose, request, { stream = true } = {}) => {
    if (signal?.aborted) throw new GenerationCancelledError();
    const startedAt = Date.now();
    if (stream) live?.beginCall();
    // PDF text and the list of the user's files go just before the instructions.
    const content = notes.length
      ? [...request.content.slice(0, -1), ...notes.map((text) => ({ type: "text", text })), request.content.at(-1)]
      : request.content;
    const output = await provider.generate({ ...request, content, stackId: stack.id, signal, onText: live && stream ? (delta) => live.addText(delta) : undefined });
    const callUsage = { inputTokens: output.usage?.inputTokens ?? 0, outputTokens: output.usage?.outputTokens ?? 0 };
    usage.inputTokens += callUsage.inputTokens;
    usage.outputTokens += callUsage.outputTokens;
    const durationMs = Date.now() - startedAt;
    calls.push({ purpose, model: output.model, truncated: output.truncated, durationMs });
    await onCall({ purpose, model: output.model, usage: callUsage, durationMs });
    return output;
  };

  // 1. The first answer.
  await onStage("generating");
  // "Make it better" / "use the skills": a redesign of the whole look, not a tweak.
  const redesign = Boolean(base) && isRedesignRequest(prompt);
  // A new multi-page HTML site: the homepage first, the other pages side by side after (parallelPages.js).
  const pagePlan = !base && parallelPages && rules.appFile === "index.html" ? plannedPages(prompt) : null;
  const firstRequest = pagePlan ? `${prompt}\n\n${homeFirstNote(pagePlan)}` : prompt;
  let output = await call("generate", base
    ? { system: EDIT_SYSTEM, content: buildEditContent({ files: base.source, images, feel, instructions: redesign ? `${prompt}\n\n${REDESIGN_NOTE}` : prompt }) }
    : { system: SYSTEM, content: buildGenerationContent({ images, feel, instructions: firstRequest }) });
  // A file left open (cut off, or just never closed) is picked up below.
  let source = applyLeniently(start.source, output.text, { requireChanges: !output.truncated && !unfinishedFile(output.text, rules) });
  // The AI's SEO suggestions for a new page (prompt.js asks for a <seo> block).
  const seo = base ? null : readSeoBlock(output.text);

  // 2. Cut off: keep what arrived complete, then build the rest in parts.
  // A file cut off half-way is kept and carried on from where it stopped,
  // so a big page is written over several answers instead of failing.
  let continuations = 0;
  let partial = output.truncated ? unfinishedFile(output.text, rules) : null;
  // The last answer's text (for a file it left open without being cut off).
  let lastText = output.text;
  while (output.truncated) {
    if (continuations >= maxContinuations) {
      throw permanentProviderError(
        "This page was too big to finish even in parts. Try asking for fewer sections at a time, or a model with a larger output, such as Claude.",
      );
    }
    continuations += 1;
    await onStage("continuing");
    const received = Object.keys(source).filter((filePath) => source[filePath] !== start.source[filePath]).sort();
    const before = partial?.text.length ?? 0;
    output = await call("continue", {
      system: EDIT_SYSTEM,
      content: buildEditContent({
        files: source,
        images,
        instructions: continuationInstructions({ received, request: firstRequest, partial }),
        heading: "Instructions:",
      }),
    });
    let rest = output.text;
    if (partial) {
      const next = readContinuation(output.text);
      rest = next.rest;
      // Some models carry on the file without the <continue> tag: the whole
      // answer is then the next part.
      if (next.part === null && !/<file\s+path\s*=\s*["']/.test(output.text) && output.text.trim()) {
        next.part = finishFileText(output.text.trim());
        next.closed = false;
        rest = "";
      }
      if (next.part !== null) {
        partial = { ...partial, text: joinParts(partial.text, next.part) };
        if (next.closed || !output.truncated) {
          source = { ...source, [partial.path]: finishFileText(partial.text) };
          partial = null;
        }
      } else if (/<file\s+path\s*=\s*["']/.test(output.text)) {
        // It started the file again instead of carrying on: the new copy counts.
        partial = null;
      }
      // A part that adds nothing would loop forever.
      if (partial && partial.text.length <= before) {
        throw permanentProviderError("The AI stopped making progress on this page. Try again, or ask for fewer sections at a time.");
      }
    }
    source = applyLeniently(source, rest, { requireChanges: false });
    lastText = rest;
    // Another file cut off in this answer is carried on next time.
    if (!partial && output.truncated) partial = unfinishedFile(rest, rules);
  }
  // An answer that ended normally but left its last file open (no </file>):
  // that file counts too, or a whole page would be lost.
  if (!partial) {
    const open = unfinishedFile(lastText, rules);
    if (open?.text.trim()) partial = open;
  }
  // The answer ended without closing the file: keep what was written rather
  // than lose the whole page (the check and repair below finish it off).
  if (partial) source = { ...source, [partial.path]: finishFileText(partial.text) };

  // 2b. The other pages, at the same time, each copying the homepage's look.
  let pagesWritten = 0;
  if (pagePlan && typeof source["index.html"] === "string") {
    await onStage("pages");
    const shared = Object.fromEntries(Object.entries(source).filter(([filePath]) => filePath === "index.html" || filePath.startsWith("src/")));
    const writePage = async (page) => {
      const instructions = pageInstructions({ page, pages: pagePlan, request: prompt });
      let answer = await call("page", { system: EDIT_SYSTEM, content: buildEditContent({ files: shared, images, feel, instructions, heading: "Instructions:" }) }, { stream: false });
      let text = parseModelOutput(answer.text).files[page.path];
      // Cut off: carried on, like the first answer (at most twice).
      let open = text === undefined && answer.truncated ? unfinishedFile(answer.text, rules) : null;
      for (let part = 0; open && open.path === page.path && part < 2; part += 1) {
        answer = await call("page", {
          system: EDIT_SYSTEM,
          content: buildEditContent({ files: shared, images, instructions: continuationInstructions({ received: [], request: instructions, partial: open }), heading: "Instructions:" }),
        }, { stream: false });
        const next = readContinuation(answer.text);
        if (next.part === null) break;
        open = { ...open, text: joinParts(open.text, next.part) };
        if (next.closed || !answer.truncated) {
          text = finishFileText(open.text);
          open = null;
        }
      }
      if (open && open.path === page.path) text = finishFileText(open.text);
      if (typeof text !== "string" || !/<body[\s>]/i.test(text)) return null;
      live?.addFinishedFile?.(page.path, text);
      return { path: page.path, text };
    };
    const tryPage = (page) => writePage(page).catch((error) => {
      if (error instanceof GenerationCancelledError || signal?.aborted) throw error;
      log.warn("A page couldn't be written; trying again", { page: page.path, error: error?.message });
      return null;
    });
    for (let round = 0; round < 2; round += 1) {
      const todo = missingPages(pagePlan, source);
      if (!todo.length) break;
      const written = await inBatches(todo, PAGES_AT_ONCE, tryPage);
      for (const page of written.filter(Boolean)) {
        source = { ...source, [page.path]: page.text };
        pagesWritten += 1;
      }
    }
    source = rules.fixup({ ...source }) ?? source;
  }

  try {
    source = validateOrThrow(source);
  } catch (error) {
    // What the AI did write, so a missing page can be explained from the log.
    if (error instanceof GeneratedOutputError) {
      log.warn("The answer was missing a required file", {
        error: error.message,
        written: Object.keys(source).filter((filePath) => source[filePath] !== start.source[filePath]).slice(0, 20),
        tags: [...lastText.matchAll(/<\/?(?:file|continue)\b[^>]{0,80}>/g)].map((m) => m[0]).slice(-12),
        ending: lastText.slice(-160),
      });
    }
    throw error;
  }

  // 3–4. Check it builds; let the model fix what doesn't.
  await onStage("checking");
  let check = await checkProject({ ...start.scaffold, ...source });
  let repairs = 0;
  const fixedProblems = [];
  while (!check.ok && repairs < maxRepairs) {
    repairs += 1;
    await onStage("repairing");
    fixedProblems.push(...check.errors.map((e) => e.message));
    const repair = await call("repair", {
      system: EDIT_SYSTEM,
      content: buildEditContent({
        files: source,
        instructions: repairInstructions(formatProblems(check.errors), stack.prompt),
        heading: "Instructions:",
      }),
    });
    try {
      source = validateOrThrow(applyModelEdit(source, repair.text).files);
    } catch (error) {
      if (!(error instanceof GeneratedOutputError)) throw error;
      // The repair itself was unusable; the check below reports the original problems.
    }
    await onStage("checking");
    check = await checkProject({ ...start.scaffold, ...source });
  }
  if (!check.ok) {
    // A normal error, so the job is retried from scratch: a fresh answer often builds.
    throw new GeneratedOutputError(
      `The generated code had errors the AI couldn't fix: ${formatProblems(check.errors.slice(0, 3))}`,
    );
  }

  // 4b. Slop check (new sites designed from words, not copied from images,
  //     and redesigns of existing ones):
  //     generic-AI tells get one polish pass. Like the visual check, a polish
  //     that doesn't build never fails the run: the working version is kept.
  let polish = "off";
  if ((!base || redesign) && images.length === 0 && polishSlop) {
    const found = findSlop(source);
    polish = found.length ? "kept" : "clean";
    if (found.length) {
      await onStage("polishing");
      const answer = await call("polish", {
        system: EDIT_SYSTEM,
        content: buildEditContent({ files: source, instructions: slopInstructions(found), heading: "Instructions:" }),
      });
      try {
        const candidate = validateOrThrow(applyModelEdit(source, answer.text).files);
        if ((await checkProject({ ...start.scaffold, ...candidate })).ok) {
          source = candidate;
          polish = `polished: ${found.map((f) => f.id).join(", ")}`;
        }
      } catch (error) {
        if (!(error instanceof GeneratedOutputError)) throw error;
      }
    }
  }

  // 5. Visual check: render the result, show it next to the reference, and
  //    let the model fix what looks different. Only with reference images.
  //    A failed render or a "fix" that doesn't build never fails the run:
  //    the last working version is kept.
  let visualCheck = "off";
  if (visual && images.length > 0) {
    visualCheck = "matched";
    for (let round = 0; round < (visual.rounds ?? 1); round += 1) {
      await onStage("comparing");
      let rendered;
      try {
        rendered = await visual.render({ ...start.scaffold, ...source });
      } catch (error) {
        visualCheck = `skipped: ${String(error?.message ?? error).slice(0, 120)}`;
        break;
      }
      const answer = await call("visual_check", {
        system: EDIT_SYSTEM,
        content: buildVisualCheckContent({ files: source, references: images, feel, renders: rendered.shots, runtimeErrors: rendered.runtimeErrors }),
      });
      let candidate;
      try {
        const { files: written, deletes } = parseModelOutput(answer.text);
        if (Object.keys(written).length === 0 && deletes.length === 0) break; // NO_CHANGES
        candidate = validateOrThrow(applyModelEdit(source, answer.text).files);
      } catch (error) {
        if (!(error instanceof GeneratedOutputError)) throw error;
        break;
      }
      if (!(await checkProject({ ...start.scaffold, ...candidate })).ok) break;
      source = candidate;
      visualCheck = "improved";
    }
  }

  return {
    files: { ...start.scaffold, ...source },
    changes: describeChanges(initial.source, source),
    model: calls.at(-1)?.model ?? provider.model,
    usage,
    pipeline: { calls: calls.length, continuations, ...(pagePlan ? { parallelPages: pagesWritten } : {}), repairs, fixedProblems: fixedProblems.slice(0, 10), visualCheck, polish, redesign, ...(feel ? { referenceUse: "feel" } : {}) },
    seo,
  };
}

/**
 * Applies the complete <file> blocks of an answer (a cut-off answer's last,
 * unfinished block is simply not matched). `requireChanges`: a finished
 * answer with no files at all is an error; a cut-off one may have none yet.
 */
function applyLenientlyWith(files, text, { requireChanges, rules }) {
  // While a new site is still being written in parts, its main page may not
  // be finished yet: that's checked once, at the end (validateOrThrow), not
  // after every part, or a half-written site would be thrown away.
  const partRules = { ...rules, appFile: null };
  try {
    return applyEdit(files, text, partRules).files;
  } catch (error) {
    if (!(error instanceof GeneratedOutputError)) throw error;
    // Only "no changes" is tolerated; bad paths or oversized files still fail.
    const { files: written, deletes } = parseOutput(text, rules);
    // (Files rewritten exactly as they were count as no change.)
    const unchanged = Object.keys(written).every((filePath) => files[filePath] === written[filePath]);
    if (unchanged && deletes.length === 0 && !requireChanges) return files;
    throw error;
  }
}

function describeChanges(before, after) {
  return {
    changedFiles: Object.keys(after).filter((filePath) => after[filePath] !== before[filePath]).sort(),
    deletedFiles: Object.keys(before).filter((filePath) => !(filePath in after)).sort(),
  };
}

/** The JSON in an answer's <seo>…</seo> block, or null if absent or invalid. */
export function readSeoBlock(text) {
  const match = /<seo>\s*([\s\S]*?)\s*<\/seo>/i.exec(text);
  if (!match) return null;
  try {
    const value = JSON.parse(match[1]);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
