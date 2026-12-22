# Visual2Code backend

## Redis and BullMQ

PostgreSQL is the durable source of truth for generation jobs. `GenerationJob`
records retain status, progress, input metadata, results, errors, and timestamps.
Redis is only BullMQ's delivery, retry, delay, priority, and transient job-state
store; completed/failed Redis jobs are pruned by the configured retention policy.

The API owns a lazily created generation `Queue` and one shared ioredis
connection. Each independently deployed worker owns its own Redis connection
and BullMQ worker, so worker replicas can scale without running inside the HTTP
process. BullMQ uses exponential retries, bounded attempts, concurrency limits,
and stalled-job recovery. API and worker processes close their queue/worker,
Redis, and Prisma resources during SIGINT/SIGTERM shutdown.

Workers also periodically reconcile queued/retrying PostgreSQL records with
Redis. BullMQ job IDs make queue insertion idempotent, allowing interrupted
database/Redis submissions to recover without creating duplicate jobs.

Jobs created for a project (`POST /projects/:id/generations`) run the real
pipeline: load the reference images, call the configured model provider
(`src/ai/`), parse the returned `<file>` blocks, add the fixed React + Vite +
Tailwind template, and save everything as the project's next `ProjectVersion`.
Jobs created through the older `POST /jobs/generation` have no project and
still run the mock processor. Do not put API keys or other credentials in
prompts or metadata.

## Configuration

Use `.env.example` as a template for the variables below. If `.env` does not
exist, copy the template; otherwise merge the missing variables into the
existing file without overwriting its database settings. Runtime database
queries use `DATABASE_URL` (Neon pooled endpoint); Prisma migrations use
`DATABASE_URL_UNPOOLED` (direct endpoint). `DATABASE_URL_UNPOOLED_SHADOW` is
optional for `prisma migrate dev`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `REDIS_URL` | required | `redis://` for local Redis or `rediss://` for TLS/cloud Redis |
| `REDIS_KEY_PREFIX` | `v2c` | Namespace for BullMQ keys |
| `GENERATION_QUEUE_NAME` | `generation` | Dedicated queue name |
| `REDIS_CONNECT_TIMEOUT_MS` | `10000` | Redis startup connection timeout |
| `QUEUE_OPERATION_TIMEOUT_MS` | `10000` | Bound Redis queue operations made by the API and recovery process |
| `WORKER_CONCURRENCY` | `4` | Parallel jobs per worker process |
| `WORKER_LOCK_DURATION_MS` | `30000` | BullMQ job lock duration |
| `WORKER_STALLED_INTERVAL_MS` | `30000` | Stalled job check interval |
| `WORKER_MAX_STALLED_COUNT` | `1` | Stall recoveries before a job fails |
| `JOB_MAX_ATTEMPTS` | `3` | Maximum attempts per job |
| `JOB_BACKOFF_DELAY_MS` | `2000` | Initial exponential retry delay |
| `JOB_DEFAULT_PRIORITY` | `10` | Default BullMQ priority (smaller number runs sooner) |
| `JOB_REMOVE_ON_COMPLETE_COUNT` | `500` | Completed BullMQ jobs retained |
| `JOB_REMOVE_ON_COMPLETE_AGE_SECONDS` | `86400` | Completed job retention age |
| `JOB_REMOVE_ON_FAIL_COUNT` | `1000` | Failed BullMQ jobs retained |
| `JOB_REMOVE_ON_FAIL_AGE_SECONDS` | `604800` | Failed job retention age |
| `JOB_MAX_INPUT_BYTES` | `16384` | Maximum serialized job request size |
| `MOCK_GENERATION_DELAY_MS` | `250` | Pause per mock processing step |
| `SHUTDOWN_TIMEOUT_MS` | `10000` | Graceful shutdown deadline |
| `LOG_LEVEL` | `info` | `error`, `warn`, `info`, or `debug` |
| `AI_PROVIDER` | `mock` | The default AI: `mock`, `anthropic`, `openai`, `deepseek`, `kimi`, `gemini`, `openrouter` or `openai-compatible` |
| `AI_ANTHROPIC_API_KEY`, `AI_OPENAI_API_KEY`, `AI_GEMINI_API_KEY`, `AI_DEEPSEEK_API_KEY`, `AI_OPENROUTER_API_KEY` | empty | Your platform key per provider; each one set makes that provider selectable in the app |
| `AI_API_KEY` | required unless mock | The provider's API key |
| `AI_MODEL` | required unless mock | Model ID; `anthropic` defaults to `claude-opus-5-5` |
| `AI_BASE_URL` | preset | Required for `openai-compatible`; overrides a preset's URL |
| `AI_VISION` | preset | `true` if the model accepts images (`deepseek` and `kimi` presets default to `false`) |
| `AI_MAX_OUTPUT_TOKENS` | `64000` anthropic, `8192` others | Output token limit for the `AI_PROVIDER` client (picker choices use per-provider defaults: 64000 Claude, 32000 OpenAI/Gemini/DeepSeek, 16000 OpenRouter) |
| `AI_TIMEOUT_MS` | `600000` | Model request timeout |
| `STORAGE_DIR` | `storage` | Folder for uploaded images |
| `MAX_UPLOAD_BYTES` | `5242880` | Largest accepted image |
| `MAX_ASSETS_PER_GENERATION` | `6` | Reference images per generation |

Redis URLs must not be logged or committed. Use TLS (`rediss://`) for cloud
Redis. Connection logging strips URL credentials and query parameters.
When `NODE_ENV` is unset or `development`, the default URL is
`redis://127.0.0.1:6379/0`; all other environments must set `REDIS_URL`
explicitly.

### Fix: `REDIS_URL is required`

For local development, add this line to `Backend/.env` (do not replace your
existing database variables):

```dotenv
REDIS_URL=redis://127.0.0.1:6379/0
```

Start the local Redis service, confirm it responds to `redis-cli ping` with
`PONG`, then restart the API/worker so dotenv reloads the setting. The `.env`
file must be in the `Backend/` working directory. If Redis is listening on a
different host or port, use that Redis URL instead. Do not use this unauthenticated
local URL for a remote or publicly accessible Redis service.

## Local setup and commands

Install dependencies from `Backend/`, run Redis 7 locally (for example
`redis-server`), and configure a dedicated PostgreSQL database. To keep test
credentials and targets separate from an existing `.env`, create an ignored
`.env.test` file by copying `.env.example`; set its database URLs to a fresh
test database, and use a test-only Redis key prefix and queue name:

```dotenv
REDIS_URL=redis://127.0.0.1:6379/0
REDIS_KEY_PREFIX=v2c-integration-test
GENERATION_QUEUE_NAME=generation-integration-test
DATABASE_URL=postgresql://.../visual2code_test
DATABASE_URL_UNPOOLED=postgresql://.../visual2code_test
```

Do not use the existing Neon database until its migration history has been
restored and reconciled. Apply migrations to the dedicated test database first:

```sh
cd Backend
npm ci
node --env-file=.env.test node_modules/prisma/build/index.js migrate deploy
node --env-file=.env.test node_modules/prisma/build/index.js generate
node --env-file=.env.test src/server.js
```

The migration history begins with the existing `User` table so a fresh database
can be built with `migrate deploy`. If an existing database already has the
`User` table created outside Prisma Migrate, verify its schema matches the
initial migration and baseline it first:

```sh
npx prisma migrate resolve --applied 20261125000000_init
npx prisma migrate deploy
```

Do not baseline a database until confirming that its `User` table matches the
migration; Prisma Migrate does not infer a baseline from the live schema.
If `prisma migrate status` reports applied migrations that are missing from this
checkout, stop and restore those exact migration files before attempting any
migration command. Do not mark the new baseline as applied to bypass a
mismatched migration history.

In another terminal, run one or more independently scalable workers:

```sh
cd Backend
node --env-file=.env.test src/workers/index.js
```

For normal development, use `npm run dev` for the API and
`npm run dev:worker` for a worker. Multiple worker processes may run against
the same Redis and database.

## Job API

All responses use `{ "data": ... }` on success and `{ "error": "..." }` on
failure. Every job route requires a signed-in user (see
[Authentication](#authentication-clerk)); a job belongs to the user who created it,
and another user's job ID answers `404`. `userId` is never accepted from
request input.

Create a job (`202` for a new job, `200` when the `Idempotency-Key` already
exists):

```sh
curl -X POST http://localhost:3000/jobs/generation -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -H 'idempotency-key: request-unique-id' \
  -d '{"prompt":"Generate a sample design","metadata":{"style":"minimal"},"priority":5}'
```

`prompt` is required. Optional request fields are `metadata` (JSON object),
`priority` (positive integer; lower values have higher priority), and `delayMs`
(0 to 604800000). Unknown fields, credential-like metadata keys, oversized
bodies, invalid IDs, and invalid idempotency keys are rejected.

Use the returned job ID with:

```text
GET    /jobs/generation/:id           Status and persisted progress
GET    /jobs/generation/:id/progress  Progress snapshot
GET    /jobs/generation/:id/result    Result (409 until completed)
DELETE /jobs/generation/:id           Cancel waiting/delayed jobs only
```

Unknown jobs return `404`; invalid job IDs return `400`; jobs that are already
active or terminal cannot be cancelled. Failed jobs expose a redacted error
message; internal failures return a generic `500` response.

## Tests and verification

Run unit tests:

```sh
cd Backend
npm test
```

Integration tests use real Redis, BullMQ, and PostgreSQL. They require Redis
available at the `.env.test` URL and a dedicated test database with migrations
applied; they are skipped unless explicitly enabled:

```sh
cd Backend
RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 node --env-file=.env.test --test
```

The integration suite creates and deletes its own job records and uses the
configured queue. Keep `.env.test` isolated from production, and retain the
test-only queue name/prefix so tests cannot consume application jobs.

## Troubleshooting

- **Redis connection errors at startup:** verify `REDIS_URL`, DNS/firewall
  access, TLS requirements, and Redis availability. Credentials are excluded
  from logs.
- **Database startup or migration errors:** use the pooled URL for runtime and
  the direct/unpooled URL for migrations. Apply `prisma migrate deploy` before
  running workers.
- **Jobs remain queued:** ensure at least one worker is running with matching
  `REDIS_KEY_PREFIX` and `GENERATION_QUEUE_NAME`, and check the worker logs.
- **Retries exhausted:** inspect persisted job status/error and adjust
  `JOB_MAX_ATTEMPTS` or `JOB_BACKOFF_DELAY_MS` for the workload.
- **Shutdown timeout:** check active processing/database requests; increase
  `SHUTDOWN_TIMEOUT_MS` only when longer graceful completion is intended.

## Authentication (Clerk)

Sign-up, sign-in, passwords, social logins, sessions, account settings and
teams are handled by [Clerk](https://clerk.com). The app keeps only a `User`
row per Clerk user (for ownership) and an `Organization` row per team.

### How a request is authenticated

1. The frontend asks Clerk for the current session token (`getToken()`, a
   short-lived JWT) and sends it as `Authorization: Bearer <token>`.
2. `clerkMiddleware` (`src/auth/currentUser.js`) verifies the signature,
   expiry and `azp` (must be one of `CLERK_AUTHORIZED_PARTIES`).
3. `requireUser` finds the app user by Clerk ID, creating it on first visit
   (`src/auth/clerkSync.js`). An account that existed before Clerk is linked
   by email, but only if Clerk has verified that address.
4. The token also carries the team picked in the workspace switcher and the
   user's role in it (`org:admin` / `org:member`). Projects are scoped to that
   workspace: a personal project is visible only to its owner; a team project
   to every member of the team. Anything else answers `404`.

Requests without a valid token get `401`. In a team, only admins and a
project's creator may delete it (`403` otherwise).

### Set up Clerk (once)

1. Create an application at [dashboard.clerk.com](https://dashboard.clerk.com).
2. **User & authentication**:
   - *Email*: enable **Email address** and **Password**, with **Verify at
     sign-up** on (Clerk sends verification and password-reset emails).
   - *SSO connections*: add **Google**, **Microsoft**, **GitHub** and
     **GitLab**. Development instances work with Clerk's shared OAuth
     credentials; production needs your own client ID/secret per provider.
3. **Organizations**: enable them (this powers teams, invites and roles).
4. **API keys**: copy the publishable and secret keys into both
   `Backend/.env` (`CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`) and
   `Frontend/visual2code/.env.local` (`NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`,
   `CLERK_SECRET_KEY`).
5. Restart the API and the frontend. The API refuses to start without the keys.

### Webhooks (needed for deleting data)

Users and teams are created on demand, and their names, emails and avatars
are re-read from Clerk at most once an hour, so the app works without
webhooks. Webhooks apply those changes immediately and are the only way the
app learns that someone **deleted their account or a team**, so set them up
before launch:

1. Clerk Dashboard > **Webhooks** > Add endpoint:
   `https://<your API host>/webhooks/clerk`.
   Locally, expose port 3000 with a tunnel (e.g. `ngrok http 3000`).
2. Subscribe to `user.created`, `user.updated`, `user.deleted`,
   `organization.created`, `organization.updated`, `organization.deleted`.
3. Put the endpoint's signing secret in `CLERK_WEBHOOK_SIGNING_SECRET`.

Every delivery's signature is verified; unsigned or tampered requests get
`400`. Deleting a user deletes their personal projects with their uploaded
images and generation prompts (team projects stay with the team); deleting a
team deletes its projects, images and prompts.

### When requests get `401`

If a token is sent but refused, the API logs `Rejected a Clerk session
token` with Clerk's reason (once a minute per reason). Common causes:

- **`token-expired` right after signing in**: the server's clock is off.
  Session tokens live 60 seconds; turn on time sync
  (`sudo timedatectl set-ntp true`).
- **An `azp` / authorized-party error**: the frontend's origin is missing from
  `CLERK_AUTHORIZED_PARTIES`. Left empty in development, any
  `http://localhost:3000`-`3010` origin is accepted.
- **A signature error**: the frontend and API use keys from different Clerk
  instances.

### Going to production

- Create a Clerk **production instance** with your domain and your own OAuth
  apps for Google, Microsoft, GitHub and GitLab.
- Use the `pk_live_` / `sk_live_` keys and set `CLERK_AUTHORIZED_PARTIES` to
  your frontend origin, e.g. `https://app.example.com`.
- Point the webhook endpoint at the production API.

## AI providers

Users pick the AI for each generation in the chat box. The choices come from
`src/ai/catalog.js`: Claude (Anthropic), OpenAI, Gemini, DeepSeek and
OpenRouter, each with a recommended model and "best / balanced / fastest"
alternatives. A provider is offered once its key is set (`AI_<PROVIDER>_API_KEY`,
or `AI_API_KEY` for the `AI_PROVIDER` one). The `mock` demo is offered outside
production only.

- `GET /ai/providers`: the catalogue, which providers are connected, and the
  default choice. Keys are never returned.
- `GET /ai/providers/:id/models`: the provider's models fetched live (cached
  10 minutes), since catalogues go stale. OpenRouter's list is public; the
  others need the key.
- `POST /projects/:id/generations` takes `"ai": { "provider": "...", "model": "..." }`.
  The choice is validated (connected, valid model, can read images when
  screenshots are attached) and saved on the job, so it runs on exactly that.

Model IDs were checked against each provider's docs on 2026-11-29. Update
`src/ai/catalog.js` when providers release or retire models.

### Bring your own key

Users connect their own provider keys on the **Connect an AI** page
(`/settings/ai`), with step-by-step instructions for getting a key from each
provider. A workspace's own key always takes precedence over your platform
key, so its generations are billed to the user's provider account.

| Method and path | Purpose |
| --- | --- |
| `GET /ai/credentials` | The workspace's connected keys: provider, hint (`sk-…a1b2`), who added it, when checked and used. Never the key |
| `PUT /ai/credentials/:provider` | Connect or replace a key: `{ "apiKey": "..." }`. Checked with the provider first (a free call: listing models, or OpenRouter's key info), then stored encrypted |
| `POST /ai/credentials/:provider/test` | Check the stored key again |
| `DELETE /ai/credentials/:provider` | Remove the key |

- **Who:** anyone in the workspace can *use* its keys for generations; only
  the personal workspace owner and team admins can add, replace, test or
  remove them (`ai_keys:manage`). Connecting, replacing and removing are in
  the audit log.
- **Encryption:** AES-256-GCM with a fresh IV per key and the workspace and
  provider as associated data (a key copied to another row won't decrypt).
  The master key is `AI_KEYS_ENCRYPTION_KEY` (32 random bytes, base64),
  required in production and never stored in the database. Back it up:
  without it, stored keys can't be read. To rotate, move the old value to
  `AI_KEYS_ENCRYPTION_KEY_PREVIOUS` and set a new one.
- **Abuse:** saving and testing keys is limited to 20 per hour per user, so
  the API can't be used to test stolen keys.
- A job remembers which key it was started with; if that key is removed
  before it runs, the job fails with a clear message.
- Errors are in plain words, e.g. "OpenAI rejected this key. Check you copied
  the whole key…" or "This DeepSeek account has no credit left."

## How a generation runs (reliability)

Every generation and AI edit goes through `src/generation/pipeline.js`, so
only code that builds is ever saved as a version:

1. **Ask the AI** for a new page, or for a change to the version being
   edited.
2. **Cut-off answers are continued.** If the answer hits the model's output
   limit, the files that arrived complete are kept, and the AI is asked for
   the missing ones (twice at most). After that, the job stops with advice
   to try a smaller section or a model with a larger output.
3. **The code is checked** (`src/generation/checkProject.js`): esbuild
   bundles the project in memory, from `src/main.jsx`. This catches syntax
   errors, imports of files that don't exist, missing exports, and packages
   that aren't installed (only React is).
4. **Problems are repaired.** The compiler's errors go back to the AI once,
   for the smallest fix; the project is then checked again. If it still
   doesn't build, the job fails and is retried from scratch.

5. **Visual check** (when screenshots were attached and Chromium is
   available): the result is rendered in headless Chromium
   (`src/generation/renderPreview.js`) at desktop width, plus phone width
   when a reference is labelled "mobile". The AI then compares its
   screenshot with the reference and fixes clear differences, or replies
   `NO_CHANGES`. A fix that doesn't build is dropped, and a render that fails
   is skipped; neither fails the run. `AI_VISUAL_CHECK=false` turns it off;
   `AI_VISUAL_CHECK_ROUNDS` (1-3) sets how many rounds. Each round is one more
   AI call with images.

Progress maps to stages the workspace shows in words: generating (25),
continuing (55), checking (80), repairing (83), comparing (86), saving (90).
Each version's `meta.pipeline` records the AI calls, continuations, repairs,
the problems fixed, and `visualCheck` (`off`, `matched`, `improved` or
`skipped: <why>`).

**Live progress.** Answers are streamed. While the AI writes, the job's
`live` field (`GET /jobs/generation/:id`, and `activeJob` on the project)
holds `{ stage, chars, files: [{ path, done }] }`, saved about every 0.75
seconds. The workspace lists each file as it is started and finished.

**Cancel.** `POST /projects/:id/generations/:jobId/cancel` (anyone who may
edit the project) stops a generation. A waiting job is removed from the
queue; a running one is flagged, and the worker aborts the AI call within
about a second. No version is saved, and the project goes back to ready.

**Generated projects** may use `lucide-react` for icons (a made-up icon name
is caught by the build check and repaired) and Google Fonts imported at the
top of `src/index.css`. Image placeholders say what belongs there.

**Busy providers** are retried inside the request: 429s that aren't quota
problems, 5xx errors and network failures get 2 retries, honouring
`Retry-After` (capped at 30 seconds), or else after 1s and 3s. The Claude SDK does
the same by itself. After that, the whole job is retried, with backoff.

**Errors are written for people** (`src/ai/providerErrors.js`) and decide
whether retrying can help:

| Cause | Message (shown in the workspace) | Retried? |
| --- | --- | --- |
| Key rejected (401/403) | "Gemini rejected the API key. Reconnect it in AI settings, or pick another AI." | no |
| Out of credit (402, `insufficient_quota`, "credit balance") | "Your Claude account is out of credit. Add credit…" | no |
| Daily/plan quota (429 + quota) | "Your Gemini usage limit has been reached…" | no |
| Unknown model (404) | "OpenAI doesn't offer the model "…" (any more). Pick another model." | no |
| Too much input | "That was too much for Gemini to read at once. Try fewer or smaller screenshots…" | no |
| Busy (429), 5xx, network, timeout | "Gemini is busy right now. Retrying shortly." | yes |
| AI declined (refusal) | "Claude declined to build this page…" | no |

## Stacks (React, HTML, …)

Every project is generated in one **stack** (`src/stacks/`). Each stack
supplies its fixed scaffold files, the rules for which files the AI may write
(`parseFiles.js`), its part of the AI instructions (`prompt.js`), the build
check run before a version is saved, a self-contained preview page for the
server's headless browser, and the SEO files of an export.

| Stack | Files the AI writes | Check | Export |
| --- | --- | --- | --- |
| `react` (default) | `src/**/*.{jsx,js,css}`, `src/App.jsx` required | esbuild bundle of `src/main.jsx` (imports, exports, lucide icons) | Vite + React; page pre-rendered into `index.html` |
| `html` | top-level `*.html` pages (`index.html` required), `src/**/*.{js,css}` | every page is a document, every linked page/script/stylesheet exists, every script compiles (no packages) | Vite multi-page site; SEO tags injected into every page |
| `vue` | `src/**/*.{vue,js,css}` (`<script setup>`, plain JS), `src/App.vue` required | every `.vue` file compiled with Vue's compiler (`vue/compiler-sfc`), then an esbuild bundle of `src/main.js` (imports, lucide-vue-next icons, no other packages) | Vite + Vue; page pre-rendered into `#app` |
| `angular` | coming next | | |

**Choosing.** `POST /projects { "name": "…", "stack": "html" }` (`auto`,
`react`, `html`, `vue`; the old `framework` field still works). `GET /stacks` lists
the choices. `PUT /projects/:id/stack { "stack": "react" }` changes it while
the project has no version yet (409 after that).

**Beginner mode (`"stack": "auto"`).** Before the first generation the AI
picks the stack from the screenshots and request (`src/stacks/choose.js`): one
short call, billed like any other (`purpose: "choose_stack"`). Sites that
mostly present information get HTML; interactive apps get React; unclear or
failed answers fall back to HTML. (Vue is picked by people, not by the AI.)

**Previews.** The server's headless browser gets a bundled page from
`stack.previewPage`; the workspace builds its own in the browser
(`Frontend/visual2code/lib/preview.ts`, and `lib/vuePreview.ts`, which loads
Vue's browser compiler only for Vue projects). The choice is saved on the project
(`stackChosenBy: "ai"`). In an AI comparison each run picks for itself, and
"Use this one" gives the project that run's stack.

### Angular

Angular is the one stack whose code is TypeScript, and the only one whose
templates live inside the code rather than in their own files, so it works
a little differently (`src/stacks/angular.js`):

- **Standalone components with signals**, written as
  `@Component({ selector, imports, template: \`…\` })`. No NgModules, no
  separate `.html` or component `.css` files. The app runs **zoneless**, so
  anything that changes has to be a signal; `@if` / `@for` replace `*ngIf` /
  `*ngFor`, and `input()` / `output()` replace `@Input()` / `@Output()`. The
  build check turns each of those older spellings into a message the AI can
  act on, rather than a page that silently fails to render.
- **Icons are inline SVG.** Angular icon packages ship "partially compiled"
  and need Angular's linker, which a preview with no build step can't run.
- **Previews need no Angular build.** The project is bundled with esbuild and
  Angular's own JIT compiler builds the templates in the page. The in-app
  preview does the same in the browser, except that it must first rewrite
  Angular's decorators into plain calls (`lib/angularPreview.ts`), because
  Sucrase leaves decorator syntax alone and native decorators don't behave
  the way Angular's do.
- **Routing in a preview** uses an in-memory location, since the preview has
  no address bar of its own. It is a plain object, not a subclass of
  Angular's `LocationStrategy`: Angular passes that class's own factory down
  to subclasses, which would quietly restore the strategy that reads the
  address bar.
- **Exports** use Vite with `@analogjs/vite-plugin-angular`, so `npm install
  && npm run build` writes `dist/` exactly as the other stacks do, including
  one HTML file per page. Angular 22 needs TypeScript 6; the export pins it.

### Full-stack projects (a server and a database)

A project can have a server: any of the four stacks plus a small Express
server with a SQLite database, **all in one project**. Choose "With a server
and database" when creating a project, or leave it to the AI ("Let AI
decide", the default for beginners, who also let it pick the technology): one
short call decides, and only for what was left to it (`src/stacks/choose.js`).
The AI chooses a server only when the site must save or look up data, such as
contact or booking forms that are kept, sign-ups, comments or a guestbook.

What the project contains (`src/stacks/backend.js`):

- **`server/routes.js` and `server/schema.sql`** are the only files the AI
  writes: the endpoints and the tables. `server/index.js`, `server/dev.js` and
  `server/db.js` are fixed. The AI can't write anything else under `server/`.
- **One project, one command.** `npm run dev` runs the site and the API
  together on one address (Vite runs inside the Express server, with live
  reload); `npm start` builds and serves both from one address. The page calls
  the API with `fetch("/api/…")`: same address, so no CORS and no settings.
- **The database is created by the project itself.** The first run makes
  `data/app.db` (SQLite through Node's built-in `node:sqlite`, so Node 22.13 or
  newer, and no native package to build) and applies `schema.sql`, which runs
  on every start and so only creates what's missing. Visual2Code doesn't
  create or host databases: it's the user's file, in the user's project.
- **No accounts.** There is no sign-in or password handling; the prompt tells
  the AI not to build any, and the export's README says anyone who can reach
  the site can use its API.

How it's kept safe and correct, since the AI's server code never runs on this
server:

- **`routes.js` can't import anything.** It receives `app` and `db` and uses
  only `app.get / post / put / patch / delete`, so it can't reach the file
  system, the network or other packages. The check refuses `import`,
  `require`, `process`, `fetch`, `eval`, `app.use` and routers.
- **The SQL is checked** by running `schema.sql` in an in-memory SQLite
  (WebAssembly: no files, no network) and preparing every `db.prepare("…")`
  string against it, so a wrong column name is caught and repaired before the
  version is saved. Every `/api/…` address the page calls must also have a
  route.
- **Previews run the backend inside the page** (`src/stacks/backendPreview.js`,
  copied to `lib/previewApi.ts` in the app, with a test that keeps them
  identical): sql.js plus a small stand-in for Express that runs the project's
  own `routes.js`. Its data lives until the preview reloads. It behaves like the
  real server where code can tell: parameters can only be strings, numbers or
  null, and `req.body` is undefined when nothing was sent.
- **The exported server is tested for real:** a test starts the generated
  `server/index.js` with Express and `node:sqlite` and calls the API.

To put such a site online it needs a host that runs Node and keeps its files
between deploys; a static-file host can't run the server, and a host that wipes
files on each deploy would lose the data. The export's README says so.

### Multi-page websites

A site gets several pages when the user asks for them, or the screenshots are
labelled as different pages (the AI instructions in each stack say how):

| Stack | Pages | Links |
| --- | --- | --- |
| React | `src/pages/*.jsx`, routed in `src/App.jsx` with react-router's `<Routes>`/`<Route path>`; `src/main.jsx` wraps the app in `<BrowserRouter>` | `<Link to="/about">` |
| Vue | `src/pages/*.vue`, listed in `src/router.js` (`export const routes = […]`); `src/main.js` turns vue-router on when it lists pages; `App.vue` holds `<RouterView />` | `<RouterLink to="/about">` |
| HTML | one `*.html` file per page | `<a href="about.html">` |

The pages are read from the code (`src/stacks/routes.js`): the workspace
preview has a page picker (previews run React/Vue in an in-memory router, so
any page can be shown), the sitemap lists every page, and the AI suggests a
title and description per page (`seo.pages` in the SEO settings).

**Exports.** React and Vue sites pre-render every page (up to 10), and
`npm run build` runs `scripts/write-pages.mjs` after Vite: it writes
`dist/<page>/index.html` for each page with its own title, description,
canonical address and content. So every page is readable by search engines
and works as a direct link on any static host, without rewrite rules.
(Tested: the exported sites install and build with Vite, and `/about` served
by a plain static server shows the page.)

**Fixed files are refreshed.** New versions always get the stack's current
scaffold (package.json, main.jsx…), so older projects pick up routing.
Previews also give pages in-memory `localStorage`/`sessionStorage`, which
sandboxed iframes don't allow.

## PDFs as input

A PDF (a design exported from Figma, a brochure, a menu) can be attached in
the chat like a screenshot (`POST /projects/:id/assets` with the PDF as the
body). On upload (`src/assets/pdfPages.js`):

- **Its first pages become pictures** (`MAX_PDF_PAGES`, 8 by default), about
  1280px wide, which every AI that reads images can see. They're sent as
  reference images labelled "PDF page 1", "PDF page 2"…
- **Its text is read out** (the first 50 pages, up to 30,000 characters) and
  given to the AI to use word for word, so prices and copy come out right.
- **It is parsed safely:** pdf.js runs inside the same locked-down headless
  Chromium as the previews, with no network and pdf.js's `eval` font code
  off. Password-protected or broken PDFs are refused with a clear message.
  PDF uploads need Chromium on the server.
- **Limits:** `MAX_SITE_FILE_BYTES` per PDF, and `MAX_REFERENCE_IMAGES` (12)
  pictures per generation or comparison, counting each PDF page as one.

`GET /projects/:id/assets/:assetId/pages/:n` returns a page's picture.

## Starting from a website's address

"From a website" in the chat (`POST /projects/:id/assets/from-website`,
`{ "url": "example.com" }`) opens a public web page in headless Chromium
(`src/assets/websiteCapture.js`) and saves two reference pictures, the whole
page at 1440px ("desktop") and 390px ("mobile"), cut at 6000px tall. The
page's title and text (up to 20,000 characters) are kept with the desktop
picture and given to the AI to use word for word. Then it's generated like
from uploaded screenshots.

The address comes from a user, so the server must not become a way into
private networks: only http(s) on the usual ports, no user name or password,
no local names (`localhost`, `.local`, `.internal`…), and the host must
resolve only to public addresses (no private, loopback, link-local or cloud
metadata ranges, also when written as IPv4-in-IPv6). Every request the page
makes, redirects included, is checked the same way and blocked otherwise. A
site that fails to load, answers with an error or takes over 30 seconds gets
a message saying so. It needs Chromium on the server and is limited by
`RATE_LIMIT_UPLOADS_PER_HOUR`.

## Start from your business (no design needed)

A new project can start without a screenshot: "Start from your business" in
the empty chat (`GET /projects/business-options`, `POST
/projects/:id/from-business`, `src/projects/businessSite.js`) asks for the
name, the kind of business (restaurant, salon, clinic, shop, agency…), a few
words about it, the style and the pages, plus optional address, phone,
WhatsApp, hours, colours and language. The AI plans the pages and writes all
the text and design for that kind of business, with a contact form that
really sends to the Inbox, a map and directions when there's an address, and a
WhatsApp button when there's a number. The details also fill in the SEO
settings (unless the owner already saved them). Only for a project with no
site yet (409 `has_versions` otherwise).

Built-in requests like this and "Add a section" pass a short `metadata.label`
(e.g. "Added: Contact form"); the version shows that instead of the long
instructions sent to the AI.

## Connect ChatGPT (use your own ChatGPT plan)

People who pay for ChatGPT Plus or Pro can run their generations on their
own plan, through OpenAI's **Sign in with ChatGPT** with plan usage
(`src/ai/chatgpt/`, `src/ai/providers/chatgpt.js`). No API key; this app pays
nothing for those runs.

**Switching it on.** OpenAI approves hosted apps first: join the waitlist
(see OpenAI's "Request a client ID" developer docs). Once approved, create the
OAuth app in the OpenAI Platform (OAuth apps), register the callback
`<APP_URL>/api/chatgpt/callback`, submit it for review and publish it, then
set `CHATGPT_CLIENT_ID` (and `AI_KEYS_ENCRYPTION_KEY`, used to encrypt the
tokens). Without a client id nothing is shown. All OpenAI addresses can be
changed with `CHATGPT_*` variables (see `.env.example`).

**How it works.**
- "Sign in with ChatGPT" on Connect an AI (`POST /ai/chatgpt/connect`) sends
  the person to OpenAI with PKCE (S256), a one-time state (kept in Redis for 10
  minutes and in a cookie on the browser) and a nonce, asking for
  `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`.
- OpenAI returns to `GET /chatgpt/callback`: the code is exchanged, the ID
  token's signature (OpenAI's JWKS), issuer, audience, expiry and nonce are
  checked, and the tokens are stored encrypted on a `ChatgptConnection`
  (one per person: each teammate connects their own ChatGPT).
  Without the plan-usage permission the result is `no_plan`.
- The person's models come from `GET /v1/models`. Generations, edits, Ideas
  and translations can pick "ChatGPT plan" (it's also the default after
  workspace keys). They call `POST /v1/responses` with `store: false` and
  streaming, as OpenAI requires. The system prompt goes in `instructions`,
  and there are no output-token or temperature fields.
- Access tokens are refreshed before they expire. Refreshes are serialized
  across servers with a Redis lock, because refresh tokens rotate. When the
  refresh error is terminal (for example `refresh_token_invalidated`), the
  tokens are dropped and the person is asked to sign in again.
- Plan errors become plain messages: `subscription_sharing_usage_limit_exceeded`
  pauses the plan ("limited", with Manage usage as the main action, until "I
  have usage again"), `user_not_eligible` explains it, busy errors are
  retried, and a turned-down token is refreshed once.
- Usage is recorded at $0 with key source `chatgpt_plan`, and the
  workspace's spending limit doesn't block it.
- Disconnecting revokes the refresh token at OpenAI (its discovery
  document's `revocation_endpoint`) and deletes the connection.
- The UI follows OpenAI's guidelines: a "Sign in with ChatGPT" button
  (`data-oai-siwc-button`), a one-time "You're using your ChatGPT plan"
  confirmation, "Using ChatGPT plan · Manage usage" where it's used, and a
  "Learn more" link to OpenAI's help article. Before launch, check your
  pricing page lists which plans work, as OpenAI asks.

## Figma import

"From Figma" in the composer (`POST /projects/:id/assets/from-figma` with
`{ url, token? }`, `src/figma/`) turns a Figma link into reference pictures,
exported by Figma itself (JPG, at most 1440 wide and 6000 tall). A frame
link brings that frame; a file or page link brings its first 3 frames,
widest first. Each picture also carries the frame's exact text (in reading
order, big headings marked), colours and fonts, which the AI gets as a note
on the generation, so it builds the design faithfully.

Figma needs a personal access token (read-only file content is enough). The
first import asks for it; it's checked by that import and then kept for the
workspace, encrypted like AI keys (an `AiCredential` row with provider
`figma`, hidden from the AI keys list). `GET /projects/figma` says whether
one is connected, `DELETE /projects/figma` removes it, and
`FIGMA_ACCESS_TOKEN` sets one for every workspace on the server.

## Dribbble reference search

`src/dribbble/` is a small, self-contained pipeline that builds an original
website from a single prompt, borrowing the *feel* of a Dribbble design
without copying any of it:

1. **Prompt** — the user describes the site ("a bakery website").
2. **Reference search** — `dribbbleSearch.js` searches dribbble.com in a
   headless browser and picks the strongest website-style shots (landscape
   images, web-y titles, the search engine's own order). "Find designs" in
   the workspace (`designSearch.js`) mixes sources: Dribbble, Behance,
   **Awwwards** (`awwwardsSearch.js`), **Made in Webflow**
   (`webflowSearch.js`), **Aura** (`auraSearch.js`), **Lapa Ninja**
   (`lapaSearch.js`), **v0** (`v0Search.js`), **Lovable**
   (`lovableSearch.js`), **SaaS Landing Page**
   (`saasLandingPageSearch.js`), One Page Love and Land-book.
   Awwwards has no keyless API, so its topic pages
   (`https://www.awwwards.com/websites/<topic>/`) are read in the headless
   browser; each entry is a live site, captured as a desktop screenshot and
   falling back to the Awwwards preview picture if the live site can't be
   photographed.
   Made in Webflow's topic pages (`/made-in-webflow/<topic>`) are fetched
   with a plain request that says plainly who is asking; the entries come
   from the page's JSON-LD `ItemList`. Each entry page gives the site's
   `*.webflow.io` address and Webflow's screenshot; the live site is
   screenshotted with that screenshot as fallback.
   Aura's public designs are read from the same public Supabase table its
   gallery uses (`shared_code`, with the public client key its browser code
   ships); the preview screenshot (`preview-images/<slug>.*`) is the
   reference.
   Lapa Ninja is behind Cloudflare, so its search API
   (`/api/search/?q=<topic>&page=1`) and entry pages are read in the
   headless browser; each entry's page links to the live site, captured as
   a desktop screenshot with Lapa's 2x screenshot as fallback.
   v0's templates page (`v0.app/templates?q=<topic>`) carries its templates
   in the Next.js RSC payload; a template with a live `vercel.app` deployment
   is screenshotted, otherwise its screenshot picture is used.
   Lovable's `/templates` gallery (about 227 server-rendered cards) is
   filtered locally by topic; each template's page names its live
   `*.lovable.app` site, which is screenshotted with the card image as
   fallback.
   SaaS Landing Page sits behind a small JavaScript browser check, so its
   search (`?s=<topic>`) and entry pages are read in a headless browser
   (launched with `--disable-blink-features=AutomationControlled` so the
   check clears); each entry links to the live site, captured as a desktop
   screenshot with the gallery screenshot as fallback.
   Entries already used by the person are skipped, so each
   build starts from a new reference. A blocked or unreadable source
   returns nothing and the other sources still answer.
3. **Design extraction** — `dribbbleCapture.js` screenshots the chosen shot's
   image; `designExtract.js` asks a vision AI for only its *design system*
   (mood, colour palette, typography hierarchy, spacing, section rhythm) as
   JSON — never its logo, brand, wording or photos.
4. **Rebuild** — `rebuild.js` runs the normal generation pipeline in
   "feel" mode (reference images are inspiration, not a design to copy) with
   the extracted design system spelled out in the prompt, producing a new,
   responsive site with the business's own content.

The API (signed in):

- `POST /dribbble/references` `{ prompt }` — the ranked references.
- `POST /dribbble/extract` `{ url, ai? }` — capture one shot and extract its
  design system.
- `POST /dribbble/generate` `{ prompt, stack?, ai?, maxReferences? }` — the
  whole pipeline, returning the generated files plus the extracted design
  system and the references used.

It needs Chromium for the search and capture (`CHROMIUM_PATH`, or
`npx playwright install chromium-headless-shell`), and any vision-capable AI
for the extract and build steps. Each AI call is billed to the workspace like
any other generation, and the demo (`mock`) provider returns a fixed design
system so the pipeline runs end to end without a key.

## Live collaboration

Every open workspace sends a heartbeat every 5 seconds (15 while the tab is
hidden): `POST /projects/:id/presence` with `{ sessionId, activity:
viewing|editing|asking, file?, dirty? }` (`src/live/`). Presence lives in
Redis, in one hash per project that expires on its own; tabs that stop
sending fade out after 25 seconds, and `POST .../presence/leave` removes one
at once. The answer lists who's here (one entry per person: name, initials,
a steady colour, what they're doing and in which file) plus the newest
version and any running AI change with who started it. The workspace shows
teammates' faces in the header and a note when someone saved a newer version
("Show it"), is asking the AI for a change, or is editing code at the same
time as you.

## Version time-lapse

"Time-lapse" in the workspace plays every version as a picture (the top of
the page on a computer, 1280×800), oldest first, with its caption (label or
request), who made it and when (`src/timelapse/`). `GET
/projects/:id/timelapse` lists the versions; `GET
/projects/:id/versions/:versionId/frame` returns the picture, taken in the
headless browser the first time (one at a time per server) and kept in
storage (`meta.frame`). The player has play/pause, speed, a slider, "Open
this version", and "Save as video" (recorded in the browser with
MediaRecorder, WebM).

## Brand kit from a logo

"Brand" in the workspace (`src/brand/`) makes the site's colours and fonts
from the owner's logo:

- `POST /projects/:id/brand/from-logo` with `{ assetId }` (an uploaded site
  image, PNG/JPG/WebP/SVG) reads its main colours in the headless browser
  (shrunk to 96px, transparent pixels skipped, k-means) and suggests a full
  palette (brand, buttons + button text checked for WCAG 4.5:1, second
  colour, accent, text, background, soft section background) and a Google
  font pair. Nothing is saved yet; the owner can change any of it.
- `PUT /projects/:id/brand` saves it on the project (`settings.brand`); the
  phone browser bar colour (`seo.themeColor`) follows it unless set by hand.
  `GET` reads it with the font pairs, `DELETE` removes it.
- From then on every generation and edit gets a "Brand kit" note (colours by
  role, fonts, the logo in the header and as favicon).
- `POST /projects/:id/brand/apply` restyles the newest version with it, as a
  normal AI edit (a new version, labelled "Applied the brand kit").

## Skills

The Skills page (`/skills`, `src/skills/`) lets a workspace choose written
guidance for the AI, in the SKILL.md shape that Claude, Lovable, Bolt and
open-source packs share (a name and description between `---` lines, then
instructions).

- **Recommended** (`skillCatalog.js`): popular open-source packs (UI/UX Pro
  Max, Taste Skill, Anthropic's Frontend Design, Ponytail; MIT or Apache 2.0,
  read from GitHub when added) and six written for Visual2Code (accessible,
  mobile-first, copy that sells, SEO-ready, fast pages, subtle motion).
- **Add from a link**: a GitHub repository, folder, `SKILL.md` or raw link,
  or any public https link to a `.md` file. A folder's other text files come
  too (licences and scripts don't). A repository with several skills offers a
  choice. Skill files are read from raw.githubusercontent.com, so GitHub's
  60-an-hour API limit only matters for listing a repository and search.
  That limit is shared by the whole server, so **set `SKILLS_GITHUB_TOKEN`
  before launch** (a fine-grained token with no permissions: public
  repositories only; 5,000 an hour). Without it, people who connected GitHub
  (GitHub backup) use their own token, and API answers are kept 10 minutes
  (up to a day while GitHub is limiting). The server warns at startup in
  production when it's missing. Other websites must be public, with no
  redirects.
- **Search**: the recommended skills, then GitHub repositories (marked as not
  checked by us). **Paste** a SKILL.md to write your own.
- Every skill is checked before it's saved (`skillFormat.js`): invisible
  characters removed, and warnings for text that tries to change the AI's
  rules, tracking code, reading cookies or keys, outside scripts, bundled
  scripts and length. A skill with serious warnings starts switched off.
- Skills that are on (at most 8) are sent with every generation and edit in
  the workspace, after the app's own rules, with any AI. Only the words are
  used: scripts and hooks never run, and the AI is told to ignore requests to
  run commands, ask questions, change its answer format, add tracking or send
  data.
- `GET /skills`, `GET /skills/search?q=`, `POST /skills/preview` `{ url }`,
  `POST /skills` `{ id }` | `{ url }` | `{ text }`, `GET /skills/:id`,
  `PATCH /skills/:id` `{ enabled }`, `DELETE /skills/:id`. Changes need
  `skills:manage` (personal owners and team admins). Reading links and search
  share `RATE_LIMIT_SKILLS_PER_HOUR` (60).
- **From a website** (`POST /skills/from-website` `{ url, ai? }`): the page is
  opened on a computer and a phone (the top 2,400px of each), its exact
  styles are measured, and the AI writes a style skill to review before
  adding (`POST /skills` `{ text, websiteUrl }`).
- **Edit** (`PUT /skills/:id` `{ text }`) and **Improve with AI**
  (`POST /skills/improve` `{ text, ai? }`, not saved).
- **Per project** (`GET`/`PUT /projects/:id/skills` `{ skillId, use }`), a
  skill for one build (`skillIds` on a generation), "Built with" labels,
  **Check skills** (`POST /projects/:id/skill-check`) and **Try it** (a build
  with `metadata.trySkillId`, compared before and after).
- **Packs** (`SKILL_PACKS` in `skillCatalog.js`, `POST /skills/packs/:id`
  `{ projectId? }`): a ready set for a kind of site (restaurant, SaaS, portfolio,
  local business, shop), each one "Site type" skill plus general ones, all
  written for Visual2Code. Missing skills are added, then switched on for the
  workspace or for one project; another pack's site type is switched off.
- **Export**: `GET /skills/:id/download` (one SKILL.md) and `GET /skills/export`
  (a zip of `skills/<name>/SKILL.md` and a README), for Claude, Cursor and other
  tools. Skills from others keep a line with where they came from and their licence.
- **My taste** (`tasteService.js`): `GET /skills/my-taste` (how many changes
  there are to learn from), `POST /skills/my-taste` (background: the AI reads
  the person's hand edits and chat requests from the last 90 days, at least 3,
  and keeps only what they repeat) and `PUT /skills/my-taste` `{ text }` (saves
  the reviewed skill, or replaces the old one). One per person per workspace
  ("my-taste", or "<first name>-taste" in a team).
- The slow AI calls (from a website, improve, check, my taste) run in the background,
  so no request outlasts a host's time limit (often 60 seconds): they answer
  `202 { taskId }` and the page reads `GET /skills/tasks/:taskId` until it's
  `done` or `failed`. Task state is kept in Redis for 15 minutes; each person
  may run 3 at once.

## Payments on sites (Stripe Connect)

Site owners sell things or take booking deposits (`src/payments/`). Each
project connects the owner's **own** Stripe account (Stripe's sign-up and
checks); visitors pay on Stripe's hosted checkout, so card details never
touch this app and the money goes to the owner.

- **Setup:** `STRIPE_SECRET_KEY` (use `sk_test_…` while testing), and a
  *Connect* webhook (events on connected accounts) pointing at
  `<FORMS_PUBLIC_URL>/payments/webhook`, with its signing secret in
  `STRIPE_WEBHOOK_SECRET`. Events used: `checkout.session.completed`,
  `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`,
  `checkout.session.expired`, `charge.refunded`, `account.updated`. Locally:
  `stripe listen --forward-connect-to localhost:3000/payments/webhook`.
  `PAYMENTS_FEE_PERCENT` (default 0) takes a platform share of each payment.
- **Owner side** (`/projects/:id/payments…`): connect / finish sign-up /
  disconnect (creator or team admin only), products in `settings.payments`,
  "Add Pay button" (an AI change that adds a plain HTML form), orders.
- **Visitor side:** the button posts to `POST /pay/:token/:productId`
  (public, limited per address), which creates a Checkout Session on the
  owner's account and redirects (303) to it. Back on the site, `?paid=1`.
- **Orders:** `PaymentOrder` rows; a paid one also lands in the Inbox
  (Messages) and is emailed like a form message. Webhooks may repeat: an
  order is marked paid and announced only once.

## Design: Theme panel and 3 options

- **Theme** (workspace rail, `Frontend/.../lib/siteTheme.ts`): the whole
  site's main colour, fonts, corners, spacing, text size and shadows, with
  quick looks (Clean & modern, Elegant, Friendly, Bold, Minimal) and the
  brand kit. No AI: every stack uses Tailwind v4, whose utilities read CSS
  variables, so one marked block at the end of the main stylesheet
  (`/* site-theme:start {json} */ … /* site-theme:end */`, plus a Google Fonts
  line at the top) restyles every page. A colour written as a hex in the code
  is swapped in the files instead. Unsaved until Save, like any visual edit.
- **Point and ask**: the selected part's panel starts with "Ask the AI about
  this", one-tap requests for what it is (text, heading, button, image,
  section…) and "Or show me 3 options"; the AI is told to change only that part.
- **3 options** (`POST /projects/:id/options` `{ prompt, baseVersionId?, ai? }`,
  `src/compare/compareService.js`): one AI, three runs with different design
  directions (Refined, Bold, Fresh layout), kept as comparison runs until one
  is used (an option of the site is saved as an AI change on top of it). **Mix**
  (`POST /projects/:id/comparisons/:cid/mix` `{ keepJobId, fromJobId, prompt? }`)
  saves the kept one, then starts an AI change that gets the other option's
  code (`input.mixFrom`, up to 40k characters) to bring parts in.

## AI design suggestions

"✨ Ideas" in the workspace (`POST /projects/:id/suggestions` with
`{ versionId?, ai?, refresh? }`, `src/suggest/`) has the AI look at a
version like a senior designer: screenshots on a computer and a phone (when
the server has a browser and the model reads images) plus the code. It
answers with a one-line summary and 4-6 specific improvements in plain words
(title, why, area, impact), each with the exact change request for the AI
editor, so "Do it" applies it as a normal AI edit (a new version). One short
call, billed and limited like a generation (`purpose: design_suggestions`);
the answer is kept on the version (`meta.suggestions`), so opening it again
is free until "New ideas". The mock AI returns a fixed set.

## Visitor stats

Published sites count their visitors (`src/stats/`). Publishing adds a tiny
script to every page (`buildExportEntries(..., { pageScript })`; downloads
and the preview don't get it) that reports each page view, including pages
changed without a reload, to `POST /stats/<token>` (public, open to every
site, `text/plain` so no CORS preflight, limited by
`RATE_LIMIT_SITE_VISITS_PER_HOUR` per address and 50,000 views per site per
day). No cookies and nothing personal are stored, so no cookie banner is
needed: a visitor is a hash of the day, the site, the address and the
browser, with a secret (`STATS_SECRET`, default derived from
`CLERK_SECRET_KEY`) that changes it every day, so a person counts once a day
and can't be followed across days or sites. Bots and "do not track"
browsers are skipped. Kept per view: page path, the other site the visitor
came from (host only), phone/tablet/computer, language, and the country when
the API runs behind Cloudflare or Vercel (their country header).

"Visitors" in the workspace (`GET /projects/:id/stats?days=1|7|30|90`)
shows visitors, page views, who's on the site now (last 5 minutes), visitors
per day, top pages, sources, devices, languages and countries. `PUT
/projects/:id/stats` with `{ enabled }` turns counting off or on (from the
next publish; views sent meanwhile are ignored).

## One-click translations

"Languages" in the workspace (`GET /projects/languages`, `POST
/projects/:id/translate` with `{ mode, languages, from? }`,
`src/projects/translate.js`) is an AI edit of the newest version:

- `add` (up to 6 languages): the text moves into one translations file with
  a small `t(key)` helper (no i18n library), a language switcher in the
  header shows each language in its own name, the choice is remembered, and a
  first visit uses the browser's language when the site has it.
- `replace` (one language): all the text is translated in place, and the SEO
  language is set to it (unless the owner set SEO by hand).

Either way: natural translation for local customers; names, addresses,
phone numbers and prices stay; form field names sent to the Inbox stay the
same; Urdu, Arabic, Persian and Hebrew get `dir="rtl"` and a mirrored layout;
scripts the site's font may lack (Urdu Nastaliq, Devanagari, Bengali, Thai,
Chinese, Japanese, Korean…) get a matching Google font.

## Real photos instead of placeholders

The AI writes placeholder images that say what belongs there
(`https://placehold.co/600x400?text=Team+photo`). "Photos" in the workspace
(`src/photos/`) lists a version's images (`GET /projects/:id/photos?versionId=`),
swaps every placeholder that says what it shows for a matching stock photo
(`POST /projects/:id/photos/fill`, a different photo for each, cropped to
the placeholder's size), or puts a chosen photo in place of one image
(`GET /projects/:id/photos/search?q=&width=&height=`, `POST
/projects/:id/photos/replace` with `{ versionId, from, to, credit }`). Each
change is a new version ("Real photos added (3)"), so it can be undone.
Photo credits are kept in the project's settings and shown in the panel.

Photos come from Pixabay with `PIXABAY_API_KEY` (free at pixabay.com/api/docs,
100 searches a minute, the best choice), else Pexels with `PEXELS_API_KEY`,
else Unsplash with `UNSPLASH_ACCESS_KEY`, else Openverse: public-domain photos
from Flickr and Wikimedia that need no key or credit, but searches are slow,
match less well and are often refused ("too many requests"; the app then
pauses Openverse for 10 minutes). A long description that finds nothing is
retried with its key words. Searches count against
`RATE_LIMIT_PHOTO_SEARCHES_PER_HOUR`.

Pixabay's photo addresses expire and mustn't be linked to, so a Pixabay photo
that is used (after a build, "Use real photos", picking one) is copied into
the project as a site image (`src/photos/photoCopies.js`), served at
`/assets/photo-<what it shows>.jpg` and published with the site. The same
photo is copied once per project.

After every build, placeholders are swapped for real photos automatically
(at most 45 seconds; `project.settings.autoPhotos: false` turns it off), and
the version's `meta.photos` says how many were added and left.

## Sections for small businesses, and form messages

"Add a section" in the workspace (`GET /projects/blocks`, `POST
/projects/:id/blocks` with `{ block, options, ai? }`, `src/forms/blocks.js`)
adds a ready-made part to the site as an AI edit of its newest version: a
contact form, booking requests, a menu or price list, a WhatsApp button, a
map with directions, customer reviews, a newsletter sign-up. Each asks for
the few details it needs (a WhatsApp number, an address…) and the AI writes
it in the site's style, in any stack.

Forms really work (`src/forms/formService.js`). Each project gets a form
address, `<FORMS_PUBLIC_URL>/forms/<token>` (default `<APP_URL>/api`), that
the generated code posts to (`{ form, page, fields }` as JSON, or a plain
form post). It's public and open to every website (the sites live on their
own domains), but it only takes messages: up to 20 fields of 2000
characters, a hidden `_hp` field that drops bot messages, 5000 kept per
project, `RATE_LIMIT_FORM_SUBMISSIONS_PER_HOUR` per address, nothing for
deleted projects. Messages go to the project's Inbox (`GET
/projects/:id/submissions`, `?form=`, `?before=`; `PATCH …/:id` with
`{ read }`; `DELETE` needs edit rights). With `RESEND_API_KEY` and
`FORM_EMAIL_FROM` (resend.com) the project's owner is also emailed each
message, with "reply" going to the visitor when they gave an email; it can be
turned off per project (`PUT /projects/:id/forms/email`).

In the workspace preview (a sandboxed page), browsers won't let a form reach
the app on `localhost`, so the preview hands form posts to the app page,
which sends them (`Frontend/visual2code/lib/formRelay.ts`). Published sites
post directly. For forms on published sites to arrive, `FORMS_PUBLIC_URL`
must be an address the internet can reach.

## "Does it match?"

`POST /projects/:id/versions/:versionId/design-check` (`versionId` may be
`latest`; `{ "assetId"? }`) renders the version at the design's width (1280px,
390px for a "mobile" picture), cut to the picture's shape, and compares the
two (`src/compare/designCheck.js`): a score of 0-100 (the same rough measure
as AI comparisons: layout, colours and big shapes, not small text), and an
8-column grid of where they differ, given back as boxes and in words ("the
upper part of the page, on the right"). The design is the picture asked for,
else the one the version (or the generation it was edited from) was made
from, preferring a desktop one, else the newest desktop reference. The
answer includes the page as rendered and `fixPrompt`: the workspace's "Fix
the differences" sends it as an AI edit with the design picture attached. The
score is kept on the version (`meta.designCheck`). Limited by
`RATE_LIMIT_EXPORTS_PER_HOUR`; needs Chromium.

## Files: images, fonts and other files for the site

Besides reference screenshots (which the AI copies), a project can hold
**site files**: a logo, photos, fonts, a PDF menu, a video. Upload them in
the workspace's **Files** panel, or with `POST /projects/:id/assets?purpose=site`.

- **Types come from the bytes**, not the file name: PNG, JPEG, WebP, GIF,
  SVG and ICO images; WOFF2, WOFF, TTF and OTF fonts; PDF, MP4, WebM and MP3
  files (`src/assets/siteAssets.js`). SVGs with scripts, event handlers,
  `javascript:` links or embedded HTML are refused, and every file is served
  with a sandboxing Content-Security-Policy.
- **Each file gets an address**, `/assets/<name>` (a tidy, unique version of
  its name: `My Logo.PNG` -> `/assets/my-logo.png`). Images record their size;
  fonts their family (from the file name, editable), weight and style.
- **The AI is told about them** in every generation, edit and repair, with
  sizes and descriptions, and uses them instead of placeholders. Fonts are
  already loaded with `@font-face`; the AI only names the family. Code that
  refers to an `/assets/…` file that doesn't exist (say, one deleted since)
  counts as a problem, so the AI fixes it.
- **Previews show them.** The server's renderer (visual check, score,
  pre-rendering, design match) serves them from a made-up address that never
  reaches the network; the workspace preview puts them in as `data:` URLs
  (files over 8 MB are left out of the preview only).
- **Exports put them in `public/assets/`**, which Vite copies to the site
  root, plus `public/assets/fonts.css`, which every page links to.
- **Limits:** `MAX_SITE_FILE_BYTES` per file (15 MB), `MAX_PROJECT_ASSET_BYTES`
  per project (100 MB), and at most 50 files of any kind per project.

## SEO, accessibility and speed

Every page is built to be found and to load fast, without the user needing to
know what "meta tags" are.

**In the code.** The system prompt (`src/generation/prompt.js`) requires one
`<h1>`, ordered headings, landmarks, alt text, image sizes, lazy loading below
the first screen, labelled buttons and form fields, and no unused imports.

**SEO settings** (`src/seo/seoSettings.js`, stored in `project.settings.seo`):
site name, title, description, web address, language, site type
(website, organisation, local business, product, blog, portfolio), brand
colour, social image, phone and address. The AI suggests them from the
screenshot (its `<seo>{…}</seo>` block, cleaned by `cleanAiSuggestion`); once
the user saves the form (`PUT /projects/:id/seo`) the AI no longer changes them.
They're project-wide, so changing them needs no regeneration.

**In the exported ZIP** (`src/seo/seoFiles.js`, `src/seo/prerender.js`):

- `index.html` with title, description, canonical, Open Graph and Twitter
  tags, theme colour, favicon, JSON-LD structured data (schema.org type from
  the site type) and `<html lang>`.
- The page's markup pre-rendered into `#root`, so crawlers that don't run
  JavaScript see the content, and `public/og-image.jpg` (1200×630) for link
  previews when no social image is set.
- `public/robots.txt`, `public/favicon.svg`, and `public/sitemap.xml` when a
  web address is set.

**The score** (`src/seo/audit.js`): after each generation the page is opened
once in the browser and its facts are stored on the version
(`meta.pageFacts`). `GET /projects/:id/versions/:versionId/audit` turns them,
with the current SEO settings, into three scores (SEO, accessibility,
performance, 0–100) and a list of checks in plain words. Each failed check is
fixed either in the code (`fixPrompt` holds instructions for an AI edit: the
**Fix with AI** button) or in the settings. Versions without facts (hand
edits, older versions) are checked on first request. Pre-rendering and scoring
need Chromium (see `CHROMIUM_PATH`); without it exports skip pre-rendering and
the score endpoint answers 503.

**The renderer is locked down** (`src/generation/renderPreview.js`): Chromium
runs with its sandbox (see `RENDERER_ALLOW_NO_SANDBOX`) and AI-written code may
only reach `cdn.jsdelivr.net`, Google Fonts and `placehold.co`. Requests to this
API, localhost, private networks or cloud metadata addresses are blocked.

## Costs, limits and AI comparisons

**Every AI call is recorded with its estimated cost** (`AiUsage` table,
`src/usage/usageService.js`): the first answer, continuations, repairs and
visual checks, including calls of runs that later fail or are cancelled (they
were billed too). Cost = tokens × the model's price per million tokens
(`src/ai/pricing.js`): from `AI_PRICES`, then the catalogue
(`src/ai/catalog.js`), then OpenRouter's live price list. A model without a
known price is recorded without a cost and reported as such. Each version
shows its cost in the chat ("≈ $0.04 AI cost" / "on your key").

**Usage page** (`/usage`, `GET /usage?month=2026-11`): the month's spending by
day, by AI, by project and by person. Personal workspaces and team admins only
(`usage:read`).

**Two monthly limits** (calendar months, UTC), checked when a generation starts:

| Limit | Set by | Applies to |
| --- | --- | --- |
| Included AI: `AI_INCLUDED_MONTHLY_USD` (default 5) | you (env) | runs on your platform keys; a workspace's own keys are never limited by it |
| Spending limit (`PUT /usage/limit { "monthlyLimitUsd": 20 }`) | the workspace's admins | all of the workspace's AI runs |

Over a limit, starting a generation answers 402 with what to do next. The run
that crosses a limit still finishes. The demo AI is always free.

**AI comparisons** (`src/compare/`, "Compare AIs" in the workspace): the same
screenshots and instructions go to 2-4 AIs at once. Each run is a generation
job of type `comparison` that keeps its result on the job, not as a version,
and doesn't block or change the project. For each run: a live preview, design
match (the render vs the first screenshot, shrunk to 48 px wide and compared
colour by colour: a rough measure of layout and colours), the SEO,
accessibility and speed scores, time and cost. "Use this one" makes a run the
newest version.

| Endpoint | |
| --- | --- |
| `POST /projects/:id/comparisons` | `{ assetIds, prompt, models: [{ provider, model }] }` (2-4) |
| `GET /projects/:id/comparisons[/:comparisonId]` | latest 10, or one with its runs |
| `GET …/comparisons/:cid/runs/:jobId/files` | a finished run's files (preview) |
| `POST …/comparisons/:cid/runs/:jobId/use` | make it a version (idempotent) |

**Recommended AI** (`src/compare/recommend.js`): finished comparison runs of
the last 90 days, across the platform (scores and costs only), rank each model
by quality (60% design match, 40% average score; at least 3 runs). The AI
picker marks the cheapest model within 3 points of the best as
"★ recommended", among the AIs the workspace can use. In development the demo
has two variants (`mock`, `mock-dark`) so comparisons can be tried without
keys; the demo never counts towards the recommendation.

## GitHub

A project can be kept in a GitHub repository: push what you build, pull
changes made on GitHub, and import an existing project. It uses GitHub's
REST API only (no git binary): files are uploaded as git objects and a
commit is made on top of the branch (`src/github/`).

**Connecting an account** (per user; Settings > GitHub, or from any panel):

- *Connect with GitHub* uses a GitHub **OAuth App**. Create one at
  github.com/settings/developers > OAuth Apps > New, with the callback URL
  `<APP_URL>/api/github/callback` (`http://localhost:3001/api/github/callback`
  locally), then set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and `APP_URL`.
  It asks for the `repo` and `read:org` scopes. GitHub sends the browser back
  with no session of ours, so the `state` it carries says who started the flow:
  the user id, where to return to, an expiry and a random value, signed with a
  server-only key (`oauthState.js`). A forged, altered or ten-minute-old state
  is refused, GitHub's one-time code can be used once, and the return address
  can only be a path in this app.
- Without those settings, a user can paste a **personal access token** (the
  panel links to GitHub's token page with the right permission filled in).
- Either way the token is **encrypted at rest** with the same key as AI keys
  (`AI_KEYS_ENCRYPTION_KEY`, bound to the user) and never leaves the server. A
  token GitHub stops accepting is remembered, and the UI asks to reconnect.
  Disconnecting revokes an OAuth token at GitHub (best effort) and deletes ours.

**Made for people who don't know what GitHub is.** The panel (the **GitHub**
button in a project) says "Back up to GitHub", and the whole thing is two clicks:

1. **Continue with GitHub**: GitHub asks them to sign in (or create a free
   account) and to allow Visual2Code, then sends them back. They stay signed in
   to Visual2Code however they signed in before (Google, email…); the GitHub
   connection is separate. The click is remembered (`?then=backup` in the
   return address), so the backup starts by itself on return.
2. **Back up this project** (`POST /projects/:id/github/backup`): makes a
   private repository named after the project (`bakery-site`, then
   `bakery-site-2`… if taken), pushes the code and turns on automatic backup.

From then on **every new version is pushed automatically**: AI generations
and edits (by the worker), hand saves, restores and comparison results. Versions
made close together become one push (a few seconds' delay). It is built on a
small hook (`versionHooks.js`): the version store announces each new version,
and `githubService.js` (loaded by the API and the worker) listens. The push
uses the connection of the person who turned automatic backup on, and **never
overwrites GitHub's own changes**: if GitHub has code the project doesn't, it
stops, keeps the reason in plain words on the link, and the project's GitHub
button shows a warning until they choose which version to keep. A token GitHub
stops accepting is reported the same way. The project itself carries a small
summary (`github.state`: backed up, pending or needs attention) so the button
can show it without asking GitHub. Technical choices (repository, branch,
unlinking) sit under "More options".

**What a project's repository contains.** A push sends the same files as the
ZIP download (the version's files, the SEO files with pre-rendered pages,
uploaded images and fonts in `public/assets/`, and a README), so the
repository deploys exactly like the download. Files that aren't ours (a
LICENSE, CI settings, a README someone else wrote) are left alone, because the
new tree is built on top of the branch's. Only the project's own code comes
back on a pull: what the stack lets the AI and the editor write (`src/…`, an
HTML site's pages, `server/routes.js` and `schema.sql`). `package.json`, the
config files, SEO files and uploaded images are pushed but never pulled; they
belong to the stack.

**Knowing what changed.** After every push or pull the project records the
repository's commit, the project version that was current, and a manifest of
each synced file's git blob id. Later, GitHub's code has changed if a
synced file's blob id differs from the manifest, and the project has changed if
it has a newer version. That gives the state shown in the panel:

| State | Meaning | What it offers |
| --- | --- | --- |
| not pushed | GitHub has none of the project's code | Push |
| in step | nothing changed on either side | |
| ahead | the project has a newer version | Push |
| behind | GitHub's code changed | Pull into a new version |
| diverged | both changed | choose: use GitHub's code (a new version; yours stays in the history) or keep the project's (GitHub keeps its commits) |

Nothing is ever merged automatically, and a push or pull never silently
overwrites the other side: it answers `409` with a code (`github_behind`,
`github_diverged`) and the files in question. Edits to files that aren't the
project's code (a README) don't count as changes. If GitHub already has exactly
the project's code (a new branch made from one it was pushed to), the link
starts in step.

**Repositories and branches.** *Create a repository* makes an empty one (for
you or an organisation), commits the README (GitHub only allows a first commit
through its contents API), then pushes. *Link an existing repository* picks a
repository the user can push to and a branch, creating the branch from the
default one if asked. Switching branch starts the comparison again. Only one
push or pull runs per project at a time.

**Import.** *Import from GitHub* turns a repository into a new project, linked
to it. It must be a project Visual2Code can edit: a React, Vue, Angular or
plain HTML project in the layout the stacks use, with only the packages that
stack comes with (`gitImport.js`). Others (Next.js, TypeScript React, extra
packages) are refused with the reason, and the code must pass the same build
check as generated code, rather than being imported in a state that won't
build. Uploaded assets in the repository aren't imported.

**Permissions.** Linking, pushing, pulling and importing need permission to
edit projects (importing: to create them); viewers can read the status. Each
person uses their own GitHub connection, so a team member needs their own, with
push access to the repository. Everything is in the audit log, and the
actions share a rate limit (`RATE_LIMIT_GITHUB_PER_HOUR`).

**Tests.** `test/helpers/fakeGithub.js` is a small in-memory GitHub with real
git semantics (content-addressed blobs, trees on a base tree, commits with
parents, fast-forward-only branch updates), so the push, pull, conflict and
import logic is tested without the real thing. GitHub Enterprise works by
setting `GITHUB_API_URL` and `GITHUB_WEB_URL`.

## Copies, deleted projects and share links

`src/projects/lifecycleService.js`.

- **Copy a project** (`POST /projects/:id/duplicate`, `{ "name"? }`): a new project
  in the same workspace, owned by whoever made it, named "<name> (copy)" unless a
  name is given. It gets the newest version's code as its first version (source
  `DUPLICATE`, "Copied from …"), the settings (stack, backend, SEO) and a copy of
  every uploaded file, PDF pages included, stored under its own keys. Not copied:
  the version history, chat, GitHub link, publishing and share link. Needs read
  access to the original and permission to create projects.
- **Recently deleted** (`GET /projects/deleted`, `POST /projects/:id/restore`):
  deleting a project only hides it (`archivedAt`), so it can be brought back as it
  was. The list shows the deleted projects of the current workspace that the caller
  could delete (in a team: admins, and each project's creator), and the same
  people can restore them.
- **Share link** (`GET`, `POST` (`{ "renew": true }` for a new one), `DELETE
  /projects/:id/share`): a read-only link, `/s/<token>`, to the project's preview.
  Anyone with it sees the newest version, signed in or not. The token is 24 random
  bytes and is the only secret. One link per project; a new link or turning it
  off makes the old one stop working, and so does deleting the project (bringing
  it back makes it work again). The public `GET /share/:token` returns only the
  name, stack, newest version's files and the site files (logo, fonts), never
  prompts, chat, history, reference uploads, people or settings;
  `GET /share/:token/assets/:assetId/content` serves those site files. Both are
  public, marked `noindex`, and limited per address
  (`RATE_LIMIT_SHARE_VIEWS_PER_MINUTE`). Views are counted for the owner.
- **Feedback on the link** (`src/projects/feedbackService.js`): unless the
  owner turns it off (`PATCH /projects/:id/share`, `{ "allowComments": false }`,
  kept for a new link), anyone with the link can click a spot on the preview and
  leave a note with their name (`POST /share/:token/comments`, `{ name, body,
  route, x, y, width, element }`, at most 1000 characters, 300 open notes per
  project, `RATE_LIMIT_SHARE_COMMENTS_PER_HOUR` per address). The link shows
  the open notes as numbered pins (name, text, where). The project's people see
  them with what was clicked and the version (`GET /projects/:id/comments`,
  `?status=all` for done ones too), mark them done (`PATCH
  /projects/:id/comments/:commentId`, `{ "resolved": true }`) or delete them
  (`DELETE`, audited). "Ask AI to fix" in the workspace sends a note to the AI
  as an edit and marks it done.

Copying, restoring and changing a link are in the audit log.

## Publishing (Vercel)

"Publish" puts a project on the internet as a real website. The user connects
their Vercel account once (they paste an access token from
vercel.com/account/tokens; it is stored encrypted like AI keys and GitHub
tokens), then clicks **Publish**. We upload the project's export (the same
files as the ZIP download, `buildExportEntries`) to Vercel as a direct
deployment with the Vite preset (`npm install`, `vite build`, `dist/`), so
Vercel does the build and the project's ZIP and its live site always match.
Re-publishing updates the same Vercel project (`<name>-<8 chars of the id>`),
so the address stays the same.

**The address people get.** We always show the project's clean production
address, `<project>.vercel.app` (or the owner's own domain if they added one),
read from the ready deployment's `alias` or the project's
`targets.production.alias`. Never the build's own address
(`<project>-a1b2c3-<team>.vercel.app`) or the `-<team>` one: with Vercel's
default Deployment Protection those ask visitors to sign in to Vercel, and
integrations aren't allowed to change that setting. Sites published before this
was handled get their clean address the first time someone who can publish the
project opens the Publish panel.

- **Progress.** `POST /projects/:id/deployments` returns at once (202) with the
  new deployment; `GET /projects/:id/deployments` asks Vercel how it is going
  and saves the answer (queued, building, ready, error), so the page just polls
  it. A failed build keeps the last error lines, and `GET …/:deploymentId/log`
  returns the build log. A build that outlives 20 minutes is marked failed.
- **State.** `live` is the latest build that worked, `outOfDate` says the project
  has a newer version than the live site, and `latest` may be a failed attempt
  while the earlier site stays online.
- **Not supported yet.** Projects with their own server and database (Express +
  SQLite) can't run on Vercel (no persistent disk); the panel says so.
- **Own domains** (`src/deploy/domainService.js`): once a site is live, the
  owner can add up to 5 domains they own (`www.mybakery.com`) and is told the
  one DNS record to add where they bought it: a CNAME for a subdomain, an A
  record for the domain itself, using the values Vercel recommends (else
  `cname.vercel-dns.com` / `76.76.21.21`), plus a TXT record when the domain is
  used by another Vercel account and must be proven. "Check again" asks Vercel
  to verify it and whether the DNS points there; if Vercel won't say (the
  integration may not read domains), the DNS is looked up directly. Once a
  domain works, the site is shown under it (also after the next publish);
  removing it goes back to `<project>.vercel.app`. Adding and removing are
  audited (`domain.added`, `domain.removed`).
- **Not built yet.** Publishing automatically on every new version.

**One-click "Continue with Vercel".** Vercel only gives API access to
*Integrations*, so create one (vercel.com > your team > Integrations > Create
Integration): redirect URL `<APP_URL>/api/vercel/callback` (locally
`http://localhost:3001/api/vercel/callback`), "Issue only short-lived access
tokens" on, and the scopes Deployments (read and write) and Projects (read and
write). Put its slug, client id and secret in `VERCEL_INTEGRATION_SLUG`,
`VERCEL_CLIENT_ID` and `VERCEL_CLIENT_SECRET`. The user installs it from the
Publish panel, Vercel sends the browser to the callback with a one-time code,
and the code becomes an access token that lasts about an hour. We keep the
installation id and ask Vercel for a new token whenever the saved one is about
to run out (or is refused early); if the integration was uninstalled the user
is asked to connect again. The signed state (purpose-bound, so a GitHub state
can't be used here) travels in the address and in a short cookie in case Vercel
doesn't send it back. After connecting, the user returns to their project and
the publish starts by itself. Without these settings only the access-token
connection is offered.

| Method and path | What it does |
| --- | --- |
| `GET /vercel` | The connected account, if any |
| `POST /vercel/connect` | `{ returnTo }`: the Vercel address to install the integration |
| `GET /vercel/callback` | Vercel's redirect back (public; ends in the app with `?vercel=connected\|denied\|failed\|invalid_state`) |
| `PUT /vercel/token` | Connect with `{ token, teamId? }` |
| `DELETE /vercel` | Disconnect (sites stay online) |
| `GET /projects/:id/deployments` | Publishing state and history |
| `POST /projects/:id/deployments` | Publish the latest version |
| `GET /projects/:id/deployments/:deploymentId/log` | Build log |
| `GET /projects/:id/deployments/domains` | The site's own domains, each with its status (`ready`, `dns`, `verify`) and the DNS records to add |
| `POST /projects/:id/deployments/domains` | Add `{ domain }` |
| `POST /projects/:id/deployments/domains/:domain/check` | Check it again after changing DNS |
| `DELETE /projects/:id/deployments/domains/:domain` | Remove it |

Publishing needs permission to edit the project, is audited
(`site.published`) and limited by `RATE_LIMIT_PUBLISH_PER_HOUR`.
`VERCEL_API_URL` points at another Vercel API (tests use
`test/helpers/fakeVercel.js`; `test/vercel-service.integration.test.js` runs the
whole flow against the database with `RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1`).

## Permissions, audit log and rate limits

### Permissions

Every project action checks a permission in one module,
`src/auth/permissions.js`, instead of comparing roles inline. Roles come from
Clerk (the member's role in the active team); in a personal workspace you
can do everything.

| Permission | Personal | `org:admin` | `org:member` | `org:viewer` |
| --- | --- | --- | --- | --- |
| `project:read` (open, preview) | yes | yes | yes | yes |
| `project:export` (download ZIP) | yes | yes | yes | yes |
| `project:create` | yes | yes | yes | no |
| `project:edit` (upload, generate, save, restore) | yes | yes | yes | no |
| `project:delete` | yes | any project | own projects | no |
| `audit:read` (Activity page) | own activity | yes | no | no |

A role the app doesn't know gets `org:viewer` access (least privilege).
`org:admin` and `org:member` are built into Clerk. To use the **viewer**
role, create it in the Clerk Dashboard > **Organizations > Roles &
permissions** with the key `org:viewer`, then assign it to members.

Outside the caller's workspace a project answers `404`; inside it, a missing
permission answers `403`. `GET /projects/:id` and `GET /projects` return the
caller's `permissions` so the UI shows only actions that will work, and
`GET /me` returns the workspace-level ones.

### Audit log

`src/audit/auditLog.js` records, with the actor, workspace, project, IP and
browser: `project.created`, `project.deleted`, `project.exported`,
`asset.uploaded`, `generation.started`, `version.saved`, `version.restored`.
Prompts and file contents are not copied into the log.

`GET /audit-events?limit=50&before=<event id>` returns the current
workspace's events, newest first: a team's log for its admins, and your own
activity in your personal workspace. The frontend shows it at `/activity`.
Deleting a team deletes its log; deleting a user deletes their personal
log and leaves their team events unattributed.

### Rate limits

Counted in Redis (fixed windows), per signed-in user unless noted. Over a
limit the API answers `429` with `Retry-After`; every response carries
`RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`.

| Limit | Default | Setting |
| --- | --- | --- |
| Any API request | 300 / minute | `RATE_LIMIT_API_PER_MINUTE` |
| AI generations | 30 / hour | `RATE_LIMIT_GENERATIONS_PER_HOUR` |
| AI generations, whole workspace | 100 / hour | `RATE_LIMIT_WORKSPACE_GENERATIONS_PER_HOUR` |
| Image uploads | 120 / hour | `RATE_LIMIT_UPLOADS_PER_HOUR` |
| ZIP downloads | 60 / hour | `RATE_LIMIT_EXPORTS_PER_HOUR` |

If Redis is unreachable, requests are allowed and a warning is logged, so a
limiter outage doesn't take the API down.

## Projects API (screenshot to code)

Every route needs a Clerk session token (see
[Authentication](#authentication-clerk)). Projects belong to the caller's
current workspace: personal, or the team selected in Clerk.

| Method and path | Purpose |
| --- | --- |
| `POST /projects` | Create a project in the current workspace: `{ "name": "Landing page" }` (React only for now) |
| `GET /projects` | List the current workspace's projects (each with `canDelete` and `permissions`) |
| `DELETE /projects/:id` | Delete a project (needs `project:delete`, see Permissions) |
| `GET /me` | The signed-in user and their permissions in the current workspace |
| `GET /audit-events` | The current workspace's activity (needs `audit:read`) |
| `GET /projects/:id` | Project with its assets and latest version summary |
| `POST /projects/:id/assets?label=desktop` | Upload one reference image as the raw body (`Content-Type: image/png`, optional `X-File-Name`) |
| `POST /projects/:id/assets?purpose=site&label=Logo` | Upload an image, font or file for the site (served at `/assets/<fileName>`) |
| `PATCH /projects/:id/assets/:assetId` | Change a file's description, or a font's family (`label`), `weight` and `style` |
| `DELETE /projects/:id/assets/:assetId` | Delete a file |
| `GET /projects/:id/assets/:assetId/content` | Download an uploaded file |
| `GET /projects/:id/github` | The linked repository, and whether the project and the branch are in step |
| `POST /projects/:id/github/create` | Create a GitHub repository for the project and push (`{ name, description?, private?, owner? }`) |
| `POST /projects/:id/github/link` / `PUT …/branch` / `DELETE …/github` | Link an existing repository (`{ owner, repo, branch?, createBranch? }`), change the branch, unlink |
| `POST /projects/:id/github/backup`, `PUT …/github/auto` | One click: create a private repository, push, and turn on automatic backup; switch automatic backup on or off (`{ enabled }`) |
| `POST /projects/:id/github/push` / `…/pull` | Push the newest version / pull GitHub's code as a new version (`{ resolution }`: `overwrite` or `github`, when both changed) |
| `GET /github`, `POST /github/connect`, `PUT /github/token`, `DELETE /github` | The caller's GitHub connection: status, start OAuth, connect with a token, disconnect |
| `GET /github/repos`, `…/owners`, `…/repos/:owner/:repo/branches`, `POST /github/import` | Browse repositories and import one as a new project |
| `POST /projects/:id/generations` | Start a generation: `{ "assetIds": ["..."], "prompt": "optional" }`, returns a job |
| `POST /projects/:id/generations` with `baseVersionId` | AI edit of an existing version: `{ "baseVersionId": "...", "prompt": "make the header sticky" }` (prompt required; `assetIds` optional) |
| `GET /jobs/generation/:jobId/progress` | Poll job progress |
| `GET /projects/:id/versions` | List versions, newest first |
| `GET /projects/:id/versions/latest` | Latest version with every file's contents (or use a version ID) |
| `POST /projects/:id/versions` | Save hand-edited code: `{ "baseVersionId": "...", "files": { "src/App.jsx": "..." } }` with every `src/` file except `src/main.jsx` (body limit 2 MB) |
| `POST /projects/:id/versions/:versionId/restore` | Make an older version current again: copies it into a new `ROLLBACK` version (nothing is deleted) |
| `GET /projects/:id/versions/:versionId/export` | Download a version (or `latest`) as a ZIP that runs with `npm install && npm run dev` |

Only one generation runs per project at a time: starting another, saving,
restoring or deleting while one runs is refused with `409`. `GET
/projects/:id` includes `activeJob`, so every team member can follow it.

Example:

```bash
# A session token: in the signed-in app's browser console run
#   await window.Clerk.session.getToken()
# (tokens expire after about a minute; fetch a fresh one as needed).
H="Authorization: Bearer $TOKEN"
curl -X POST localhost:3000/projects -H "$H" -H 'content-type: application/json' -d '{"name":"Landing"}'
curl -X POST "localhost:3000/projects/<project id>/assets?label=desktop" -H "$H" -H 'Content-Type: image/png' --data-binary @screenshot.png
curl -X POST localhost:3000/projects/<project id>/generations -H "$H" -H 'content-type: application/json' -d '{"assetIds":["<asset id>"]}'
curl localhost:3000/projects/<project id>/versions/latest -H "$H"
curl -X POST localhost:3000/projects/<project id>/versions/<version id>/restore -H "$H"
curl -OJ localhost:3000/projects/<project id>/versions/latest/export -H "$H"
```

## Automatic picks: skills and real components

Before each build, one short AI call (`src/library/buildPlanner.js`) picks what suits the request, so owners don't have to:

- **Skills**: up to 3 more, from the workspace's library (ones not switched on) and the recommended list. Recommended GitHub skills are read from GitHub when picked (kept for an hour); nothing is added to the workspace.
- **Components** (React sites only): up to 4 for a new site, 2 for an edit, from Kokonut UI, SmoothUI and Bklit UI (all MIT). `src/library/componentLibrary.js` reads each library's shadcn registry, turns the TypeScript into plain JSX, fixes `@/` imports, adds shadcn's colour tokens to `src/index.css`, test-builds the component, and saves it under `src/library/<library>/`. Edits list those files by name only, so their code isn't resent every time.

Generated React sites may use these packages (`src/generation/sitePackages.js`, kept in step with the workspace preview in the frontend's `lib/preview.ts`): lucide-react, react-router, motion, clsx, tailwind-merge, class-variance-authority, @base-ui/react, @number-flow/react, d3-array, d3-scale and d3-shape.

Big skills never push others out: `fitSkills` drops their extra reference files first, then gives each skill a fair share of the space.

A project can turn the picks off in its Skills window ("Let the AI pick for each change"; `settings.autoPick`). Picks are skipped for "try a skill" builds, and a failed pick never stops a build.
