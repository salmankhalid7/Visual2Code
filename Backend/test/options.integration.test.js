// "3 options" and mixing, through the real database and build pipeline (demo AI).
// Opt in with RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 (it uses the database in .env).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

// A queue of its own, so a running worker doesn't take these builds.
process.env.REDIS_KEY_PREFIX = `v2c-test-options-${process.pid}`;
const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS === "1" ? false : "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 to run";
let prisma;
let user;

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  user = await prisma.user.create({ data: { clerkId: `user_options_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
});

after(async () => {
  if (skip) return;
  await prisma.project.deleteMany({ where: { userId: user.id } });
  await prisma.user.delete({ where: { id: user.id } });
  const queue = await import("../src/queues/generationQueue.js");
  await queue.getGenerationQueue().obliterate({ force: true }).catch(() => {});
  await queue.closeGenerationQueue();
  await (await import("../src/redis/connection.js")).closeRedis();
  await prisma.$disconnect();
});

test("three options of the current site: one AI, three directions, pick one or mix two", { skip }, async () => {
  const access = { user, organizationId: null, role: null, request: {} };
  const projects = await import("../src/projects/projectService.js");
  const versions = await import("../src/projects/versionStore.js");
  const compare = await import("../src/compare/compareService.js");
  const { processGenerationJob, promptWithMix } = await import("../src/jobs/generationProcessor.js");
  const run = (jobId) => processGenerationJob({ data: { jobId }, updateProgress: async () => {}, attemptsMade: 0 });

  const project = await projects.createProject(access, { name: "Options", stack: "react" });
  const v1 = await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", createdById: user.id, files: { "src/App.jsx": "export default function App() { return <h1>Hi</h1>; }\n", "src/index.css": '@import "tailwindcss";\n' } });

  await assert.rejects(compare.startOptions(access, project.id, { prompt: "  " }), (e) => e.status === 400);
  const options = await compare.startOptions(access, project.id, { prompt: "A new hero section", baseVersionId: v1.id, ai: { provider: "mock" } });
  assert.equal(options.kind, "options");
  assert.equal(options.baseVersionId, v1.id);
  assert.deepEqual(options.runs.map((r) => r.option).sort(), ["bold", "fresh", "refined"]);
  assert.ok(options.runs.every((r) => r.provider === "mock"));
  await assert.rejects(compare.startOptions(access, project.id, { prompt: "Again", ai: { provider: "mock" } }), (e) => e.status === 409, "one set at a time");

  const jobs = await prisma.generationJob.findMany({ where: { comparisonId: options.id } });
  assert.ok(jobs.every((job) => job.input.baseVersionId === v1.id && /Design direction for this option/.test(job.input.prompt)));
  for (const job of jobs) await run(job.id);
  assert.equal(await prisma.projectVersion.count({ where: { projectId: project.id } }), 1, "nothing saved before a pick");
  const finished = await compare.getComparison(access, project.id, options.id);
  assert.ok(finished.runs.every((r) => r.job.status === "completed"), JSON.stringify(finished.runs.map((r) => r.job.error)));

  // Mix: keep "refined", take from "bold". The kept one becomes a version, then an AI change follows with the other's code.
  const keep = finished.runs.find((r) => r.option === "refined");
  const from = finished.runs.find((r) => r.option === "bold");
  const mixed = await compare.mixRuns(access, project.id, options.id, { keepJobId: keep.jobId, fromJobId: from.jobId, prompt: "Take its colours" });
  const kept = await prisma.projectVersion.findUnique({ where: { id: mixed.versionId } });
  assert.equal(kept.source, "CHAT_EDIT");
  assert.equal(kept.parentId, v1.id, "an option of the site is a change on top of it");
  const mixJob = await prisma.generationJob.findUnique({ where: { id: mixed.job.id } });
  assert.equal(mixJob.input.baseVersionId, kept.id);
  assert.equal(mixJob.input.mixFrom.label, "Bold");
  assert.ok(Object.keys(mixJob.input.mixFrom.files).length > 0);
  assert.match(promptWithMix(mixJob.input), /^Take its colours\n\nAnother design was made for this site \("Bold"\)[\s\S]*<other_design>\n<file path="/);
  await run(mixJob.id);
  const latest = await prisma.projectVersion.findFirst({ where: { projectId: project.id }, orderBy: { number: "desc" } });
  assert.equal(latest.prompt, "Mixed in: Bold");
  assert.equal(latest.parentId, kept.id);
  await assert.rejects(compare.mixRuns(access, project.id, options.id, { keepJobId: keep.jobId, fromJobId: keep.jobId }), (e) => e.status === 400);
});
