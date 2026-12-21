import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Buffer } from "node:buffer";
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { analyzeBudget, type AIAnalysisPayload, type AIAnalysisResult } from "./server/aiAnalysis";
import { listAIModels } from "./server/aiModels";
import { openFinanceApiUrl } from "./server/openFinanceEndpoint";
import { normalizeServiceSettings, publicServiceSettings } from "./server/serviceSettings";
import { decryptServiceSettings, encryptServiceSettings } from "./server/secretCrypto";
import { hashPin, verifyPinHash } from "./server/pinSecurity";
import { fetchWithTimeout } from "./server/fetchWithTimeout";
import { normalizePreferences, normalizePreferencesPatch } from "./server/preferences";
import { isValidAIAnalysisPayload } from "./server/aiPayload";
import { normalizeCategoryOverrideInput } from "./server/categoryOverride";
import { lookupMerchantDetails } from "./server/merchantLookup";
import { getAccounts, getTransactions, isOpenFinanceConfigured, merchantDetails } from "./server/openFinance";

/**
 * Server-side proxy for the open-finance.ai API.
 *
 * The clientSecret must never reach the browser, so token exchange and data
 * fetching run inside the Vite dev/preview server process. The frontend only
 * talks to /api/status and /api/transactions.
 *
 * Docs: https://docs.open-finance.ai/
 */

const TOKEN_URL = "https://api.open-finance.ai/oauth/token";
const AI_ANALYSIS_CACHE_VERSION = "ai-analysis-cache-v7";
const PREFS_DEFAULT = {
  sectionOverrides: {},
  installmentOverrides: {},
  oneTimeExpenses: [],
  fixedExpenses: [],
  alertApprovals: {},
  transactionNotes: {},
  savedSearches: [],
  todoTransactionIds: [],
  watchedMerchants: [],
  dismissedPopupAlertIds: [],
  highAmountThreshold: 5000,
  mediumHighlightThreshold: 400,
  highHighlightThreshold: 1000,
  highCheckingBalanceThreshold: 15000,
  householdBirthDate: null as string | null,
  householdAge: null as number | null,
  householdSize: null as number | null,
  autoLogoutMinutes: 5,
  theme: "light" as "light" | "dark",
};
const require = createRequire(import.meta.url);

/**
 * Nothing is excluded here: bank transactions ARE the account state
 * (including the aggregate credit-card debits, securities and transfers),
 * and card transactions are the detail behind those debits plus future,
 * not-yet-debited charges. Each transaction is tagged with its source so
 * the frontend can separate account state from card breakdown.
 */

interface RawBalance {
  balanceType?: string;
  creditLimitIncluded?: boolean;
  balanceAmount?: { currency?: string; amount?: string | number };
  referenceDate?: string;
}

interface RawAccount {
  id?: string;
  providerId?: string;
  accountType?: string;
  accountName?: string;
  accountNumber?: string;
  product?: string;
  balances?: RawBalance[];
}

/** The freshest real balance, without the credit-limit padding. */
function pickBalance(balances: RawBalance[] = []): RawBalance | undefined {
  const preference = ["expected", "closingBooked", "interimAvailable", "forwardAvailable"];
  for (const type of preference) {
    const found = balances.find((b) => b.balanceType === type && b.creditLimitIncluded === false);
    if (found) return found;
  }
  return balances[0];
}

function bookedBalance(balances: RawBalance[] = []): RawBalance | undefined {
  return balances.find(
    (balance) => balance.balanceType === "closingBooked" && balance.creditLimitIncluded === false
  );
}

interface RawTransaction {
  id?: string;
  accountNumber?: string;
  providerId?: string;
  date?: { valueDate?: string; bookingDate?: string; transactionDate?: string };
  amount?: {
    originalAmount?: { amount?: number | string; currency?: string };
    chargedAmount?: { amount?: number | string; currency?: string };
  };
  description?: { description?: string; additionalInfo?: string };
  merchantName?: string;
  merchant?: {
    address?: string;
    phone?: string;
    phoneNumber?: string;
    email?: string;
    website?: string;
    url?: string;
  };
  merchantAddress?: {
    streetName?: string;
    buildingNumber?: string | number;
    townName?: string;
    postCode?: string | number;
    postalCode?: string | number;
    country?: string;
  };
  categoryCode?: string;
  transactionProviderIdentifier?: string;
  category?: { main?: string; sub?: string };
  status?: string;
  details?: string;
  installments?: { number?: number; total?: number };
  isCreditCardInstallment?: boolean;
}

interface GooglePayload {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  aud?: string;
  iss?: string;
  exp?: number;
}

interface ServiceSettings {
  openFinanceClientId: string;
  openFinanceClientSecret: string;
  openFinanceUserId: string;
  openFinanceApiPrefix: string;
  aiProvider: "openai" | "anthropic" | "gemini";
  aiApiKey: string;
  aiModel: string;
}

const EMPTY_SERVICE_SETTINGS: ServiceSettings = {
  openFinanceClientId: "",
  openFinanceClientSecret: "",
  openFinanceUserId: "",
  openFinanceApiPrefix: "api",
  aiProvider: "openai",
  aiApiKey: "",
  aiModel: "gpt-4o-mini",
};

interface AIAnalysisRequest extends AIAnalysisPayload {
  forceRefresh?: boolean;
  cacheOnly?: boolean;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
    .join(",")}}`;
}

function aiAnalysisCacheKey(settings: ServiceSettings, payload: AIAnalysisPayload): string {
  return createHash("sha256")
    .update(
      stableStringify({
        version: AI_ANALYSIS_CACHE_VERSION,
        aiProvider: settings.aiProvider,
        aiModel: settings.aiModel,
        payload,
      })
    )
    .digest("hex");
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1_000_000) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function bearerToken(req: IncomingMessage): string | undefined {
  const authorization = req.headers.authorization ?? "";
  return /^Bearer\s+(.+)$/i.exec(authorization)?.[1];
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function base64UrlJson<T>(value: string): T {
  return JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as T;
}

async function verifyGoogleCredential(credential: string, clientId: string): Promise<GooglePayload> {
  const [encodedHeader, encodedPayload, encodedSignature] = credential.split(".");
  if (!encodedHeader || !encodedPayload || !encodedSignature) throw new Error("Invalid Google credential");
  const header = base64UrlJson<{ kid?: string; alg?: string }>(encodedHeader);
  const payload = base64UrlJson<GooglePayload>(encodedPayload);
  if (header.alg !== "RS256" || !header.kid) throw new Error("Unsupported Google credential");

  const certsRes = await fetchWithTimeout("https://www.googleapis.com/oauth2/v3/certs");
  if (!certsRes.ok) throw new Error(`Google certs failed (${certsRes.status})`);
  const certs = (await certsRes.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
  const jwk = certs.keys?.find((key) => key.kid === header.kid);
  if (!jwk) throw new Error("Google signing key not found");

  const ok = verifySignature(
    "RSA-SHA256",
    Buffer.from(`${encodedHeader}.${encodedPayload}`),
    createPublicKey({ key: jwk, format: "jwk" }),
    Buffer.from(encodedSignature, "base64url")
  );
  if (!ok) throw new Error("Invalid Google signature");
  if (payload.aud !== clientId) throw new Error("Google audience mismatch");
  if (!["accounts.google.com", "https://accounts.google.com"].includes(payload.iss ?? "")) {
    throw new Error("Invalid Google issuer");
  }
  if (!payload.exp || payload.exp * 1000 < Date.now()) throw new Error("Google credential expired");
  if (!payload.sub || !payload.email || payload.email_verified !== true) {
    throw new Error("Google email is not verified");
  }
  return payload;
}

function preferencesAuth(env: Record<string, string>): Plugin {
  const googleClientId = env.GOOGLE_CLIENT_ID ?? "";
  const dbPath = env.BUDGET_DB_PATH || join(process.cwd(), ".data", "budget.sqlite");
  const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      picture TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      pin_unlocked_at INTEGER,
      pin_failures INTEGER NOT NULL DEFAULT 0,
      pin_locked_until INTEGER,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS preferences (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS service_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS user_pins (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      salt TEXT NOT NULL,
      pin_hash TEXT NOT NULL,
      pin_failures INTEGER NOT NULL DEFAULT 0,
      pin_locked_until INTEGER,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS ai_analysis_cache (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      cache_key TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, cache_key)
    );
    CREATE TABLE IF NOT EXISTS merchant_lookup_cache (
      lookup_key TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
  const sessionColumns = db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>;
  const sessionColumnNames = new Set(sessionColumns.map((column) => column.name));
  if (!sessionColumnNames.has("pin_unlocked_at")) db.exec("ALTER TABLE sessions ADD COLUMN pin_unlocked_at INTEGER");
  if (!sessionColumnNames.has("pin_failures")) db.exec("ALTER TABLE sessions ADD COLUMN pin_failures INTEGER NOT NULL DEFAULT 0");
  if (!sessionColumnNames.has("pin_locked_until")) db.exec("ALTER TABLE sessions ADD COLUMN pin_locked_until INTEGER");
  const pinColumns = db.prepare("PRAGMA table_info(user_pins)").all() as Array<{ name: string }>;
  const pinColumnNames = new Set(pinColumns.map((column) => column.name));
  if (!pinColumnNames.has("pin_failures")) db.exec("ALTER TABLE user_pins ADD COLUMN pin_failures INTEGER NOT NULL DEFAULT 0");
  if (!pinColumnNames.has("pin_locked_until")) db.exec("ALTER TABLE user_pins ADD COLUMN pin_locked_until INTEGER");

  const getUserBySession = db.prepare(`
    SELECT users.id, users.email, users.name, users.picture
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `);
  const getUnlockedUserBySession = db.prepare(`
    SELECT users.id, users.email, users.name, users.picture
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND sessions.pin_unlocked_at IS NOT NULL
  `);
  const upsertUser = db.prepare(`
    INSERT INTO users (id, email, name, picture, updated_at)
    VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(id) DO UPDATE SET
      email = excluded.email,
      name = excluded.name,
      picture = excluded.picture,
      updated_at = CURRENT_TIMESTAMP
  `);
  const insertSession = db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)");
  const deleteSession = db.prepare("DELETE FROM sessions WHERE token_hash = ?");
  const unlockSession = db.prepare("UPDATE sessions SET pin_unlocked_at = ?, pin_failures = 0, pin_locked_until = NULL WHERE token_hash = ?");
  const clearPinFailures = db.prepare("UPDATE user_pins SET pin_failures = 0, pin_locked_until = NULL WHERE user_id = ?");
  const getPinAttemptState = db.prepare("SELECT pin_failures AS failures, pin_locked_until AS lockedUntil FROM user_pins WHERE user_id = ?");
  const recordPinFailure = db.prepare(`
    UPDATE user_pins
    SET
      pin_failures = CASE WHEN pin_locked_until IS NOT NULL AND pin_locked_until <= ? THEN 1 ELSE pin_failures + 1 END,
      pin_locked_until = CASE
        WHEN (CASE WHEN pin_locked_until IS NOT NULL AND pin_locked_until <= ? THEN 1 ELSE pin_failures + 1 END) >= ? THEN ?
        ELSE NULL
      END
    WHERE user_id = ?
  `);
  const getPrefs = db.prepare("SELECT data FROM preferences WHERE user_id = ?");
  const upsertPrefs = db.prepare(`
    INSERT INTO preferences (user_id, data, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP
  `);
  const getServiceSettings = db.prepare("SELECT data FROM service_settings WHERE user_id = ?");
  const upsertServiceSettings = db.prepare(`
    INSERT INTO service_settings (user_id, data, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP
  `);
  const getPinCredential = db.prepare("SELECT salt, pin_hash AS pinHash FROM user_pins WHERE user_id = ?");
  const upsertPinCredential = db.prepare(`
    INSERT INTO user_pins (user_id, salt, pin_hash, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id) DO UPDATE SET
      salt = excluded.salt,
      pin_hash = excluded.pin_hash,
      updated_at = CURRENT_TIMESTAMP
  `);
  const getAIAnalysisCache = db.prepare("SELECT data, updated_at AS updatedAt FROM ai_analysis_cache WHERE user_id = ? AND cache_key = ?");
  const upsertAIAnalysisCache = db.prepare(`
    INSERT INTO ai_analysis_cache (user_id, cache_key, data, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, cache_key) DO UPDATE SET
      data = excluded.data,
      updated_at = CURRENT_TIMESTAMP
    RETURNING updated_at AS updatedAt
  `);
  const trimAIAnalysisCache = db.prepare(`
    DELETE FROM ai_analysis_cache
    WHERE user_id = ?
      AND cache_key NOT IN (
        SELECT cache_key
        FROM ai_analysis_cache
        WHERE user_id = ?
        ORDER BY updated_at DESC
        LIMIT 200
      )
  `);
  const getMerchantLookupCache = db.prepare(`
    SELECT data
    FROM merchant_lookup_cache
    WHERE lookup_key = ? AND updated_at >= datetime('now', '-30 days')
  `);
  const upsertMerchantLookupCache = db.prepare(`
    INSERT INTO merchant_lookup_cache (lookup_key, data, updated_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(lookup_key) DO UPDATE SET data = excluded.data, updated_at = CURRENT_TIMESTAMP
  `);
  const localRateLimits = new Map<string, { windowStart: number; count: number }>();

  function consumeLocalRateLimit(userId: string, action: string, limit: number, windowMs: number) {
    const now = Date.now();
    const windowStart = Math.floor(now / windowMs) * windowMs;
    const key = `${userId}:${action}`;
    const previous = localRateLimits.get(key);
    const next = previous?.windowStart === windowStart
      ? { windowStart, count: previous.count + 1 }
      : { windowStart, count: 1 };
    localRateLimits.set(key, next);
    return {
      allowed: next.count <= limit,
      retryAfterSeconds: Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000)),
    };
  }

  function normalizePin(value: unknown): string {
    return typeof value === "string" ? value.replace(/\D/g, "").slice(0, 4) : "";
  }

  function currentUser(req: IncomingMessage) {
    const token = bearerToken(req);
    if (!token) return null;
    return getUserBySession.get(tokenHash(token), Date.now()) as
      | { id: string; email: string; name: string; picture: string }
      | undefined
      | null;
  }

  function currentUnlockedUser(req: IncomingMessage) {
    const token = bearerToken(req);
    if (!token) return null;
    return getUnlockedUserBySession.get(tokenHash(token), Date.now()) as
      | { id: string; email: string; name: string; picture: string }
      | undefined
      | null;
  }

  const handler = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/api/auth/config") {
      sendJson(res, 200, { googleClientId });
      return;
    }

    if (url.pathname === "/api/auth/me") {
      sendJson(res, 200, { user: currentUser(req) });
      return;
    }

    if (url.pathname === "/api/auth/google" && req.method === "POST") {
      if (!googleClientId) {
        sendJson(res, 500, { error: "GOOGLE_CLIENT_ID is not configured" });
        return;
      }
      readBody(req)
        .then((raw) => verifyGoogleCredential(JSON.parse(raw).credential, googleClientId))
        .then((payload) => {
          const user = {
            id: payload.sub,
            email: payload.email ?? "",
            name: payload.name ?? "",
            picture: payload.picture ?? "",
          };
          upsertUser.run(user.id, user.email, user.name, user.picture);
          const token = randomBytes(32).toString("base64url");
          const maxAge = 60 * 60 * 12;
          insertSession.run(tokenHash(token), user.id, Date.now() + maxAge * 1000);
          const preferencesRow = getPrefs.get(user.id) as { data: string } | undefined;
          const fullPreferences = preferencesRow
            ? normalizePreferences(JSON.parse(preferencesRow.data))
            : PREFS_DEFAULT;
          const preferences = {
            theme: fullPreferences.theme,
            autoLogoutMinutes: fullPreferences.autoLogoutMinutes,
          };
          const hasPin = Boolean(getPinCredential.get(user.id));
          sendJson(res, 200, { user, token, preferences, hasPin });
        })
        .catch((err: unknown) => sendJson(res, 401, { error: err instanceof Error ? err.message : String(err) }));
      return;
    }

    if (url.pathname === "/api/auth/logout" && req.method === "POST") {
      const token = bearerToken(req);
      if (token) deleteSession.run(tokenHash(token));
      sendJson(res, 200, { ok: true });
      return;
    }

    if (url.pathname === "/api/transactions" && url.searchParams.has("merchantLookup") && req.method === "GET") {
      const user = currentUnlockedUser(req);
      if (!user) {
        sendJson(res, 401, { error: "PIN_REQUIRED" });
        return;
      }
      const merchant = url.searchParams.get("merchantLookup")?.replace(/\s+/g, " ").trim() ?? "";
      const address = url.searchParams.get("merchantAddress")?.replace(/\s+/g, " ").trim() || undefined;
      const categoryCode = url.searchParams.get("merchantCategoryCode")?.replace(/\s+/g, " ").trim() || undefined;
      if (!merchant || merchant.length > 160 || (address?.length ?? 0) > 240 || (categoryCode?.length ?? 0) > 16) {
        sendJson(res, 400, { error: "INVALID_MERCHANT" });
        return;
      }
      const key = createHash("sha256")
        .update(`v3\n${merchant.toLocaleLowerCase("he")}\n${address?.toLocaleLowerCase("he") ?? ""}\n${categoryCode ?? ""}`)
        .digest("hex");
      const cached = getMerchantLookupCache.get(key) as { data: string } | undefined;
      if (cached) {
        sendJson(res, 200, { ...JSON.parse(cached.data), cached: true });
        return;
      }
      const rateLimit = consumeLocalRateLimit(user.id, "merchant-lookup", 60, 60 * 60 * 1000);
      if (!rateLimit.allowed) {
        res.setHeader("Retry-After", String(rateLimit.retryAfterSeconds));
        sendJson(res, 429, { error: "MERCHANT_LOOKUP_RATE_LIMITED", retryAfterSeconds: rateLimit.retryAfterSeconds });
        return;
      }
      const settingsRow = getServiceSettings.get(user.id) as { data: string } | undefined;
      const settings = settingsRow
        ? decryptServiceSettings(normalizeServiceSettings(JSON.parse(settingsRow.data)), env.SETTINGS_ENCRYPTION_KEY)
        : EMPTY_SERVICE_SETTINGS;
      lookupMerchantDetails(merchant, address, {
        ...(settings.aiProvider === "anthropic" ? { anthropicApiKey: settings.aiApiKey } : {}),
        anthropicModel: settings.aiModel,
        ...(categoryCode ? { categoryCode } : {}),
      })
        .then((details) => {
          const value = { details };
          upsertMerchantLookupCache.run(key, JSON.stringify(value));
          sendJson(res, 200, { ...value, cached: false });
        })
        .catch((error: unknown) => sendJson(res, 502, { error: error instanceof Error ? error.message : String(error) }));
      return;
    }

    if (url.pathname === "/api/category-override") {
      const user = currentUnlockedUser(req);
      if (!user) {
        sendJson(res, 401, { error: "PIN_REQUIRED" });
        return;
      }
      if (req.method === "PATCH") {
        readBody(req)
          .then((raw) => {
            const input = normalizeCategoryOverrideInput(JSON.parse(raw));
            if (!input) {
              sendJson(res, 400, { error: "INVALID_CATEGORY_OVERRIDE" });
              return;
            }
            const { merchant, category } = input;
            const row = getPrefs.get(user.id) as { data: string } | undefined;
            const base = row ? normalizePreferences(JSON.parse(row.data)) : PREFS_DEFAULT;
            const sectionOverrides = { ...base.sectionOverrides };
            if (category === null) delete sectionOverrides[merchant];
            else sectionOverrides[merchant] = category;
            upsertPrefs.run(user.id, JSON.stringify({ ...base, sectionOverrides }));
            sendJson(res, 200, { merchant, category, revision: new Date().toISOString() });
          })
          .catch((err: unknown) => sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }));
        return;
      }
    }

    if (url.pathname === "/api/preferences") {
      const user = currentUnlockedUser(req);
      if (!user) {
        sendJson(res, 401, { error: "PIN_REQUIRED" });
        return;
      }
      if (req.method === "GET") {
        const row = getPrefs.get(user.id) as { data: string } | undefined;
        sendJson(res, 200, row ? normalizePreferences(JSON.parse(row.data)) : PREFS_DEFAULT);
        return;
      }
      if (req.method === "PUT" || req.method === "PATCH") {
        readBody(req)
          .then((raw) => {
            const row = getPrefs.get(user.id) as { data: string } | undefined;
            const base = req.method === "PATCH" && row ? normalizePreferences(JSON.parse(row.data)) : PREFS_DEFAULT;
            const body = JSON.parse(raw);
            const prefs = req.method === "PATCH"
              ? { ...base, ...normalizePreferencesPatch(body) }
              : normalizePreferences(body);
            upsertPrefs.run(user.id, JSON.stringify(prefs));
            sendJson(res, 200, prefs);
          })
          .catch((err: unknown) => sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }));
        return;
      }
    }

    if (url.pathname === "/api/service-settings") {
      const user = currentUnlockedUser(req);
      if (!user) {
        sendJson(res, 401, { error: "AUTH_REQUIRED" });
        return;
      }
      if (req.method === "GET") {
        const row = getServiceSettings.get(user.id) as { data: string } | undefined;
        const settings = row
          ? decryptServiceSettings(normalizeServiceSettings(JSON.parse(row.data)), env.SETTINGS_ENCRYPTION_KEY)
          : EMPTY_SERVICE_SETTINGS;
        sendJson(res, 200, publicServiceSettings(settings));
        return;
      }
      if (req.method === "PUT" || req.method === "PATCH") {
        readBody(req)
          .then((raw) => {
            const row = getServiceSettings.get(user.id) as { data: string } | undefined;
            const base = req.method === "PATCH" && row
              ? decryptServiceSettings(normalizeServiceSettings(JSON.parse(row.data)), env.SETTINGS_ENCRYPTION_KEY)
              : EMPTY_SERVICE_SETTINGS;
            const settings = normalizeServiceSettings({ ...base, ...JSON.parse(raw) });
            upsertServiceSettings.run(
              user.id,
              JSON.stringify(encryptServiceSettings(settings, env.SETTINGS_ENCRYPTION_KEY))
            );
            sendJson(res, 200, publicServiceSettings(settings));
          })
          .catch((err: unknown) => sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }));
        return;
      }
    }

    if (url.pathname === "/api/ai-analysis" && req.method === "POST") {
      const user = currentUnlockedUser(req);
      if (!user) {
        sendJson(res, 401, { error: "AUTH_REQUIRED" });
        return;
      }
      const row = getServiceSettings.get(user.id) as { data: string } | undefined;
      const settings = row
        ? decryptServiceSettings(normalizeServiceSettings(JSON.parse(row.data)), env.SETTINGS_ENCRYPTION_KEY)
        : EMPTY_SERVICE_SETTINGS;
      readBody(req)
        .then(async (raw) => {
          const body = JSON.parse(raw) as AIAnalysisRequest;
          const { forceRefresh, cacheOnly, ...payload } = body;
          if (!isValidAIAnalysisPayload(payload)) throw new Error("INVALID_AI_ANALYSIS_PAYLOAD");
          const cacheKey = aiAnalysisCacheKey(settings, payload);

          if (!forceRefresh) {
            const cached = getAIAnalysisCache.get(user.id, cacheKey) as { data: string; updatedAt: string } | undefined;
            if (cached) {
              return {
                result: JSON.parse(cached.data) as AIAnalysisResult,
                cached: true,
                updatedAt: cached.updatedAt,
              };
            }
          }

          if (cacheOnly) {
            return {
              result: null,
              cached: false,
              updatedAt: null,
            };
          }

          const rateLimit = consumeLocalRateLimit(user.id, "ai-analysis", 12, 60 * 60 * 1000);
          if (!rateLimit.allowed) {
            throw new Error("AI_RATE_LIMITED");
          }

          const result = await analyzeBudget(settings, payload);
          const saved = upsertAIAnalysisCache.get(user.id, cacheKey, JSON.stringify(result)) as { updatedAt: string } | undefined;
          trimAIAnalysisCache.run(user.id, user.id);
          return {
            result,
            cached: false,
            updatedAt: saved?.updatedAt ?? new Date().toISOString(),
          };
        })
        .then((analysis) => sendJson(res, 200, analysis))
        .catch((err: unknown) => {
          const message = err instanceof Error ? err.message : String(err);
          sendJson(res, message === "AI_RATE_LIMITED" ? 429 : 502, { error: message });
        });
      return;
    }

    if (url.pathname === "/api/ai-models" && req.method === "POST") {
      const user = currentUnlockedUser(req);
      if (!user) {
        sendJson(res, 401, { error: "AUTH_REQUIRED" });
        return;
      }
      const row = getServiceSettings.get(user.id) as { data: string } | undefined;
      const saved = row
        ? decryptServiceSettings(normalizeServiceSettings(JSON.parse(row.data)), env.SETTINGS_ENCRYPTION_KEY)
        : EMPTY_SERVICE_SETTINGS;
      const rateLimit = consumeLocalRateLimit(user.id, "ai-models", 30, 60 * 60 * 1000);
      if (!rateLimit.allowed) {
        sendJson(res, 429, { error: "AI_RATE_LIMITED", retryAfterSeconds: rateLimit.retryAfterSeconds });
        return;
      }
      readBody(req)
        .then((raw) => {
          const body = JSON.parse(raw) as Partial<Pick<ServiceSettings, "aiProvider" | "aiApiKey">>;
          const provider = body.aiProvider === "anthropic" || body.aiProvider === "gemini" ? body.aiProvider : "openai";
          const apiKey = typeof body.aiApiKey === "string" && body.aiApiKey.trim() ? body.aiApiKey.trim() : saved.aiApiKey;
          return listAIModels(provider, apiKey);
        })
        .then((models) => sendJson(res, 200, { models }))
        .catch((err: unknown) => sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) }));
      return;
    }

    if (url.pathname === "/api/pin") {
      const user = currentUser(req);
      if (!user) {
        sendJson(res, 401, { error: "AUTH_REQUIRED" });
        return;
      }
      if (req.method === "GET") {
        sendJson(res, 200, { hasPin: Boolean(getPinCredential.get(user.id)) });
        return;
      }
      if (req.method === "PUT") {
        if (getPinCredential.get(user.id) && !currentUnlockedUser(req)) {
          sendJson(res, 401, { error: "PIN_REQUIRED" });
          return;
        }
        readBody(req)
          .then((raw) => {
            const pin = normalizePin(JSON.parse(raw).pin);
            if (pin.length !== 4) {
              sendJson(res, 400, { error: "PIN_MUST_BE_4_DIGITS" });
              return;
            }
            const salt = randomBytes(16).toString("hex");
            upsertPinCredential.run(user.id, salt, hashPin(pin, salt));
            const token = bearerToken(req);
            if (token) unlockSession.run(Date.now(), tokenHash(token));
            clearPinFailures.run(user.id);
            sendJson(res, 200, { ok: true });
          })
          .catch((err: unknown) => sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }));
        return;
      }
      if (req.method === "POST") {
        readBody(req)
          .then((raw) => {
            const pin = normalizePin(JSON.parse(raw).pin);
            const stored = getPinCredential.get(user.id) as { salt: string; pinHash: string } | undefined;
            const token = bearerToken(req);
            if (!token) {
              sendJson(res, 401, { error: "AUTH_REQUIRED" });
              return;
            }
            const sessionHash = tokenHash(token);
            const now = Date.now();
            const state = getPinAttemptState.get(user.id) as { failures: number; lockedUntil: number | null } | undefined;
            if (state?.lockedUntil && state.lockedUntil > now) {
              const retryAfterSeconds = Math.max(1, Math.ceil((state.lockedUntil - now) / 1000));
              res.setHeader("Retry-After", String(retryAfterSeconds));
              sendJson(res, 429, { error: "PIN_RATE_LIMITED", retryAfterSeconds });
              return;
            }
            const verification = stored && pin.length === 4
              ? verifyPinHash(pin, stored.salt, stored.pinHash)
              : { ok: false, needsUpgrade: false };
            if (!verification.ok) {
              const lockUntil = now + 5 * 60 * 1000;
              recordPinFailure.run(now, now, 5, lockUntil, user.id);
              sendJson(res, 200, { ok: false });
              return;
            }
            if (verification.needsUpgrade && stored) {
              upsertPinCredential.run(user.id, stored.salt, hashPin(pin, stored.salt));
            }
            unlockSession.run(now, sessionHash);
            clearPinFailures.run(user.id);
            sendJson(res, 200, { ok: true });
          })
          .catch((err: unknown) => sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) }));
        return;
      }
    }

    next();
  };

  return {
    name: "preferences-auth",
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

function openFinanceProxy(env: Record<string, string>): Plugin {
  const dbPath = env.BUDGET_DB_PATH || join(process.cwd(), ".data", "budget.sqlite");
  const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS service_settings (
      user_id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const getUnlockedUserBySession = db.prepare(`
    SELECT users.id, users.email, users.name, users.picture
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ? AND sessions.pin_unlocked_at IS NOT NULL
  `);
  const getServiceSettings = db.prepare("SELECT data FROM service_settings WHERE user_id = ?");

  const tokens = new Map<string, { value: string; expiresAt: number }>();
  const pendingTokens = new Map<string, Promise<string>>();

  function currentUnlockedUser(req: IncomingMessage) {
    const token = bearerToken(req);
    if (!token) return null;
    return getUnlockedUserBySession.get(tokenHash(token), Date.now()) as
      | { id: string; email: string; name: string; picture: string }
      | undefined
      | null;
  }

  function settingsForUser(userId: string): ServiceSettings {
    const row = getServiceSettings.get(userId) as { data: string } | undefined;
    return row
      ? decryptServiceSettings(normalizeServiceSettings(JSON.parse(row.data)), env.SETTINGS_ENCRYPTION_KEY)
      : EMPTY_SERVICE_SETTINGS;
  }

  async function getToken(ownerId: string, settings: ServiceSettings): Promise<string> {
    const cacheKey = `${ownerId}:${settings.openFinanceApiPrefix}:${settings.openFinanceUserId}:${settings.openFinanceClientId}:${settings.openFinanceClientSecret}`;
    const token = tokens.get(cacheKey);
    if (token && Date.now() < token.expiresAt - 60_000) return token.value;
    const pending = pendingTokens.get(cacheKey);
    if (pending) return pending;

    const request = (async () => {
      const res = await fetchWithTimeout(TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: settings.openFinanceUserId,
          clientId: settings.openFinanceClientId,
          clientSecret: settings.openFinanceClientSecret,
        }),
      });
      if (!res.ok) {
        throw new Error(`Token request failed (${res.status})`);
      }
      const body = (await res.json()) as { accessToken?: string; expiresIn?: number };
      if (!body.accessToken) throw new Error("Token response did not include an access token");
      const parsedLifetime = Number(body.expiresIn ?? 3_600_000);
      const rawLifetime = Number.isFinite(parsedLifetime) && parsedLifetime > 0 ? parsedLifetime : 3_600_000;
      const lifetimeMs = rawLifetime > 0 && rawLifetime <= 86_400 ? rawLifetime * 1000 : rawLifetime;
      tokens.set(cacheKey, { value: body.accessToken, expiresAt: Date.now() + lifetimeMs });
      return body.accessToken;
    })();
    pendingTokens.set(cacheKey, request);
    try {
      return await request;
    } finally {
      pendingTokens.delete(cacheKey);
    }
  }

  async function fetchTransactions(
    ownerId: string,
    settings: ServiceSettings,
    from: string,
    to: string,
    providerType: "BANK" | "CARD"
  ): Promise<RawTransaction[]> {
    const accessToken = await getToken(ownerId, settings);
    const items: RawTransaction[] = [];
    const seenPages = new Set<string>();
    let nextPage: string | undefined;
    do {
      if (nextPage) {
        if (seenPages.has(nextPage)) throw new Error("Transactions pagination returned a repeated cursor");
        seenPages.add(nextPage);
      }
      if (seenPages.size > 100) throw new Error("Transactions pagination exceeded 100 pages");
      const url = openFinanceApiUrl(settings.openFinanceApiPrefix, "/v2/data/transactions");
      url.searchParams.set("dateFrom", from);
      url.searchParams.set("dateTo", to);
      url.searchParams.set("sort", "1");
      url.searchParams.set("type", providerType);
      if (nextPage) url.searchParams.set("nextPage", nextPage);
      const res = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!res.ok) {
        throw new Error(`Transactions request failed (${res.status})`);
      }
      const body = (await res.json()) as { nextPage?: string | null; items?: RawTransaction[] };
      items.push(...(body.items ?? []));
      nextPage = body.nextPage ?? undefined;
    } while (nextPage);
    return items;
  }

  function finiteAmount(value: unknown): number | undefined {
    if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
    if (typeof value !== "string" || value.trim() === "") return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  function rawAmount(raw: RawTransaction): number {
    const chargedValue = raw.amount?.chargedAmount?.amount;
    if (typeof chargedValue === "string" && chargedValue.trim() === "") return 0;
    const charged = finiteAmount(chargedValue);
    if (charged !== undefined) return charged;

    const original = finiteAmount(raw.amount?.originalAmount?.amount);
    const installmentTotal = raw.installments?.total;
    if (original !== undefined && installmentTotal && installmentTotal > 1) {
      return original / installmentTotal;
    }
    return original ?? 0;
  }

  function rawOriginalAmount(raw: RawTransaction): number | undefined {
    return finiteAmount(raw.amount?.originalAmount?.amount);
  }

  function hasBlankChargedAmount(raw: RawTransaction): boolean {
    const value = raw.amount?.chargedAmount?.amount;
    return typeof value === "string" && value.trim() === "";
  }

  function isCardFee(raw: RawTransaction): boolean {
    const descriptor = [raw.merchantName, raw.description?.description, raw.details]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return /דמי\s*(?:כרטיס|אשראי|הנפקה)|(?:card|issuance)\s*fee|fee\s*(?:for\s*)?(?:card|issuance)/iu.test(descriptor);
  }

  function safeMerchantDetail(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== "string") return undefined;
    const normalized = value.replace(/\s+/g, " ").trim();
    return normalized && normalized.length <= maxLength ? normalized : undefined;
  }

  // `merchantDetails` is imported from server/openFinance.ts rather than
  // reimplemented here: the duplicate copy meant every merchant-detail fix
  // applied to production only and never showed up in local development.

  function isCardInstallment(raw: RawTransaction): boolean {
    return Boolean(raw.isCreditCardInstallment || raw.installments || raw.details?.trim() === "תשלומים");
  }

  function isMonthlyInstallmentAmountPending(raw: RawTransaction): boolean {
    return raw.details?.trim() === "תשלומים" && !raw.installments?.total;
  }

  function normalizeDate(value: string): string {
    return value.slice(0, 10);
  }

  function parseAdditionalInfo(raw: RawTransaction): Record<string, unknown> | null {
    const info = raw.description?.additionalInfo;
    if (!info) return null;
    try {
      const parsed = JSON.parse(info) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }

  function cardDebitDuplicateKey(raw: RawTransaction, source: "bank" | "card", date: string, amount: number): string | undefined {
    if (
      source !== "bank" ||
      raw.category?.main !== "INCOMES_EXPENSES" ||
      raw.category?.sub !== "CREDIT_CARD_CHECKING"
    ) {
      return undefined;
    }
    const info = parseAdditionalInfo(raw);
    const accountNo = typeof info?.accountNo === "string" ? info.accountNo : raw.accountNumber ?? "";
    const description =
      typeof info?.transactionDescription === "string"
        ? info.transactionDescription
        : raw.merchantName || raw.description?.description || "";
    if (!accountNo || !description) return undefined;
    return [
      "bank-card-debit",
      raw.providerId ?? "",
      date,
      Math.abs(amount).toFixed(2),
      accountNo,
      description,
    ].join(":");
  }

  function pendingInvestmentDuplicateKey(raw: RawTransaction, source: "bank" | "card", date: string): string | undefined {
    if (source !== "bank" || raw.status?.toUpperCase() !== "PENDING") return undefined;
    const info = parseAdditionalInfo(raw);
    const accountNo = typeof info?.accountNo === "string" ? info.accountNo : raw.accountNumber ?? "";
    const description =
      typeof info?.transactionDescription === "string"
        ? info.transactionDescription
        : raw.merchantName || raw.description?.description || "";
    const normalizedDescription = description.replace(/[\s\-–—_'״”"]/g, "").toLowerCase();
    if (!accountNo || !normalizedDescription.includes("ניעקניה")) return undefined;
    const pendingEventDate = typeof info?.pendingEventDate === "string" ? info.pendingEventDate : "";
    return ["pending-investment", raw.providerId ?? "", accountNo, date, pendingEventDate, normalizedDescription].join(":");
  }

  function cardLast4(raw: RawTransaction, source: "bank" | "card"): string | undefined {
    if (source === "card") {
      const digits = raw.accountNumber?.replace(/\D/g, "") ?? "";
      return digits.length >= 4 ? digits.slice(-4) : undefined;
    }

    const isBankCardDebit =
      raw.category?.main === "INCOMES_EXPENSES" && raw.category?.sub === "CREDIT_CARD_CHECKING";
    if (!isBankCardDebit) return undefined;

    const info = raw.description?.additionalInfo ?? "";
    const idMatch = info.match(/מזהה\s*(\d{4,})/);
    return idMatch ? idMatch[1].slice(-4) : undefined;
  }

  function normalize(raw: RawTransaction, index: number, source: "bank" | "card") {
    const rawDate =
      source === "card"
        ? raw.date?.transactionDate ?? raw.date?.bookingDate ?? raw.date?.valueDate ?? ""
        : raw.date?.transactionDate ?? raw.date?.valueDate ?? raw.date?.bookingDate ?? "";
    const date = normalizeDate(rawDate);
    const billingDate = source === "card" && raw.date?.valueDate ? normalizeDate(raw.date.valueDate) : undefined;
    const amount = rawAmount(raw);
    const originalAmount = rawOriginalAmount(raw);
    const notCharged = hasBlankChargedAmount(raw) && originalAmount !== undefined && Math.abs(originalAmount) > 0;
    const waivedCardFee = source === "card" && notCharged && isCardFee(raw);
    const last4 = cardLast4(raw, source);
    const monthlyAmountPending = isMonthlyInstallmentAmountPending(raw);
    const installment = isCardInstallment(raw)
      ? {
          ...(raw.installments?.number !== undefined ? { number: raw.installments.number } : {}),
          ...(raw.installments?.total !== undefined ? { total: raw.installments.total } : {}),
          ...(monthlyAmountPending ? { monthlyAmountPending: true } : {}),
        }
      : undefined;
    const contactDetails = merchantDetails(raw);

    return {
      id: raw.id ? `${source}:${raw.id}` : `${source}-tx-${index}`,
      duplicateKey: cardDebitDuplicateKey(raw, source, date, amount) ?? (raw.id ? `${source}:${raw.id}` : undefined),
      pendingInvestmentDuplicateKey: pendingInvestmentDuplicateKey(raw, source, date),
      source,
      date,
      ...(billingDate ? { billingDate } : {}),
      ...(last4 ? { cardLast4: last4 } : {}),
      ...(raw.providerId ? { cardProvider: raw.providerId } : {}),
      ...(safeMerchantDetail(raw.transactionProviderIdentifier, 64) ? { providerReference: safeMerchantDetail(raw.transactionProviderIdentifier, 64) } : {}),
      ...(safeMerchantDetail(raw.categoryCode, 16) ? { merchantCategoryCode: safeMerchantDetail(raw.categoryCode, 16) } : {}),
      merchant: raw.merchantName || raw.description?.description || "לא ידוע",
      ...(contactDetails ? { merchantDetails: contactDetails } : {}),
      amount: Math.abs(amount),
      ...(raw.status ? { status: raw.status.toUpperCase() } : {}),
      ...(originalAmount !== undefined && (Math.abs(originalAmount) !== Math.abs(amount) || monthlyAmountPending)
        ? { originalAmount: Math.abs(originalAmount) }
        : {}),
      ...(notCharged ? { notCharged: true } : {}),
      ...(installment ? { installment } : {}),
      // outflows are negative in this API; positives are income/refunds
      type: amount > 0 ? "income" : "expense",
      categoryMain: waivedCardFee ? "INCOMES_EXPENSES" : raw.category?.main ?? "OTHER",
      categorySub: waivedCardFee ? "CARD_FEES" : raw.category?.sub ?? "UNCATEGORIZED",
    };
  }

  type DevTransaction = ReturnType<typeof normalize> & { detailTransactions?: DevPublicTransaction[] };
  type DevPublicTransaction = Omit<DevTransaction, "detailTransactions" | "duplicateKey" | "pendingInvestmentDuplicateKey">;

  function dedupeTransactions(transactions: DevTransaction[]): DevPublicTransaction[] {
    const seen = new Set<string>();
    const unique: DevPublicTransaction[] = [];
    const pendingInvestmentIndexes = new Map<string, number[]>();
    for (const tx of transactions) {
      if (tx.duplicateKey) {
        if (seen.has(tx.duplicateKey)) continue;
        seen.add(tx.duplicateKey);
      }
      const {
        duplicateKey: _duplicateKey,
        pendingInvestmentDuplicateKey: _pendingInvestmentDuplicateKey,
        ...publicTx
      } = tx;
      if (tx.pendingInvestmentDuplicateKey) {
        const indexes = pendingInvestmentIndexes.get(tx.pendingInvestmentDuplicateKey) ?? [];
        const matchingIndex = indexes.find((index) => {
          const existingAmount = unique[index].amount;
          const delta = Math.abs(existingAmount - tx.amount);
          return delta <= 10 && delta <= Math.min(existingAmount, tx.amount) * 0.001;
        });
        if (matchingIndex !== undefined) {
          if (tx.amount > unique[matchingIndex].amount) unique[matchingIndex] = publicTx;
          continue;
        }
        indexes.push(unique.length);
        pendingInvestmentIndexes.set(tx.pendingInvestmentDuplicateKey, indexes);
      }
      unique.push(publicTx);
    }
    return unique;
  }

  function isCardDebit(tx: DevTransaction): boolean {
    return tx.source === "bank" && tx.categoryMain === "INCOMES_EXPENSES" && tx.categorySub === "CREDIT_CARD_CHECKING";
  }

  function amountCents(value: number): number {
    return Math.round(value * 100);
  }

  function assignDebitDetailsForDate(
    debits: DevTransaction[],
    groups: Array<{ totalCents: number; details: DevPublicTransaction[] }>
  ): Map<string, DevPublicTransaction[]> {
    const assignments = new Map<string, DevPublicTransaction[]>();
    const usedGroupIndexes = new Set<number>();

    for (const tx of debits) {
      if (!tx.cardLast4) continue;
      const txAmountCents = amountCents(tx.amount);
      const groupIndex = groups.findIndex(
        (group, index) =>
          !usedGroupIndexes.has(index) &&
          group.totalCents === txAmountCents &&
          group.details.some((detail) => detail.cardLast4 === tx.cardLast4)
      );
      if (groupIndex >= 0) {
        usedGroupIndexes.add(groupIndex);
        assignments.set(tx.id, groups[groupIndex].details);
      }
    }

    for (const tx of debits) {
      if (assignments.has(tx.id)) continue;
      const txAmountCents = amountCents(tx.amount);
      const groupIndex = groups.findIndex(
        (group, index) =>
          !usedGroupIndexes.has(index) &&
          group.totalCents === txAmountCents &&
          (!tx.cardLast4 || group.details.some((detail) => detail.cardLast4 === tx.cardLast4))
      );
      if (groupIndex >= 0) {
        usedGroupIndexes.add(groupIndex);
        assignments.set(tx.id, groups[groupIndex].details);
      }
    }

    const unmatchedDebits = debits.filter((tx) => !assignments.has(tx.id));
    const unusedGroups = groups
      .map((group, index) => ({ ...group, index }))
      .filter((group) => !usedGroupIndexes.has(group.index));

    if (unmatchedDebits.length === 1 && unusedGroups.length > 1) {
      const totalCents = unusedGroups.reduce((total, group) => total + group.totalCents, 0);
      if (Math.abs(totalCents - amountCents(unmatchedDebits[0].amount)) <= 1) {
        assignments.set(unmatchedDebits[0].id, unusedGroups.flatMap((group) => group.details));
        return assignments;
      }
    }

    if (unmatchedDebits.length === unusedGroups.length) {
      for (const tx of unmatchedDebits) {
        const txAmountCents = amountCents(tx.amount);
        const best = unusedGroups
          .filter((group) => !usedGroupIndexes.has(group.index))
          .map((group) => ({ ...group, delta: Math.abs(group.totalCents - txAmountCents) }))
          .sort((a, b) => a.delta - b.delta)[0];
        if (best && best.delta <= 1) {
          usedGroupIndexes.add(best.index);
          assignments.set(tx.id, best.details);
        }
      }
    }

    return assignments;
  }

  function attachCardDebitDetails(transactions: DevTransaction[]): DevTransaction[] {
    const cardGroupsByBillingDate = new Map<string, Array<{ totalCents: number; details: DevPublicTransaction[] }>>();
    const debitDetailsById = new Map<string, DevPublicTransaction[]>();

    for (const tx of transactions) {
      if (tx.source !== "card" || !tx.billingDate || tx.status === "PENDING") continue;
      const groups = cardGroupsByBillingDate.get(tx.billingDate) ?? [];
      const key = `${tx.cardProvider ?? ""}:${tx.cardLast4 ?? ""}`;
      const {
        detailTransactions: _detailTransactions,
        duplicateKey: _duplicateKey,
        pendingInvestmentDuplicateKey: _pendingInvestmentDuplicateKey,
        ...publicTx
      } = tx;
      const existing = groups.find((group) => group.details[0] && `${group.details[0].cardProvider ?? ""}:${group.details[0].cardLast4 ?? ""}` === key);
      if (existing) {
        existing.totalCents += amountCents(tx.amount);
        existing.details.push(publicTx);
      } else {
        groups.push({ totalCents: amountCents(tx.amount), details: [publicTx] });
      }
      cardGroupsByBillingDate.set(tx.billingDate, groups);
    }

    const debitsByDate = new Map<string, DevTransaction[]>();
    for (const tx of transactions) {
      if (!isCardDebit(tx) || tx.status === "PENDING") continue;
      const debits = debitsByDate.get(tx.date) ?? [];
      debits.push(tx);
      debitsByDate.set(tx.date, debits);
    }

  for (const [date, debits] of debitsByDate) {
      const assignments = assignDebitDetailsForDate(debits, cardGroupsByBillingDate.get(date) ?? []);
      for (const [id, details] of assignments) {
        debitDetailsById.set(id, details);
      }
    }

    return transactions.map((tx) => {
      if (!isCardDebit(tx)) return tx;
      const details = debitDetailsById.get(tx.id);
      if (!details?.length) return tx;
      return {
        ...tx,
        detailTransactions: [...details].sort((a, b) => b.date.localeCompare(a.date)),
      };
    });
  }

  async function fetchAccounts(ownerId: string, settings: ServiceSettings): Promise<RawAccount[]> {
    const accessToken = await getToken(ownerId, settings);
    const items: RawAccount[] = [];
    const seenPages = new Set<string>();
    let nextPage: string | undefined;
    do {
      if (nextPage) {
        if (seenPages.has(nextPage)) throw new Error("Accounts pagination returned a repeated cursor");
        seenPages.add(nextPage);
      }
      if (seenPages.size > 100) throw new Error("Accounts pagination exceeded 100 pages");
      const url = openFinanceApiUrl(settings.openFinanceApiPrefix, "/v2/data/accounts");
      if (nextPage) url.searchParams.set("nextPage", nextPage);
      const res = await fetchWithTimeout(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!res.ok) {
        throw new Error(`Accounts request failed (${res.status})`);
      }
      const body = (await res.json()) as { nextPage?: string | null; items?: RawAccount[] };
      items.push(...(body.items ?? []));
      nextPage = body.nextPage ?? undefined;
    } while (nextPage);
    return items;
  }

  const handler = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (url.pathname === "/api/status") {
      const user = currentUnlockedUser(req);
      if (!user) {
        sendJson(res, 200, { configured: false });
        return;
      }
      sendJson(res, 200, { configured: isOpenFinanceConfigured(settingsForUser(user.id)) });
      return;
    }

    if (url.pathname === "/api/accounts") {
      const user = currentUnlockedUser(req);
      if (!user) {
        sendJson(res, 401, { error: "PIN_REQUIRED" });
        return;
      }
      const settings = settingsForUser(user.id);
      if (!isOpenFinanceConfigured(settings)) {
        sendJson(res, 503, { error: "NOT_CONFIGURED" });
        return;
      }
      getAccounts(settings)
        .then((accounts) => sendJson(res, 200, accounts))
        .catch((err: unknown) => {
          sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
        });
      return;
    }

    if (url.pathname === "/api/transactions") {
      if (req.method !== "GET") {
        res.statusCode = 405;
        res.setHeader("Allow", "GET");
        res.end("Method Not Allowed");
        return;
      }
      const user = currentUnlockedUser(req);
      if (!user) {
        sendJson(res, 401, { error: "PIN_REQUIRED" });
        return;
      }
      const settings = settingsForUser(user.id);
      if (!isOpenFinanceConfigured(settings)) {
        sendJson(res, 503, { error: "NOT_CONFIGURED" });
        return;
      }
      const from = url.searchParams.get("from") ?? "";
      const to = url.searchParams.get("to") ?? "";
      const validDate = (value: string) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
        const [year, month, day] = value.split("-").map(Number);
        const parsed = new Date(Date.UTC(year, month - 1, day));
        return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
      };
      if (!validDate(from) || !validDate(to) || from > to) {
        sendJson(res, 400, { error: "from/to must be YYYY-MM-DD" });
        return;
      }
      getTransactions(settings, from, to)
        .then((transactions) => sendJson(res, 200, transactions))
        .catch((err: unknown) => {
          sendJson(res, 502, { error: err instanceof Error ? err.message : String(err) });
        });
      return;
    }

    next();
  };

  return {
    name: "open-finance-proxy",
    configureServer(server) {
      server.middlewares.use(handler);
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler);
    },
  };
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), "");
  // A process-level override lets developers explicitly run the local API even
  // when .env.local normally points every /api request at production.
  const configuredApiOrigin = process.env.BUDGET_API_ORIGIN?.trim() || env.BUDGET_API_ORIGIN?.trim();
  const remoteApiOrigin = configuredApiOrigin && configuredApiOrigin.toLowerCase() !== "local"
    ? configuredApiOrigin.replace(/\/$/, "")
    : "";
  const devPlugins = command === "serve" && !remoteApiOrigin ? [preferencesAuth(env), openFinanceProxy(env)] : [];
  return {
    plugins: [react(), ...devPlugins],
    server: {
      host: "localhost",
      port: 5175,
      strictPort: true,
      ...(remoteApiOrigin
        ? {
            proxy: {
              "/api": {
                target: remoteApiOrigin,
                changeOrigin: true,
                secure: true,
                configure(proxy) {
                  proxy.on("proxyRes", (proxyRes) => {
                    proxyRes.headers["cache-control"] = "no-store";
                    proxyRes.headers["x-content-type-options"] = "nosniff";
                  });
                },
              },
            },
          }
        : {}),
    },
  };
});
