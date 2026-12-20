import assert from "node:assert/strict";
import test from "node:test";
import { normalizeServiceSettings, publicServiceSettings } from "../server/serviceSettings.ts";
import {
  decryptSecret,
  decryptServiceSettings,
  encryptSecret,
  encryptServiceSettings,
  isEncryptedSecret,
} from "../server/secretCrypto.ts";

test("service settings responses never expose stored secrets", () => {
  const stored = normalizeServiceSettings({
    openFinanceClientId: "client",
    openFinanceClientSecret: "finance-secret",
    openFinanceUserId: "user",
    openFinanceApiPrefix: "api",
    aiProvider: "openai",
    aiApiKey: "ai-secret",
    aiModel: "gpt-4o-mini",
  });

  const result = publicServiceSettings(stored);
  assert.equal(result.openFinanceClientSecret, "");
  assert.equal(result.aiApiKey, "");
  assert.equal(result.openFinanceClientId, "client");
  assert.equal(stored.openFinanceClientSecret, "finance-secret");
});

test("service settings secrets encrypt and decrypt with AES-256-GCM when a key is configured", () => {
  const settings = normalizeServiceSettings({
    openFinanceClientId: "client",
    openFinanceClientSecret: "finance-secret",
    openFinanceUserId: "user",
    openFinanceApiPrefix: "api",
    aiProvider: "anthropic",
    aiApiKey: "sk-ant-secret",
    aiModel: "claude-haiku-4-5",
  });

  const encrypted = encryptServiceSettings(settings, "test-master-key");
  assert.equal(encrypted.openFinanceClientId, "client");
  assert.equal(isEncryptedSecret(encrypted.openFinanceClientSecret), true);
  assert.equal(isEncryptedSecret(encrypted.aiApiKey), true);
  assert.notEqual(encrypted.openFinanceClientSecret, "finance-secret");
  assert.notEqual(encrypted.aiApiKey, "sk-ant-secret");

  // Re-encrypting an already-encrypted value is idempotent.
  assert.equal(
    encryptSecret(encrypted.aiApiKey, "test-master-key"),
    encrypted.aiApiKey
  );

  const decrypted = decryptServiceSettings(encrypted, "test-master-key");
  assert.deepEqual(decrypted, settings);
});

test("secret decryption preserves legacy plaintext values and rejects wrong keys", () => {
  assert.equal(decryptSecret("legacy-plaintext", "test-master-key"), "legacy-plaintext");
  const encrypted = encryptSecret("top-secret", "correct-key");
  assert.throws(() => decryptSecret(encrypted, "wrong-key"));
  assert.throws(() => decryptSecret(encrypted, ""));
});
