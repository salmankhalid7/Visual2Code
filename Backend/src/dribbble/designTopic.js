import { deriveQuery } from "./dribbbleSearch.js";

/**
 * Before searching the design galleries, the AI reads the description and
 * says what kind of site it is ("Kinetic, a tool for remote teams…" ->
 * "project management"), with a broader category to try if that finds
 * nothing. Word rules alone get fooled by names, towns and odd wording; the
 * AI isn't. One short call, billed like any other. If it fails, is slow or
 * answers nonsense, the word rules (deriveQuery) decide, as before.
 */

export const DESIGN_TOPIC_SYSTEM = `You choose what to search design galleries (Dribbble, Behance, Awwwards, Land-book) for, to find a reference design for the website described.
Answer with JSON only, no other text: {"topic": "...", "backup": "..."}
- topic: what the business or product IS, in 1 to 3 plain English words, the way a gallery would tag it. Examples: "coffee shop", "project management", "interior design", "dental clinic", "real estate", "fitness coaching", "web hosting", "bakery", "law firm", "online course".
- backup: a broader 1 or 2 word category to try if the topic finds nothing. Examples: "cafe", "productivity", "architecture", "healthcare", "property", "fitness", "cloud", "food", "legal", "education".
- Never the business's own name, a town or country, or style words like premium, modern, luxury, minimal.`;

const TOPIC_MS = 20_000;
const WORDS = /^[a-z][a-z0-9&' -]{1,40}$/;
const STYLE = /\b(premium|modern|luxury|minimal|clean|beautiful|elegant|sleek|bold|website|site|landing|page|template|design ui)\b/g;

/** A topic or backup from the answer: lower case, 1–3 words, or null. */
function cleanTopic(value) {
  const text = String(value ?? "").toLowerCase().replace(STYLE, " ").replace(/\s+/g, " ").trim();
  if (!WORDS.test(text)) return null;
  const words = text.split(" ");
  return words.length <= 3 ? text : null;
}

/** Reads { topic, backup } out of the AI's answer (JSON, possibly in a code fence), or null. */
export function parseDesignTopic(text) {
  const raw = String(text ?? "");
  const json = /\{[\s\S]*\}/.exec(raw)?.[0];
  if (!json) return null;
  let value;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  const topic = cleanTopic(value?.topic);
  if (!topic) return null;
  const backup = cleanTopic(value?.backup);
  return { topic, backup: backup && backup !== topic ? backup : null };
}

/**
 * Returns { queries, by }: the searches to try in order ("project management
 * website", then "productivity website"), and whether the AI or the word
 * rules chose them.
 */
export async function readDesignTopic({ provider, prompt, signal, onCall = async () => {}, timeoutMs = TOPIC_MS }) {
  const words = deriveQuery(prompt);
  const fallback = { queries: words ? [words] : [], by: "words" };
  if (!provider || provider.name === "mock") return fallback;
  const startedAt = Date.now();
  let timer;
  let output;
  try {
    output = await Promise.race([
      provider.generate({
        system: DESIGN_TOPIC_SYSTEM,
        content: [{ type: "text", text: `The website:\n${String(prompt ?? "").slice(0, 2000)}` }],
        purpose: "design_topic",
        maxTokens: 300,
        signal,
      }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
  } catch (error) {
    if (signal?.aborted) throw error;
    return fallback;
  } finally {
    clearTimeout(timer);
  }
  if (!output) return fallback;
  await onCall({ purpose: "design_topic", model: output.model, usage: output.usage ?? {}, durationMs: Date.now() - startedAt }).catch(() => {});
  const picked = parseDesignTopic(output.text);
  if (!picked) return fallback;
  const queries = [`${picked.topic} website`, picked.backup && `${picked.backup} website`, words].filter(Boolean);
  return { queries: [...new Set(queries)], by: "ai", topic: picked.topic };
}
