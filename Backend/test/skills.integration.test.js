// The Skills page's API through the real routes, sign-in and database.
// Opt in with RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 (it uses the database in .env).
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS === "1" ? false : "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1 to run";
let prisma;
let skills;
let user;
let other;
let server;
let baseUrl;
let clerk;

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  skills = await import("../src/skills/skillService.js");
  user = await prisma.user.create({ data: { clerkId: `user_skills_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  other = await prisma.user.create({ data: { clerkId: `user_skills_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  const { createApp } = await import("../src/app.js");
  const { createTestClerk } = await import("./helpers/clerkTokens.js");
  clerk = await createTestClerk();
  const app = createApp({ clerkOptions: clerk.middlewareOptions, rateLimiter: { check: async () => ({ allowed: true }) } });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (skip) return;
  server?.closeAllConnections();
  server?.close();
  await prisma.user.deleteMany({ where: { id: { in: [user.id, other.id] } } });
  await (await import("../src/queues/generationQueue.js")).closeGenerationQueue();
  await (await import("../src/redis/connection.js")).closeRedis();
  await prisma.$disconnect();
});

const api = (who) => async (method, path, body) => {
  const response = await fetch(`${baseUrl}/skills${path}`, {
    method,
    headers: { Authorization: `Bearer ${clerk.sessionToken(who.clerkId)}`, Origin: "http://localhost:3001", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
};

const PASTED = "---\nname: House Style\ndescription: Use on every page for our colours and tone.\n---\n\n# House style\n\nButtons are rounded and dark green. Headlines are short and friendly.";

test("add, read, switch off and remove skills; each workspace sees only its own", { skip }, async () => {
  const me = api(user);
  const start = await me("GET", "/");
  assert.equal(start.status, 200);
  assert.deepEqual(start.body.data.skills, []);
  assert.equal(start.body.data.canManage, true);
  assert.ok(start.body.data.catalog.some((entry) => entry.id === "ui-ux-pro-max"));

  const mobile = await me("POST", "/", { id: "mobile-first" });
  assert.equal(mobile.status, 201);
  assert.equal(mobile.body.data.name, "mobile-first");
  assert.equal(mobile.body.data.enabled, true);
  assert.equal(mobile.body.data.source, "recommended");
  assert.equal((await me("POST", "/", { id: "mobile-first" })).status, 409, "no doubles");
  assert.equal((await me("POST", "/", { id: "nope" })).status, 400);

  const pasted = await me("POST", "/", { text: PASTED });
  assert.equal(pasted.status, 201);
  assert.equal(pasted.body.data.title, "House Style");
  assert.equal((await me("POST", "/", { text: "not a skill" })).status, 422);

  const full = await me("GET", `/${pasted.body.data.id}`);
  assert.match(full.body.data.instructions, /dark green/);

  const off = await me("PATCH", `/${mobile.body.data.id}`, { enabled: false });
  assert.equal(off.body.data.enabled, false);
  assert.deepEqual((await skills.activeSkillsFor({ userId: user.id, organizationId: null, settings: {} }, user.id)).map((s) => s.name), ["house-style"]);

  // Someone else's workspace: nothing to see or change.
  const them = api(other);
  assert.deepEqual((await them("GET", "/")).body.data.skills, []);
  assert.equal((await them("PATCH", `/${pasted.body.data.id}`, { enabled: false })).status, 404);
  assert.equal((await them("DELETE", `/${pasted.body.data.id}`)).status, 404);

  assert.equal((await me("DELETE", `/${pasted.body.data.id}`)).status, 204);
  assert.deepEqual((await me("GET", "/")).body.data.skills.map((s) => s.name), ["mobile-first"]);
});

test("at most 8 skills on at once", { skip }, async () => {
  const access = { user: other, organizationId: null, role: null, request: {} };
  const ids = ["accessible", "mobile-first", "sales-copy", "seo-ready", "fast-pages", "subtle-motion"];
  for (const id of ids) await skills.addRecommended(access, { id });
  for (let i = 0; i < 3; i += 1) {
    await skills.addPasted(access, { text: PASTED.replace("House Style", `House Style ${i}`) });
  }
  const list = await skills.listSkills(access);
  assert.equal(list.skills.filter((s) => s.enabled).length, 8, "the ninth starts off");
  const ninth = list.skills.find((s) => !s.enabled);
  await assert.rejects(skills.updateSkill(access, ninth.id, { enabled: true }), (e) => e.status === 409);
});

test("team members can look but only admins change a team's skills", { skip }, async () => {
  const member = { user, organizationId: randomUUID(), role: "org:member", request: {} };
  const list = await skills.listSkills(member);
  assert.equal(list.canManage, false);
  await assert.rejects(skills.addRecommended(member, { id: "seo-ready" }), (e) => e.status === 403);
  await assert.rejects(skills.addPasted(member, { text: PASTED }), (e) => e.status === 403);
});

test("skills per project, one-build skills, editing and improving", { skip }, async () => {
  const access = { user, organizationId: null, role: null, request: {} };
  const projects = await import("../src/projects/projectService.js");
  const project = await projects.createProject(access, { name: "Cafe", stack: "react" });
  try {
    const seo = await skills.addRecommended(access, { id: "seo-ready" });
    const motion = await skills.addRecommended(access, { id: "subtle-motion" });
    await skills.updateSkill(access, motion.id, { enabled: false });
    const load = async () => prisma.project.findUnique({ where: { id: project.id } });
    const names = async (extra) => (await skills.activeSkillsFor(await load(), user.id, extra)).map((s) => `${s.name}${s.oneBuild ? "*" : ""}`);
    assert.ok((await names()).includes("seo-ready"));

    // Off for this project only; motion on for this project only.
    let state = await skills.setProjectSkill(access, project.id, { skillId: seo.id, use: false });
    assert.equal(state.skills.find((s) => s.id === seo.id).active, false);
    await skills.setProjectSkill(access, project.id, { skillId: motion.id, use: true });
    assert.ok(!(await names()).includes("seo-ready"));
    assert.ok((await names()).includes("subtle-motion"));
    // Back to the workspace's setting.
    state = await skills.setProjectSkill(access, project.id, { skillId: seo.id, use: null });
    assert.equal(state.skills.find((s) => s.id === seo.id).projectSetting, null);
    assert.ok((await names()).includes("seo-ready"));
    await assert.rejects(skills.setProjectSkill(access, project.id, { skillId: randomUUID(), use: true }), (e) => e.status === 404);

    // One build: a library skill that's off, first in line.
    await skills.setProjectSkill(access, project.id, { skillId: motion.id, use: null });
    assert.equal((await names([motion.id]))[0], "subtle-motion*");
    assert.ok(!(await names([randomUUID()])).some((n) => n.endsWith("*")), "unknown IDs are ignored");

    // Editing keeps the skill, marks it edited and re-checks it.
    const full = await skills.getSkill(access, seo.id);
    const edited = await skills.editSkill(access, seo.id, { text: full.markdown.replace("One clear h1", "Exactly one h1") + "\nAdd gtag( analytics." });
    assert.equal(edited.source, "edited");
    assert.match(edited.instructions, /Exactly one h1/);
    assert.deepEqual(edited.warnings.map((w) => w.id), ["tracking"]);

    // Improving: the AI's answer is returned, not saved.
    const fake = { name: "fake", generate: async () => ({ text: "```md\n---\nname: seo-ready\ndescription: Better.\n---\n\n- Exactly one h1 per page, with the main topic.\n```", model: "fake-1", usage: {} }) };
    const better = await skills.improveSkill(access, { text: full.markdown, ai: { provider: "mock" } }, { connected: {}, makeProvider: async () => fake });
    assert.equal(better.description, "Better.");
    assert.match(better.text, /^---\nname: seo-ready/);
    assert.equal((await skills.getSkill(access, seo.id)).description, edited.description);
  } finally {
    await prisma.project.delete({ where: { id: project.id } });
    await prisma.skill.deleteMany({ where: { workspace: `u:${user.id}` } });
  }
});

test("a skill from a website, and checking a version against its skills", { skip }, async () => {
  const access = { user, organizationId: null, role: null, request: {} };
  const ai = await import("../src/skills/skillAi.js");
  const projects = await import("../src/projects/projectService.js");
  const versions = await import("../src/projects/versionStore.js");

  // From a website: the demo AI writes a style skill; nothing is saved until added.
  const jpeg = Buffer.from("ffd8ffe000", "hex");
  const capture = async (url, options) => {
    assert.equal(options.withStyles, true);
    return { url: "https://calm.example.com/", finalUrl: "https://calm.example.com/", title: "Calm", text: "Hello", styles: { fonts: [] }, shots: [{ viewport: "desktop", jpeg }, { viewport: "mobile", jpeg }] };
  };
  const made = await ai.skillFromWebsite(access, { url: "calm.example.com", ai: { provider: "mock" } }, { connected: {}, capture, findBrowser: () => "/chromium" });
  assert.equal(made.name, "calm-editorial");
  assert.equal(made.url, "https://calm.example.com/");
  assert.equal(await prisma.skill.count({ where: { workspace: `u:${user.id}` } }), 0);
  await assert.rejects(ai.skillFromWebsite(access, { url: "x" }, { findBrowser: () => null }), (e) => e.status === 503);
  const saved = await skills.addPasted(access, { text: made.text, websiteUrl: made.url });
  assert.equal(saved.source, "website");
  assert.equal(saved.sourceUrl, "https://calm.example.com/");

  // Checking: against the skills the version was built with, kept on the version.
  const seo = await skills.addRecommended(access, { id: "seo-ready" });
  const project = await projects.createProject(access, { name: "Calm", stack: "react" });
  try {
    await assert.rejects(ai.checkSkills(access, project.id, {}, { screenshots: async () => [] }), (e) => e.status === 404);
    const v1 = await versions.createProjectVersion({
      projectId: project.id,
      source: "MANUAL_EDIT",
      files: { "src/App.jsx": "export default () => <h1>Hi</h1>;\n", "src/index.css": "" },
      meta: { skills: [{ name: "seo-ready", title: "SEO-ready", oneBuild: false }, { name: "calm-editorial", title: "Calm Editorial", oneBuild: true }] },
    });
    const first = await ai.checkSkills(access, project.id, { ai: { provider: "mock" } }, { connected: {}, screenshots: async () => [] });
    assert.equal(first.versionId, v1.id);
    assert.equal(first.cached, false);
    assert.deepEqual(first.results.map((r) => [r.skill, r.verdict]), [["seo-ready", "mostly"], ["calm-editorial", "follows"]]);
    assert.ok(first.results[0].problems.every((p) => p.title && p.prompt));
    const again = await ai.checkSkills(access, project.id, {}, { screenshots: async () => { throw new Error("not called"); } });
    assert.equal(again.cached, true);

    // A version without skills is checked against the project's own.
    await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default () => <h1>Hi</h1>;\n", "src/index.css": "" } });
    await skills.updateSkill(access, saved.id, { enabled: false });
    const plain = await ai.checkSkills(access, project.id, { ai: { provider: "mock" } }, { connected: {}, screenshots: async () => [] });
    assert.deepEqual(plain.results.map((r) => r.skill), ["seo-ready"]);
    await skills.updateSkill(access, seo.id, { enabled: false });
    await assert.rejects(ai.checkSkills(access, project.id, { refresh: true, ai: { provider: "mock" } }, { connected: {}, screenshots: async () => [] }), (e) => e.status === 409);
  } finally {
    await prisma.project.delete({ where: { id: project.id } });
    await prisma.skill.deleteMany({ where: { workspace: `u:${user.id}` } });
  }
});

test("“Try it”: a build with one skill marks the new version to compare", { skip }, async () => {
  const access = { user, organizationId: null, role: null, request: {} };
  const projects = await import("../src/projects/projectService.js");
  const versions = await import("../src/projects/versionStore.js");
  const { processGenerationJob } = await import("../src/jobs/generationProcessor.js");
  const motion = await skills.addRecommended(access, { id: "subtle-motion" });
  await skills.updateSkill(access, motion.id, { enabled: false });
  const project = await projects.createProject(access, { name: "Trial", stack: "react" });
  try {
    const v1 = await versions.createProjectVersion({ projectId: project.id, source: "MANUAL_EDIT", files: { "src/App.jsx": "export default function App() { return <h1>Hi</h1>; }\n", "src/index.css": "" } });
    const id = randomUUID();
    await prisma.generationJob.create({
      data: {
        id,
        idempotencyKey: `trial-${id}`,
        userId: user.id,
        projectId: project.id,
        input: { prompt: "Restyle with the skill", baseVersionId: v1.id, ai: { provider: "mock", model: "mock", keySource: "demo" }, skillIds: [motion.id], metadata: { label: "Tried the skill: Subtle Motion", trySkillId: motion.id } },
      },
    });
    await processGenerationJob({ data: { jobId: id }, updateProgress: async () => {}, attemptsMade: 0 });
    const latest = await prisma.projectVersion.findFirst({ where: { projectId: project.id }, orderBy: { number: "desc" } });
    assert.equal(latest.number, 2);
    assert.equal(latest.prompt, "Tried the skill: Subtle Motion");
    assert.deepEqual(latest.meta.trial, { skillId: motion.id, name: "subtle-motion", title: latest.meta.trial.title, beforeVersionId: v1.id });
    assert.ok(latest.meta.skills.some((s) => s.name === "subtle-motion" && s.oneBuild));
  } finally {
    await prisma.project.delete({ where: { id: project.id } });
    await prisma.skill.deleteMany({ where: { workspace: `u:${user.id}` } });
  }
});

test("slow skill AI work runs in the background: 202, then the result for its owner only", { skip }, async () => {
  const me = api(user);
  const started = await me("POST", "/improve", { text: PASTED, ai: { provider: "mock" } });
  assert.equal(started.status, 202);
  assert.equal(started.body.data.status, "running");
  let state;
  for (let i = 0; i < 40; i++) {
    state = await me("GET", `/tasks/${started.body.data.taskId}`);
    if (state.body.data.status !== "running") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(state.status, 200);
  assert.equal(state.body.data.status, "done");
  assert.match(state.body.data.data.text, /dark green/);
  assert.equal((await api(other)("GET", `/tasks/${started.body.data.taskId}`)).status, 404, "another person can't read it");

  // A failure arrives as the task's error, with the app's message.
  const bad = await me("POST", "/improve", { text: "short" });
  let failed;
  for (let i = 0; i < 40; i++) {
    failed = (await me("GET", `/tasks/${bad.body.data.taskId}`)).body.data;
    if (failed.status !== "running") break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(failed.status, "failed");
  assert.equal(failed.error.status, 400);
  assert.match(failed.error.message, /Write or paste a skill first/);
});

test("packs, export and my taste through the real routes", { skip }, async () => {
  const me = await prisma.user.create({ data: { clerkId: `user_skills_${randomUUID()}`, email: `${randomUUID()}@example.test` } });
  const access = { user: me, organizationId: null, role: null, request: {} };
  const call = api(me);
  const projects = await import("../src/projects/projectService.js");
  const versions = await import("../src/projects/versionStore.js");
  const project = await projects.createProject(access, { name: "Taste", stack: "react" });
  const raw = (path) => fetch(`${baseUrl}/skills${path}`, { headers: { Authorization: `Bearer ${clerk.sessionToken(me.clerkId)}`, Origin: "http://localhost:3001" } });
  try {
    // A pack adds its skills and switches them on for the workspace.
    const used = await call("POST", "/packs/restaurant", {});
    assert.equal(used.status, 200);
    const on = used.body.data.skills.filter((s) => s.enabled).map((s) => s.catalogId).sort();
    assert.deepEqual(on, ["accessible", "mobile-first", "restaurant-site", "seo-ready"]);
    assert.ok(used.body.data.packs.length >= 5);
    // Another pack: its site type replaces the first; shared skills aren't added twice.
    const saas = await call("POST", "/packs/saas", {});
    const byCatalog = Object.fromEntries(saas.body.data.skills.map((s) => [s.catalogId, s.enabled]));
    assert.equal(byCatalog["restaurant-site"], false);
    assert.equal(byCatalog["saas-landing"], true);
    assert.equal(saas.body.data.skills.filter((s) => s.catalogId === "accessible").length, 1);
    assert.equal((await call("POST", "/packs/nope", {})).status, 404);

    // For one project only: the workspace stays as it was.
    const forProject = await call("POST", "/packs/portfolio", { projectId: project.id });
    assert.equal(forProject.status, 200);
    const active = forProject.body.data.skills.filter((s) => s.active).map((s) => s.catalogId);
    assert.ok(active.includes("portfolio-site") && !active.includes("saas-landing"));
    const workspaceNow = (await call("GET", "/")).body.data.skills;
    assert.equal(workspaceNow.find((s) => s.catalogId === "portfolio-site").enabled, false);
    assert.equal(workspaceNow.find((s) => s.catalogId === "saas-landing").enabled, true);
    assert.equal((await api(other)("POST", "/packs/portfolio", { projectId: project.id })).status, 404, "not someone else's project");

    // Export: one SKILL.md, or all as a zip.
    const one = await raw(`/${workspaceNow[0].id}/download`);
    assert.equal(one.status, 200);
    assert.match(one.headers.get("content-disposition"), /\.SKILL\.md"/);
    assert.match(await one.text(), /^---\nname: /);
    const zip = await raw("/export");
    assert.equal(zip.headers.get("content-type"), "application/zip");
    const bytes = Buffer.from(await zip.arrayBuffer());
    assert.equal(bytes.subarray(0, 2).toString(), "PK");
    assert.ok(bytes.includes(Buffer.from("skills/saas-landing-page/SKILL.md")));
    assert.ok(bytes.includes(Buffer.from("skills/README.md")));
    assert.equal((await api(other)("GET", `/${workspaceNow[0].id}/download`)).status, 404);

    // My taste: not ready until there are a few changes.
    const empty = await call("GET", "/my-taste");
    assert.deepEqual([empty.body.data.ready, empty.body.data.skill], [false, null]);
    let parent = await versions.createProjectVersion({ projectId: project.id, source: "GENERATION", createdById: me.id, files: { "src/App.jsx": "export default () => <h1>Hi</h1>;\n", "src/index.css": ".btn { border-radius: 4px; }\n" } });
    for (const radius of [12, 16]) {
      parent = await versions.createProjectVersion({ projectId: project.id, parentId: parent.id, source: "MANUAL_EDIT", createdById: me.id, files: { "src/App.jsx": "export default () => <h1>Hi</h1>;\n", "src/index.css": `.btn { border-radius: ${radius}px; }\n` } });
    }
    await versions.createProjectVersion({ projectId: project.id, parentId: parent.id, source: "CHAT_EDIT", prompt: "Make the buttons rounder and add more space", createdById: me.id, files: { "src/App.jsx": "x", "src/index.css": "" } });
    await versions.createProjectVersion({ projectId: project.id, parentId: parent.id, source: "CHAT_EDIT", prompt: "Try the calm skill", createdById: me.id, meta: { trial: { skillId: "x" } }, files: { "src/App.jsx": "x", "src/index.css": "" } });
    const ready = (await call("GET", "/my-taste")).body.data;
    assert.deepEqual([ready.edits, ready.prompts, ready.ready], [2, 1, true], "a Try it build isn't the person's taste");

    const started = await call("POST", "/my-taste", { ai: { provider: "mock" } });
    assert.equal(started.status, 202);
    let state;
    for (let i = 0; i < 50; i++) {
      state = (await call("GET", `/tasks/${started.body.data.taskId}`)).body.data;
      if (state.status !== "running") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(state.status, "done", JSON.stringify(state.error));
    assert.equal(state.data.name, "my-taste");
    assert.deepEqual([state.data.edits, state.data.prompts, state.data.projects, state.data.existingId], [2, 1, 1, null]);
    assert.equal(await prisma.skill.count({ where: { workspace: `u:${me.id}`, source: "taste" } }), 0, "nothing saved before review");

    const saved = await call("PUT", "/my-taste", { text: state.data.text });
    assert.equal(saved.status, 201);
    assert.equal(saved.body.data.source, "taste");
    assert.equal(saved.body.data.title, "My Taste");
    const status = (await call("GET", "/my-taste")).body.data;
    assert.equal(status.skill.id, saved.body.data.id);
    assert.equal(status.newSince, 0);
    // Learning again replaces it; editing by hand keeps it a taste skill.
    const again = await call("PUT", "/my-taste", { text: state.data.text.replace("16px rounded", "20px rounded") });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.id, saved.body.data.id);
    const edited = await call("PUT", `/${saved.body.data.id}`, { text: state.data.text });
    assert.equal(edited.body.data.source, "taste");
    assert.equal(await prisma.skill.count({ where: { workspace: `u:${me.id}`, source: "taste" } }), 1);
  } finally {
    await prisma.project.delete({ where: { id: project.id } }).catch(() => {});
    await prisma.user.delete({ where: { id: me.id } });
  }
});
