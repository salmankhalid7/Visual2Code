// AI design suggestions through the real service, database and (free) mock AI.
// Opt in with RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 (it uses the database in .env).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS === "1" ? false : "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 to run";
let prisma;
let projects;
let suggest;
let versions;
let user;
let other;
let access;

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  projects = await import("../src/projects/projectService.js");
  suggest = await import("../src/suggest/suggestService.js");
  versions = await import("../src/projects/versionStore.js");
  user = await prisma.user.create({ data: { clerkId: `user_suggest_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  other = await prisma.user.create({ data: { clerkId: `user_suggest_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  access = { user, organizationId: null, role: null, request: {} };
});
after(async () => {
  if (skip) return;
  await prisma.project.deleteMany({ where: { userId: { in: [user.id, other.id] } } });
  await prisma.user.deleteMany({ where: { id: { in: [user.id, other.id] } } }).catch(() => {});
  await (await import("../src/queues/generationQueue.js")).closeGenerationQueue();
  await (await import("../src/redis/connection.js")).closeRedis();
  await prisma.$disconnect();
});

test("suggestions come from the AI with screenshots, are kept on the version, and refresh on request", { skip }, async () => {
  const project = await projects.createProject(access, { name: "Suggest", stack: "react" });
  await assert.rejects(suggest.suggestDesign(access, project.id, { ai: { provider: "mock" } }), (e) => e.status === 404);
  const v1 = await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default function App() { return <main className=\"p-8\"><h1>Bloom Bakery</h1><button>Order</button></main>; }\n", "src/index.css": "" } });

  const first = await suggest.suggestDesign(access, project.id, { ai: { provider: "mock" } });
  assert.equal(first.versionId, v1.id);
  assert.equal(first.cached, false);
  assert.ok(first.suggestions.length >= 3);
  assert.ok(first.suggestions.every((s) => s.title && s.why && s.prompt));
  assert.equal(first.suggestions[0].impact, "high");
  assert.equal(first.sawScreenshots, true, "the page was rendered and shown to the AI");

  const again = await suggest.suggestDesign(access, project.id, { ai: { provider: "mock" } });
  assert.equal(again.cached, true, "opening again costs nothing");
  assert.equal(again.createdAt, first.createdAt);
  const fresh = await suggest.suggestDesign(access, project.id, { ai: { provider: "mock" }, refresh: true });
  assert.equal(fresh.cached, false);
  assert.notEqual(fresh.createdAt, first.createdAt);

  await assert.rejects(suggest.suggestDesign({ ...access, user: other }, project.id, {}), (e) => e.status === 404);
});

test("brand kit: colours read from an uploaded logo, saved, used for SEO, applied as an AI edit", { skip }, async () => {
  const brand = await import("../src/brand/brandService.js");
  const project = await projects.createProject(access, { name: "Brand", stack: "react" });
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#ffffff"/><circle cx="50" cy="50" r="40" fill="#e63946"/><rect x="110" y="20" width="80" height="60" fill="#1d3557"/></svg>');
  const logo = await projects.uploadAsset(access, project.id, { buffer: svg, originalName: "logo.svg", purpose: "site" });

  const suggested = await brand.brandFromLogo(access, project.id, { assetId: logo.id });
  assert.equal(suggested.logoUrl, `/assets/${logo.fileName}`);
  assert.equal(suggested.colors.primary, "#e63946", "the red circle is the brand colour");
  assert.equal(suggested.colors.secondary, "#1d3557");
  assert.ok(suggested.extracted.some((c) => c.hex === "#ffffff"));

  await assert.rejects(brand.applyBrand(access, project.id, {}), (e) => e.status === 400, "nothing saved yet");
  const saved = await brand.saveBrand(access, project.id, { ...suggested, logoAssetId: logo.id });
  assert.equal(saved.brand.logo.url, `/assets/${logo.fileName}`);
  const row = await prisma.project.findUnique({ where: { id: project.id } });
  assert.equal(row.settings.brand.colors.primary, "#e63946");
  assert.equal(row.settings.seo.themeColor, "#e63946");
  assert.equal((await brand.getBrand(access, project.id)).brand.fonts.heading, suggested.fonts.heading);

  await assert.rejects(brand.applyBrand(access, project.id, {}), (e) => e.status === 409, "no site yet");
  await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default () => <h1>Hi</h1>;\n", "src/index.css": "" } });
  const { job } = await brand.applyBrand(access, project.id, { ai: { provider: "mock" } });
  const record = await prisma.generationJob.findUnique({ where: { id: job.id } });
  assert.equal(record.input.metadata.label, "Applied the brand kit");
  assert.match(record.input.prompt, /logo in the header/);
  await prisma.generationJob.update({ where: { id: job.id }, data: { status: "CANCELLED" } });

  await brand.removeBrand(access, project.id);
  assert.equal((await brand.getBrand(access, project.id)).brand, null);
  await assert.rejects(brand.brandFromLogo({ ...access, user: other }, project.id, { assetId: logo.id }), (e) => e.status === 404);
});
