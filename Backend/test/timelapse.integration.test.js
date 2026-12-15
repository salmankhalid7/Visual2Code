import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS !== "1" && "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1";
let prisma, projects, versions, timelapse, user, other, access, browser;

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  projects = await import("../src/projects/projectService.js");
  versions = await import("../src/projects/versionStore.js");
  timelapse = await import("../src/timelapse/timelapseService.js");
  const { findBrowser } = await import("../src/generation/renderPreview.js");
  const { env } = await import("../src/env.js");
  browser = findBrowser(env.chromiumPath);
  user = await prisma.user.create({ data: { clerkId: `user_lapsetest_${randomUUID()}`, email: `lapse-${randomUUID()}@example.com`, name: "Kim" } });
  other = await prisma.user.create({ data: { clerkId: `user_lapsetest_${randomUUID()}`, email: `lapse-${randomUUID()}@example.com` } });
  access = { user, organizationId: null, role: null };
});
after(async () => {
  if (skip) return;
  await prisma.project.deleteMany({ where: { userId: { in: [user.id, other.id] } } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: { in: [user.id, other.id] } } }).catch(() => {});
  await prisma.$disconnect();
});

test("time-lapse: versions in order with captions; each picture taken once and kept", { skip }, async () => {
  const project = await projects.createProject(access, { name: "Lapse", stack: "react" });
  const page = (color) => ({ "src/index.css": "", "src/App.jsx": `export default function App() { return <h1 style={{ background: "${color}", height: 800, margin: 0 }}>Hello</h1>; }\n` });
  const v1 = await versions.createProjectVersion({ projectId: project.id, source: "GENERATION", createdById: user.id, files: page("#ff0000") });
  await versions.createProjectVersion({ projectId: project.id, source: "CHAT_EDIT", prompt: "make it blue", createdById: user.id, files: page("#0000ff") });

  const list = await timelapse.listTimelapse(access, project.id);
  assert.deepEqual(list.versions.map((v) => [v.number, v.caption, v.by, v.ready]), [[1, "First version", "Kim", false], [2, "make it blue", "Kim", false]]);
  await assert.rejects(timelapse.listTimelapse({ user: other, organizationId: null, role: null }, project.id), (e) => e.status === 404);
  if (!browser) return;

  const first = await timelapse.versionFrame(access, project.id, v1.id);
  assert.equal(first.mimeType, "image/jpeg");
  assert.equal(first.buffer[0], 0xff);
  assert.equal(first.buffer[1], 0xd8);
  const row = await prisma.projectVersion.findUnique({ where: { id: v1.id } });
  assert.ok(row.meta.frame.storageKey, "kept for next time");
  const again = await timelapse.versionFrame(access, project.id, v1.id);
  assert.ok(again.buffer.equals(first.buffer), "the kept picture is reused");
  assert.equal((await timelapse.listTimelapse(access, project.id)).versions[0].ready, true);
});
