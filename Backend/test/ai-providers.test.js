import test from "node:test";
import assert from "node:assert/strict";
import { readEnv } from "../src/env.js";
import { AI_PROVIDERS, catalogModel } from "../src/ai/catalog.js";
import { createProviderClient } from "../src/ai/index.js";
import { defaultChoice, describeProviders, providerForJob, resolveAiChoice } from "../src/ai/resolve.js";
import { clearLiveModelCache, listLiveModels } from "../src/ai/liveModels.js";

const config = (extra = {}) => readEnv({ NODE_ENV: "development", ...extra }).values;
const withKeys = config({
  AI_PROVIDER: "mock",
  AI_ANTHROPIC_API_KEY: "sk-ant-test",
  AI_DEEPSEEK_API_KEY: "sk-ds-test",
  AI_OPENAI_API_KEY: "sk-oa-test",
});

test("every catalogue provider has a default model it lists, or picks live", () => {
  for (const [id, entry] of Object.entries(AI_PROVIDERS)) {
    assert.ok(entry.label && entry.company && entry.description && entry.keyUrl, id);
    if (entry.defaultModel) assert.ok(catalogModel(id, entry.defaultModel), `${id} default is listed`);
  }
});

test("the default AI: AI_PROVIDER when connected, else the first connected, else the demo", () => {
  assert.deepEqual(defaultChoice({ config: config() }), { provider: "mock", model: "mock" });
  assert.deepEqual(defaultChoice({ config: withKeys }), { provider: "mock", model: "mock" }, "AI_PROVIDER=mock stays the default");
  assert.deepEqual(
    defaultChoice({ config: config({ AI_PROVIDER: "gemini", AI_API_KEY: "g-key", AI_MODEL: "gemini-4-carbon" }) }),
    { provider: "gemini", model: "gemini-4-carbon" },
    "the env provider uses AI_API_KEY and AI_MODEL",
  );
  assert.equal(defaultChoice({ config: config({ NODE_ENV: "production", REDIS_URL: "redis://x:6379" }) }), null, "no demo in production");
});

test("resolving a requested AI", () => {
  assert.deepEqual(resolveAiChoice({ provider: "anthropic" }, { config: withKeys }), { provider: "anthropic", model: "claude-opus-5-5", keySource: "platform" });
  assert.deepEqual(resolveAiChoice({ provider: "openai", model: "gpt-6-luna" }, { config: withKeys }), { provider: "openai", model: "gpt-6-luna", keySource: "platform" });
  assert.deepEqual(resolveAiChoice(undefined, { config: withKeys }), { provider: "mock", model: "mock", keySource: "demo" });
  assert.throws(() => resolveAiChoice({ provider: "gemini" }, { config: withKeys }), /Gemini isn't connected/);
  assert.throws(() => resolveAiChoice({ provider: "nope" }, { config: withKeys }), /Unknown AI provider/);
  assert.throws(() => resolveAiChoice({ provider: "openai", model: "bad model!" }, { config: withKeys }), /isn't valid/);
  assert.throws(() => resolveAiChoice(undefined, { config: config({ NODE_ENV: "production", REDIS_URL: "redis://x:6379" }) }), /No AI is connected/);
});

test("screenshots need a model that can read images", () => {
  assert.throws(
    () => resolveAiChoice({ provider: "deepseek", model: "deepseek-v4-pro" }, { hasImages: true, config: withKeys }),
    /DeepSeek V4 Pro \(text only\) can't read images\. Choose DeepSeek Flash/,
  );
  assert.ok(resolveAiChoice({ provider: "deepseek", model: "deepseek-v4-pro" }, { hasImages: false, config: withKeys }), "fine for text edits");
  assert.ok(resolveAiChoice({ provider: "deepseek", model: "deepseek-flash" }, { hasImages: true, config: withKeys }));
  // A model the catalogue doesn't know is allowed; the provider decides.
  assert.ok(resolveAiChoice({ provider: "openai", model: "gpt-7-preview" }, { hasImages: true, config: withKeys }));
});

test("jobs get a client for their stored choice, with catalogue vision", async () => {
  const job = (ai) => providerForJob({ ai: { ...ai, keySource: "platform" } }, { config: withKeys });
  const flash = await job({ provider: "deepseek", model: "deepseek-flash" });
  assert.equal(flash.name, "deepseek");
  assert.equal(flash.supportsVision, true, "DeepSeek Flash reads images although the preset is text-only");
  assert.equal((await job({ provider: "deepseek", model: "deepseek-v4-pro" })).supportsVision, false);
  assert.equal((await providerForJob({}, { config: withKeys })).name, "mock", "older jobs without a choice use the default");
  assert.equal(
    await job({ provider: "anthropic", model: "claude-haiku-5-5" }),
    await job({ provider: "anthropic", model: "claude-haiku-5-5" }),
    "clients are reused",
  );
});

test("OpenAI requests use max_completion_tokens; others max_tokens", async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ model: "m", choices: [{ message: { content: "ok" }, finish_reason: "stop" }], usage: {} }), { status: 200 });
  };
  const content = [{ type: "text", text: "hi" }];
  await createProviderClient({ provider: "openai", model: "gpt-6-luna", apiKey: "k", fetchImpl, timeoutMs: 5000 }).generate({ system: "s", content });
  await createProviderClient({ provider: "gemini", model: "gemini-4-hydrogen", apiKey: "k", fetchImpl, timeoutMs: 5000 }).generate({ system: "s", content });
  assert.equal(bodies[0].max_completion_tokens, 32000);
  assert.equal(bodies[0].max_tokens, undefined);
  assert.equal(bodies[1].max_tokens, 32000);
});

test("the provider list for the UI shows what's connected", () => {
  const { default: chosen, providers } = describeProviders({ config: withKeys });
  assert.deepEqual(chosen, { provider: "mock", model: "mock" });
  const byId = Object.fromEntries(providers.map((p) => [p.id, p]));
  assert.equal(byId.anthropic.available, true);
  assert.equal(byId.gemini.available, false);
  assert.equal(byId.mock.available, true);
  assert.ok(!JSON.stringify(providers).includes("sk-"), "keys never appear");
  assert.equal(describeProviders({ config: config({ NODE_ENV: "production", REDIS_URL: "redis://x:6379" }) }).providers.some((p) => p.id === "mock"), false);
});

test("live model lists: OpenRouter is public and reports image support", async () => {
  clearLiveModelCache();
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    assert.equal(url, "https://openrouter.ai/api/v1/models");
    return new Response(JSON.stringify({ data: [
      { id: "vendor/seeing", name: "Seeing", architecture: { input_modalities: ["text", "image"] } },
      { id: "vendor/blind", name: "Blind", architecture: { input_modalities: ["text"] } },
    ] }), { status: 200 });
  };
  const models = await listLiveModels("openrouter", { config: config(), fetchImpl });
  assert.deepEqual(models, [
    { id: "vendor/seeing", label: "Seeing", vision: true },
    { id: "vendor/blind", label: "Blind", vision: false },
  ]);
  await listLiveModels("openrouter", { config: config(), fetchImpl });
  assert.equal(calls, 1, "cached");
});

test("live model lists: keyed providers need a key; Gemini IDs are cleaned up", async () => {
  clearLiveModelCache();
  await assert.rejects(listLiveModels("gemini", { config: config() }), { status: 409 });
  const fetchImpl = async (url, init) => {
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/openai/models");
    assert.equal(init.headers.authorization, "Bearer g-key");
    return new Response(JSON.stringify({ data: [{ id: "models/gemini-4-carbon" }, { id: "models/gemini-9-future" }] }), { status: 200 });
  };
  const models = await listLiveModels("gemini", { config: config({ AI_GEMINI_API_KEY: "g-key" }), fetchImpl });
  assert.deepEqual(models, [
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon", vision: true },
    { id: "gemini-9-future", label: "gemini-9-future", vision: null },
  ]);
  await assert.rejects(listLiveModels("nope", { config: config() }), { status: 404 });
});

test("generation requests accept an AI choice of the right shape", async () => {
  const { validateGenerationRequest } = await import("../src/jobs/generationValidation.js");
  const ok = validateGenerationRequest({ prompt: "x", ai: { provider: "openai", model: "gpt-6-luna" } });
  assert.deepEqual(ok.input.ai, { provider: "openai", model: "gpt-6-luna" });
  assert.throws(() => validateGenerationRequest({ prompt: "x", ai: "openai" }), /ai must look like/);
  assert.throws(() => validateGenerationRequest({ prompt: "x", ai: { provider: "openai", apiKey: "sk" } }), /ai must look like/);
});
