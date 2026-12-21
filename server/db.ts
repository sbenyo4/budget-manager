import { neon } from "@neondatabase/serverless";
import { decryptServiceSettings, encryptServiceSettings } from "./secretCrypto.js";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  picture: string;
}

export interface SavedSearch {
  id: string;
  name: string;
  searchQuery?: string;
  categoryFilter?: string | null;
  cardFilter?: string;
  expenseScope?: "all" | "fixed" | "variable";
  dateMode?: "none" | "range" | "months";
  dateFrom?: string;
  dateTo?: string;
  monthsBack?: string;
  minAmount?: string;
  maxAmount?: string;
}

export interface BudgetPreferences {
  sectionOverrides: Record<string, string>;
  installmentOverrides: Record<string, number>;
  oneTimeExpenses: string[];
  fixedExpenses: string[];
  alertApprovals: Record<string, number>;
  transactionNotes: Record<string, string>;
  savedSearches: SavedSearch[];
  todoTransactionIds: string[];
  watchedMerchants: string[];
  dismissedPopupAlertIds: string[];
  highAmountThreshold: number;
  mediumHighlightThreshold: number;
  highHighlightThreshold: number;
  highCheckingBalanceThreshold: number;
  householdBirthDate: string | null;
  householdAge: number | null;
  householdSize: number | null;
  autoPinLockMinutes: number;
  autoLogoutMinutes: number;
  theme: "light" | "dark";
}

export interface ServiceSettings {
  openFinanceClientId: string;
  openFinanceClientSecret: string;
  openFinanceUserId: string;
  openFinanceApiPrefix: string;
  aiProvider: "openai" | "anthropic" | "gemini";
  aiApiKey: string;
  aiModel: string;
}

export interface AIAnalysisCacheRecord<T = unknown> {
  data: T;
  updatedAt: string;
}

export const PREFS_DEFAULT: BudgetPreferences = {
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
  householdBirthDate: null,
  householdAge: null,
  householdSize: null,
  autoPinLockMinutes: 5,
  autoLogoutMinutes: 10,
  theme: "light",
};

export const SERVICE_SETTINGS_DEFAULT: ServiceSettings = {
  openFinanceClientId: "",
  openFinanceClientSecret: "",
  openFinanceUserId: "",
  openFinanceApiPrefix: "api",
  aiProvider: "openai",
  aiApiKey: "",
  aiModel: "gpt-4o-mini",
};

let schemaReady: Promise<void> | null = null;

function sql() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL is not configured");
  return neon(databaseUrl);
}

export function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    const db = sql();
    schemaReady = (async () => {
      const schemaState = (await db`
        SELECT (
          to_regclass('public.users') IS NOT NULL
          AND to_regclass('public.sessions') IS NOT NULL
          AND to_regclass('public.preferences') IS NOT NULL
          AND to_regclass('public.service_settings') IS NOT NULL
          AND to_regclass('public.user_pins') IS NOT NULL
          AND to_regclass('public.ai_analysis_cache') IS NOT NULL
          AND to_regclass('public.api_rate_limits') IS NOT NULL
          AND to_regclass('public.merchant_lookup_cache') IS NOT NULL
          AND to_regclass('public.sessions_expires_at_idx') IS NOT NULL
          AND to_regclass('public.ai_analysis_cache_user_updated_idx') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'sessions' AND column_name = 'pin_unlocked_at'
          )
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'sessions' AND column_name = 'pin_failures'
          )
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'sessions' AND column_name = 'pin_locked_until'
          )
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'user_pins' AND column_name = 'pin_failures'
          )
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'user_pins' AND column_name = 'pin_locked_until'
          )
        ) AS ready
      `) as Array<{ ready: boolean }>;
      if (schemaState[0]?.ready) return;

      await db`
        CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        picture TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
      `;
      await Promise.all([
        db`
        CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at BIGINT NOT NULL,
        pin_unlocked_at BIGINT,
        pin_failures INTEGER NOT NULL DEFAULT 0,
        pin_locked_until BIGINT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
        `,
        db`
        CREATE TABLE IF NOT EXISTS preferences (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
        `,
        db`
        CREATE TABLE IF NOT EXISTS service_settings (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
        `,
        db`
        CREATE TABLE IF NOT EXISTS user_pins (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        salt TEXT NOT NULL,
        pin_hash TEXT NOT NULL,
        pin_failures INTEGER NOT NULL DEFAULT 0,
        pin_locked_until BIGINT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
        `,
        db`
        CREATE TABLE IF NOT EXISTS ai_analysis_cache (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        cache_key TEXT NOT NULL,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, cache_key)
        )
        `,
        db`
        CREATE TABLE IF NOT EXISTS api_rate_limits (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        action TEXT NOT NULL,
        window_start BIGINT NOT NULL,
        request_count INTEGER NOT NULL,
        PRIMARY KEY (user_id, action)
      )
        `,
        db`
        CREATE TABLE IF NOT EXISTS merchant_lookup_cache (
          lookup_key TEXT PRIMARY KEY,
          data JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        `,
      ]);
      await Promise.all([
        db`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS pin_unlocked_at BIGINT`,
        db`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS pin_failures INTEGER NOT NULL DEFAULT 0`,
        db`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS pin_locked_until BIGINT`,
        db`ALTER TABLE user_pins ADD COLUMN IF NOT EXISTS pin_failures INTEGER NOT NULL DEFAULT 0`,
        db`ALTER TABLE user_pins ADD COLUMN IF NOT EXISTS pin_locked_until BIGINT`,
      ]);
      await Promise.all([
        db`CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at)`,
        db`CREATE INDEX IF NOT EXISTS ai_analysis_cache_user_updated_idx ON ai_analysis_cache (user_id, updated_at DESC)`,
      ]);
    })()
      .catch((error) => {
        schemaReady = null;
        throw error;
      });
  }
  return schemaReady;
}

export async function getUserBySession(tokenHash: string, now: number): Promise<AuthUser | null> {
  await ensureSchema();
  const rows = (await sql()`
    SELECT users.id, users.email, users.name, users.picture
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ${tokenHash} AND sessions.expires_at > ${now}
    LIMIT 1
  `) as AuthUser[];
  return rows[0] ?? null;
}

export async function getUserByUnlockedSession(tokenHash: string, now: number): Promise<AuthUser | null> {
  await ensureSchema();
  const rows = (await sql()`
    SELECT users.id, users.email, users.name, users.picture
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ${tokenHash}
      AND sessions.expires_at > ${now}
      AND sessions.pin_unlocked_at IS NOT NULL
    LIMIT 1
  `) as AuthUser[];
  return rows[0] ?? null;
}

export async function upsertUser(user: AuthUser): Promise<void> {
  await ensureSchema();
  await sql()`
    INSERT INTO users (id, email, name, picture, updated_at)
    VALUES (${user.id}, ${user.email}, ${user.name}, ${user.picture}, NOW())
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      name = EXCLUDED.name,
      picture = EXCLUDED.picture,
      updated_at = NOW()
  `;
}

export async function insertSession(tokenHash: string, userId: string, expiresAt: number): Promise<void> {
  await ensureSchema();
  await sql()`DELETE FROM sessions WHERE expires_at <= ${Date.now()}`;
  await sql()`
    INSERT INTO sessions (token_hash, user_id, expires_at)
    VALUES (${tokenHash}, ${userId}, ${expiresAt})
  `;
}

async function createGoogleLoginSessionQuery(
  user: AuthUser,
  sessionTokenHash: string,
  expiresAt: number
): Promise<{
  preferences: Pick<BudgetPreferences, "theme" | "autoPinLockMinutes" | "autoLogoutMinutes">;
  hasPin: boolean;
}> {
  const rows = (await sql()`
    WITH expired_sessions AS (
      DELETE FROM sessions
      WHERE expires_at <= ${Date.now()}
      RETURNING token_hash
    ), upserted_user AS (
      INSERT INTO users (id, email, name, picture, updated_at)
      VALUES (${user.id}, ${user.email}, ${user.name}, ${user.picture}, NOW())
      ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        name = EXCLUDED.name,
        picture = EXCLUDED.picture,
        updated_at = NOW()
      RETURNING id
    ), created_session AS (
      INSERT INTO sessions (token_hash, user_id, expires_at)
      SELECT ${sessionTokenHash}, id, ${expiresAt}
      FROM upserted_user
      RETURNING user_id
    )
    SELECT
      preferences.data->>'theme' AS theme,
      preferences.data->>'autoPinLockMinutes' AS "autoPinLockMinutes",
      preferences.data->>'autoLogoutMinutes' AS "autoLogoutMinutes",
      EXISTS (
        SELECT 1
        FROM user_pins
        WHERE user_pins.user_id = created_session.user_id
      ) AS "hasPin"
    FROM created_session
    LEFT JOIN preferences ON preferences.user_id = created_session.user_id
  `) as Array<{
    theme?: string | null;
    autoPinLockMinutes?: string | null;
    autoLogoutMinutes?: string | null;
    hasPin: boolean;
  }>;
  const row = rows[0];
  const parsedAutoPinLock = Number(row?.autoPinLockMinutes);
  const parsedAutoLogout = Number(row?.autoLogoutMinutes);
  return {
    preferences: {
      theme: row?.theme === "dark" ? "dark" : PREFS_DEFAULT.theme,
      autoPinLockMinutes:
        Number.isInteger(parsedAutoPinLock) && parsedAutoPinLock >= 1 && parsedAutoPinLock <= 1_440
          ? parsedAutoPinLock
          : PREFS_DEFAULT.autoPinLockMinutes,
      autoLogoutMinutes:
        Number.isInteger(parsedAutoLogout) && parsedAutoLogout >= 1 && parsedAutoLogout <= 1_440
          ? parsedAutoLogout
          : PREFS_DEFAULT.autoLogoutMinutes,
    },
    hasPin: Boolean(row?.hasPin),
  };
}

/**
 * Creates the Google session and returns everything needed to render the PIN
 * gate in one database round-trip without leaking private preferences before
 * PIN unlock. Normal requests skip schema DDL; a fresh database still
 * self-recovers by initializing the schema and retrying once.
 */
export async function createGoogleLoginSession(
  user: AuthUser,
  sessionTokenHash: string,
  expiresAt: number
): Promise<{
  preferences: Pick<BudgetPreferences, "theme" | "autoPinLockMinutes" | "autoLogoutMinutes">;
  hasPin: boolean;
}> {
  try {
    return await createGoogleLoginSessionQuery(user, sessionTokenHash, expiresAt);
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    await ensureSchema();
    return createGoogleLoginSessionQuery(user, sessionTokenHash, expiresAt);
  }
}

export async function deleteSession(tokenHash: string): Promise<void> {
  await ensureSchema();
  await sql()`DELETE FROM sessions WHERE token_hash = ${tokenHash}`;
}

export async function getPinAttemptState(userId: string): Promise<{ failures: number; lockedUntil: number | null } | null> {
  await ensureSchema();
  const rows = (await sql()`
    SELECT pin_failures AS failures, pin_locked_until AS "lockedUntil"
    FROM user_pins
    WHERE user_id = ${userId}
    LIMIT 1
  `) as Array<{ failures: number; lockedUntil: number | null }>;
  return rows[0] ?? null;
}

export async function recordPinFailure(userId: string, now: number, maxFailures: number, lockMs: number): Promise<void> {
  await ensureSchema();
  await sql()`
    UPDATE user_pins
    SET
      pin_failures = CASE
        WHEN pin_locked_until IS NOT NULL AND pin_locked_until <= ${now} THEN 1
        ELSE pin_failures + 1
      END,
      pin_locked_until = CASE
        WHEN (CASE WHEN pin_locked_until IS NOT NULL AND pin_locked_until <= ${now} THEN 1 ELSE pin_failures + 1 END) >= ${maxFailures}
          THEN ${now + lockMs}
        ELSE NULL
      END
    WHERE user_id = ${userId}
  `;
}

export async function unlockSession(tokenHash: string, userId: string, now: number): Promise<void> {
  await ensureSchema();
  await Promise.all([
    sql()`
      UPDATE sessions
      SET pin_unlocked_at = ${now}, pin_failures = 0, pin_locked_until = NULL
      WHERE token_hash = ${tokenHash}
    `,
    sql()`
      UPDATE user_pins
      SET pin_failures = 0, pin_locked_until = NULL
      WHERE user_id = ${userId}
    `,
  ]);
}

export async function lockSession(tokenHash: string): Promise<void> {
  await ensureSchema();
  await sql()`
    UPDATE sessions
    SET pin_unlocked_at = NULL
    WHERE token_hash = ${tokenHash}
  `;
}

export async function getPreferences(userId: string): Promise<BudgetPreferences> {
  await ensureSchema();
  const rows = (await sql()`
    SELECT data
    FROM preferences
    WHERE user_id = ${userId}
    LIMIT 1
  `) as Array<{ data: BudgetPreferences }>;
  return { ...PREFS_DEFAULT, ...(rows[0]?.data ?? {}) };
}

export async function upsertPreferences(userId: string, prefs: BudgetPreferences): Promise<void> {
  await ensureSchema();
  await sql()`
    INSERT INTO preferences (user_id, data, updated_at)
    VALUES (${userId}, ${JSON.stringify(prefs)}::jsonb, NOW())
    ON CONFLICT (user_id) DO UPDATE SET
      data = EXCLUDED.data,
      updated_at = NOW()
  `;
}

export async function patchStoredPreferences(
  userId: string,
  patch: Partial<BudgetPreferences>
): Promise<BudgetPreferences> {
  await ensureSchema();
  const inserted = { ...PREFS_DEFAULT, ...patch };
  const rows = (await sql()`
    INSERT INTO preferences (user_id, data, updated_at)
    VALUES (${userId}, ${JSON.stringify(inserted)}::jsonb, NOW())
    ON CONFLICT (user_id) DO UPDATE SET
      data = preferences.data || ${JSON.stringify(patch)}::jsonb,
      updated_at = NOW()
    RETURNING data
  `) as Array<{ data: BudgetPreferences }>;
  return { ...PREFS_DEFAULT, ...(rows[0]?.data ?? {}) };
}

async function patchPreferencesForSessionQuery(
  tokenHash: string,
  now: number,
  patch: Partial<BudgetPreferences>
): Promise<BudgetPreferences | null> {
  const inserted = { ...PREFS_DEFAULT, ...patch };
  const rows = (await sql()`
    WITH authenticated AS (
      SELECT user_id
      FROM sessions
      WHERE token_hash = ${tokenHash} AND expires_at > ${now} AND pin_unlocked_at IS NOT NULL
      LIMIT 1
    )
    INSERT INTO preferences (user_id, data, updated_at)
    SELECT user_id, ${JSON.stringify(inserted)}::jsonb, NOW()
    FROM authenticated
    ON CONFLICT (user_id) DO UPDATE SET
      data = preferences.data || ${JSON.stringify(patch)}::jsonb,
      updated_at = NOW()
    RETURNING data
  `) as Array<{ data: BudgetPreferences }>;
  const data = rows[0]?.data;
  return data ? { ...PREFS_DEFAULT, ...data } : null;
}

function isMissingTableError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === "42P01"
  );
}

/**
 * Authenticates the bearer session and updates preferences in one Neon
 * round-trip. A valid session implies that the schema already exists, so the
 * expensive DDL bootstrap is only used as a recovery path for a fresh DB.
 */
export async function patchStoredPreferencesForSession(
  sessionTokenHash: string,
  now: number,
  patch: Partial<BudgetPreferences>
): Promise<BudgetPreferences | null> {
  try {
    return await patchPreferencesForSessionQuery(sessionTokenHash, now, patch);
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    await ensureSchema();
    return patchPreferencesForSessionQuery(sessionTokenHash, now, patch);
  }
}

export interface CategoryOverridePatchResult {
  merchant: string;
  category: string | null;
  revision: string;
}

async function patchCategoryOverrideForSessionQuery(
  sessionTokenHash: string,
  now: number,
  merchant: string,
  category: string | null
): Promise<CategoryOverridePatchResult | null> {
  const initialOverrides = category === null ? {} : { [merchant]: category };
  const inserted = { ...PREFS_DEFAULT, sectionOverrides: initialOverrides };
  const rows = category === null
    ? (await sql()`
        WITH authenticated AS (
          SELECT user_id
          FROM sessions
          WHERE token_hash = ${sessionTokenHash} AND expires_at > ${now} AND pin_unlocked_at IS NOT NULL
          LIMIT 1
        )
        INSERT INTO preferences (user_id, data, updated_at)
        SELECT user_id, ${JSON.stringify(inserted)}::jsonb, NOW()
        FROM authenticated
        ON CONFLICT (user_id) DO UPDATE SET
          data = jsonb_set(
            preferences.data,
            '{sectionOverrides}',
            COALESCE(preferences.data->'sectionOverrides', '{}'::jsonb) - ${merchant},
            true
          ),
          updated_at = NOW()
        RETURNING updated_at::text AS revision
      `)
    : (await sql()`
        WITH authenticated AS (
          SELECT user_id
          FROM sessions
          WHERE token_hash = ${sessionTokenHash} AND expires_at > ${now} AND pin_unlocked_at IS NOT NULL
          LIMIT 1
        )
        INSERT INTO preferences (user_id, data, updated_at)
        SELECT user_id, ${JSON.stringify(inserted)}::jsonb, NOW()
        FROM authenticated
        ON CONFLICT (user_id) DO UPDATE SET
          data = jsonb_set(
            preferences.data,
            '{sectionOverrides}',
            COALESCE(preferences.data->'sectionOverrides', '{}'::jsonb) || ${JSON.stringify({ [merchant]: category })}::jsonb,
            true
          ),
          updated_at = NOW()
        RETURNING updated_at::text AS revision
      `);
  const revision = (rows as Array<{ revision: string }>)[0]?.revision;
  return revision ? { merchant, category, revision } : null;
}

export async function patchCategoryOverrideForSession(
  sessionTokenHash: string,
  now: number,
  merchant: string,
  category: string | null
): Promise<CategoryOverridePatchResult | null> {
  try {
    return await patchCategoryOverrideForSessionQuery(sessionTokenHash, now, merchant, category);
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
    await ensureSchema();
    return patchCategoryOverrideForSessionQuery(sessionTokenHash, now, merchant, category);
  }
}

export async function getServiceSettings(userId: string): Promise<ServiceSettings> {
  await ensureSchema();
  const rows = (await sql()`
    SELECT data
    FROM service_settings
    WHERE user_id = ${userId}
    LIMIT 1
  `) as Array<{ data: ServiceSettings }>;
  return decryptServiceSettings({ ...SERVICE_SETTINGS_DEFAULT, ...(rows[0]?.data ?? {}) });
}

export async function upsertServiceSettings(userId: string, settings: ServiceSettings): Promise<void> {
  await ensureSchema();
  const stored = encryptServiceSettings(settings);
  await sql()`
    INSERT INTO service_settings (user_id, data, updated_at)
    VALUES (${userId}, ${JSON.stringify(stored)}::jsonb, NOW())
    ON CONFLICT (user_id) DO UPDATE SET
      data = EXCLUDED.data,
      updated_at = NOW()
  `;
}

export async function getAIAnalysisCache<T = unknown>(
  userId: string,
  cacheKey: string
): Promise<AIAnalysisCacheRecord<T> | null> {
  await ensureSchema();
  const rows = (await sql()`
    SELECT data, updated_at AS "updatedAt"
    FROM ai_analysis_cache
    WHERE user_id = ${userId} AND cache_key = ${cacheKey}
    LIMIT 1
  `) as Array<{ data: T; updatedAt: Date | string }>;
  const row = rows[0];
  if (!row) return null;
  return {
    data: row.data,
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  };
}

export async function upsertAIAnalysisCache<T = unknown>(
  userId: string,
  cacheKey: string,
  data: T
): Promise<string> {
  await ensureSchema();
  const rows = (await sql()`
    INSERT INTO ai_analysis_cache (user_id, cache_key, data, updated_at)
    VALUES (${userId}, ${cacheKey}, ${JSON.stringify(data)}::jsonb, NOW())
    ON CONFLICT (user_id, cache_key) DO UPDATE SET
      data = EXCLUDED.data,
      updated_at = NOW()
    RETURNING updated_at AS "updatedAt"
  `) as Array<{ updatedAt: Date | string }>;
  const updatedAt = rows[0]?.updatedAt;
  await sql()`
    DELETE FROM ai_analysis_cache
    WHERE user_id = ${userId}
      AND cache_key NOT IN (
        SELECT cache_key
        FROM ai_analysis_cache
        WHERE user_id = ${userId}
        ORDER BY updated_at DESC
        LIMIT 200
      )
  `;
  return updatedAt instanceof Date ? updatedAt.toISOString() : String(updatedAt ?? new Date().toISOString());
}

export async function getMerchantLookupCache<T = unknown>(
  lookupKey: string,
  maxAgeMs: number,
  now = Date.now()
): Promise<T | undefined> {
  await ensureSchema();
  const rows = (await sql()`
    SELECT data, updated_at AS "updatedAt"
    FROM merchant_lookup_cache
    WHERE lookup_key = ${lookupKey}
    LIMIT 1
  `) as Array<{ data: T; updatedAt: Date | string }>;
  const row = rows[0];
  if (!row) return undefined;
  const updatedAt = row.updatedAt instanceof Date ? row.updatedAt.getTime() : new Date(row.updatedAt).getTime();
  return Number.isFinite(updatedAt) && now - updatedAt <= maxAgeMs ? row.data : undefined;
}

export async function upsertMerchantLookupCache<T>(lookupKey: string, data: T): Promise<void> {
  await ensureSchema();
  await sql()`
    INSERT INTO merchant_lookup_cache (lookup_key, data, updated_at)
    VALUES (${lookupKey}, ${JSON.stringify(data)}::jsonb, NOW())
    ON CONFLICT (lookup_key) DO UPDATE SET
      data = EXCLUDED.data,
      updated_at = NOW()
  `;
}

export async function getPinCredential(userId: string): Promise<{ salt: string; pinHash: string } | null> {
  await ensureSchema();
  const rows = (await sql()`
    SELECT salt, pin_hash AS "pinHash"
    FROM user_pins
    WHERE user_id = ${userId}
    LIMIT 1
  `) as Array<{ salt: string; pinHash: string }>;
  return rows[0] ?? null;
}

export async function upsertPinCredential(userId: string, salt: string, pinHash: string): Promise<void> {
  await ensureSchema();
  await sql()`
    INSERT INTO user_pins (user_id, salt, pin_hash, updated_at)
    VALUES (${userId}, ${salt}, ${pinHash}, NOW())
    ON CONFLICT (user_id) DO UPDATE SET
      salt = EXCLUDED.salt,
      pin_hash = EXCLUDED.pin_hash,
      updated_at = NOW()
  `;
}

export async function consumeRateLimit(
  userId: string,
  action: string,
  limit: number,
  windowMs: number,
  now = Date.now()
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  await ensureSchema();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const rows = (await sql()`
    INSERT INTO api_rate_limits (user_id, action, window_start, request_count)
    VALUES (${userId}, ${action}, ${windowStart}, 1)
    ON CONFLICT (user_id, action) DO UPDATE SET
      window_start = CASE
        WHEN api_rate_limits.window_start = ${windowStart} THEN api_rate_limits.window_start
        ELSE ${windowStart}
      END,
      request_count = CASE
        WHEN api_rate_limits.window_start = ${windowStart} THEN api_rate_limits.request_count + 1
        ELSE 1
      END
    RETURNING request_count AS count
  `) as Array<{ count: number }>;
  const count = rows[0]?.count ?? limit + 1;
  return {
    allowed: count <= limit,
    retryAfterSeconds: Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000)),
  };
}
