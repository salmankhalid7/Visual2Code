import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { FRAME } from "./figma.test.js";

const skip = process.env.RUN_INFRASTRUCTURE_INTEGRATION_TESTS !== "1" && "set RUN_INFRASTRUCTURE_INTEGRATION_TESTS=1";
let prisma, projects, figma, user, access;

before(async () => {
  if (skip) return;
  ({ prisma } = await import("../src/prisma.js"));
  projects = await import("../src/projects/projectService.js");
  figma = await import("../src/figma/figmaService.js");
  user = await prisma.user.create({ data: { clerkId: `user_figmatest_${randomUUID()}`, email: `figma-${randomUUID()}@example.com` } });
  access = { user, organizationId: null, role: null };
});
after(async () => {
  if (skip) return;
  await prisma.aiCredential.deleteMany({ where: { workspace: `u:${user.id}` } }).catch(() => {});
  await prisma.project.deleteMany({ where: { userId: user.id } }).catch(() => {});
  await prisma.user.deleteMany({ where: { id: user.id } }).catch(() => {});
  await prisma.$disconnect();
});

// A pretend Figma: answers the three calls an import makes.
function fakeFigma(seen) {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
  return async (url, init) => {
    seen.push({ url: String(url), token: init?.headers?.["X-Figma-Token"] });
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (init?.headers?.["X-Figma-Token"] === "figd_wrong_token_000000000") return json({ status: 403, err: "Invalid token" }, 403);
    if (String(url).includes("/files/KEY1234567890/nodes")) return json({ name: "Bakery", nodes: { "1:2": { document: FRAME } } });
    if (String(url).includes("/images/KEY1234567890")) return json({ images: { "1:2": "https://figma-alpha-api.s3.example/img.jpg" } });
    if (String(url).startsWith("https://figma-alpha-api.s3.example/")) return new Response(jpeg, { headers: { "Content-Type": "image/jpeg" } });
    return json({ err: "unexpected" }, 500);
  };
}

test("Figma import: token asked once, frames saved as pictures with their design facts", { skip }, async () => {
  const project = await projects.createProject(access, { name: "Figma", stack: "react" });
  const url = "https://www.figma.com/design/KEY1234567890/Bakery?node-id=1-2";
  const seen = [];
  const fetchImpl = fakeFigma(seen);

  await assert.rejects(figma.importFigma(access, project.id, { url }, { fetchImpl }), (e) => e.details?.code === "figma_token_needed");
  await assert.rejects(figma.importFigma(access, project.id, { url, token: "figd_wrong_token_000000000" }, { fetchImpl }), (e) => e.details?.code === "figma_token_needed");
  assert.equal((await figma.figmaStatus(access)).connected, false, "a wrong token isn't saved");

  const result = await figma.importFigma(access, project.id, { url, token: "figd_good_token_1234567890" }, { fetchImpl });
  assert.equal(result.fileName, "Bakery");
  assert.equal(result.assets.length, 1);
  assert.equal(result.assets[0].kind, "REFERENCE_IMAGE");
  assert.match(seen.find((s) => s.url.includes("/images/")).url, /format=jpg&scale=1\.00/);
  const row = await prisma.asset.findUnique({ where: { id: result.assets[0].id } });
  assert.equal(row.details.source, "figma");
  assert.match(row.details.text, /# Fresh bread daily/);
  assert.equal(row.label, "desktop");

  // Saved (encrypted) for next time, and not listed among AI keys.
  const status = await figma.figmaStatus(access);
  assert.equal(status.connected, true);
  const stored = await prisma.aiCredential.findFirst({ where: { workspace: `u:${user.id}`, provider: "figma" } });
  assert.ok(!stored.encryptedKey.includes("figd_good"));
  const { listCredentials } = await import("../src/ai/credentials.js");
  assert.equal((await listCredentials(access)).some((c) => c.provider === "figma"), false);
  seen.length = 0;
  await figma.importFigma(access, project.id, { url }, { fetchImpl });
  assert.equal(seen[0].token, "figd_good_token_1234567890", "the saved token is used");

  await figma.forgetFigmaToken(access);
  assert.equal((await figma.figmaStatus(access)).connected, false);
});
