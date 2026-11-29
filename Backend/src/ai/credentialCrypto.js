import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Encrypts users' AI provider keys at rest with AES-256-GCM.
 *
 * - The master key comes from AI_KEYS_ENCRYPTION_KEY (32 random bytes,
 *   base64) and never touches the database. Generate one with:
 *     node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 * - Each value gets a fresh random 12-byte IV; GCM's tag detects tampering.
 * - The ciphertext is bound to its row (workspace + provider) as associated
 *   data, so a stored key copied onto another workspace's row won't decrypt.
 * - Stored as "v1.<keyId>.<iv>.<tag>.<ciphertext>" (base64url parts). keyId
 *   names the master key; to rotate, put the new key in
 *   AI_KEYS_ENCRYPTION_KEY and the old one in AI_KEYS_ENCRYPTION_KEY_PREVIOUS
 *   so existing values still decrypt (re-saved keys use the new one).
 */

const ALGORITHM = "aes-256-gcm";

export class CredentialCryptoError extends Error {
  constructor(message) {
    super(message);
    this.name = "CredentialCryptoError";
  }
}

/** Parses a base64 master key; returns null when unset, throws when malformed. */
export function parseMasterKey(base64) {
  if (!base64) return null;
  const key = Buffer.from(base64, "base64");
  if (key.length !== 32) {
    throw new CredentialCryptoError("AI_KEYS_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
  }
  return key;
}

/** A short, stable, non-secret id for a master key (first bytes of its hash). */
function keyId(key) {
  return createHash("sha256").update(key).digest("base64url").slice(0, 8);
}

function associatedData(context) {
  return Buffer.from(`visual2code:ai-credential:${context.workspace}:${context.provider}`, "utf8");
}

/**
 * @param {{ current: Buffer | null, previous?: Buffer[] }} keys
 */
export function createCredentialCrypto(keys) {
  const current = keys.current;
  const byId = new Map([current, ...(keys.previous ?? [])].filter(Boolean).map((key) => [keyId(key), key]));

  return {
    enabled: Boolean(current),

    encrypt(plaintext, context) {
      if (!current) throw new CredentialCryptoError("Key storage isn't configured (AI_KEYS_ENCRYPTION_KEY)");
      const iv = randomBytes(12);
      const cipher = createCipheriv(ALGORITHM, current, iv);
      cipher.setAAD(associatedData(context));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      return ["v1", keyId(current), iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
    },

    decrypt(stored, context) {
      const [version, id, iv, tag, ciphertext] = String(stored).split(".");
      if (version !== "v1" || !id || !iv || !tag || ciphertext === undefined) {
        throw new CredentialCryptoError("Stored key has an unknown format");
      }
      const key = byId.get(id);
      if (!key) throw new CredentialCryptoError("Stored key was encrypted with a master key that isn't configured");
      try {
        const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, "base64url"));
        decipher.setAAD(associatedData(context));
        decipher.setAuthTag(Buffer.from(tag, "base64url"));
        return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
      } catch {
        throw new CredentialCryptoError("Stored key could not be decrypted (wrong master key or tampered data)");
      }
    },
  };
}

/** "sk-…a1b2": enough to recognise a key, never enough to use it. */
export function keyHint(apiKey) {
  const trimmed = String(apiKey);
  const prefix = trimmed.match(/^[A-Za-z]{1,6}[-_]/)?.[0] ?? "";
  return `${prefix}…${trimmed.slice(-4)}`;
}
