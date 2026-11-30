import { prisma } from "../prisma.js";
import { logger } from "../lib/logger.js";

const log = logger.child({ component: "recommend" });

/**
 * Which AI to recommend, learned from finished AI comparisons across the
 * platform (only scores and costs are read, never anyone's content).
 *
 * Per model with at least MIN_RUNS runs in the last 90 days:
 *   quality = 60% design match + 40% the average of the SEO, accessibility
 *             and speed scores (scores only, when there was no screenshot)
 * The recommendation is the cheapest model whose quality is within
 * QUALITY_MARGIN points of the best: the best value, not just the best.
 */

export const MIN_RUNS = 3;
export const QUALITY_MARGIN = 3;
const WINDOW_DAYS = 90;
const TTL_MS = 10 * 60 * 1000;

let cached = null;

/** Pure: rank per-run rows ({ provider, model, match, scores, costMicros }). */
export function rankModels(rows) {
  const byModel = new Map();
  for (const row of rows) {
    if (!row.provider || !row.model || row.provider === "mock") continue;
    const scoreValues = row.scores ? Object.values(row.scores).filter(Number.isFinite) : [];
    const scoreAvg = scoreValues.length ? scoreValues.reduce((a, b) => a + b, 0) / scoreValues.length : null;
    const quality = Number.isFinite(row.match) && scoreAvg !== null ? 0.6 * row.match + 0.4 * scoreAvg
      : Number.isFinite(row.match) ? row.match
        : scoreAvg;
    if (quality === null) continue;
    const key = `${row.provider}/${row.model}`;
    const entry = byModel.get(key) ?? { provider: row.provider, model: row.model, runs: 0, quality: 0, costMicros: 0, pricedRuns: 0 };
    entry.runs += 1;
    entry.quality += quality;
    if (Number.isFinite(row.costMicros)) {
      entry.costMicros += row.costMicros;
      entry.pricedRuns += 1;
    }
    byModel.set(key, entry);
  }
  return [...byModel.values()]
    .filter((entry) => entry.runs >= MIN_RUNS)
    .map((entry) => ({
      provider: entry.provider,
      model: entry.model,
      runs: entry.runs,
      quality: Math.round(entry.quality / entry.runs),
      avgCostMicros: entry.pricedRuns ? Math.round(entry.costMicros / entry.pricedRuns) : null,
    }))
    .sort((a, b) => b.quality - a.quality);
}

/** The best-value model among `candidates` (ranked list), or null. */
export function pickRecommended(ranked, isAvailable = () => true) {
  const usable = ranked.filter((entry) => isAvailable(entry.provider, entry.model));
  if (usable.length === 0) return null;
  const best = usable[0].quality;
  const good = usable.filter((entry) => entry.quality >= best - QUALITY_MARGIN);
  // Unknown cost counts as most expensive.
  good.sort((a, b) => (a.avgCostMicros ?? Infinity) - (b.avgCostMicros ?? Infinity) || b.quality - a.quality);
  return good[0];
}

/** Ranked models from recent comparison runs (cached ten minutes). */
export async function modelRanking({ now = Date.now } = {}) {
  if (cached && now() - cached.at < TTL_MS) return cached.ranked;
  let ranked = [];
  try {
    const rows = await prisma.$queryRaw`
      SELECT input->'ai'->>'provider' AS provider,
             input->'ai'->>'model' AS model,
             (result->'match'->>'score')::float AS match,
             result->'scores' AS scores,
             (result->>'costMicros')::float AS "costMicros"
      FROM "GenerationJob"
      WHERE type = 'comparison' AND status = 'COMPLETED'
        AND "completedAt" > now() - make_interval(days => ${WINDOW_DAYS})
      ORDER BY "completedAt" DESC
      LIMIT 5000`;
    ranked = rankModels(rows);
  } catch (error) {
    log.warn("Could not rank models", { error: error?.message });
  }
  cached = { at: now(), ranked };
  return ranked;
}

/** Test helper. */
export function clearRankingCache() {
  cached = null;
}
