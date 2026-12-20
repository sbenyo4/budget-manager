import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { ServiceSettings } from "./db.js";

const ENVELOPE_PREFIX = "enc:v1:";
const IV_LENGTH = 12;

function deriveKey(keyMaterial: string): Buffer {
  return createHash("sha256").update(keyMaterial, "utf8").digest();
}

function configuredKey(keyMaterial?: string): string {
  return (keyMaterial ?? process.env.SETTINGS_ENCRYPTION_KEY ?? "").trim();
}

export function isEncryptedSecret(value: string): boolean {
  return value.startsWith(ENVELOPE_PREFIX);
}

export function encryptSecret(value: string, keyMaterial?: string): string {
  if (!value || isEncryptedSecret(value)) return value;
  const secretKey = configuredKey(keyMaterial);
  if (!secretKey) return value;

  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secretKey), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

export function decryptSecret(value: string, keyMaterial?: string): string {
  if (!value || !isEncryptedSecret(value)) return value;
  const secretKey = configuredKey(keyMaterial);
  if (!secretKey) {
    throw new Error("SETTINGS_ENCRYPTION_KEY is required to decrypt stored service settings");
  }

  const parts = value.slice(ENVELOPE_PREFIX.length).split(":");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted service setting");
  }
  const [ivPart, tagPart, ciphertextPart] = parts;
  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveKey(secretKey),
    Buffer.from(ivPart, "base64url")
  );
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(ciphertextPart, "base64url")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function encryptServiceSettings(settings: ServiceSettings, keyMaterial?: string): ServiceSettings {
  return {
    ...settings,
    openFinanceClientSecret: encryptSecret(settings.openFinanceClientSecret, keyMaterial),
    aiApiKey: encryptSecret(settings.aiApiKey, keyMaterial),
  };
}

export function decryptServiceSettings(settings: ServiceSettings, keyMaterial?: string): ServiceSettings {
  return {
    ...settings,
    openFinanceClientSecret: decryptSecret(settings.openFinanceClientSecret, keyMaterial),
    aiApiKey: decryptSecret(settings.aiApiKey, keyMaterial),
  };
}
