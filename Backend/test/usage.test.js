import test from "node:test";
import assert from "node:assert/strict";
import { readEnv } from "../src/env.js";
import { costMicros, formatUsd, priceFor } from "../src/ai/pricing.js";
import { budgetProblem, monthBounds, parseMonth, workspaceOfProject } from "../src/usage/usageService.js";
import { pickRecommended, rankModels } from "../src/compare/recommend.js";
import { runGeneration } from "../src/generation/pipeline.js";
import { createMockProvider } from "../src/ai/providers/mock.js";

const config = { aiPriceOverrides: {} };

test("cost: tokens times price per million, in micro-dollars", () => {
  // Claude Opus 5.5: $4 in, $20 out per million tokens.
  assert.equal(costMicros({ input: 4, output: 20 }, { inputTokens: 10_000, outputTokens: 5_000 }), 140_000);
  assert.equal(costMicros(null, { inputTokens: 10 }), null);
  assert.equal(costMicros({ input: 1, output: 1 }, {}), 0);
});

test("cost: Haiku's higher price applies to prompts over 100K tokens", () => {
  const haiku = { input: 0.1, output: 0.5, above: { tokens: 100_000, input: 0.5, output: 2.5 } };
  assert.equal(costMicros(haiku, { inputTokens: 100_000, outputTokens: 0 }), 10_000);
  assert.equal(costMicros(haiku, { inputTokens: 100_001, outputTokens: 1_000 }), Math.round(100_001 * 0.5 + 1_000 * 2.5));
});

test("prices: override, catalogue, OpenRouter's live list, demo and unknown", async () => {
  assert.deepEqual(await priceFor("anthropic", "claude-opus-5-5", { config }), { input: 4, output: 20 });
  assert.deepEqual(await priceFor("mock", "mock", { config }), { input: 0, output: 0 });
  assert.equal(await priceFor("gemini", "gemini-4-carbon", { config }), null);
  assert.deepEqual(
    await priceFor("gemini", "gemini-4-carbon", { config: { aiPriceOverrides: { "gemini/gemini-4-carbon": { input: 1.25, output: 10 } } } }),
    { input: 1.25, output: 10 },
  );
  const liveModels = async () => [{ id: "meta/llama", price: { input: 0.2, output: 0.6 } }];
  assert.deepEqual(await priceFor("openrouter", "meta/llama", { config, liveModels }), { input: 0.2, output: 0.6 });
  assert.equal(await priceFor("openrouter", "other/model", { config, liveModels }), null);
  const failing = async () => { throw new Error("offline"); };
  assert.equal(await priceFor("openrouter", "meta/llama", { config, liveModels: failing }), null);
});

test("formatUsd", () => {
  assert.equal(formatUsd(140_000), "$0.14");
  assert.equal(formatUsd(3_000), "<$0.01");
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(null), "unknown");
});

test("env: included allowance and price overrides", () => {
  const base = { REDIS_URL: "redis://localhost:6379" };
  assert.equal(readEnv(base).values.aiIncludedMonthlyUsd, 5);
  assert.equal(readEnv({ ...base, AI_INCLUDED_MONTHLY_USD: "" }).values.aiIncludedMonthlyUsd, null);
  assert.equal(readEnv({ ...base, AI_INCLUDED_MONTHLY_USD: "0" }).values.aiIncludedMonthlyUsd, 0);
  assert.match(readEnv({ ...base, AI_INCLUDED_MONTHLY_USD: "-1" }).problems.join(), /AI_INCLUDED_MONTHLY_USD/);
  assert.deepEqual(readEnv({ ...base, AI_PRICES: '{"gemini/x": {"input": 1, "output": 2}}' }).values.aiPriceOverrides, { "gemini/x": { input: 1, output: 2 } });
  assert.match(readEnv({ ...base, AI_PRICES: '{"gemini/x": {"input": "free"}}' }).problems.join(), /AI_PRICES/);
});

test("months are calendar months in UTC", () => {
  const { start, end } = monthBounds(new Date("2026-11-30T23:59:00Z"));
  assert.equal(start.toISOString(), "2026-11-01T00:00:00.000Z");
  assert.equal(end.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(parseMonth("2026-12").end.toISOString(), "2027-01-01T00:00:00.000Z");
  for (const bad of ["2026-13", "26-11", "2026/11", "x"]) assert.throws(() => parseMonth(bad), /month must look like/);
  assert.equal(workspaceOfProject({ organizationId: "abc", userId: 1 }, 2), "o:abc");
  assert.equal(workspaceOfProject({ organizationId: null, userId: 1 }, 2), "u:1");
});

test("limits: the platform allowance stops platform keys only; the workspace limit stops all", () => {
  const status = (included, platform, own, total) => ({
    resetsAt: "2026-12-01T00:00:00.000Z",
    included: { limitMicros: included, spentMicros: platform },
    workspaceLimit: { limitMicros: own, spentMicros: total },
  });
  const platformAi = { provider: "anthropic", keySource: "platform" };
  const ownKey = { provider: "anthropic", keySource: "workspace" };

  assert.equal(budgetProblem(status(5_000_000, 4_999_999, null, 4_999_999), platformAi), null);
  assert.match(budgetProblem(status(5_000_000, 5_000_000, null, 5_000_000), platformAi), /used this month's included AI \(\$5\.00\).*1 December/);
  assert.equal(budgetProblem(status(5_000_000, 5_000_000, null, 9_000_000), ownKey), null, "own keys aren't limited by the allowance");
  assert.match(budgetProblem(status(0, 0, null, 0), platformAi), /connect your own Claude key/);
  assert.equal(budgetProblem(status(null, 99_000_000, null, 99_000_000), platformAi), null, "empty allowance = unlimited");

  assert.match(budgetProblem(status(null, 0, 20_000_000, 20_000_000), ownKey), /spending limit of \$20\.00/);
  assert.equal(budgetProblem(status(0, 0, 0, 0), { provider: "mock", keySource: "demo" }), null, "the demo is free");
});

test("every AI call is reported with its purpose", async () => {
  const calls = [];
  await runGeneration({
    provider: createMockProvider(),
    base: null,
    images: [],
    prompt: "a bakery",
    onCall: async (call) => calls.push(call),
  });
  assert.deepEqual(calls.map((call) => call.purpose), ["generate"]);
  assert.equal(calls[0].model, "mock");
  assert.deepEqual(calls[0].usage, { inputTokens: 0, outputTokens: 0 });
  assert.ok(Number.isFinite(calls[0].durationMs));
});

test("recommendation: the cheapest model within 3 points of the best quality", () => {
  const runs = (provider, model, match, cost, n = 3) => Array.from({ length: n }, () => ({
    provider, model, match, scores: { seo: 90, accessibility: 100, performance: 95 }, costMicros: cost,
  }));
  const ranked = rankModels([
    ...runs("anthropic", "claude-opus-5-5", 90, 200_000),
    ...runs("anthropic", "claude-sonnet-5-5", 89, 90_000),
    ...runs("deepseek", "deepseek-flash", 70, 5_000),
    ...runs("openai", "gpt-6-luna", 99, 1_000, 2), // too few runs to count
    ...runs("mock", "mock", 100, 0), // the demo never counts
  ]);
  assert.deepEqual(ranked.map((r) => r.model), ["claude-opus-5-5", "claude-sonnet-5-5", "deepseek-flash"]);
  assert.equal(ranked[0].quality, Math.round(0.6 * 90 + 0.4 * 95));

  assert.equal(pickRecommended(ranked).model, "claude-sonnet-5-5", "nearly as good, much cheaper");
  assert.equal(pickRecommended(ranked, (provider) => provider === "deepseek").model, "deepseek-flash", "only usable AIs");
  assert.equal(pickRecommended(ranked, () => false), null);
  assert.equal(pickRecommended([]), null);
});
