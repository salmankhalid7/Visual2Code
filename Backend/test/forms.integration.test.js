// Form messages from generated sites through the real service, database and HTTP routes.
// Opt in with RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 (it uses the database in .env).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS === "1" ? false : "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 to run";
let prisma;
let projects;
let forms;
let versions;
let user;
let other;
let access;
let server;
let baseUrl;

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  projects = await import("../src/projects/projectService.js");
  forms = await import("../src/forms/formService.js");
  versions = await import("../src/projects/versionStore.js");
  user = await prisma.user.create({ data: { clerkId: `user_forms_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  other = await prisma.user.create({ data: { clerkId: `user_forms_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  access = { user, organizationId: null, role: null, request: {} };
  const { createApp } = await import("../src/app.js");
  const { createTestClerk } = await import("./helpers/clerkTokens.js");
  const clerk = await createTestClerk();
  const app = createApp({ clerkOptions: clerk.middlewareOptions, rateLimiter: { check: async () => ({ allowed: true }) } });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (skip) return;
  server?.closeAllConnections();
  server?.close();
  await prisma.project.deleteMany({ where: { userId: { in: [user.id, other.id] } } });
  await prisma.user.deleteMany({ where: { id: { in: [user.id, other.id] } } });
  await (await import("../src/queues/generationQueue.js")).closeGenerationQueue();
  await (await import("../src/redis/connection.js")).closeRedis();
  await prisma.$disconnect();
});

test("a site's form sends a message to the project's Inbox, from any website", { skip }, async () => {
  const project = await projects.createProject(access, { name: "Bloom", stack: "react" });
  const full = await prisma.project.findUnique({ where: { id: project.id } });
  const endpoint = await forms.formEndpoint(full);
  assert.match(endpoint, /\/forms\/[A-Za-z0-9_-]{24}$/);
  const again = await forms.formEndpoint(await prisma.project.findUnique({ where: { id: project.id } }));
  assert.equal(again, endpoint, "the address stays the same");
  const token = endpoint.split("/").pop();

  // The browser asks first (another website); then sends JSON.
  const preflight = await fetch(`${baseUrl}/forms/${token}`, { method: "OPTIONS", headers: { Origin: "https://bloom.example", "Access-Control-Request-Method": "POST" } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  const sent = await fetch(`${baseUrl}/forms/${token}`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: "https://bloom.example" },
    body: JSON.stringify({ form: "booking", page: "https://bloom.example/", fields: { name: "Ana", email: "ana@example.com", date: "2027-01-10", _hp: "" } }),
  });
  assert.equal(sent.status, 201);
  assert.equal(sent.headers.get("access-control-allow-origin"), "*");
  // A plain HTML form works too.
  const plain = await fetch(`${baseUrl}/forms/${token}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "name=Bo&message=Hello" });
  assert.equal(plain.status, 201);
  // Spam (the hidden field filled in) is accepted but dropped; bad tokens and empty forms are refused.
  assert.equal((await fetch(`${baseUrl}/forms/${token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fields: { name: "Bot", _hp: "x" } }) })).status, 201);
  assert.equal((await fetch(`${baseUrl}/forms/${"A".repeat(24)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fields: { a: "b" } }) })).status, 404);
  assert.equal((await fetch(`${baseUrl}/forms/${token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 400);

  const inbox = await forms.listSubmissions(access, project.id);
  assert.equal(inbox.unread, 2);
  assert.deepEqual(inbox.submissions.map((s) => s.form).sort(), ["booking", "contact"]);
  const booking = inbox.submissions.find((s) => s.form === "booking");
  assert.deepEqual(booking.fields, { name: "Ana", email: "ana@example.com", date: "2027-01-10" });
  assert.equal(booking.pageUrl, "https://bloom.example/");
  assert.equal((await forms.listSubmissions(access, project.id, { form: "booking" })).submissions.length, 1);

  await forms.markSubmission(access, project.id, booking.id, { read: true });
  assert.equal((await forms.listSubmissions(access, project.id)).unread, 1);
  await forms.deleteSubmission(access, project.id, booking.id);
  assert.equal((await forms.listSubmissions(access, project.id)).submissions.length, 1);

  // Other people can't read them; a deleted project's form stops taking messages.
  const stranger = { user: other, organizationId: null, role: null, request: {} };
  await assert.rejects(forms.listSubmissions(stranger, project.id), { status: 404 });
  await projects.archiveProject(access, project.id);
  assert.equal((await fetch(`${baseUrl}/forms/${token}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fields: { a: "b" } }) })).status, 404);
});

test("the owner is emailed through Resend when it's set up", { skip }, async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization }); return new Response("{}", { status: 200 }); };
  const project = { id: "p1", name: "Bloom <Bakery>", settings: {}, user: { email: "owner@example.test" } };
  const row = { form: "contact", fields: { name: "Ana", email: "ana@example.com", message: "Hi <b>there</b>" }, pageUrl: "https://bloom.example/" };
  const config = { resendApiKey: "re_test", formEmailFrom: "Visual2Code <forms@example.test>", appUrl: "https://app.example" };
  {
    assert.equal(await forms.notifyOwner(project, row, { fetchImpl, config: { ...config, resendApiKey: undefined } }), false, "not set up: nothing sent");
    assert.equal(await forms.notifyOwner(project, row, { fetchImpl, config }), true);
    assert.equal(calls[0].url, "https://api.resend.com/emails");
    assert.equal(calls[0].auth, "Bearer re_test");
    assert.deepEqual(calls[0].body.to, ["owner@example.test"]);
    assert.equal(calls[0].body.reply_to, "ana@example.com", "replying answers the visitor");
    assert.match(calls[0].body.html, /Hi &lt;b&gt;there&lt;\/b&gt;/);
    assert.match(calls[0].body.subject, /New message from your site Bloom <Bakery>/);
    assert.equal(await forms.notifyOwner({ ...project, settings: { forms: { email: false } } }, row, { fetchImpl, config }), false, "turned off");
  }
});

test("adding a block starts an AI edit with the form's address in it", { skip }, async () => {
  const blocks = await import("../src/forms/blocks.js");
  const project = await projects.createProject(access, { name: "Cafe", stack: "react" });
  await assert.rejects(blocks.addBlock(access, project.id, { block: "contact" }), { status: 409 });
  await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default () => <h1>Cafe</h1>;\n", "src/index.css": "" } });
  await assert.rejects(blocks.addBlock(access, project.id, { block: "nope" }), { status: 400 });
  await assert.rejects(blocks.addBlock(access, project.id, { block: "whatsapp", options: { phone: "" } }), /needed/);
  await assert.rejects(blocks.addBlock(access, project.id, { block: "whatsapp", options: { phone: "12" } }), /country code/);
  const { job } = await blocks.addBlock(access, project.id, { block: "contact", options: { note: "phone number" } });
  const record = await prisma.generationJob.findUnique({ where: { id: job.id } });
  const token = (await prisma.project.findUnique({ where: { id: project.id } })).settings.forms.token;
  assert.match(record.input.prompt, new RegExp(`/forms/${token}`));
  assert.match(record.input.prompt, /phone number/);
  assert.ok(record.input.baseVersionId, "an edit of the newest version");
  await prisma.generationJob.update({ where: { id: job.id }, data: { status: "CANCELLED" } });
});

test("starting from a business: SEO details filled, a generation with the form address, only for a new project", { skip }, async () => {
  const { startFromBusiness } = await import("../src/projects/businessSite.js");
  const project = await projects.createProject(access, { name: "New site", stack: "react" });
  const { job } = await startFromBusiness(access, project.id, { name: "Bloom Bakery", kind: "restaurant", phone: "+92 42 1234567", address: "12 Mall Road, Lahore" });
  const saved = await prisma.project.findUnique({ where: { id: project.id } });
  assert.equal(saved.settings.seo.siteName, "Bloom Bakery");
  assert.equal(saved.settings.seo.businessType, "local_business");
  assert.equal(saved.settings.seo.address, "12 Mall Road, Lahore");
  const record = await prisma.generationJob.findUnique({ where: { id: job.id } });
  assert.match(record.input.prompt, new RegExp(`/forms/${saved.settings.forms.token}`));
  assert.equal(record.input.baseVersionId ?? null, null, "a fresh site");
  assert.equal(record.input.metadata.label, "New site for Bloom Bakery");
  await prisma.generationJob.update({ where: { id: job.id }, data: { status: "CANCELLED" } });
  await prisma.project.update({ where: { id: project.id }, data: { status: "READY" } });

  await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default () => null;\n", "src/index.css": "" } });
  await assert.rejects(startFromBusiness(access, project.id, { name: "Bloom" }), (e) => e.status === 409 && e.details?.code === "has_versions");
});

test("translating starts an AI edit of the newest version, and a whole-site translation sets the SEO language", { skip }, async () => {
  const { startTranslation } = await import("../src/projects/translate.js");
  const project = await projects.createProject(access, { name: "Translate", stack: "react" });
  await assert.rejects(startTranslation(access, project.id, { languages: ["ur"] }), (e) => e.status === 409);
  const v1 = await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default () => <h1>Hello</h1>;\n", "src/index.css": "" } });
  const { job } = await startTranslation(access, project.id, { mode: "replace", languages: ["ur"] });
  const record = await prisma.generationJob.findUnique({ where: { id: job.id } });
  assert.equal(record.input.baseVersionId, v1.id);
  assert.equal(record.input.metadata.label, "Translated into Urdu");
  assert.match(record.input.prompt, /into Urdu/);
  const saved = await prisma.project.findUnique({ where: { id: project.id } });
  assert.equal(saved.settings.seo.language, "ur");
  await prisma.generationJob.update({ where: { id: job.id }, data: { status: "CANCELLED" } });
  await prisma.project.update({ where: { id: project.id }, data: { status: "READY" } });
  await assert.rejects(startTranslation({ ...access, user: other }, project.id, { languages: ["ur"] }), (e) => e.status === 404);
});
