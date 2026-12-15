import { prisma } from "../prisma.js";
import { env } from "../env.js";
import { badRequest, httpError, notFound } from "../lib/httpError.js";
import { assertCan, Permission } from "../auth/permissions.js";
import { AuditAction, recordAudit } from "../audit/auditLog.js";
import { catalogEntry } from "./catalog.js";
import { createCredentialCrypto, keyHint, parseMasterKey } from "./credentialCrypto.js";
import { verifyProviderKey } from "./verifyKey.js";

/**
 * A workspace's own AI provider keys ("bring your own key"). Keys are
 * encrypted at rest and never leave the server: the API returns only which
 * providers are connected and a hint like "sk-…a1b2".
 */

let crypto;
export function getCredentialCrypto(config = env) {
  crypto ??= createCredentialCrypto({
    current: parseMasterKey(config.aiKeysEncryptionKey),
    previous: [parseMasterKey(config.aiKeysEncryptionKeyPrevious)].filter(Boolean),
  });
  return crypto;
}

/** Which workspace a request acts in, as stored on AiCredential rows. */
export function workspaceOf(access) {
  return access.organizationId
    ? { workspace: `o:${access.organizationId}`, organizationId: access.organizationId, userId: null }
    : { workspace: `u:${access.user.id}`, organizationId: null, userId: access.user.id };
}

function publicCredential(row) {
  return {
    provider: row.provider,
    keyHint: row.keyHint,
    addedBy: row.addedBy ? { name: row.addedBy.name, email: row.addedBy.email } : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastVerifiedAt: row.lastVerifiedAt,
    lastUsedAt: row.lastUsedAt,
  };
}

/** The workspace's connected keys (metadata only). Any member may see these. */
export async function listCredentials(access) {
  const rows = await prisma.aiCredential.findMany({
    // The Figma token lives here too (src/figma/), but isn't an AI key.
    where: { workspace: workspaceOf(access).workspace, provider: { not: "figma" } },
    orderBy: { provider: "asc" },
    include: { addedBy: { select: { name: true, email: true } } },
  });
  return rows.map(publicCredential);
}

/** provider -> credential id, for resolving generations. */
export async function workspaceCredentialIds(access) {
  const rows = await prisma.aiCredential.findMany({
    where: { workspace: workspaceOf(access).workspace, provider: { not: "figma" } },
    select: { id: true, provider: true, keyHint: true },
  });
  const connected = new Map(rows.map((row) => [row.provider, { credentialId: row.id, keyHint: row.keyHint }]));
  // The person's own ChatGPT plan, when they connected it (it's theirs, not the workspace's).
  const { chatgptConnectionEntry } = await import("./chatgpt/chatgptService.js");
  const chatgpt = await chatgptConnectionEntry(access);
  if (chatgpt) connected.set("chatgpt", chatgpt);
  return connected;
}

function requireProvider(provider) {
  // ChatGPT plans connect by signing in (src/ai/chatgpt/), never with a key.
  if (provider === "chatgpt") throw badRequest("ChatGPT plans connect with \"Connect ChatGPT\", not an API key.");
  const entry = catalogEntry(provider);
  if (!entry) throw notFound("Unknown AI provider");
  return entry;
}

function cleanKey(apiKey) {
  if (typeof apiKey !== "string") throw badRequest("Paste your API key");
  const key = apiKey.trim();
  // Real keys are one line of printable characters; anything else is a paste mistake.
  if (key.length < 16 || key.length > 512 || !/^[\x21-\x7e]+$/.test(key)) {
    throw badRequest("That doesn't look like a complete API key. Copy it again from the provider's site.");
  }
  return key;
}

/** Checks a key with the provider, then stores it encrypted (replacing any previous one). */
export async function saveCredential(access, provider, body, { verify = verifyProviderKey } = {}) {
  assertCan(access, Permission.AI_KEYS_MANAGE);
  const entry = requireProvider(provider);
  const crypto = getCredentialCrypto();
  if (!crypto.enabled) throw httpError(503, "Saving AI keys isn't set up on this server yet");
  const apiKey = cleanKey(body?.apiKey);

  await verify(provider, apiKey);

  const scope = workspaceOf(access);
  const encryptedKey = crypto.encrypt(apiKey, { workspace: scope.workspace, provider });
  const now = new Date();
  const existing = await prisma.aiCredential.findUnique({
    where: { workspace_provider: { workspace: scope.workspace, provider } },
    select: { id: true },
  });
  const row = await prisma.aiCredential.upsert({
    where: { workspace_provider: { workspace: scope.workspace, provider } },
    create: {
      workspace: scope.workspace,
      provider,
      userId: scope.userId,
      organizationId: scope.organizationId,
      encryptedKey,
      keyHint: keyHint(apiKey),
      addedById: access.user.id,
      lastVerifiedAt: now,
    },
    update: { encryptedKey, keyHint: keyHint(apiKey), addedById: access.user.id, lastVerifiedAt: now },
    include: { addedBy: { select: { name: true, email: true } } },
  });
  await recordAudit(access, existing ? AuditAction.AI_KEY_REPLACED : AuditAction.AI_KEY_CONNECTED, {
    targetType: "ai_provider",
    targetId: provider,
    metadata: { provider: entry.label, keyHint: row.keyHint },
  });
  return publicCredential(row);
}

/** Re-checks the stored key with the provider. */
export async function testCredential(access, provider, { verify = verifyProviderKey } = {}) {
  assertCan(access, Permission.AI_KEYS_MANAGE);
  requireProvider(provider);
  const scope = workspaceOf(access);
  const row = await prisma.aiCredential.findUnique({ where: { workspace_provider: { workspace: scope.workspace, provider } } });
  if (!row) throw notFound("No key is connected for this AI");
  const apiKey = getCredentialCrypto().decrypt(row.encryptedKey, { workspace: scope.workspace, provider });
  await verify(provider, apiKey);
  const updated = await prisma.aiCredential.update({
    where: { id: row.id },
    data: { lastVerifiedAt: new Date() },
    include: { addedBy: { select: { name: true, email: true } } },
  });
  return publicCredential(updated);
}

export async function deleteCredential(access, provider) {
  assertCan(access, Permission.AI_KEYS_MANAGE);
  const entry = requireProvider(provider);
  const scope = workspaceOf(access);
  const { count } = await prisma.aiCredential.deleteMany({ where: { workspace: scope.workspace, provider } });
  if (count === 0) throw notFound("No key is connected for this AI");
  await recordAudit(access, AuditAction.AI_KEY_REMOVED, {
    targetType: "ai_provider",
    targetId: provider,
    metadata: { provider: entry.label },
  });
}

/**
 * The decrypted key of a credential, for the worker running a job. Returns
 * null if it was removed since the job started. Marks it used.
 */
export async function loadCredentialKey(credentialId) {
  const row = await prisma.aiCredential.findUnique({ where: { id: credentialId } });
  if (!row) return null;
  const apiKey = getCredentialCrypto().decrypt(row.encryptedKey, { workspace: row.workspace, provider: row.provider });
  await prisma.aiCredential.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } }).catch(() => {});
  return { apiKey, provider: row.provider };
}
