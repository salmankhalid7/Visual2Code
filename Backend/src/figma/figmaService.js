import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { badRequest, conflict, httpError } from "../lib/httpError.js";
import { logger } from "../lib/logger.js";
import { can, Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { getCredentialCrypto, workspaceOf } from "../ai/credentials.js";
import { keyHint } from "../ai/credentialCrypto.js";
import { deleteStoredFile, saveFile } from "../storage/assetStorage.js";
import { findAccessibleProject, toPublicAsset } from "../projects/projectService.js";
import { describeFrame, FigmaError, frameText, parseFigmaUrl, pickFrames } from "./figmaDesign.js";

/**
 * Figma import: a Figma link becomes reference pictures (exported by Figma
 * itself) plus the design's exact words, colours and fonts, so the AI builds
 * it like from screenshots, only more precisely.
 *
 * Figma needs a personal access token (read-only is enough). It's kept for
 * the workspace, encrypted like AI keys (provider "figma"), or the server's
 * FIGMA_ACCESS_TOKEN is used.
 */

const log = logger.child({ component: "figma" });
const API = "https://api.figma.com/v1";
const PROVIDER = "figma";
const MAX_FRAMES = 3;
const MAX_ASSETS_PER_PROJECT = 50;
const tokenNeeded = (message) => httpError(400, message, { code: "figma_token_needed" });

async function figmaGet(path, token, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(`${API}${path}`, { headers: { "X-Figma-Token": token }, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw httpError(502, "Figma didn't answer. Try again in a moment.");
  }
  if (response.status === 403 || response.status === 401) throw tokenNeeded("Figma refused the access token, or it can't open this file. Check the token, and that your Figma account can see the file.");
  if (response.status === 404) throw httpError(404, "Figma couldn't find that file or frame. Check the link (Share → Copy link).");
  if (response.status === 429) throw httpError(429, "Figma is busy (too many requests). Try again in a minute.");
  if (!response.ok) throw httpError(502, `Figma answered with an error (${response.status}). Try again.`);
  const body = await response.json();
  if (body?.err) throw httpError(502, `Figma: ${body.err}`);
  return body;
}

function cleanToken(token) {
  const value = String(token ?? "").trim();
  if (value.length < 20 || value.length > 200 || !/^[\x21-\x7e]+$/.test(value)) {
    throw tokenNeeded("That doesn't look like a Figma access token. In Figma: Settings → Security → Personal access tokens → Generate new token.");
  }
  return value;
}

/** Whether a token is set up for this workspace (or on the server). */
export async function figmaStatus(access) {
  const row = await prisma.aiCredential.findUnique({
    where: { workspace_provider: { workspace: workspaceOf(access).workspace, provider: PROVIDER } },
    select: { keyHint: true },
  });
  return { connected: Boolean(row) || Boolean(env.figmaAccessToken), keyHint: row?.keyHint ?? null, server: !row && Boolean(env.figmaAccessToken) };
}

async function savedToken(access) {
  const scope = workspaceOf(access);
  const row = await prisma.aiCredential.findUnique({ where: { workspace_provider: { workspace: scope.workspace, provider: PROVIDER } } });
  if (!row) return null;
  return getCredentialCrypto().decrypt(row.encryptedKey, { workspace: scope.workspace, provider: PROVIDER });
}

async function rememberToken(access, token) {
  const crypto = getCredentialCrypto();
  if (!crypto.enabled || !can(access, Permission.AI_KEYS_MANAGE)) return false;
  const scope = workspaceOf(access);
  const encryptedKey = crypto.encrypt(token, { workspace: scope.workspace, provider: PROVIDER });
  await prisma.aiCredential.upsert({
    where: { workspace_provider: { workspace: scope.workspace, provider: PROVIDER } },
    create: { workspace: scope.workspace, provider: PROVIDER, userId: scope.userId, organizationId: scope.organizationId, encryptedKey, keyHint: keyHint(token), addedById: access.user.id, lastVerifiedAt: new Date() },
    update: { encryptedKey, keyHint: keyHint(token), addedById: access.user.id, lastVerifiedAt: new Date() },
  });
  return true;
}

export async function forgetFigmaToken(access) {
  if (!can(access, Permission.AI_KEYS_MANAGE)) throw httpError(403, "Only workspace admins can remove the Figma token.");
  await prisma.aiCredential.deleteMany({ where: { workspace: workspaceOf(access).workspace, provider: PROVIDER } });
}

/**
 * Imports frames from a Figma link ({ url, token?, remember? }) as reference
 * pictures with their design facts. Returns { fileName, frames, assets }.
 */
export async function importFigma(access, projectId, body, { fetchImpl = fetch } = {}) {
  await findAccessibleProject(access, projectId, Permission.PROJECT_EDIT);
  let link;
  try {
    link = parseFigmaUrl(body?.url);
  } catch (error) {
    if (error instanceof FigmaError) throw badRequest(error.message);
    throw error;
  }
  const given = body?.token ? cleanToken(body.token) : null;
  const token = given ?? (await savedToken(access)) ?? env.figmaAccessToken;
  if (!token) throw tokenNeeded("Connect Figma once: paste a personal access token (Figma → Settings → Security → Personal access tokens).");

  const count = await prisma.asset.count({ where: { projectId } });
  if (count + 1 > MAX_ASSETS_PER_PROJECT) throw conflict(`A project can hold at most ${MAX_ASSETS_PER_PROJECT} files. Delete some you no longer need first.`);

  // The frames and their contents.
  let fileName;
  let nodes;
  if (link.nodeId) {
    const data = await figmaGet(`/files/${link.fileKey}/nodes?ids=${encodeURIComponent(link.nodeId)}`, token, fetchImpl);
    fileName = data.name ?? "Figma design";
    const node = data.nodes?.[link.nodeId]?.document;
    if (!node) throw httpError(404, "Figma couldn't find that frame. Copy the link again with the frame selected.");
    // A whole page (canvas) was linked: take its top frames.
    if (node.type === "CANVAS") {
      const ids = pickFrames({ children: [node] }, { max: MAX_FRAMES }).map((f) => f.id);
      if (!ids.length) throw httpError(422, "That Figma page has no frames to import.");
      const more = await figmaGet(`/files/${link.fileKey}/nodes?ids=${encodeURIComponent(ids.join(","))}`, token, fetchImpl);
      nodes = ids.map((id) => more.nodes?.[id]?.document).filter(Boolean);
    } else nodes = [node];
  } else {
    const file = await figmaGet(`/files/${link.fileKey}?depth=2`, token, fetchImpl);
    fileName = file.name ?? "Figma design";
    const ids = pickFrames(file.document, { max: MAX_FRAMES }).map((f) => f.id);
    if (!ids.length) throw httpError(422, "This Figma file has no frames to import. Select a frame in Figma and copy its link.");
    const data = await figmaGet(`/files/${link.fileKey}/nodes?ids=${encodeURIComponent(ids.join(","))}`, token, fetchImpl);
    nodes = ids.map((id) => data.nodes?.[id]?.document).filter(Boolean);
  }
  const frames = nodes.slice(0, Math.min(MAX_FRAMES, MAX_ASSETS_PER_PROJECT - count)).map((node) => ({ id: node.id, ...describeFrame(node) }));

  // Pictures, exported by Figma, at a size the AI can read (≤1440 wide, ≤6000 tall).
  const pictures = [];
  for (const frame of frames) {
    const scale = Math.max(0.1, Math.min(2, 1440 / Math.max(1, frame.width), 6000 / Math.max(1, frame.height)));
    const images = await figmaGet(`/images/${link.fileKey}?ids=${encodeURIComponent(frame.id)}&format=jpg&scale=${scale.toFixed(2)}`, token, fetchImpl);
    const address = images.images?.[frame.id];
    if (!address) throw httpError(422, `Figma couldn't export the frame "${frame.name}" (is it empty?).`);
    let response;
    try {
      response = await fetchImpl(address, { signal: AbortSignal.timeout(60_000) });
    } catch {
      throw httpError(502, "Downloading the picture from Figma failed. Try again.");
    }
    if (!response.ok) throw httpError(502, "Downloading the picture from Figma failed. Try again.");
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > 15 * 1024 * 1024) throw httpError(413, `The frame "${frame.name}" is too big. Import a smaller frame.`);
    pictures.push({ frame, buffer, scale });
  }

  const remembered = given && body?.remember !== false ? await rememberToken(access, given).catch((error) => {
    log.warn("Couldn't save the Figma token", { error: error?.message });
    return false;
  }) : false;

  const saved = [];
  try {
    const created = [];
    for (const { frame, buffer, scale } of pictures) {
      const stored = await saveFile({ projectId, buffer, ext: "jpg" });
      saved.push(stored.storageKey);
      created.push(await prisma.asset.create({
        data: {
          ...stored,
          mimeType: "image/jpeg",
          kind: "REFERENCE_IMAGE",
          projectId,
          userId: access.user.id,
          originalName: `${frame.name}.jpg`.replace(/[^\w .()-]/g, "_").slice(0, 120),
          label: frame.viewport,
          details: {
            source: "figma",
            fileKey: link.fileKey,
            nodeId: frame.id,
            fileName,
            frameName: frame.name,
            viewport: frame.viewport,
            width: Math.round(frame.width * scale),
            height: Math.round(frame.height * scale),
            colors: frame.colors,
            fonts: frame.fonts,
            text: frameText(fileName, frame),
            importedAt: new Date().toISOString(),
          },
        },
      }));
    }
    await recordAudit(access, AuditAction.ASSET_UPLOADED, {
      projectId, targetType: "asset", targetId: created[0]?.id, metadata: { kind: "FIGMA", fileKey: link.fileKey, pictures: created.length },
    });
    return {
      fileName,
      tokenSaved: remembered,
      frames: frames.map((f) => ({ name: f.name, width: f.width, height: f.height, viewport: f.viewport, colors: f.colors, fonts: f.fonts.map((x) => x.family) })),
      assets: created.map(toPublicAsset),
    };
  } catch (error) {
    await prisma.asset.deleteMany({ where: { storageKey: { in: saved } } }).catch(() => {});
    await Promise.all(saved.map((key) => deleteStoredFile(key).catch(() => {})));
    throw error;
  }
}
