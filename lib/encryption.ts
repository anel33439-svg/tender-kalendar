import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

function keyBytes(encoded: string) {
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32 || key.toString("base64") !== encoded) throw new Error("Invalid encryption key");
  return key;
}

export function encryptSecret(key: string, plaintext: string, context: string): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(key), nonce);
  cipher.setAAD(Buffer.from(context, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptSecret(key: string, envelope: string, context: string): string {
  try {
    if (envelope.length > 24_000) throw new Error();
    const [version, iv, authTag, body, extra] = envelope.split(".");
    if (version !== "v1" || extra !== undefined || ![iv, authTag, body].every((part) => /^[A-Za-z0-9_-]+$/.test(part))) throw new Error();
    const nonce = Buffer.from(iv, "base64url");
    const tag = Buffer.from(authTag, "base64url");
    const ciphertext = Buffer.from(body, "base64url");
    if (nonce.length !== 12 || tag.length !== 16 ||
        [nonce, tag, ciphertext].map((part) => part.toString("base64url")).join(".") !== [iv, authTag, body].join(".")) throw new Error();
    const decipher = createDecipheriv("aes-256-gcm", keyBytes(key), nonce);
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new Error("Invalid secret envelope");
  }
}
