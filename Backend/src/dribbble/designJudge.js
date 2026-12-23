/**
 * The design judge. Gallery categories and titles can't be trusted: Awwwards
 * files an investment fund ("A Space Beyond") under fine dining, Dribbble
 * shots named "Watch" are smartwatch apps, many "websites" are WordPress
 * themes or a designer's portfolio. So after the candidate sites are visited,
 * the AI reads what each one actually says and decides which is the same
 * kind of business as the site being built, and the best design to follow.
 * One short text call (any model can do it), billed like any other.
 *
 * If the AI fails, is slow or answers nonsense, it returns null and the
 * caller keeps its own order (the word rules), as before.
 */

export const DESIGN_JUDGE_SYSTEM = `You pick the reference design a website will be built from. You are shown the website to build, then a few real websites found in design galleries, with the text each one shows.
For each candidate, say in a few words what business or product it really is (from its text, not its title), and whether it fits: the SAME kind of business or product as the website to build, so its sections, photos and mood suit it. A restaurant fits a restaurant (or a cafe or bar), including a design made as a restaurant template; an investment fund, a golf club, an architect, a design agency, a theme for another kind of business, or a designer's portfolio does not fit a restaurant, however it is titled.
Then choose the best one that fits: a polished, premium, real brand's site, shown as a full page rather than a small preview.
Answer with JSON only, no other text:
{"candidates": [{"n": 1, "business": "...", "fits": true}, ...], "best": 1}
Use "best": 0 if none fits.`;

const JUDGE_MS = 20_000;
const TEXT_CHARS = 900;

/** The request's text: the site to build, then each candidate. */
export function judgeText(prompt, candidates) {
  const lines = [`The website to build:\n${String(prompt ?? "").slice(0, 1500)}`, "Candidates:"];
  candidates.forEach((candidate, index) => {
    let host = "";
    try {
      host = new URL(candidate.url).hostname.replace(/^www\./, "");
    } catch {
      host = String(candidate.url ?? "");
    }
    const text = String(candidate.text ?? "").replace(/\s+/g, " ").trim().slice(0, TEXT_CHARS);
    lines.push([
      `${index + 1}. "${candidate.title || "(no title)"}" — ${host}${candidate.source ? `, from ${candidate.source}` : ""}${candidate.preview ? " (only a small preview picture)" : " (full page)"}`,
      text ? `   Its text: ${text}` : "   Its text: (none could be read)",
    ].join("\n"));
  });
  return lines.join("\n\n");
}

/**
 * Reads the answer: { best, fits: [n…], businesses: { n: "…" } } with
 * 0-based indexes (best is null when none fits), or null if unreadable.
 */
export function parseJudge(text, count) {
  const json = /\{[\s\S]*\}/.exec(String(text ?? ""))?.[0];
  if (!json) return null;
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (!Array.isArray(value?.candidates)) return null;
  const fits = [];
  const businesses = {};
  for (const item of value.candidates) {
    const n = Number(item?.n);
    if (!Number.isInteger(n) || n < 1 || n > count) continue;
    if (typeof item.business === "string") businesses[n - 1] = item.business.slice(0, 80);
    if (item.fits === true) fits.push(n - 1);
  }
  const bestN = Number(value.best);
  let best = Number.isInteger(bestN) && bestN >= 1 && bestN <= count ? bestN - 1 : null;
  // The best must be one that fits; else the first that fits.
  if (best !== null && !fits.includes(best)) best = fits[0] ?? null;
  if (best === null && fits.length) best = fits[0];
  return { best, fits, businesses };
}

/**
 * Asks the AI. `candidates`: [{ title, url, source, text, preview }].
 * Returns parseJudge's result (plus by: "ai"), or null when it couldn't judge.
 */
export async function judgeDesigns({ provider, prompt, candidates, signal, onCall = async () => {}, timeoutMs = JUDGE_MS }) {
  if (!provider || provider.name === "mock" || !candidates?.length) return null;
  const startedAt = Date.now();
  let timer;
  let output;
  try {
    output = await Promise.race([
      provider.generate({
        system: DESIGN_JUDGE_SYSTEM,
        content: [{ type: "text", text: judgeText(prompt, candidates) }],
        purpose: "design_judge",
        maxTokens: 600,
        signal,
      }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  } finally {
    clearTimeout(timer);
  }
  if (!output) return null;
  await onCall({ purpose: "design_judge", model: output.model, usage: output.usage ?? {}, durationMs: Date.now() - startedAt }).catch(() => {});
  const verdict = parseJudge(output.text, candidates.length);
  return verdict ? { ...verdict, by: "ai" } : null;
}
