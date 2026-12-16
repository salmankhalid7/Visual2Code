// Real photos instead of placeholders, through the real service and database.
// Opt in with RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 (it uses the database in .env).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS === "1" ? false : "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 to run";
let prisma;
let projects;
let photos;
let versions;
let user;
let viewer;
let access;

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  projects = await import("../src/projects/projectService.js");
  photos = await import("../src/photos/photoService.js");
  versions = await import("../src/projects/versionStore.js");
  user = await prisma.user.create({ data: { clerkId: `user_photos_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  viewer = await prisma.user.create({ data: { clerkId: `user_photos_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  access = { user, organizationId: null, role: null, request: {} };
});
after(async () => {
  if (skip) return;
  await prisma.project.deleteMany({ where: { userId: { in: [user.id, viewer.id] } } });
  await prisma.user.deleteMany({ where: { id: { in: [user.id, viewer.id] } } });
  await prisma.$disconnect();
});

const APP = `export default function App() {
  return (
    <main>
      <img src="https://placehold.co/1600x900?text=Fresh+bread" alt="Bread" />
      <img src="https://placehold.co/600x600?text=Croissant" alt="Croissant" />
      <img src="https://placehold.co/600x600?text=Croissant" alt="Croissant again" />
      <img src="https://placehold.co/300x300" />
    </main>
  );
}
`;

const fakePhoto = (n, query) => ({ id: `pexels:${n}`, source: "pexels", base: `https://images.pexels.com/photos/${n}/p.jpeg`, thumb: "t", width: 1, height: 1, alt: query, credit: { name: `Photographer ${n}`, link: `https://www.pexels.com/photo/${n}`, license: "Pexels License" } });

test("fill swaps every described placeholder for a different photo, as a new version with credits", { skip }, async () => {
  const project = await projects.createProject(access, { name: "Photos", stack: "react" });
  const v1 = await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": APP, "src/index.css": "" } });

  const listed = await photos.listImages(access, project.id);
  assert.equal(listed.images.length, 3);
  assert.equal(listed.images.filter((i) => i.placeholder).length, 3);

  const queries = [];
  // Every search returns the same photo first, so the second placeholder must get the next one.
  const search = async (query, { orientation }) => { queries.push([query, orientation]); return [fakePhoto(1, query), fakePhoto(2, query)]; };
  const result = await photos.fillPlaceholders(access, project.id, { versionId: v1.id }, { search });
  assert.equal(result.replaced, 2);
  assert.deepEqual(result.skipped, [{ url: "https://placehold.co/300x300", query: "" }], "nothing says what the third shows: left alone");
  assert.deepEqual(queries.sort(), [["Croissant", "square"], ["Fresh bread", "landscape"]]);
  assert.equal(result.version.number, 2);
  assert.equal(result.version.prompt, "Real photos added (2)");

  const saved = await versions.loadVersionFiles(project.id, result.version.id);
  assert.match(saved["src/App.jsx"], /images\.pexels\.com\/photos\/1\/p\.jpeg\?auto=compress&cs=tinysrgb&fit=crop&w=1600&h=900/);
  assert.match(saved["src/App.jsx"], /images\.pexels\.com\/photos\/2\/p\.jpeg\?auto=compress&cs=tinysrgb&fit=crop&w=600&h=600" alt="Croissant again"/, "both uses of the same placeholder");
  assert.match(saved["src/App.jsx"], /placehold\.co\/300x300/);

  const after = await photos.listImages(access, project.id);
  const bread = after.images.find((i) => i.url.includes("/photos/1/"));
  assert.equal(bread.credit.name, "Photographer 1");

  // One by one: the remaining placeholder.
  const one = await photos.replaceImage(access, project.id, {
    versionId: result.version.id, from: "https://placehold.co/300x300", to: "https://images.pexels.com/photos/9/p.jpeg?w=300",
    credit: { name: "Nine", link: "https://www.pexels.com/photo/9", license: "Pexels License" },
  });
  assert.equal(one.replaced, 1);
  assert.equal(one.version.prompt, "Changed a photo");
  const final = await photos.listImages(access, project.id);
  assert.equal(final.images.filter((i) => i.placeholder).length, 0);
  assert.equal(final.images.find((i) => i.url.includes("/photos/9/")).credit.name, "Nine");

  await assert.rejects(photos.fillPlaceholders(access, project.id, {}, { search }), (e) => e.status === 400 && /no placeholder/.test(e.message));
  await assert.rejects(photos.replaceImage(access, project.id, { from: "https://placehold.co/300x300", to: "https://x.example/a.jpg" }), (e) => e.status === 400);
  await assert.rejects(photos.replaceImage(access, project.id, { from: "https://images.pexels.com/photos/9/p.jpeg?w=300", to: "javascript:alert(1)" }), (e) => e.status === 400);
  await assert.rejects(photos.replaceImage({ ...access, user: viewer }, project.id, { from: "a", to: "https://x.example/a.jpg" }), (e) => e.status === 404);

  // Picked in the visual editor: credited, without a new version.
  const before = await prisma.projectVersion.count({ where: { projectId: project.id } });
  const used = await photos.recordPhotoUse(access, project.id, {
    url: "https://images.pexels.com/photos/7/p.jpeg?w=800",
    credit: { name: "Seven\u0007", link: "javascript:alert(1)", license: "Pexels License" },
  });
  assert.deepEqual(used, { url: "https://images.pexels.com/photos/7/p.jpeg?w=800", credited: true });
  const stored = (await prisma.project.findUnique({ where: { id: project.id } })).settings.photos.credits["https://images.pexels.com/photos/7/p.jpeg?w=800"];
  assert.deepEqual(stored, { name: "Seven", link: "", license: "Pexels License" }, "cleaned: no control characters, no unsafe link");
  assert.equal(await prisma.projectVersion.count({ where: { projectId: project.id } }), before);
  await assert.rejects(photos.recordPhotoUse(access, project.id, { url: "javascript:alert(1)" }), (e) => e.status === 400);
  await assert.rejects(photos.recordPhotoUse({ ...access, user: viewer }, project.id, { url: "https://x.example/a.jpg" }), (e) => e.status === 404);

  // Visual-edit saves carry a short caption.
  const latest = await prisma.projectVersion.findFirst({ where: { projectId: project.id }, orderBy: { number: "desc" } });
  const { splitSourceFiles } = await import("../src/generation/parseFiles.js");
  const { stackOfProject } = await import("../src/stacks/index.js");
  const files = splitSourceFiles(await versions.loadVersionFiles(project.id, latest.id), stackOfProject(await prisma.project.findUnique({ where: { id: project.id } })).rules).source;
  const captioned = await projects.saveManualVersion(access, project.id, {
    baseVersionId: latest.id, label: "Visual edits: text\n" + "x".repeat(200), files: { ...files, "src/App.jsx": files["src/App.jsx"].replace("Bread", "Loaf") },
  });
  assert.equal(captioned.prompt, `Visual edits: text ${"x".repeat(101)}`);
});
