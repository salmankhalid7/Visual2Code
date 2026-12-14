// Duplicate, restore and share links through the real service and database.
// Opt in with RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 (it uses the database in .env).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS === "1" ? false : "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 to run";
// A 1x1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

let prisma;
let projects;
let lifecycle;
let versions;
let storage;
const owner = { id: null };
let access;
let stranger;
let source;

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  projects = await import("../src/projects/projectService.js");
  lifecycle = await import("../src/projects/lifecycleService.js");
  versions = await import("../src/projects/versionStore.js");
  storage = await import("../src/storage/assetStorage.js");
  const user = await prisma.user.create({ data: { clerkId: `user_life_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  const other = await prisma.user.create({ data: { clerkId: `user_life_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  owner.id = user.id;
  access = { user, organizationId: null, role: null, request: {} };
  stranger = { user: other, organizationId: null, role: null, request: {} };
  source = await projects.createProject(access, { name: "Bakery", stack: "react" });
  await projects.saveSeoSettings(access, source.id, { siteName: "Bakery & Co", description: "Fresh bread" });
  await projects.uploadAsset(access, source.id, { buffer: PNG, originalName: "logo.png", label: "logo", purpose: "site" });
  await projects.uploadAsset(access, source.id, { buffer: PNG, originalName: "design.png", label: "desktop", purpose: "reference" });
  for (const text of ["first", "second"]) {
    await versions.createProjectVersion({ projectId: source.id, source: "MANUAL_EDIT", files: { "src/App.jsx": `export default () => <h1>${text}</h1>;\n`, "src/index.css": "" } });
  }
});
after(async () => {
  if (skip) return;
  const ids = (await prisma.project.findMany({ where: { userId: { in: [owner.id, stranger.user.id] } }, select: { id: true } })).map((p) => p.id);
  const keys = (await prisma.asset.findMany({ where: { projectId: { in: ids } }, select: { storageKey: true } })).map((a) => a.storageKey);
  await Promise.all(keys.map((key) => storage.deleteStoredFile(key).catch(() => {})));
  await prisma.project.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: [owner.id, stranger.user.id] } } });
  await prisma.$disconnect();
});

test("duplicate: the newest code as version 1, the settings and every file, nothing else", { skip }, async () => {
  const copy = await lifecycle.duplicateProject(access, source.id);
  assert.equal(copy.name, "Bakery (copy)");
  assert.equal(copy.stack, "react");
  assert.notEqual(copy.id, source.id);

  const list = await projects.listVersions(access, copy.id);
  assert.equal(list.length, 1, "no history");
  assert.equal(list[0].source, "DUPLICATE");
  assert.match(list[0].prompt, /Copied from "Bakery" \(version 2\)/);
  const files = (await projects.getVersion(access, copy.id, "latest")).files;
  assert.equal(files.find((f) => f.path === "src/App.jsx").content, "export default () => <h1>second</h1>;\n");

  assert.equal((await projects.getSeoSettings(access, copy.id)).settings.siteName, "Bakery & Co", "SEO settings come along");
  const [original, copied] = await Promise.all([prisma.asset.findMany({ where: { projectId: source.id } }), prisma.asset.findMany({ where: { projectId: copy.id } })]);
  assert.equal(copied.length, original.length);
  for (const asset of copied) {
    const match = original.find((a) => a.kind === asset.kind && a.fileName === asset.fileName);
    assert.ok(match);
    assert.notEqual(asset.storageKey, match.storageKey, "its own file");
    assert.ok(asset.storageKey.startsWith(`assets/${copy.id}/`));
    assert.deepEqual(await storage.readStoredFile(asset.storageKey), PNG);
  }
  const detail = await projects.getProject(access, copy.id);
  assert.equal(detail.status, "READY");
  assert.equal(detail.github, null);

  // Deleting the copy's file leaves the original's alone.
  const logo = copied.find((a) => a.fileName);
  await projects.deleteAsset(access, copy.id, logo.id);
  assert.deepEqual(await storage.readStoredFile(original.find((a) => a.fileName).storageKey), PNG);
});

test("duplicate: a chosen name, an empty project, and only for people who can see it", { skip }, async () => {
  const empty = await projects.createProject(access, { name: "Empty", stack: "html" });
  const copy = await lifecycle.duplicateProject(access, empty.id, { name: "  Try two  " });
  assert.equal(copy.name, "Try two");
  assert.equal(copy.stack, "html");
  assert.deepEqual(await projects.listVersions(access, copy.id), []);
  await assert.rejects(lifecycle.duplicateProject(access, source.id, { name: "x".repeat(121) }), (e) => e.status === 400);
  await assert.rejects(lifecycle.duplicateProject(stranger, source.id), (e) => e.status === 404, "another person's project doesn't exist for them");
});

test("deleted projects can be listed and brought back", { skip }, async () => {
  const doomed = await projects.createProject(access, { name: "Oops" });
  await projects.archiveProject(access, doomed.id);
  await assert.rejects(projects.getProject(access, doomed.id), (e) => e.status === 404);
  const deleted = await lifecycle.listDeletedProjects(access);
  assert.equal(deleted[0].id, doomed.id);
  assert.ok(deleted[0].deletedAt);
  assert.deepEqual(await lifecycle.listDeletedProjects(stranger), [], "nobody else's");
  await assert.rejects(lifecycle.restoreProject(stranger, doomed.id), (e) => e.status === 404);

  const back = await lifecycle.restoreProject(access, doomed.id);
  assert.equal(back.archivedAt, null);
  assert.equal((await projects.getProject(access, doomed.id)).name, "Oops");
  assert.ok(!(await lifecycle.listDeletedProjects(access)).some((p) => p.id === doomed.id));
  await assert.rejects(lifecycle.restoreProject(access, doomed.id), (e) => e.status === 404, "only deleted ones");
});

test("share link: on, seen by anyone, renewed, off", { skip }, async () => {
  assert.deepEqual(await lifecycle.getShareLink(access, source.id), { link: null });
  const { link } = await lifecycle.createShareLink(access, source.id);
  assert.match(link.token, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(link.path, `/s/${link.token}`);
  assert.equal((await lifecycle.createShareLink(access, source.id)).link.token, link.token, "asking again keeps the same link");
  await assert.rejects(lifecycle.createShareLink(stranger, source.id), (e) => e.status === 404);

  const seen = await lifecycle.viewSharedProject(link.token);
  assert.equal(seen.name, "Bakery");
  assert.equal(seen.stack, "react");
  assert.equal(seen.version.number, 2);
  assert.match(seen.files["src/App.jsx"], /second/);
  assert.equal(seen.assets.length, 1, "only site files, not the reference screenshots");
  assert.equal(seen.assets[0].fileName, "logo.png");
  for (const hidden of ["id", "userId", "settings", "prompt", "organizationId"]) assert.ok(!(hidden in seen), `${hidden} isn't shown`);
  const { buffer } = await lifecycle.sharedAssetContent(link.token, seen.assets[0].id);
  assert.deepEqual(buffer, PNG);
  const reference = await prisma.asset.findFirst({ where: { projectId: source.id, kind: "REFERENCE_IMAGE" } });
  await assert.rejects(lifecycle.sharedAssetContent(link.token, reference.id), (e) => e.status === 404, "reference screenshots stay private");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok((await lifecycle.getShareLink(access, source.id)).link.viewCount >= 1);

  // New versions show up without a new link.
  await versions.createProjectVersion({ projectId: source.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default () => <h1>third</h1>;\n" } });
  assert.match((await lifecycle.viewSharedProject(link.token)).files["src/App.jsx"], /third/);

  const renewed = (await lifecycle.createShareLink(access, source.id, { renew: true })).link;
  assert.notEqual(renewed.token, link.token);
  await assert.rejects(lifecycle.viewSharedProject(link.token), (e) => e.status === 404, "the old link stops working");
  assert.equal((await lifecycle.viewSharedProject(renewed.token)).name, "Bakery");

  await lifecycle.revokeShareLink(access, source.id);
  await assert.rejects(lifecycle.viewSharedProject(renewed.token), (e) => e.status === 404);
  assert.deepEqual(await lifecycle.getShareLink(access, source.id), { link: null });
});

test("a deleted project's link stops working, and works again when it's brought back", { skip }, async () => {
  const project = await projects.createProject(access, { name: "Temp" });
  const { link } = await lifecycle.createShareLink(access, project.id);
  await projects.archiveProject(access, project.id);
  await assert.rejects(lifecycle.viewSharedProject(link.token), (e) => e.status === 404);
  await lifecycle.restoreProject(access, project.id);
  const seen = await lifecycle.viewSharedProject(link.token);
  assert.equal(seen.files, null, "no code yet");
});

test("feedback on a share link: pinned notes, shown on the link, handled by the project's people", { skip }, async () => {
  const feedback = await import("../src/projects/feedbackService.js");
  const project = await projects.createProject(access, { name: "Feedback", stack: "react" });
  await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default () => <h1>Hi</h1>;\n", "src/index.css": "" } });
  const { link } = await lifecycle.createShareLink(access, project.id);
  assert.equal(link.allowComments, true);

  const note = await feedback.addLinkComment(link.token, { name: " Ana ", body: "Make the button bigger", route: "/", x: 0.42, y: 310, width: 1280, element: 'button "Order now"' });
  assert.equal(note.authorName, "Ana");
  assert.deepEqual([note.x, note.y, note.viewportWidth], [0.42, 310, 1280]);
  assert.equal("element" in note, false, "the link only shows what's needed for the pins");
  // Bad input is refused or tidied.
  await assert.rejects(feedback.addLinkComment(link.token, { name: "", body: "x" }), /Add your name/);
  await assert.rejects(feedback.addLinkComment(link.token, { name: "Bo", body: "  " }), /Write your feedback/);
  await assert.rejects(feedback.addLinkComment(link.token, { name: "Bo", body: "x".repeat(1001) }), /at most 1000/);
  const odd = await feedback.addLinkComment(link.token, { name: "Bo", body: "hi", route: "javascript:alert(1)", x: 7, y: -1, width: "wide" });
  assert.deepEqual([odd.route, odd.x, odd.y, odd.viewportWidth], ["/", null, null, null]);
  await assert.rejects(feedback.addLinkComment("A".repeat(32), { name: "Bo", body: "hi" }), /turned off/);

  // Anyone with the link sees the open notes as pins.
  assert.equal((await lifecycle.viewSharedProject(link.token)).comments.length, 2);

  // The project's people see them (with what was clicked), handle them; strangers can't.
  const list = await feedback.listComments(access, project.id);
  assert.equal(list.length, 2);
  const ana = list.find((c) => c.authorName === "Ana");
  assert.equal(ana.element, 'button "Order now"');
  assert.equal(ana.versionNumber, 1);
  await assert.rejects(feedback.listComments(stranger, project.id), { status: 404 });
  await assert.rejects(feedback.setCommentResolved(stranger, project.id, ana.id, { resolved: true }), { status: 404 });

  const done = await feedback.setCommentResolved(access, project.id, ana.id, { resolved: true });
  assert.ok(done.resolvedAt);
  assert.equal((await feedback.listComments(access, project.id)).length, 1, "done ones leave the open list");
  assert.equal((await feedback.listComments(access, project.id, { status: "all" })).length, 2);
  assert.equal((await lifecycle.viewSharedProject(link.token)).comments.length, 1);
  await feedback.deleteComment(access, project.id, odd.id);
  assert.equal((await feedback.listComments(access, project.id, { status: "all" })).length, 1);

  // Feedback can be turned off (and stays off for a new link).
  await feedback.setLinkComments(access, project.id, { allowComments: false });
  assert.equal((await lifecycle.viewSharedProject(link.token)).comments, null);
  await assert.rejects(feedback.addLinkComment(link.token, { name: "Ana", body: "again" }), { status: 403 });
  const renewed = (await lifecycle.createShareLink(access, project.id, { renew: true })).link;
  assert.equal(renewed.allowComments, false);
});

test("does it match: a version against its design picture", { skip }, async () => {
  const { findBrowser } = await import("../src/generation/renderPreview.js");
  if (!findBrowser()) return;
  const { checkDesign } = await import("../src/compare/designCheckService.js");
  const project = await projects.createProject(access, { name: "Match", stack: "react" });
  const version = await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default () => <h1>Hi</h1>;\n", "src/index.css": "" } });
  await assert.rejects(checkDesign(access, project.id, version.id), (e) => e.status === 409 && e.details?.code === "no_reference");

  const picture = await projects.uploadAsset(access, project.id, { buffer: PNG, originalName: "design.png", label: "desktop", purpose: "reference" });
  const result = await checkDesign(access, project.id, "latest");
  assert.equal(result.reference.id, picture.id);
  assert.equal(result.versionNumber, 1);
  assert.ok(result.score >= 0 && result.score <= 100);
  assert.match(result.rendered, /^data:image\/jpeg;base64,/);
  assert.match(result.fixPrompt, /reference design/);
  const stored = await prisma.projectVersion.findUnique({ where: { id: version.id } });
  assert.equal(stored.meta.designCheck.score, result.score);
  await assert.rejects(checkDesign(stranger, project.id, version.id), { status: 404 });
  await assert.rejects(checkDesign(access, project.id, version.id, { assetId: "00000000-0000-4000-8000-000000000000" }), { status: 404 });
});
