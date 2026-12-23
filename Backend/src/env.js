import dotenv from "dotenv";

// Loads .env into process.env. Values already present in the environment win,
// which lets tests, Docker and CI override any setting without editing files.
dotenv.config({ quiet: true });

const LEVELS = new Set(["error", "warn", "info", "debug"]);
const AI_PROVIDERS = new Set([
  "mock",
  "anthropic",
  "openai",
  "deepseek",
  "kimi",
  "gemini",
  "openrouter",
  "openai-compatible",
]);

const LOCAL_DEV_ORIGINS = Array.from({ length: 11 }, (_, i) => 3000 + i)
  .flatMap((port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]);

/** Express "trust proxy": "true"/"false", a hop count, or names like "loopback". */
function readTrustProxy(raw) {
  if (raw === "true") return true;
  if (raw === "false") return false;
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

function readInt(source, name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = source[name];

  if (raw === undefined || raw === "") return fallback;

  const value = Number(raw);

  if (!Number.isInteger(value) || value < min || value > max) {
    return { error: `${name} must be an integer between ${min} and ${max} (received "${raw}")` };
  }

  return value;
}

function readString(source, name, fallback) {
  const raw = source[name];
  return raw === undefined || raw.trim() === "" ? fallback : raw.trim();
}

/**
 * Pure env reader: no side effects, so it can be unit tested with a fake
 * source object. Returns the resolved config plus a list of problems.
 */
export function readEnv(source = process.env) {
  const problems = [];
  const nodeEnv = readString(source, "NODE_ENV", "development");

  const int = (name, fallback, bounds) => {
    const value = readInt(source, name, fallback, bounds);
    if (typeof value === "object" && value?.error) {
      problems.push(value.error);
      return fallback;
    }
    return value;
  };

  // USD amount; empty means "no limit" (null).
  const money = (name, fallback) => {
    const raw = source[name];
    if (raw === undefined) return fallback;
    if (String(raw).trim() === "") return null;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) {
      problems.push(`${name} must be an amount in USD, like 5 or 0.50 (or empty for no limit)`);
      return fallback;
    }
    return value;
  };

  const priceOverrides = (raw) => {
    if (!raw) return Object.freeze({});
    try {
      const parsed = JSON.parse(raw);
      const valid = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        && Object.values(parsed).every((p) => p && Number.isFinite(p.input) && Number.isFinite(p.output) && p.input >= 0 && p.output >= 0);
      if (valid) return Object.freeze(parsed);
    } catch {
      // reported below
    }
    problems.push('AI_PRICES must be JSON like {"gemini/gemini-4-carbon": {"input": 1.25, "output": 10}}');
    return Object.freeze({});
  };

  const redisUrl = readString(
    source,
    "REDIS_URL",
    nodeEnv === "development" ? "redis://127.0.0.1:6379/0" : undefined,
  );

  if (!redisUrl) {
    problems.push("REDIS_URL is required (e.g. redis://127.0.0.1:6379/0 or rediss://user:pass@host:6379)");
  } else if (!/^rediss?:\/\//.test(redisUrl)) {
    problems.push("REDIS_URL must start with redis:// (plain) or rediss:// (TLS)");
  }
  if (redisUrl) {
    try {
      const parsed = new URL(redisUrl);
      if (!["redis:", "rediss:"].includes(parsed.protocol) || !parsed.hostname) {
        problems.push("REDIS_URL must include a valid Redis hostname");
      }
    } catch {
      problems.push("REDIS_URL must be a valid redis:// or rediss:// URL");
    }
  }

  const logLevel = readString(source, "LOG_LEVEL", "info").toLowerCase();
  if (!LEVELS.has(logLevel)) {
    problems.push(`LOG_LEVEL must be one of ${[...LEVELS].join(", ")} (received "${logLevel}")`);
  }

  const queueName = readString(source, "GENERATION_QUEUE_NAME", "generation");
  if (!queueName || /[:\s]/.test(queueName)) {
    problems.push("GENERATION_QUEUE_NAME must be a non-empty name without ':' or whitespace");
  }
  const redisKeyPrefix = readString(source, "REDIS_KEY_PREFIX", "v2c");
  if (!/^[A-Za-z0-9._-]+$/.test(redisKeyPrefix)) {
    problems.push("REDIS_KEY_PREFIX may contain only letters, digits, '.', '_' and '-'");
  }

  const port = int("PORT", 3000, { min: 1, max: 65_535 });

  // Clerk (authentication). The keys come from the Clerk dashboard: API keys.
  // Only the API server needs them, so they are checked by
  // clerkConfigProblems() at API startup rather than here (the worker never
  // authenticates anyone).
  const clerkSecretKey = readString(source, "CLERK_SECRET_KEY", undefined);
  const clerkPublishableKey = readString(source, "CLERK_PUBLISHABLE_KEY", undefined);
  // Origins allowed to have issued a session token (the token's `azp` claim):
  // the frontend's URL(s). Stops tokens minted for another site being replayed.
  // Outside production the default covers the frontend dev server on any
  // local port 3000-3010, since the port moves when 3001 is busy.
  const clerkAuthorizedParties = readString(
    source,
    "CLERK_AUTHORIZED_PARTIES",
    nodeEnv === "production" ? "" : LOCAL_DEV_ORIGINS.join(","),
  ).split(",").map((origin) => origin.trim()).filter(Boolean);

  const aiProvider = readString(source, "AI_PROVIDER", "mock").toLowerCase();
  if (!AI_PROVIDERS.has(aiProvider)) {
    problems.push(`AI_PROVIDER must be one of ${[...AI_PROVIDERS].join(", ")} (received "${aiProvider}")`);
  }
  const aiApiKey = readString(source, "AI_API_KEY", undefined);
  const aiModel = readString(source, "AI_MODEL", aiProvider === "anthropic" ? "claude-opus-5-5" : undefined);
  const aiBaseUrl = readString(source, "AI_BASE_URL", undefined);
  if (aiProvider !== "mock") {
    if (!aiApiKey) problems.push(`AI_API_KEY is required when AI_PROVIDER=${aiProvider}`);
    if (!aiModel) problems.push(`AI_MODEL is required when AI_PROVIDER=${aiProvider}`);
  }
  if (aiProvider === "openai-compatible" && !aiBaseUrl) {
    problems.push("AI_BASE_URL is required when AI_PROVIDER=openai-compatible");
  }
  if (aiBaseUrl && !/^https?:\/\//.test(aiBaseUrl)) {
    problems.push("AI_BASE_URL must start with http:// or https://");
  }
  const aiVisionRaw = readString(source, "AI_VISION", undefined)?.toLowerCase();
  if (aiVisionRaw !== undefined && !["true", "false"].includes(aiVisionRaw)) {
    problems.push('AI_VISION must be "true" or "false"');
  }

  const values = Object.freeze({
    nodeEnv,
    port,
    logLevel,

    clerkSecretKey,
    clerkPublishableKey,
    clerkAuthorizedParties,
    // Optional: verify session tokens with this PEM public key instead of
    // fetching Clerk's JWKS (Dashboard: API keys > Show JWT public key).
    clerkJwtKey: readString(source, "CLERK_JWT_KEY", undefined),
    // Set to enable POST /webhooks/clerk (Dashboard: Webhooks > Signing secret).
    clerkWebhookSigningSecret: readString(source, "CLERK_WEBHOOK_SIGNING_SECRET", undefined),

    redisUrl,
    // BullMQ prefixes every key it owns. Keeps queues from different apps in
    // the same Redis instance from colliding.
    redisKeyPrefix,
    redisConnectTimeoutMs: int("REDIS_CONNECT_TIMEOUT_MS", 10_000, { min: 1_000, max: 120_000 }),
    queueOperationTimeoutMs: int("QUEUE_OPERATION_TIMEOUT_MS", 10_000, { min: 1_000, max: 120_000 }),

    generationQueueName: queueName,
    jobDefaultPriority: int("JOB_DEFAULT_PRIORITY", 10, { min: 1, max: 2_147_483_647 }),

    workerConcurrency: int("WORKER_CONCURRENCY", 4, { min: 1, max: 1000 }),
    workerLockDurationMs: int("WORKER_LOCK_DURATION_MS", 30_000, { min: 1_000, max: 600_000 }),
    workerStalledIntervalMs: int("WORKER_STALLED_INTERVAL_MS", 30_000, { min: 1_000, max: 600_000 }),
    workerMaxStalledCount: int("WORKER_MAX_STALLED_COUNT", 1, { min: 0, max: 100 }),

    jobMaxAttempts: int("JOB_MAX_ATTEMPTS", 3, { min: 1, max: 20 }),
    jobBackoffDelayMs: int("JOB_BACKOFF_DELAY_MS", 2_000, { min: 100, max: 600_000 }),
    jobCompletedRetentionCount: int("JOB_REMOVE_ON_COMPLETE_COUNT", 500, { min: 0 }),
    jobCompletedRetentionAgeSeconds: int("JOB_REMOVE_ON_COMPLETE_AGE_SECONDS", 86_400, { min: 0 }),
    jobFailedRetentionCount: int("JOB_REMOVE_ON_FAIL_COUNT", 1_000, { min: 0 }),
    jobFailedRetentionAgeSeconds: int("JOB_REMOVE_ON_FAIL_AGE_SECONDS", 604_800, { min: 0 }),
    jobMaxInputBytes: int("JOB_MAX_INPUT_BYTES", 16_384, { min: 256, max: 1_048_576 }),
    // Pause inside the mock processor so progress is observable in tests.
    mockGenerationDelayMs: int("MOCK_GENERATION_DELAY_MS", 250, { min: 0, max: 60_000 }),

    shutdownTimeoutMs: int("SHUTDOWN_TIMEOUT_MS", 10_000, { min: 1_000, max: 120_000 }),

    // Model provider used by the generation worker. "mock" needs no key and
    // returns a fixed project, for local development and tests.
    // The default provider for generations, and (with AI_API_KEY) its key.
    aiProvider,
    aiApiKey,
    // Your platform's own key per provider, so users can pick between several
    // (src/ai/resolve.js). Users can also bring their own keys (Phase 2).
    // Master key(s) that encrypt users' own AI keys (src/ai/credentialCrypto.js).
    aiKeysEncryptionKey: readString(source, "AI_KEYS_ENCRYPTION_KEY", undefined),
    aiKeysEncryptionKeyPrevious: readString(source, "AI_KEYS_ENCRYPTION_KEY_PREVIOUS", undefined),
    aiPlatformKeys: Object.freeze({
      anthropic: readString(source, "AI_ANTHROPIC_API_KEY", undefined),
      openai: readString(source, "AI_OPENAI_API_KEY", undefined),
      gemini: readString(source, "AI_GEMINI_API_KEY", undefined),
      deepseek: readString(source, "AI_DEEPSEEK_API_KEY", undefined),
      openrouter: readString(source, "AI_OPENROUTER_API_KEY", undefined),
    }),
    aiModel,
    aiBaseUrl,
    // undefined = use the provider preset's default.
    aiVision: aiVisionRaw === undefined ? undefined : aiVisionRaw === "true",
    aiMaxOutputTokens: int("AI_MAX_OUTPUT_TOKENS", aiProvider === "anthropic" ? 64_000 : 8_192, {
      min: 1_024,
      max: 128_000,
    }),
    aiTimeoutMs: int("AI_TIMEOUT_MS", 600_000, { min: 10_000, max: 3_600_000 }),

    // Which proxies may set X-Forwarded-For, i.e. where the client IP in the
    // audit log comes from. "loopback" trusts the Next.js server proxying
    // /api on the same machine; set your load balancer's in production.
    trustProxy: readTrustProxy(readString(source, "TRUST_PROXY", "loopback")),

    // Rate limits (see README "Rate limits"). Per signed-in user unless noted.
    rateLimits: Object.freeze({
      apiPerMinute: int("RATE_LIMIT_API_PER_MINUTE", 300, { min: 1 }),
      generationsPerHour: int("RATE_LIMIT_GENERATIONS_PER_HOUR", 30, { min: 1 }),
      // Shared by everyone in a team (or the user, in a personal workspace).
      workspaceGenerationsPerHour: int("RATE_LIMIT_WORKSPACE_GENERATIONS_PER_HOUR", 100, { min: 1 }),
      uploadsPerHour: int("RATE_LIMIT_UPLOADS_PER_HOUR", 120, { min: 1 }),
      exportsPerHour: int("RATE_LIMIT_EXPORTS_PER_HOUR", 60, { min: 1 }),
      // Pushing to, pulling from and importing from GitHub (each one is several GitHub API calls).
      githubPerHour: int("RATE_LIMIT_GITHUB_PER_HOUR", 120, { min: 1 }),
      skillsPerHour: int("RATE_LIMIT_SKILLS_PER_HOUR", 60, { min: 1 }),
      publishPerHour: int("RATE_LIMIT_PUBLISH_PER_HOUR", 30, { min: 1 }),
      shareViewsPerMinute: int("RATE_LIMIT_SHARE_VIEWS_PER_MINUTE", 120, { min: 1 }),
      shareCommentsPerHour: int("RATE_LIMIT_SHARE_COMMENTS_PER_HOUR", 30, { min: 1 }),
      formSubmissionsPerHour: int("RATE_LIMIT_FORM_SUBMISSIONS_PER_HOUR", 20, { min: 1 }),
      checkoutsPerHour: int("RATE_LIMIT_CHECKOUTS_PER_HOUR", 30, { min: 1 }),
      photoSearchesPerHour: int("RATE_LIMIT_PHOTO_SEARCHES_PER_HOUR", 200, { min: 1 }),
      siteVisitsPerHour: int("RATE_LIMIT_SITE_VISITS_PER_HOUR", 600, { min: 1 }),
    }),

    // Visual check (src/generation/pipeline.js): render each result in a
    // headless browser and let the AI compare it with the screenshots. Needs
    // Chromium (CHROMIUM_PATH, or `npx playwright install chromium-headless-shell`);
    // skipped when none is found. Each round is one more AI call with images.
    aiVisualCheck: readString(source, "AI_VISUAL_CHECK", "true") !== "false",
    // A new site from words alone looks for a real design to build from first (src/dribbble/autoDesign.js).
    designSearch: readString(source, "DESIGN_SEARCH", "true") !== "false",
    aiVisualCheckRounds: int("AI_VISUAL_CHECK_ROUNDS", 1, { min: 1, max: 3 }),
    chromiumPath: readString(source, "CHROMIUM_PATH", undefined),
    // Optional: a Figma token for every workspace (each can also connect its own).
    figmaAccessToken: readString(source, "FIGMA_ACCESS_TOKEN", undefined),

    // Costs (src/ai/pricing.js, src/usage/). How much AI use on YOUR platform
    // keys each workspace gets per calendar month (UTC), in USD; 0 = none
    // (users must bring their own key), empty = no limit. Workspaces' own
    // keys are never limited by this.
    aiIncludedMonthlyUsd: money("AI_INCLUDED_MONTHLY_USD", 5),
    // Prices for models the catalogue has none for, or to correct one:
    // {"gemini/gemini-4-carbon": {"input": 1.25, "output": 10}} (USD per million tokens).
    aiPriceOverrides: priceOverrides(readString(source, "AI_PRICES", undefined)),

    // GitHub (src/github/). "Connect GitHub" uses a GitHub OAuth App: create one
    // at github.com/settings/developers with the callback URL
    // <APP_URL>/api/github/callback, then set its id and secret here. Without
    // them users can still connect with a personal access token. The API and
    // web addresses only change for GitHub Enterprise (and in tests).
    githubClientId: readString(source, "GITHUB_CLIENT_ID", undefined),
    githubClientSecret: readString(source, "GITHUB_CLIENT_SECRET", undefined),
    githubApiUrl: readString(source, "GITHUB_API_URL", "https://api.github.com").replace(/\/+$/, ""),
    // Vercel (src/deploy/): where the REST API is. Users connect with an access
    // token they create at vercel.com/account/tokens.
    // "Connect with Vercel" uses a Vercel Integration (vercel.com > your team >
    // Integrations > Create Integration): its slug, client id and secret.
    vercelIntegrationSlug: readString(source, "VERCEL_INTEGRATION_SLUG", undefined),
    vercelClientId: readString(source, "VERCEL_CLIENT_ID", undefined),
    vercelClientSecret: readString(source, "VERCEL_CLIENT_SECRET", undefined),
    vercelWebUrl: readString(source, "VERCEL_WEB_URL", "https://vercel.com").replace(/\/+$/, ""),
    vercelApiUrl: readString(source, "VERCEL_API_URL", "https://api.vercel.com").replace(/\/+$/, ""),
    githubWebUrl: readString(source, "GITHUB_WEB_URL", "https://github.com").replace(/\/+$/, ""),
    // Skills (src/skills/) are read from GitHub. Optional: a token (no scopes
    // needed) raises GitHub's limit from 60 to 5,000 requests an hour.
    skillsGithubToken: readString(source, "SKILLS_GITHUB_TOKEN", undefined),
    // The address people use for the app (the frontend): where GitHub sends
    // them back to after authorising.
    appUrl: readString(source, "APP_URL", "http://localhost:3001").replace(/\/+$/, ""),
    // "Connect ChatGPT" (src/ai/chatgpt/): OpenAI's Sign in with ChatGPT,
    // so people use their own ChatGPT plan. Off until CHATGPT_CLIENT_ID is set
    // (OpenAI approves hosted apps first). The callback to register with
    // OpenAI is <APP_URL>/api/chatgpt/callback unless CHATGPT_REDIRECT_URL says otherwise.
    chatgpt: {
      clientId: readString(source, "CHATGPT_CLIENT_ID", undefined),
      redirectUrl: readString(source, "CHATGPT_REDIRECT_URL", `${readString(source, "APP_URL", "http://localhost:3001").replace(/\/+$/, "")}/api/chatgpt/callback`),
      issuer: readString(source, "CHATGPT_ISSUER", "https://auth.openai.com").replace(/\/+$/, ""),
      authorizeUrl: readString(source, "CHATGPT_AUTHORIZE_URL", "https://auth.openai.com/api/accounts/authorize"),
      tokenUrl: readString(source, "CHATGPT_TOKEN_URL", "https://auth.openai.com/api/accounts/oauth/token"),
      jwksUrl: readString(source, "CHATGPT_JWKS_URL", "https://auth.openai.com/.well-known/jwks.json"),
      discoveryUrl: readString(source, "CHATGPT_DISCOVERY_URL", "https://auth.openai.com/.well-known/openid-configuration"),
      apiBaseUrl: readString(source, "CHATGPT_API_BASE_URL", "https://api.openai.com/v1").replace(/\/+$/, ""),
      resource: readString(source, "CHATGPT_RESOURCE", "https://api.openai.com/v1"),
      // Names this app to OpenAI (ext_agent_host_id).
      hostId: readString(source, "CHATGPT_HOST_ID", "visual2code-web"),
      usageUrl: readString(source, "CHATGPT_USAGE_URL", "https://chatgpt.com/settings/usage"),
    },
    // Where forms on generated sites send their messages (src/forms/): this
    // API as the world reaches it. Default: the app's address + /api.
    formsPublicUrl: readString(source, "FORMS_PUBLIC_URL", `${readString(source, "APP_URL", "http://localhost:3001").replace(/\/+$/, "")}/api`).replace(/\/+$/, ""),
    // Payments on users' sites (src/payments/), through Stripe Connect: each
    // site owner connects their own Stripe account and the money goes to
    // them. Without STRIPE_SECRET_KEY the Payments panel says it isn't set
    // up. STRIPE_WEBHOOK_SECRET is the signing secret of a *Connect* webhook
    // (events on connected accounts) pointing at <FORMS_PUBLIC_URL>/payments/webhook.
    stripe: {
      secretKey: readString(source, "STRIPE_SECRET_KEY", undefined),
      webhookSecret: readString(source, "STRIPE_WEBHOOK_SECRET", undefined),
      // Adnah's share of each payment, in percent (0 = none).
      feePercent: Math.min(20, Math.max(0, Number(readString(source, "PAYMENTS_FEE_PERCENT", "0")) || 0)),
    },
    // Emails about new form messages, through Resend (resend.com). Without
    // these, messages are only in the project's Inbox.
    resendApiKey: readString(source, "RESEND_API_KEY", undefined),
    formEmailFrom: readString(source, "FORM_EMAIL_FROM", undefined),
    // Visitor stats (src/stats/): the secret behind the daily visitor hashes (default: derived from CLERK_SECRET_KEY).
    statsSecret: readString(source, "STATS_SECRET", undefined),
    // Real photos for sites (src/photos/): Pixabay, Pexels or Unsplash with a
    // key (Pixabay's are copied into the project), else Openverse (free, no key).
    pixabayApiKey: readString(source, "PIXABAY_API_KEY", undefined),
    pexelsApiKey: readString(source, "PEXELS_API_KEY", undefined),
    unsplashAccessKey: readString(source, "UNSPLASH_ACCESS_KEY", undefined),

    // Uploaded reference images are stored on local disk under this folder.
    storageDir: readString(source, "STORAGE_DIR", "storage"),
    maxUploadBytes: int("MAX_UPLOAD_BYTES", 5 * 1024 * 1024, { min: 1_024, max: 20 * 1024 * 1024 }),
    // Site files (images, fonts, PDFs, videos the generated site uses).
    maxSiteFileBytes: int("MAX_SITE_FILE_BYTES", 15 * 1024 * 1024, { min: 1_024, max: 50 * 1024 * 1024 }),
    maxProjectAssetBytes: int("MAX_PROJECT_ASSET_BYTES", 100 * 1024 * 1024, { min: 1_024 * 1024, max: 2 * 1024 * 1024 * 1024 }),
    // PDFs as reference material: pages rendered to pictures (the rest are
    // read as text only), and the pictures one generation may send in all.
    maxPdfPages: int("MAX_PDF_PAGES", 8, { min: 1, max: 30 }),
    maxReferenceImages: int("MAX_REFERENCE_IMAGES", 12, { min: 1, max: 50 }),
    maxAssetsPerGeneration: int("MAX_ASSETS_PER_GENERATION", 6, { min: 1, max: 20 }),
  });

  return { values, problems, ok: problems.length === 0 };
}

const resolved = readEnv();

export const env = resolved.values;
export const envProblems = resolved.problems;

/**
 * Fail fast on bad configuration instead of surfacing it as a confusing
 * runtime error deep inside ioredis or BullMQ.
 */
export function assertValidEnv({ api = false } = {}) {
  const problems = api ? [...envProblems, ...clerkConfigProblems(env)] : envProblems;
  if (problems.length > 0) {
    const error = new Error(`Invalid environment configuration:\n- ${problems.join("\n- ")}`);
    error.code = "INVALID_ENV";
    throw error;
  }
}

/** Settings the API server needs to authenticate requests with Clerk. */
export function clerkConfigProblems(values) {
  const problems = [];
  // Users' own AI keys can't be stored without the master key.
  for (const name of ["aiKeysEncryptionKey", "aiKeysEncryptionKeyPrevious"]) {
    if (!values[name]) continue;
    if (Buffer.from(values[name], "base64").length !== 32) {
      problems.push(`${name === "aiKeysEncryptionKey" ? "AI_KEYS_ENCRYPTION_KEY" : "AI_KEYS_ENCRYPTION_KEY_PREVIOUS"} must be 32 random bytes, base64-encoded`);
    }
  }
  if (values.nodeEnv === "production" && !values.aiKeysEncryptionKey) {
    problems.push("AI_KEYS_ENCRYPTION_KEY is required in production, to store users' AI keys encrypted");
  }
  if (!values.clerkSecretKey?.startsWith("sk_")) {
    problems.push("CLERK_SECRET_KEY is required (Clerk Dashboard > API keys; starts with sk_test_ or sk_live_)");
  }
  if (!values.clerkPublishableKey?.startsWith("pk_")) {
    problems.push("CLERK_PUBLISHABLE_KEY is required (Clerk Dashboard > API keys; starts with pk_test_ or pk_live_)");
  }
  if (values.clerkAuthorizedParties.length === 0) {
    problems.push("CLERK_AUTHORIZED_PARTIES is required in production: the frontend URL, e.g. https://app.example.com");
  }
  for (const origin of values.clerkAuthorizedParties) {
    try {
      if (new URL(origin).origin !== origin) throw new Error("not an origin");
    } catch {
      problems.push(`CLERK_AUTHORIZED_PARTIES entries must be origins like https://app.example.com (received "${origin}")`);
    }
  }
  return problems;
}
