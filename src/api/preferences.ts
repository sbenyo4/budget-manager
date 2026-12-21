import { authFetch, setAuthToken } from "./authToken";
import { recordPatchRequest } from "../logic/performanceMetrics";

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

export interface SectionOverrideDelta {
  merchant: string;
  category: string | null;
}

export function singleSectionOverrideDelta(
  previous: Record<string, string>,
  next: Record<string, string>
): SectionOverrideDelta | null {
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  let delta: SectionOverrideDelta | null = null;
  for (const merchant of keys) {
    if (previous[merchant] === next[merchant]) continue;
    if (delta) return null;
    delta = { merchant, category: next[merchant] ?? null };
  }
  return delta;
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

export const emptyPreferences: BudgetPreferences = {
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

export const emptyServiceSettings: ServiceSettings = {
  openFinanceClientId: "",
  openFinanceClientSecret: "",
  openFinanceUserId: "",
  openFinanceApiPrefix: "api",
  aiProvider: "openai",
  aiApiKey: "",
  aiModel: "gpt-4o-mini",
};

let lastKnownPreferences = emptyPreferences;

function normalizeClientPreferences(value: Partial<BudgetPreferences>): BudgetPreferences {
  return {
    ...emptyPreferences,
    ...value,
    sectionOverrides:
      value.sectionOverrides && typeof value.sectionOverrides === "object" && !Array.isArray(value.sectionOverrides)
        ? value.sectionOverrides
        : emptyPreferences.sectionOverrides,
    installmentOverrides:
      value.installmentOverrides && typeof value.installmentOverrides === "object" && !Array.isArray(value.installmentOverrides)
        ? value.installmentOverrides
        : emptyPreferences.installmentOverrides,
    oneTimeExpenses: Array.isArray(value.oneTimeExpenses) ? value.oneTimeExpenses : emptyPreferences.oneTimeExpenses,
    fixedExpenses: Array.isArray(value.fixedExpenses) ? value.fixedExpenses : emptyPreferences.fixedExpenses,
    alertApprovals:
      value.alertApprovals && typeof value.alertApprovals === "object" && !Array.isArray(value.alertApprovals)
        ? Object.fromEntries(
            Object.entries(value.alertApprovals).filter(
              ([key, amount]) =>
                key.length <= 300 &&
                typeof amount === "number" &&
                Number.isFinite(amount) &&
                amount >= 0
            )
          )
        : emptyPreferences.alertApprovals,
    transactionNotes:
      value.transactionNotes && typeof value.transactionNotes === "object" && !Array.isArray(value.transactionNotes)
        ? Object.fromEntries(
            Object.entries(value.transactionNotes)
              .filter(([key, note]) => key.length > 0 && key.length <= 300 && typeof note === "string")
              .map(([key, note]) => [key, note.trim().slice(0, 500)])
              .filter(([, note]) => note.length > 0)
          )
        : emptyPreferences.transactionNotes,
    savedSearches: Array.isArray(value.savedSearches)
      ? value.savedSearches.filter(
          (item): item is SavedSearch =>
            Boolean(item) &&
            typeof item === "object" &&
            !Array.isArray(item) &&
            typeof item.id === "string" &&
            item.id.trim().length > 0 &&
            typeof item.name === "string" &&
            item.name.trim().length > 0
        )
      : emptyPreferences.savedSearches,
    todoTransactionIds: Array.isArray(value.todoTransactionIds)
      ? [...new Set(value.todoTransactionIds.filter((item): item is string => typeof item === "string" && item.trim().length > 0))]
      : emptyPreferences.todoTransactionIds,
    watchedMerchants: Array.isArray(value.watchedMerchants)
      ? [...new Set(value.watchedMerchants.filter((item): item is string => typeof item === "string" && item.trim().length > 0))]
      : emptyPreferences.watchedMerchants,
    dismissedPopupAlertIds: Array.isArray(value.dismissedPopupAlertIds)
      ? [...new Set(value.dismissedPopupAlertIds.filter((item): item is string => typeof item === "string" && item.trim().length > 0))]
      : emptyPreferences.dismissedPopupAlertIds,
    highCheckingBalanceThreshold:
      typeof value.highCheckingBalanceThreshold === "number" &&
      Number.isFinite(value.highCheckingBalanceThreshold) &&
      value.highCheckingBalanceThreshold >= 0
        ? value.highCheckingBalanceThreshold
        : emptyPreferences.highCheckingBalanceThreshold,
    mediumHighlightThreshold:
      typeof value.mediumHighlightThreshold === "number" &&
      Number.isFinite(value.mediumHighlightThreshold) &&
      value.mediumHighlightThreshold >= 0
        ? value.mediumHighlightThreshold
        : emptyPreferences.mediumHighlightThreshold,
    highHighlightThreshold:
      typeof value.highHighlightThreshold === "number" &&
      Number.isFinite(value.highHighlightThreshold) &&
      value.highHighlightThreshold >= 0
        ? value.highHighlightThreshold
        : emptyPreferences.highHighlightThreshold,
    autoPinLockMinutes:
      Number.isInteger(value.autoPinLockMinutes) &&
      Number(value.autoPinLockMinutes) >= 1 &&
      Number(value.autoPinLockMinutes) <= 1_440
        ? Number(value.autoPinLockMinutes)
        : emptyPreferences.autoPinLockMinutes,
    autoLogoutMinutes:
      Number.isInteger(value.autoLogoutMinutes) &&
      Number(value.autoLogoutMinutes) >= 1 &&
      Number(value.autoLogoutMinutes) <= 1_440
        ? Number(value.autoLogoutMinutes)
        : emptyPreferences.autoLogoutMinutes,
  };
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  if (init?.method === "PATCH") recordPatchRequest(url, init.body);
  const res = await authFetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    let message = text || `Request failed (${res.status})`;
    try {
      const body = JSON.parse(text) as { error?: unknown };
      if (typeof body.error === "string") message = body.error;
    } catch {
      // Keep the raw response text when the body is not JSON.
    }
    throw new ApiRequestError(message, res.status);
  }
  return (await res.json()) as T;
}

class ApiRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiRequestError";
  }
}

let categoryDeltaEndpointSupported: boolean | undefined;

export function getAuthConfig(): Promise<{ googleClientId: string }> {
  return apiJson("/api/auth/config");
}

export function getCurrentUser(): Promise<{ user: AuthUser | null }> {
  return apiJson("/api/auth/me");
}

export async function loginWithGoogle(credential: string): Promise<{
  user: AuthUser;
  preferences: BudgetPreferences;
  hasPin: boolean;
}> {
  const result = await apiJson<{
    user: AuthUser;
    token: string;
    preferences?: Partial<BudgetPreferences>;
    hasPin?: boolean;
  }>("/api/auth/google", {
    method: "POST",
    body: JSON.stringify({ credential }),
  });
  setAuthToken(result.token);
  if (result.preferences && typeof result.hasPin === "boolean") {
    lastKnownPreferences = normalizeClientPreferences(result.preferences);
    return { user: result.user, preferences: lastKnownPreferences, hasPin: result.hasPin };
  }

  // Temporary compatibility for a locally running client pointed at an older
  // deployment. These requests run in parallel instead of recreating the old
  // sequential login waterfall.
  const [preferences, { hasPin }] = await Promise.all([loadPreferences(), getPinStatus()]);
  return { user: result.user, preferences, hasPin };
}

export function logout(): Promise<{ ok: true }> {
  const request = apiJson<{ ok: true }>("/api/auth/logout", { method: "POST", body: "{}" });
  setAuthToken("");
  lastKnownPreferences = emptyPreferences;
  return request;
}

export async function loadPreferences(): Promise<BudgetPreferences> {
  lastKnownPreferences = normalizeClientPreferences(await apiJson<Partial<BudgetPreferences>>("/api/preferences"));
  return lastKnownPreferences;
}

export async function savePreferences(preferences: BudgetPreferences): Promise<BudgetPreferences> {
  const saved = await apiJson<Partial<BudgetPreferences>>("/api/preferences", {
    method: "PUT",
    body: JSON.stringify(preferences),
  });
  lastKnownPreferences = normalizeClientPreferences({ ...preferences, ...saved });
  return lastKnownPreferences;
}

export function wereAlertApprovalsPersisted(
  requested: Record<string, number>,
  persisted: unknown
): boolean {
  return (
    Boolean(persisted) &&
    typeof persisted === "object" &&
    !Array.isArray(persisted) &&
    Object.entries(requested).every(
      ([key, value]) => (persisted as Record<string, unknown>)[key] === value
    )
  );
}

export function wereTransactionNotesPersisted(
  requested: Record<string, string>,
  persisted: unknown
): boolean {
  return (
    Boolean(persisted) &&
    typeof persisted === "object" &&
    !Array.isArray(persisted) &&
    Object.entries(requested).every(
      ([key, value]) => (persisted as Record<string, unknown>)[key] === value
    )
  );
}

export async function patchPreferences(preferences: Partial<BudgetPreferences>): Promise<BudgetPreferences> {
  if (
    categoryDeltaEndpointSupported !== false &&
    Object.keys(preferences).length === 1 &&
    preferences.sectionOverrides
  ) {
    const delta = singleSectionOverrideDelta(lastKnownPreferences.sectionOverrides, preferences.sectionOverrides);
    if (delta) {
      try {
        const saved = await apiJson<SectionOverrideDelta & { revision: string }>("/api/category-override", {
          method: "PATCH",
          body: JSON.stringify(delta),
        });
        if (saved.merchant !== delta.merchant || saved.category !== delta.category || !saved.revision) {
          throw new Error("Category override was not confirmed by the server");
        }
        categoryDeltaEndpointSupported = true;
        const sectionOverrides = { ...lastKnownPreferences.sectionOverrides };
        if (saved.category === null) delete sectionOverrides[saved.merchant];
        else sectionOverrides[saved.merchant] = saved.category;
        lastKnownPreferences = normalizeClientPreferences({ ...lastKnownPreferences, sectionOverrides });
        return lastKnownPreferences;
      } catch (error) {
        if (!(error instanceof ApiRequestError) || (error.status !== 404 && error.status !== 405)) throw error;
        categoryDeltaEndpointSupported = false;
      }
    }
  }
  const saved = await apiJson<Partial<BudgetPreferences>>("/api/preferences", {
    method: "PATCH",
    body: JSON.stringify(preferences),
  });
  if (preferences.alertApprovals) {
    if (!wereAlertApprovalsPersisted(preferences.alertApprovals, saved.alertApprovals)) {
      throw new Error("האישור לא נשמר בשרת. יש לעדכן את שירות ה-API ולנסות שוב.");
    }
  }
  if (preferences.transactionNotes) {
    if (!wereTransactionNotesPersisted(preferences.transactionNotes, saved.transactionNotes)) {
      throw new Error("ההערה לא נשמרה בשרת. יש לעדכן (לפרוס) את שירות ה-API ולנסות שוב.");
    }
  }
  if (preferences.savedSearches && !Array.isArray(saved.savedSearches)) {
    throw new Error("החיפוש השמור לא נשמר בשרת. יש לעדכן (לפרוס) את שירות ה-API ולנסות שוב.");
  }
  if (preferences.todoTransactionIds && !Array.isArray(saved.todoTransactionIds)) {
    throw new Error("סימון לטיפול לא נשמר בשרת. יש לעדכן (לפרוס) את שירות ה-API ולנסות שוב.");
  }
  if (preferences.watchedMerchants && !Array.isArray(saved.watchedMerchants)) {
    throw new Error("רשימת המעקב לא נשמרה בשרת. יש לעדכן (לפרוס) את שירות ה-API ולנסות שוב.");
  }
  if (preferences.dismissedPopupAlertIds && !Array.isArray(saved.dismissedPopupAlertIds)) {
    throw new Error("אישור ההתראה לא נשמר בשרת. יש לעדכן (לפרוס) את שירות ה-API ולנסות שוב.");
  }
  if (
    (preferences.mediumHighlightThreshold !== undefined &&
      saved.mediumHighlightThreshold !== preferences.mediumHighlightThreshold) ||
    (preferences.highHighlightThreshold !== undefined &&
      saved.highHighlightThreshold !== preferences.highHighlightThreshold)
  ) {
    throw new Error("רמות ההדגשה לא נשמרו בשרת. יש לעדכן (לפרוס) את שירות ה-API ולנסות שוב.");
  }
  lastKnownPreferences = normalizeClientPreferences({ ...lastKnownPreferences, ...saved, ...preferences });
  return lastKnownPreferences;
}

export function loadServiceSettings(): Promise<ServiceSettings> {
  return apiJson("/api/service-settings");
}

export function saveServiceSettings(settings: ServiceSettings): Promise<ServiceSettings> {
  return apiJson("/api/service-settings", {
    method: "PUT",
    body: JSON.stringify(settings),
  });
}

export function patchServiceSettings(settings: Partial<ServiceSettings>): Promise<ServiceSettings> {
  return apiJson("/api/service-settings", {
    method: "PATCH",
    body: JSON.stringify(settings),
  });
}

export interface AIAnalysisResult {
  score: number;
  summary: string;
  strengths: string[];
  risks: string[];
  recommendations: string[];
}

export interface AIAnalysisResponse {
  result: AIAnalysisResult | null;
  cached: boolean;
  updatedAt: string | null;
}

export function analyzeBudgetWithAI(payload: {
  analysisMode: "month" | "trend";
  periodLabel: string;
  transactions: unknown[];
  analytics?: unknown;
  userProfile?: {
    householdAge: number | null;
    householdSize: number | null;
  };
  forceRefresh?: boolean;
  cacheOnly?: boolean;
}): Promise<AIAnalysisResponse> {
  return apiJson("/api/ai-analysis", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function loadAIModels(settings: Pick<ServiceSettings, "aiProvider" | "aiApiKey">): Promise<{ models: string[] }> {
  return apiJson("/api/ai-models", {
    method: "POST",
    body: JSON.stringify(settings),
  });
}

export function getPinStatus(): Promise<{ hasPin: boolean }> {
  return apiJson("/api/pin");
}

export function setupPin(pin: string): Promise<{ ok: true }> {
  return apiJson("/api/pin", {
    method: "PUT",
    body: JSON.stringify({ pin }),
  });
}

export function verifyPin(pin: string): Promise<{ ok: boolean }> {
  return apiJson("/api/pin", {
    method: "POST",
    body: JSON.stringify({ pin }),
  });
}

export function lockPin(): Promise<{ ok: true }> {
  return apiJson("/api/pin", {
    method: "DELETE",
  });
}
