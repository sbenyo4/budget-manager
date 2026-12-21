import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { fetchBudgetData } from "./api/openFinance";
import { createPreferencePatchQueue, type PreferencePatchQueue } from "./api/preferencePatchQueue";
import {
  emptyServiceSettings,
  emptyPreferences,
  getAuthConfig,
  getCurrentUser,
  loadPreferences,
  loadServiceSettings,
  loginWithGoogle,
  logout,
  patchPreferences,
  patchServiceSettings,
  getPinStatus,
  loadAIModels,
  lockPin,
  setupPin,
  verifyPin,
  type AuthUser,
  type BudgetPreferences,
  type ServiceSettings,
} from "./api/preferences";
import { buildPeriods, tagSalaries } from "./logic/periods";
import { applyCategoryOverrides } from "./logic/categoryOverrides";
import type { CheckingBalance, Transaction } from "./types";
import { MonthlyView } from "./components/MonthlyView";
import { BellIcon, NotificationsModal } from "./components/NotificationsModal";
import { PerformanceProfiler } from "./components/PerformanceProfiler";
import { canonicalWatchedMerchant, collectKnownMerchants, detectPopupAlerts, type PopupAlert } from "./logic/popupAlerts";

const TrendsView = lazy(() => import("./components/TrendsView").then((m) => ({ default: m.TrendsView })));
const AlertsView = lazy(() => import("./components/AlertsView").then((m) => ({ default: m.AlertsView })));
const AIAnalysisView = lazy(() => import("./components/AIAnalysisView").then((m) => ({ default: m.AIAnalysisView })));
import { useAutoLogout } from "./hooks/useAutoLogout";
import { useBodyScrollLock } from "./hooks/useBodyScrollLock";
import { useDraggableModal } from "./hooks/useDraggableModal";
import { markPerformanceInteraction } from "./logic/performanceMetrics";
import { futureDataEndIso } from "./logic/dateRange";
import {
  detectHighCheckingBalanceAlert,
  detectTransactionAlerts,
  mergeAlertApprovals,
  type TransactionAlert,
} from "./logic/transactionAlerts";

type ThemeMode = "light" | "dark";
type PinGateMode = "checking" | "setup" | "locked" | "unlocked" | "unavailable";
type AppView = "monthly" | "trends" | "alerts" | "ai";
type SettingsPreferences = Pick<
  BudgetPreferences,
  | "highAmountThreshold"
  | "mediumHighlightThreshold"
  | "highHighlightThreshold"
  | "highCheckingBalanceThreshold"
  | "householdBirthDate"
  | "householdAge"
  | "householdSize"
  | "autoPinLockMinutes"
  | "autoLogoutMinutes"
>;

function readInitialTheme(): ThemeMode {
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function isMissingServiceSettingsError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message === "SERVICE_SETTINGS_REQUIRED" || message === "NOT_CONFIGURED";
}

function serviceSettingsSaveErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    message === "AUTH_REQUIRED" ||
    message.includes("AUTH_REQUIRED") ||
    message.includes("NOT_FOUND") ||
    message.includes("page could not be found") ||
    message.includes("/api/service-settings")
  ) {
    return "לא ניתן לשמור הגדרות. יש להתחבר שוב עם Google ולוודא שהפריסה האחרונה ב-Vercel כוללת את נתיב ההגדרות.";
  }
  return message;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (config: { client_id: string; callback: (response: { credential?: string }) => void }) => void;
          renderButton: (element: HTMLElement, options: Record<string, string | number | boolean>) => void;
        };
      };
    };
  }
}

function isoDaysAgo(days: number): string {
  const now = new Date();
  const d = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - days));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function normalizePin(value: string): string {
  return value.replace(/\D/g, "").slice(0, 4);
}

function calculateAgeFromBirthDate(birthDate: string, now = new Date()): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return null;
  const [year, month, day] = birthDate.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getTime() > now.getTime()
  ) {
    return null;
  }
  let age = now.getFullYear() - year;
  const birthdayThisYear = new Date(now.getFullYear(), month - 1, day);
  if (now < birthdayThisYear) age -= 1;
  return age > 0 ? age : null;
}

function changedPreferences(previous: BudgetPreferences, next: BudgetPreferences): Partial<BudgetPreferences> {
  const patch: Partial<BudgetPreferences> = {};
  if (previous.highAmountThreshold !== next.highAmountThreshold) patch.highAmountThreshold = next.highAmountThreshold;
  if (previous.mediumHighlightThreshold !== next.mediumHighlightThreshold) {
    patch.mediumHighlightThreshold = next.mediumHighlightThreshold;
  }
  if (previous.highHighlightThreshold !== next.highHighlightThreshold) {
    patch.highHighlightThreshold = next.highHighlightThreshold;
  }
  if (previous.highCheckingBalanceThreshold !== next.highCheckingBalanceThreshold) {
    patch.highCheckingBalanceThreshold = next.highCheckingBalanceThreshold;
  }
  if (previous.householdBirthDate !== next.householdBirthDate) patch.householdBirthDate = next.householdBirthDate;
  if (previous.householdAge !== next.householdAge) patch.householdAge = next.householdAge;
  if (previous.householdSize !== next.householdSize) patch.householdSize = next.householdSize;
  if (previous.autoPinLockMinutes !== next.autoPinLockMinutes) patch.autoPinLockMinutes = next.autoPinLockMinutes;
  if (previous.autoLogoutMinutes !== next.autoLogoutMinutes) patch.autoLogoutMinutes = next.autoLogoutMinutes;
  if (previous.theme !== next.theme) patch.theme = next.theme;
  if (JSON.stringify(previous.sectionOverrides) !== JSON.stringify(next.sectionOverrides)) {
    patch.sectionOverrides = next.sectionOverrides;
  }
  if (JSON.stringify(previous.installmentOverrides) !== JSON.stringify(next.installmentOverrides)) {
    patch.installmentOverrides = next.installmentOverrides;
  }
  if (JSON.stringify(previous.oneTimeExpenses) !== JSON.stringify(next.oneTimeExpenses)) {
    patch.oneTimeExpenses = next.oneTimeExpenses;
  }
  if (JSON.stringify(previous.fixedExpenses) !== JSON.stringify(next.fixedExpenses)) {
    patch.fixedExpenses = next.fixedExpenses;
  }
  if (JSON.stringify(previous.alertApprovals) !== JSON.stringify(next.alertApprovals)) {
    patch.alertApprovals = next.alertApprovals;
  }
  if (JSON.stringify(previous.transactionNotes) !== JSON.stringify(next.transactionNotes)) {
    patch.transactionNotes = next.transactionNotes;
  }
  if (JSON.stringify(previous.savedSearches) !== JSON.stringify(next.savedSearches)) {
    patch.savedSearches = next.savedSearches;
  }
  if (JSON.stringify(previous.todoTransactionIds) !== JSON.stringify(next.todoTransactionIds)) {
    patch.todoTransactionIds = next.todoTransactionIds;
  }
  if (JSON.stringify(previous.watchedMerchants) !== JSON.stringify(next.watchedMerchants)) {
    patch.watchedMerchants = next.watchedMerchants;
  }
  if (JSON.stringify(previous.dismissedPopupAlertIds) !== JSON.stringify(next.dismissedPopupAlertIds)) {
    patch.dismissedPopupAlertIds = next.dismissedPopupAlertIds;
  }
  return patch;
}

function changedServiceSettings(previous: ServiceSettings, next: ServiceSettings): Partial<ServiceSettings> {
  const patch: Partial<ServiceSettings> = {};
  if (previous.openFinanceClientId !== next.openFinanceClientId) patch.openFinanceClientId = next.openFinanceClientId;
  if (previous.openFinanceClientSecret !== next.openFinanceClientSecret) patch.openFinanceClientSecret = next.openFinanceClientSecret;
  if (previous.openFinanceUserId !== next.openFinanceUserId) patch.openFinanceUserId = next.openFinanceUserId;
  if (previous.openFinanceApiPrefix !== next.openFinanceApiPrefix) patch.openFinanceApiPrefix = next.openFinanceApiPrefix;
  if (previous.aiProvider !== next.aiProvider) patch.aiProvider = next.aiProvider;
  if (previous.aiApiKey !== next.aiApiKey) patch.aiApiKey = next.aiApiKey;
  if (previous.aiModel !== next.aiModel) patch.aiModel = next.aiModel;
  return patch;
}

function hasPatchValue(patch: object): boolean {
  return Object.keys(patch).length > 0;
}

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="app">
          <div className="error-box">
            שגיאת תצוגה: {this.state.error.message}
            <br />
            <button className="table-toggle" onClick={() => window.location.reload()}>
              רענון
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <BudgetApp />
    </AppErrorBoundary>
  );
}

function BudgetApp() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [googleClientId, setGoogleClientId] = useState("");
  const [authLoading, setAuthLoading] = useState(true);
  const [authCompleting, setAuthCompleting] = useState(false);
  const [preferences, setPreferences] = useState<BudgetPreferences>(emptyPreferences);
  const [preferencesLoading, setPreferencesLoading] = useState(true);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "error">("saved");
  const [serviceSettings, setServiceSettings] = useState<ServiceSettings>(emptyServiceSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const autoPopupShownRef = useRef(false);
  const [dataReloadKey, setDataReloadKey] = useState(0);
  const [pinGate, setPinGate] = useState<PinGateMode>("checking");
  const [allTransactions, setAllTransactions] = useState<Transaction[]>([]);
  const [bankBalance, setBankBalance] = useState<CheckingBalance | null>(null);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [serviceSettingsRequired, setServiceSettingsRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const preferencesSaveSeq = useRef(0);
  const preferencesSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preferencesSaveQueueRef = useRef<PreferencePatchQueue<Partial<BudgetPreferences>, BudgetPreferences> | null>(null);
  if (!preferencesSaveQueueRef.current) {
    preferencesSaveQueueRef.current = createPreferencePatchQueue(patchPreferences);
  }
  const pendingPreferencesPatchRef = useRef<Partial<BudgetPreferences>>({});
  const preferencesRef = useRef<BudgetPreferences>(emptyPreferences);
  const persistedPreferencesRef = useRef<BudgetPreferences>(emptyPreferences);
  const [, startPreferencesTransition] = useTransition();
  const [view, setView] = useState<AppView>("monthly");
  const [theme, setTheme] = useState<ThemeMode>(readInitialTheme);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    preferencesRef.current = preferences;
  }, [preferences]);

  useEffect(() => {
    return () => {
      if (preferencesSaveTimerRef.current) clearTimeout(preferencesSaveTimerRef.current);
    };
  }, []);

  useEffect(() => {
    window.location.hash = view;
  }, [view]);

  useEffect(() => {
    if (!user) {
      setPinGate("checking");
      return;
    }
    if (pinGate !== "checking") return;
    getPinStatus()
      .then(({ hasPin }) => setPinGate(hasPin ? "locked" : "setup"))
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
        setPinGate("unavailable");
      });
  }, [pinGate, user]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getAuthConfig(), getCurrentUser()])
      .then(async ([config, session]) => {
        if (cancelled) return;
        setGoogleClientId(config.googleClientId);
        if (!session.user) {
          setUser(null);
          setPinGate("checking");
          setPreferences(emptyPreferences);
          persistedPreferencesRef.current = emptyPreferences;
          setServiceSettings(emptyServiceSettings);
          setAllTransactions([]);
          setBankBalance(null);
          setPreferencesLoading(false);
          return;
        }
        setUser(session.user);
        setPinGate("checking");
        setPreferencesLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
        setPreferencesLoading(false);
      })
      .finally(() => {
        if (cancelled) return;
        setAuthLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    if (!user || pinGate !== "unlocked") {
      setLoading(false);
      return () => {
        cancelled = true;
        controller.abort();
      };
    }
    setLoading(true);
    setError(null);
    setServiceSettingsRequired(false);
    // One wide fetch feeds both views: ~13 months back plus 18 full months ahead
    fetchBudgetData(isoDaysAgo(400), futureDataEndIso(), controller.signal)
      .then(({ transactions: txs, demo, bankBalance: nextBankBalance }) => {
        if (cancelled) return;
        setAllTransactions(txs);
        setIsDemoMode(demo);
        if (!demo) setBankBalance(nextBankBalance);
      })
      .catch((err: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : String(err);
        if (message === "SERVICE_SETTINGS_REQUIRED") {
          setAllTransactions([]);
          setBankBalance(null);
          setIsDemoMode(false);
          setServiceSettingsRequired(true);
          return;
        }
        setError(message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [dataReloadKey, pinGate, user]);

  useEffect(() => {
    if (!user || pinGate !== "unlocked") return;
    let cancelled = false;
    setPreferencesLoading(true);
    loadPreferences()
      .then((savedPreferences) => {
        if (cancelled) return;
        preferencesRef.current = savedPreferences;
        persistedPreferencesRef.current = savedPreferences;
        setPreferences(savedPreferences);
        setTheme(savedPreferences.theme);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setPreferencesLoading(false);
      });
    loadServiceSettings()
      .then((settings) => {
        if (!cancelled) setServiceSettings(settings);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (isMissingServiceSettingsError(err)) {
          setServiceSettings(emptyServiceSettings);
          setServiceSettingsRequired(true);
          setSettingsOpen(true);
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [pinGate, user]);

  const updatePreferences = useCallback((next: BudgetPreferences) => {
    const previousPreferences = preferencesRef.current;
    const patch = changedPreferences(previousPreferences, next);
    if (patch.sectionOverrides) markPerformanceInteraction("category-select-to-paint");
    preferencesRef.current = next;
    const saveSeq = preferencesSaveSeq.current + 1;
    preferencesSaveSeq.current = saveSeq;
    startPreferencesTransition(() => setPreferences(next));
    if (!hasPatchValue(patch)) {
      setSaveState("saved");
      return;
    }
    pendingPreferencesPatchRef.current = { ...pendingPreferencesPatchRef.current, ...patch };
    setSaveState("saving");
    if (preferencesSaveTimerRef.current) clearTimeout(preferencesSaveTimerRef.current);
    preferencesSaveTimerRef.current = setTimeout(() => {
      preferencesSaveTimerRef.current = null;
      const patchToSave = pendingPreferencesPatchRef.current;
      pendingPreferencesPatchRef.current = {};
      const saveRequest = preferencesSaveQueueRef.current!.enqueue(patchToSave);
      saveRequest
        .then((saved) => {
          persistedPreferencesRef.current = saved;
          if (preferencesSaveSeq.current !== saveSeq) return;
          preferencesRef.current = saved;
          if (JSON.stringify(saved) !== JSON.stringify(next)) {
            startPreferencesTransition(() => setPreferences(saved));
          }
          setSaveState("saved");
        })
        .catch((err: unknown) => {
          if (preferencesSaveSeq.current !== saveSeq) return;
          preferencesSaveQueueRef.current!.discardRetries();
          const persistedPreferences = persistedPreferencesRef.current;
          preferencesRef.current = persistedPreferences;
          startPreferencesTransition(() => setPreferences(persistedPreferences));
          setSaveState("error");
          setError(err instanceof Error ? err.message : String(err));
        });
    }, 350);
  }, []);

  const migratePreferencesIfNeeded = useCallback((loaded: BudgetPreferences): Promise<BudgetPreferences> => {
    return Promise.resolve(loaded);
  }, []);

  const handleLogin = useCallback((nextUser: AuthUser, nextPrefs: BudgetPreferences, hasPin: boolean) => {
    setAuthCompleting(false);
    setPinGate(hasPin ? "locked" : "setup");
    setUser(nextUser);
    setPreferencesLoading(false);
    migratePreferencesIfNeeded(nextPrefs)
      .then((saved) => {
        preferencesRef.current = saved;
        persistedPreferencesRef.current = saved;
        setPreferences(saved);
        setTheme(saved.theme);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, [migratePreferencesIfNeeded]);

  const handleAuthError = useCallback((message: string) => {
    setAuthCompleting(false);
    setError(message);
  }, []);

  const handleAuthStart = useCallback(() => {
    setError(null);
    setAuthCompleting(true);
  }, []);

  const handleLogout = useCallback(() => {
    const request = logout();
    setAuthCompleting(false);
    setUser(null);
    setPinGate("checking");
    setAllTransactions([]);
    setBankBalance(null);
    setPreferences(emptyPreferences);
    persistedPreferencesRef.current = emptyPreferences;
    setServiceSettings(emptyServiceSettings);
    request.catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  const handlePinLock = useCallback(() => {
    setSettingsOpen(false);
    setNotificationsOpen(false);
    setPinGate("locked");
    lockPin().catch(() => undefined);
  }, []);

  useAutoLogout({
    enabled: Boolean(user),
    pinLockEnabled: Boolean(user) && pinGate === "unlocked",
    pinLockMinutes: preferences.autoPinLockMinutes,
    logoutMinutes: preferences.autoLogoutMinutes,
    onPinLock: handlePinLock,
    onLogout: handleLogout,
  });

  const handleServiceSettingsSave = useCallback((
    settings: ServiceSettings,
    profile: SettingsPreferences
  ) => {
    const currentPreferences = preferencesRef.current;
    const nextPreferences = { ...currentPreferences, ...profile };
    const servicePatch = changedServiceSettings(serviceSettings, settings);
    const preferencesPatch = changedPreferences(currentPreferences, nextPreferences);
    const combinedPreferencesPatch = { ...pendingPreferencesPatchRef.current, ...preferencesPatch };
    const shouldSaveService = hasPatchValue(servicePatch);
    const shouldSavePreferences = hasPatchValue(combinedPreferencesPatch);
    const shouldReloadOpenFinance =
      "openFinanceClientId" in servicePatch ||
      "openFinanceClientSecret" in servicePatch ||
      "openFinanceUserId" in servicePatch ||
      "openFinanceApiPrefix" in servicePatch;

    if (!shouldSaveService && !shouldSavePreferences) {
      setSettingsOpen(false);
      setSaveState("saved");
      return Promise.resolve();
    }

    setSaveState("saving");
    if (shouldSavePreferences) {
      preferencesSaveSeq.current += 1;
      pendingPreferencesPatchRef.current = {};
      if (preferencesSaveTimerRef.current) {
        clearTimeout(preferencesSaveTimerRef.current);
        preferencesSaveTimerRef.current = null;
      }
    }
    const preferencesSaveRequest = shouldSavePreferences
      ? preferencesSaveQueueRef.current!.enqueue(combinedPreferencesPatch)
      : Promise.resolve(currentPreferences);
    return Promise.all([
      shouldSaveService ? patchServiceSettings(servicePatch) : Promise.resolve(serviceSettings),
      preferencesSaveRequest,
    ])
      .then(([savedSettings, savedPreferences]) => {
        setServiceSettings(savedSettings);
        preferencesRef.current = savedPreferences;
        persistedPreferencesRef.current = savedPreferences;
        setPreferences(savedPreferences);
        setSettingsOpen(false);
        const shouldReloadData = shouldSaveService && (serviceSettingsRequired || shouldReloadOpenFinance);
        if (shouldReloadData) {
          setAllTransactions([]);
          setBankBalance(null);
          setDataReloadKey((key) => key + 1);
        }
        setServiceSettingsRequired(false);
        setSaveState("saved");
      })
      .catch((err: unknown) => {
        setSaveState("error");
        const message = serviceSettingsSaveErrorMessage(err);
        setError(message);
        throw new Error(message);
      });
  }, [serviceSettings, serviceSettingsRequired]);

  const handleManualDataReload = useCallback(() => {
    setError(null);
    setServiceSettingsRequired(false);
    setAllTransactions([]);
    setBankBalance(null);
    setDataReloadKey((key) => key + 1);
  }, []);

  const learnedTransactions = useMemo(
    () => applyCategoryOverrides(allTransactions, preferences.sectionOverrides),
    [allTransactions, preferences.sectionOverrides]
  );

  const periods = useMemo(() => buildPeriods(allTransactions), [allTransactions]);
  const displayTransactions = useMemo(() => tagSalaries(learnedTransactions), [learnedTransactions]);
  const activeAlerts = useMemo(() => {
    const transactionAlerts = detectTransactionAlerts(displayTransactions, {
        highAmountThreshold: preferences.highAmountThreshold,
        fixedExpenses: preferences.fixedExpenses,
        approvals: preferences.alertApprovals,
      });
    const balanceAlert = detectHighCheckingBalanceAlert(
      bankBalance,
      preferences.highCheckingBalanceThreshold,
      preferences.alertApprovals,
    );

    if (!balanceAlert) return transactionAlerts;
    const firstNonCriticalIndex = transactionAlerts.findIndex(
      (alert) => alert.severity !== "critical",
    );
    if (firstNonCriticalIndex === -1) return [...transactionAlerts, balanceAlert];
    return [
      ...transactionAlerts.slice(0, firstNonCriticalIndex),
      balanceAlert,
      ...transactionAlerts.slice(firstNonCriticalIndex),
    ];
  }, [
    bankBalance?.balance,
    bankBalance?.date,
    displayTransactions,
    preferences.alertApprovals,
    preferences.fixedExpenses,
    preferences.highAmountThreshold,
    preferences.highCheckingBalanceThreshold,
  ]);
  const knownMerchants = useMemo(
    () => collectKnownMerchants(displayTransactions),
    [displayTransactions]
  );
  const allPopupAlerts = useMemo(
    () =>
      detectPopupAlerts(displayTransactions, periods, {
        watchedMerchants: preferences.watchedMerchants ?? [],
        dismissedIds: [],
      }),
    [displayTransactions, periods, preferences.watchedMerchants]
  );
  const { popupAlerts, approvedPopupAlerts } = useMemo(() => {
    const dismissedSet = new Set(preferences.dismissedPopupAlertIds ?? []);
    const pending: PopupAlert[] = [];
    const approved: PopupAlert[] = [];
    for (const alert of allPopupAlerts) {
      if (dismissedSet.has(alert.id)) approved.push(alert);
      else pending.push(alert);
    }
    return { popupAlerts: pending, approvedPopupAlerts: approved };
  }, [allPopupAlerts, preferences.dismissedPopupAlertIds]);

  useEffect(() => {
    if (!user || pinGate !== "unlocked") {
      autoPopupShownRef.current = false;
      setNotificationsOpen(false);
      return;
    }
    if (loading || preferencesLoading || autoPopupShownRef.current) return;
    if (displayTransactions.length === 0) return;
    autoPopupShownRef.current = true;
    if (popupAlerts.length > 0) {
      setNotificationsOpen(true);
    }
  }, [displayTransactions.length, loading, pinGate, popupAlerts.length, preferencesLoading, user]);

  const handleApprovePopupAlert = useCallback((alertId: string) => {
    const current = preferencesRef.current;
    const nextDismissed = new Set(current.dismissedPopupAlertIds ?? []);
    nextDismissed.add(alertId);
    updatePreferences({ ...current, dismissedPopupAlertIds: [...nextDismissed] });
  }, [updatePreferences]);

  const handleApproveAllPopupAlerts = useCallback((alertIds: string[]) => {
    const current = preferencesRef.current;
    const nextDismissed = new Set(current.dismissedPopupAlertIds ?? []);
    for (const id of alertIds) nextDismissed.add(id);
    updatePreferences({ ...current, dismissedPopupAlertIds: [...nextDismissed] });
  }, [updatePreferences]);

  const handleRestorePopupAlert = useCallback((alertId: string) => {
    const current = preferencesRef.current;
    const nextDismissed = (current.dismissedPopupAlertIds ?? []).filter((id) => id !== alertId);
    updatePreferences({ ...current, dismissedPopupAlertIds: nextDismissed });
  }, [updatePreferences]);

  const handleAddWatchedMerchant = useCallback((merchant: string) => {
    const trimmed = canonicalWatchedMerchant(merchant);
    if (!trimmed) return;
    const current = preferencesRef.current;
    const existing = current.watchedMerchants ?? [];
    if (existing.some((item) => item.toLocaleLowerCase("he-IL") === trimmed.toLocaleLowerCase("he-IL"))) return;
    updatePreferences({ ...current, watchedMerchants: [...existing, trimmed] });
  }, [updatePreferences]);

  const handleRemoveWatchedMerchant = useCallback((merchant: string) => {
    const current = preferencesRef.current;
    const target = merchant.toLocaleLowerCase("he-IL");
    const next = (current.watchedMerchants ?? []).filter(
      (item) =>
        item.toLocaleLowerCase("he-IL") !== target &&
        canonicalWatchedMerchant(item).toLocaleLowerCase("he-IL") !== target
    );
    updatePreferences({ ...current, watchedMerchants: next });
  }, [updatePreferences]);

  const handleKeepWatchingAlert = useCallback((alert: PopupAlert) => {
    const current = preferencesRef.current;
    const existingWatched = current.watchedMerchants ?? [];
    const generalMerchant = canonicalWatchedMerchant(alert.merchant);
    const normalized = generalMerchant.toLocaleLowerCase("he-IL");
    const nextWatched = existingWatched.some((item) => item.toLocaleLowerCase("he-IL") === normalized)
      ? existingWatched
      : [...existingWatched, generalMerchant];
    const nextDismissed = new Set(current.dismissedPopupAlertIds ?? []);
    nextDismissed.add(alert.id);
    updatePreferences({
      ...current,
      watchedMerchants: nextWatched,
      dismissedPopupAlertIds: [...nextDismissed],
    });
  }, [updatePreferences]);

  const persistAlertApprovals = useCallback(
    (alertApprovals: Record<string, number>): Promise<void> => {
      const previousPreferences = preferencesRef.current;
      const optimisticPreferences = { ...previousPreferences, alertApprovals };
      const saveSeq = preferencesSaveSeq.current + 1;
      preferencesSaveSeq.current = saveSeq;
      // Approval is safe to reflect immediately. The server remains the source
      // of truth: a failed request restores the previous approvals and exposes
      // the error instead of leaving an alert silently dismissed.
      preferencesRef.current = optimisticPreferences;
      setPreferences(optimisticPreferences);
      setSaveState("saving");
      const patchToSave = { ...pendingPreferencesPatchRef.current, alertApprovals };
      pendingPreferencesPatchRef.current = {};
      if (preferencesSaveTimerRef.current) {
        clearTimeout(preferencesSaveTimerRef.current);
        preferencesSaveTimerRef.current = null;
      }
      const saveRequest = preferencesSaveQueueRef.current!.enqueue(patchToSave);
      return saveRequest
        .then((saved) => {
          persistedPreferencesRef.current = saved;
          if (preferencesSaveSeq.current !== saveSeq) return;
          preferencesRef.current = saved;
          setPreferences(saved);
          setSaveState("saved");
        })
        .catch((err: unknown) => {
          if (preferencesSaveSeq.current === saveSeq) {
            preferencesSaveQueueRef.current!.discardRetries();
            const rolledBack = persistedPreferencesRef.current;
            preferencesRef.current = rolledBack;
            setPreferences(rolledBack);
            setSaveState("error");
          }
          setError(err instanceof Error ? err.message : String(err));
          throw err;
        });
    },
    []
  );
  const handleAlertApprove = useCallback(
    (alerts: TransactionAlert[]): Promise<void> =>
      persistAlertApprovals(
        mergeAlertApprovals(preferencesRef.current.alertApprovals, alerts)
      ),
    [persistAlertApprovals]
  );
  const handleAlertReset = useCallback(
    (): Promise<void> => persistAlertApprovals({}),
    [persistAlertApprovals]
  );

  if (authLoading || preferencesLoading) {
    return <div className="app"><div className="loading">טוען התחברות…</div></div>;
  }

  if (!user) {
    if (authCompleting) {
      return <AuthProgress />;
    }

    return (
      <div className="app">
        <section className="login-panel">
          <div className="login-brand">
            <span className="login-mark" aria-hidden>
              <svg viewBox="0 0 24 24" role="img">
                <path d="M5 8.5h11.5A3.5 3.5 0 0 1 20 12v4.5A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5v-7A1.5 1.5 0 0 1 5.5 8H17" />
                <path d="M4.8 8.2 12 5l3.4 3" />
                <path d="M16 13.5h4" />
              </svg>
            </span>
            <span className="login-kicker">Budget Manager</span>
          </div>
          <h1>כניסה לתקציב שלך</h1>
          <p className="subtitle">ניהול הכנסות, הוצאות, מגמות והגדרות אישיות בחשבון מאובטח אחד.</p>
          <div className="login-card-actions">
            <GoogleLoginButton
              clientId={googleClientId}
              onStart={handleAuthStart}
              onLogin={handleLogin}
              onError={handleAuthError}
            />
          </div>
          <div className="login-assurance" aria-label="אבטחה ושמירה">
            <span>Google Login</span>
            <span>PIN אישי</span>
            <span>שמירה ב-DB</span>
          </div>
          {error && <div className="error-box">שגיאה: {error}</div>}
        </section>
      </div>
    );
  }

  if (pinGate !== "unlocked") {
    return (
      <PinGate
        user={user}
        mode={pinGate}
        onUnlock={() => {
          setError(null);
          setView("monthly");
          setPinGate("unlocked");
        }}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="app">
      <header className="header">
        <div className="title-block">
          <h1>
            {view === "monthly" && "תקציב חודשי"}
            {view === "trends" && "מגמות וממוצעים"}
            {view === "alerts" && "התראות ובדיקת עסקאות"}
            {view === "ai" && "ניתוח AI"}
          </h1>
          {view === "monthly" && (
            <p className="subtitle">הכנסות מול הוצאות, ממשכורת עד המשכורת הבאה</p>
          )}
          {view === "trends" && (
            <p className="subtitle">צבירה וממוצעים על פני תקופות — הכנסות, הוצאות וחיסכון בני״ע</p>
          )}
          {view === "alerts" && (
            <p className="subtitle">עליות מחיר, חיובים חריגים ועסקאות שכדאי לוודא</p>
          )}
          {view === "ai" && (
            <p className="subtitle">ציון תקציבי והמלצות פעולה על בסיס הנתונים בתקופה</p>
          )}
        </div>
        <div className="header-actions">
          <div className="utility-row" aria-label="מצב חשבון">
            {isDemoMode && (
              <span className="demo-badge" title="הגדירו את פרטי ה-API בקובץ .env כדי לטעון נתונים אמיתיים">
                מצב הדגמה
              </span>
            )}
            <span className={`save-state ${saveState}`}>
              {saveState === "saving" ? "מסנכרן…" : saveState === "error" ? "שגיאת שמירה" : "העדפות מסונכרנות"}
            </span>
            <button
              className={`icon-button notifications-bell-button ${popupAlerts.length > 0 ? "has-alerts" : ""}`}
              type="button"
              aria-label={
                popupAlerts.length > 0 || preferences.watchedMerchants.length > 0
                  ? `התראות עסקאות (${popupAlerts.length} ממתינות לאישור, ${preferences.watchedMerchants.length} במעקב קבוע)`
                  : "התראות עסקאות ומעקב"
              }
              title={
                popupAlerts.length > 0 || preferences.watchedMerchants.length > 0
                  ? `${popupAlerts.length} ממתינות לאישור · ${preferences.watchedMerchants.length} במעקב קבוע`
                  : "ניהול התראות עסקאות ומעקב"
              }
              onClick={() => setNotificationsOpen(true)}
            >
              <BellIcon className="notifications-bell-icon" />
              {popupAlerts.length > 0 && (
                <span className="notifications-bell-badge" aria-hidden="true">
                  {popupAlerts.length > 99 ? "99+" : popupAlerts.length}
                </span>
              )}
              {preferences.watchedMerchants.length > 0 && (
                <span className="notifications-bell-badge notifications-bell-badge-watched" aria-hidden="true">
                  {preferences.watchedMerchants.length > 99 ? "99+" : preferences.watchedMerchants.length}
                </span>
              )}
            </button>
            <button
              className="icon-button"
              type="button"
              aria-label="טעינה מחדש של נתוני Open Finance"
              title="טעינה מחדש של נתוני Open Finance"
              onClick={handleManualDataReload}
              disabled={loading}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
                <path
                  d="M17.7 6.3A8 8 0 1 0 20 12h-2a6 6 0 1 1-1.76-4.24L13 11h8V3l-3.3 3.3Z"
                  fill="currentColor"
                />
              </svg>
            </button>
            <button
              className="icon-button theme-toggle"
              type="button"
              aria-label={theme === "dark" ? "מעבר למצב בהיר" : "מעבר למצב כהה"}
              title={theme === "dark" ? "מצב בהיר" : "מצב כהה"}
              onClick={() => {
                const nextTheme = theme === "dark" ? "light" : "dark";
                setTheme(nextTheme);
                updatePreferences({ ...preferences, theme: nextTheme });
              }}
            >
              {theme === "dark" ? (
                <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
                  <path
                    d="M12 18a6 6 0 1 0 0-12 6 6 0 0 0 0 12Zm0 4a1 1 0 0 1-1-1v-1.05a1 1 0 1 1 2 0V21a1 1 0 0 1-1 1Zm0-18.95a1 1 0 0 1-1-1V1a1 1 0 1 1 2 0v1.05a1 1 0 0 1-1 1ZM21 13h-1.05a1 1 0 1 1 0-2H21a1 1 0 1 1 0 2ZM4.05 13H3a1 1 0 1 1 0-2h1.05a1 1 0 1 1 0 2Zm13.39 5.85a1 1 0 0 1 0-1.41 1 1 0 0 1 1.41 0l.74.74a1 1 0 0 1-1.41 1.41l-.74-.74ZM4.41 5.82a1 1 0 0 1 1.41-1.41l.74.74a1 1 0 1 1-1.41 1.41l-.74-.74Zm14.18.74a1 1 0 0 1-1.41-1.41l.74-.74a1 1 0 1 1 1.41 1.41l-.74.74ZM5.15 19.59a1 1 0 0 1-.74-1.71l.74-.74a1 1 0 1 1 1.41 1.41l-.74.74a1 1 0 0 1-.67.3Z"
                    fill="currentColor"
                  />
                </svg>
              ) : (
                <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
                  <path
                    d="M21 14.4A8.2 8.2 0 0 1 9.6 3a.8.8 0 0 0-.72-1.34A10 10 0 1 0 22.34 15.1.8.8 0 0 0 21 14.4Z"
                    fill="currentColor"
                  />
                </svg>
              )}
            </button>
            <button
              className="icon-button"
              type="button"
              aria-label="הגדרות שירותים"
              title="הגדרות שירותים"
              onClick={() => setSettingsOpen(true)}
            >
              ⚙
            </button>
            <button
              className="logout-button"
              type="button"
              aria-label="התנתקות"
              title="התנתקות"
              onClick={handleLogout}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18">
                <path
                  d="M10 17l1.4-1.4L8.8 13H20v-2H8.8l2.6-2.6L10 7l-5 5 5 5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z"
                  fill="currentColor"
                />
              </svg>
            </button>
          </div>
          <nav className="tabs" aria-label="תצוגות">
            <button className={`tab ${view === "monthly" ? "active" : ""}`} onClick={() => setView("monthly")}>
              תצוגה חודשית
            </button>
            <button className={`tab ${view === "trends" ? "active" : ""}`} onClick={() => setView("trends")}>
              מגמות
            </button>
            <button className={`tab alert-tab ${view === "alerts" ? "active" : ""}`} onClick={() => setView("alerts")}>
              התראות
              {activeAlerts.length > 0 && (
                <span className="alert-tab-count" aria-label={`${activeAlerts.length} התראות פעילות`}>
                  {activeAlerts.length}
                </span>
              )}
            </button>
            <button className={`tab ${view === "ai" ? "active" : ""}`} onClick={() => setView("ai")}>
              ניתוח AI
            </button>
          </nav>
        </div>
      </header>

      {error && <div className="error-box">שגיאה בטעינת הנתונים: {error}</div>}
      {settingsOpen && (
        <ServiceSettingsModal
          settings={serviceSettings}
          preferences={preferences}
          onClose={() => setSettingsOpen(false)}
          onSave={handleServiceSettingsSave}
          onResetAlerts={handleAlertReset}
        />
      )}
      {notificationsOpen && (
        <NotificationsModal
          alerts={popupAlerts}
          approvedAlerts={approvedPopupAlerts}
          watchedMerchants={preferences.watchedMerchants ?? []}
          knownMerchants={knownMerchants}
          onApproveAlert={handleApprovePopupAlert}
          onApproveAllAlerts={handleApproveAllPopupAlerts}
          onRestoreAlert={handleRestorePopupAlert}
          onKeepWatchingAlert={handleKeepWatchingAlert}
          onAddWatchedMerchant={handleAddWatchedMerchant}
          onRemoveWatchedMerchant={handleRemoveWatchedMerchant}
          onClose={() => setNotificationsOpen(false)}
        />
      )}
      {loading && <div className="loading">טוען עסקאות…</div>}
      {!loading && serviceSettingsRequired && (
        <section className="settings-required">
          <h2>חסרות הגדרות שירות</h2>
          <p>כדי להציג נתוני תקציב אמיתיים צריך להזין את מפתחות Open Finance למשתמש המחובר.</p>
          <button className="table-toggle primary-action" type="button" onClick={() => setSettingsOpen(true)}>
            פתיחת הגדרות
          </button>
        </section>
      )}

      {!loading && !error && !serviceSettingsRequired && view === "monthly" && (
        <PerformanceProfiler id="monthly-view">
          <MonthlyView
            transactions={displayTransactions}
            periods={periods}
            bankBalance={bankBalance}
            preferences={preferences}
            onPreferencesChange={updatePreferences}
          />
        </PerformanceProfiler>
      )}

      {!loading && !error && !serviceSettingsRequired && view !== "monthly" && (
        <Suspense fallback={<p className="loading">טוען תצוגה…</p>}>
          {view === "trends" && (
            <TrendsView
              transactions={displayTransactions}
              periods={periods}
              bankBalance={bankBalance}
              preferences={preferences}
              onPreferencesChange={updatePreferences}
              onAlertApprove={handleAlertApprove}
            />
          )}

          {view === "alerts" && (
            <AlertsView alerts={activeAlerts} onApprove={handleAlertApprove} />
          )}

          {view === "ai" && (
            <AIAnalysisView
              transactions={displayTransactions}
              periods={periods}
              preferences={preferences}
            />
          )}
        </Suspense>
      )}
    </div>
  );
}

function ServiceSettingsModal({
  settings,
  preferences,
  onClose,
  onSave,
  onResetAlerts,
}: {
  settings: ServiceSettings;
  preferences: BudgetPreferences;
  onClose: () => void;
  onSave: (
    settings: ServiceSettings,
    profile: SettingsPreferences
  ) => Promise<void>;
  onResetAlerts: () => Promise<void>;
}) {
  useBodyScrollLock();
  const { modalRef, modalStyle, isDragging, dragHandleProps } = useDraggableModal();
  const [draft, setDraft] = useState<ServiceSettings>(settings);
  const [highAmountThreshold, setHighAmountThreshold] = useState(String(preferences.highAmountThreshold));
  const [mediumHighlightThreshold, setMediumHighlightThreshold] = useState(String(preferences.mediumHighlightThreshold));
  const [highHighlightThreshold, setHighHighlightThreshold] = useState(String(preferences.highHighlightThreshold));
  const [highCheckingBalanceThreshold, setHighCheckingBalanceThreshold] = useState(
    String(preferences.highCheckingBalanceThreshold),
  );
  const [householdBirthDate, setHouseholdBirthDate] = useState(preferences.householdBirthDate ?? "");
  const [householdSize, setHouseholdSize] = useState(preferences.householdSize ? String(preferences.householdSize) : "");
  const [autoPinLockMinutes, setAutoPinLockMinutes] = useState(String(preferences.autoPinLockMinutes));
  const [autoLogoutMinutes, setAutoLogoutMinutes] = useState(String(preferences.autoLogoutMinutes));
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [aiModels, setAiModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resettingAlerts, setResettingAlerts] = useState(false);
  const [resetMessage, setResetMessage] = useState("");

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    setHighAmountThreshold(String(preferences.highAmountThreshold));
    setMediumHighlightThreshold(String(preferences.mediumHighlightThreshold));
    setHighHighlightThreshold(String(preferences.highHighlightThreshold));
    setHighCheckingBalanceThreshold(String(preferences.highCheckingBalanceThreshold));
    setHouseholdBirthDate(preferences.householdBirthDate ?? "");
    setHouseholdSize(preferences.householdSize ? String(preferences.householdSize) : "");
    setAutoPinLockMinutes(String(preferences.autoPinLockMinutes));
    setAutoLogoutMinutes(String(preferences.autoLogoutMinutes));
  }, [
    preferences.autoPinLockMinutes,
    preferences.autoLogoutMinutes,
    preferences.highAmountThreshold,
    preferences.mediumHighlightThreshold,
    preferences.highHighlightThreshold,
    preferences.highCheckingBalanceThreshold,
    preferences.householdBirthDate,
    preferences.householdSize,
  ]);

  const updateField = (key: keyof ServiceSettings, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const providerModelOptions: Record<ServiceSettings["aiProvider"], string[]> = {
    openai: [
      "gpt-5.6",
      "gpt-5.6-mini",
      "gpt-5.6-nano",
      "gpt-5",
      "gpt-5-mini",
      "gpt-5-nano",
      "gpt-4.1",
      "gpt-4.1-mini",
      "gpt-4.1-nano",
      "gpt-4o",
      "gpt-4o-mini",
      "o4-mini",
      "o3",
      "o3-mini",
    ],
    anthropic: [
      "claude-fable-5",
      "claude-opus-4-8",
      "claude-sonnet-5",
      "claude-haiku-4-5",
      "claude-haiku-4-5-20251001",
      "claude-opus-4-7",
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-sonnet-4-5",
      "claude-opus-4-1",
      "claude-opus-4-0",
      "claude-sonnet-4-0",
    ],
    gemini: [
      "gemini-3.5-flash",
      "gemini-3.1-pro",
      "gemini-3-flash",
      "gemini-2.5-pro",
      "gemini-2.5-flash",
      "gemini-2.5-flash-lite",
      "gemini-2.0-flash",
      "gemini-2.0-flash-lite",
      "gemini-1.5-pro",
      "gemini-1.5-flash",
    ],
  };
  const modelOptions = aiModels.length > 0 ? aiModels : providerModelOptions[draft.aiProvider];
  const approvedAlertCount = Object.keys(preferences.alertApprovals).length;

  useEffect(() => {
    if (modelOptions.length > 0 && !modelOptions.includes(draft.aiModel)) {
      setDraft((current) => ({ ...current, aiModel: modelOptions[0] }));
    }
  }, [draft.aiModel, modelOptions]);

  const refreshAIModels = useCallback(() => {
    setModelsLoading(true);
    setMessage("");
    loadAIModels({ aiProvider: draft.aiProvider, aiApiKey: draft.aiApiKey })
      .then(({ models }) => {
        setAiModels(models);
        if (models.length > 0 && !models.includes(draft.aiModel)) {
          setDraft((current) => ({ ...current, aiModel: models[0] }));
        }
      })
      .catch((err: unknown) => setMessage(err instanceof Error ? err.message : String(err)))
      .finally(() => setModelsLoading(false));
  }, [draft.aiApiKey, draft.aiModel, draft.aiProvider]);

  const calculatedHouseholdAge = householdBirthDate
    ? calculateAgeFromBirthDate(householdBirthDate)
    : preferences.householdAge;
  const householdAgeDisplay = calculatedHouseholdAge ? String(calculatedHouseholdAge) : "";

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setMessage("");
    const threshold = Number(highAmountThreshold);
    const mediumThreshold = Number(mediumHighlightThreshold);
    const highThreshold = Number(highHighlightThreshold);
    const checkingBalanceThreshold = Number(highCheckingBalanceThreshold);
    const size = Number(householdSize);
    const pinLockMinutes = Number(autoPinLockMinutes);
    const logoutMinutes = Number(autoLogoutMinutes);
    const birthDate = householdBirthDate || null;
    const age = birthDate ? calculateAgeFromBirthDate(birthDate) : preferences.householdAge;
    onSave(draft, {
      highAmountThreshold: Number.isFinite(threshold) && threshold >= 0 ? threshold : 5000,
      mediumHighlightThreshold: Number.isFinite(mediumThreshold) && mediumThreshold >= 0 ? mediumThreshold : 400,
      highHighlightThreshold: Number.isFinite(highThreshold) && highThreshold >= 0 ? highThreshold : 1000,
      highCheckingBalanceThreshold:
        Number.isFinite(checkingBalanceThreshold) && checkingBalanceThreshold >= 0
          ? checkingBalanceThreshold
          : 15000,
      householdBirthDate: birthDate,
      householdAge: age,
      householdSize: Number.isFinite(size) && size > 0 ? size : null,
      autoPinLockMinutes:
        Number.isInteger(pinLockMinutes) && pinLockMinutes >= 1 && pinLockMinutes <= 1_440 ? pinLockMinutes : 5,
      autoLogoutMinutes:
        Number.isInteger(logoutMinutes) && logoutMinutes >= 1 && logoutMinutes <= 1_440 ? logoutMinutes : 10,
    })
      .catch((err: unknown) => setMessage(err instanceof Error ? err.message : String(err)))
      .finally(() => setSaving(false));
  };

  const handleResetAlerts = () => {
    setResettingAlerts(true);
    setResetMessage("");
    onResetAlerts()
      .then(() => {
        setResetConfirmOpen(false);
        setResetMessage("אישורי ההתראות אופסו. התראות רלוונטיות יוצגו מחדש.");
      })
      .catch((err: unknown) => setMessage(err instanceof Error ? err.message : String(err)))
      .finally(() => setResettingAlerts(false));
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={modalRef}
        style={modalStyle}
        className={`settings-modal${isDragging ? " is-dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="service-settings-title"
      >
        <div className="settings-header" {...dragHandleProps}>
          <h2 id="service-settings-title">הגדרות שירותים</h2>
          <button className="icon-button" type="button" aria-label="סגירה" onClick={onClose}>
            ×
          </button>
        </div>
        <form className="settings-form" onSubmit={handleSubmit}>
          <fieldset>
            <legend>Open Finance</legend>
            <label>
              Client ID
              <input
                dir="ltr"
                value={draft.openFinanceClientId}
                onChange={(event) => updateField("openFinanceClientId", event.target.value)}
              />
            </label>
            <label>
              <span className="secret-input-wrap">
                <span className="secret-label-row">
                  <span>Client Secret</span>
                  <button
                    className={`secret-toggle ${showSecret ? "active" : ""}`}
                    type="button"
                    aria-label={showSecret ? "הסתרת Client Secret" : "הצגת Client Secret"}
                    title={showSecret ? "הסתרה" : "הצגה"}
                    onClick={() => setShowSecret((value) => !value)}
                  >
                    👁
                  </button>
                </span>
                <input
                  dir="ltr"
                  type={showSecret ? "text" : "password"}
                  value={draft.openFinanceClientSecret}
                  onChange={(event) => updateField("openFinanceClientSecret", event.target.value)}
                />
              </span>
            </label>
            <label>
              User ID
              <input
                dir="ltr"
                value={draft.openFinanceUserId}
                onChange={(event) => updateField("openFinanceUserId", event.target.value)}
              />
            </label>
            <label>
              API Prefix
              <input
                dir="ltr"
                placeholder="api"
                value={draft.openFinanceApiPrefix}
                onChange={(event) => updateField("openFinanceApiPrefix", event.target.value)}
              />
            </label>
          </fieldset>
          <fieldset>
            <legend>AI</legend>
            <label>
              ספק
              <select
                value={draft.aiProvider}
                onChange={(event) => {
                  const provider = event.target.value as ServiceSettings["aiProvider"];
                  setDraft((current) => ({
                    ...current,
                    aiProvider: provider,
                    aiModel: providerModelOptions[provider][0],
                  }));
                  setAiModels([]);
                }}
              >
                <option value="openai">OpenAI</option>
                <option value="anthropic">Anthropic</option>
                <option value="gemini">Google Gemini</option>
              </select>
            </label>
            <label>
              מודל
              <select
                dir="ltr"
                value={draft.aiModel}
                onChange={(event) => updateField("aiModel", event.target.value)}
              >
                {modelOptions.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </select>
            </label>
            <label>
              API Key
              <input
                dir="ltr"
                type="password"
                value={draft.aiApiKey}
                onChange={(event) => {
                  updateField("aiApiKey", event.target.value);
                  setAiModels([]);
                }}
                placeholder="sk-..."
              />
            </label>
            <button className="table-toggle" type="button" onClick={refreshAIModels} disabled={modelsLoading}>
              {modelsLoading ? "טוען מודלים..." : "טעינת כל המודלים מהספק"}
            </button>
          </fieldset>
          <fieldset>
            <legend>תצוגה וסימונים</legend>
            <label>
              הדגשת עסקה רמה 1 מעל (₪)
              <input
                dir="ltr"
                type="number"
                min="0"
                step="50"
                value={mediumHighlightThreshold}
                onChange={(event) => setMediumHighlightThreshold(event.target.value)}
              />
            </label>
            <label>
              הדגשת עסקה רמה 2 מעל (₪)
              <input
                dir="ltr"
                type="number"
                min="0"
                step="100"
                value={highHighlightThreshold}
                onChange={(event) => setHighHighlightThreshold(event.target.value)}
              />
            </label>
            <label>
              התראה על עסקה חריגה מעל (₪)
              <input
                dir="ltr"
                type="number"
                min="0"
                step="100"
                value={highAmountThreshold}
                onChange={(event) => setHighAmountThreshold(event.target.value)}
              />
            </label>
            <label>
              התראה על יתרת עו״ש מעל
              <input
                dir="ltr"
                type="number"
                min="0"
                step="500"
                value={highCheckingBalanceThreshold}
                onChange={(event) => setHighCheckingBalanceThreshold(event.target.value)}
              />
            </label>
            <label>
              תאריך לידה
              <input
                dir="ltr"
                type="date"
                value={householdBirthDate}
                onChange={(event) => setHouseholdBirthDate(event.target.value)}
                placeholder="לא חובה"
              />
            </label>
            <label>
              גיל מחושב
              <input
                dir="ltr"
                type="text"
                value={householdAgeDisplay}
                readOnly
                placeholder="יחושב מתאריך הלידה"
              />
            </label>
            <label>
              מספר נפשות
              <input
                dir="ltr"
                type="number"
                min="1"
                step="1"
                value={householdSize}
                onChange={(event) => setHouseholdSize(event.target.value)}
                placeholder="לא חובה"
              />
            </label>
            <label>
              נעילת PIN לאחר חוסר פעילות (דקות)
              <input
                dir="ltr"
                type="number"
                min="1"
                max="1440"
                step="1"
                value={autoPinLockMinutes}
                onChange={(event) => setAutoPinLockMinutes(event.target.value)}
              />
            </label>
            <label>
              התנתקות מלאה לאחר חוסר פעילות (דקות)
              <input
                dir="ltr"
                type="number"
                min="1"
                max="1440"
                step="1"
                value={autoLogoutMinutes}
                onChange={(event) => setAutoLogoutMinutes(event.target.value)}
              />
            </label>
          </fieldset>
          <fieldset className="alert-reset-settings">
            <legend>התראות</legend>
            <p>
              {approvedAlertCount > 0
                ? `${approvedAlertCount} אישורי התראות שמורים בחשבון.`
                : "אין כרגע אישורי התראות שמורים."}
            </p>
            {!resetConfirmOpen ? (
              <button
                className="table-toggle danger-action"
                type="button"
                disabled={approvedAlertCount === 0}
                onClick={() => {
                  setResetMessage("");
                  setResetConfirmOpen(true);
                }}
              >
                איפוס אישורי התראות
              </button>
            ) : (
              <div className="alert-reset-confirm" role="group" aria-label="אישור איפוס התראות">
                <p>כל ההתראות שאושרו בעבר עשויות להופיע שוב. להמשיך?</p>
                <button className="table-toggle" type="button" onClick={() => setResetConfirmOpen(false)}>
                  ביטול
                </button>
                <button
                  className="table-toggle danger-action"
                  type="button"
                  disabled={resettingAlerts}
                  onClick={handleResetAlerts}
                >
                  {resettingAlerts ? "מאפס בשרת…" : "כן, לאפס"}
                </button>
              </div>
            )}
            {resetMessage && <div className="settings-success" role="status">{resetMessage}</div>}
          </fieldset>
          {message && <div className="error-box">{message}</div>}
          <div className="settings-actions">
            <button className="table-toggle" type="button" onClick={onClose}>
              ביטול
            </button>
            <button className="table-toggle primary-action" type="submit" disabled={saving}>
              {saving ? "שומר…" : "שמירה"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function AuthProgress({ email }: { email?: string }) {
  return (
    <div className="app">
      <section className="login-panel auth-progress-panel" role="status" aria-live="polite">
        <div className="auth-progress-icon" aria-hidden>
          <span className="auth-progress-check">✓</span>
          <span className="auth-progress-spinner" />
        </div>
        <h1>ההתחברות הושלמה</h1>
        <p className="subtitle">
          Google אישרה את החשבון. אנחנו טוענים את ההגדרות ומכינים את מסך ה-PIN.
        </p>
        {email && <p className="pin-user">{email}</p>}
        <div className="auth-progress-steps" aria-hidden>
          <span className="complete">Google</span>
          <span className="active">הכנת החשבון</span>
          <span>PIN</span>
        </div>
        <p className="auth-progress-note">זה עשוי להימשך כמה שניות…</p>
      </section>
    </div>
  );
}

function PinGate({
  user,
  mode,
  onUnlock,
  onLogout,
}: {
  user: AuthUser;
  mode: PinGateMode;
  onUnlock: () => void;
  onLogout: () => void;
}) {
  const [pin, setPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const lastAttemptRef = useRef("");
  const pinInputRef = useRef<HTMLInputElement>(null);
  const isSetup = mode === "setup";

  useEffect(() => {
    if (mode !== "locked" && mode !== "setup") return;
    const frame = window.requestAnimationFrame(() => {
      pinInputRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [mode]);

  useEffect(() => {
    const attemptKey = `${mode}:${pin}:${confirmPin}`;
    if (submitting || pin.length < 4 || (isSetup && confirmPin.length < 4) || lastAttemptRef.current === attemptKey) {
      if (pin.length < 4 || (isSetup && confirmPin.length < 4)) setMessage("");
      return;
    }
    lastAttemptRef.current = attemptKey;
    if (isSetup && pin !== confirmPin) {
      setMessage("ה-PIN והאימות לא זהים");
      return;
    }

    let cancelled = false;
    setSubmitting(true);
    setMessage("");
    const action = isSetup ? setupPin(pin).then(() => true) : verifyPin(pin).then(({ ok }) => ok);
    action
      .then((ok) => {
        if (cancelled) return;
        if (ok) onUnlock();
        else {
          setMessage("PIN שגוי");
          setPin("");
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setMessage(err instanceof Error ? err.message : String(err));
        setConfirmPin("");
      })
      .finally(() => {
        if (!cancelled) setSubmitting(false);
      });

    return () => {
      cancelled = true;
    };
  }, [confirmPin, isSetup, mode, onUnlock, pin]);

  if (mode === "checking") {
    return <AuthProgress email={user.email} />;
  }

  if (mode === "unavailable") {
    return (
      <div className="app">
        <section className="login-panel pin-panel">
          <h1>לא ניתן לבדוק PIN</h1>
          <p className="subtitle">לא ניצור PIN חדש כל עוד אי אפשר לוודא אם כבר קיים PIN למשתמש הזה.</p>
          <p className="pin-user">{user.email}</p>
          <div className="pin-form">
            <button className="primary-button" type="button" onClick={() => window.location.reload()}>
              רענון
            </button>
            <button className="table-toggle pin-switch-user" onClick={onLogout}>
              החלפת משתמש
            </button>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="app">
      <section className="login-panel pin-panel">
        <h1>{isSetup ? "בחירת PIN" : "כניסה עם PIN"}</h1>
        <p className="subtitle">
          {isSetup
            ? "בחר PIN בן 4 ספרות. מהפעם הבאה נבקש אותו אחרי ההתחברות."
            : "הזן PIN בן 4 ספרות כדי לפתוח את התקציב."}
        </p>
        <p className="pin-user">{user.email}</p>
        <div className="pin-form">
          <label>
            PIN
            <input
              ref={pinInputRef}
              autoFocus
              type="password"
              inputMode="numeric"
              autoComplete={isSetup ? "new-password" : "current-password"}
              pattern="\d{4}"
              maxLength={4}
              value={pin}
              onChange={(event) => setPin(normalizePin(event.target.value))}
            />
          </label>
          {isSetup && (
            <label>
              אימות PIN
              <input
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                pattern="\d{4}"
                maxLength={4}
                value={confirmPin}
                onChange={(event) => setConfirmPin(normalizePin(event.target.value))}
              />
            </label>
          )}
          {message && <div className="error-box">{message}</div>}
          {submitting && <div className="pin-status">בודק…</div>}
        </div>
        <button className="table-toggle pin-switch-user" onClick={onLogout}>
          החלפת משתמש
        </button>
      </section>
    </div>
  );
}

function GoogleLoginButton({
  clientId,
  onStart,
  onLogin,
  onError,
}: {
  clientId: string;
  onStart: () => void;
  onLogin: (user: AuthUser, preferences: BudgetPreferences, hasPin: boolean) => void;
  onError: (message: string) => void;
}) {
  const buttonRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!clientId) return;
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client?hl=he";
    script.async = true;
    script.defer = true;
    script.onload = () => {
      if (!buttonRef.current || !window.google?.accounts?.id) return;
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: (response) => {
          if (!response.credential) {
            onError("Google did not return a credential");
            return;
          }
          onStart();
          loginWithGoogle(response.credential)
            .then(({ user, preferences, hasPin }) => onLogin(user, preferences, hasPin))
            .catch((err: unknown) => onError(err instanceof Error ? err.message : String(err)));
        },
      });
      window.google.accounts.id.renderButton(buttonRef.current, {
        theme: "outline",
        size: "large",
        text: "signin_with",
        shape: "rectangular",
        locale: "he",
        logo_alignment: "right",
        width: 280,
      });
    };
    document.head.appendChild(script);
    return () => {
      script.remove();
    };
  }, [clientId, onError, onLogin, onStart]);

  if (!clientId) {
    return <div className="error-box">חסר GOOGLE_CLIENT_ID בקובץ .env</div>;
  }
  return <div className="google-login-button" dir="rtl" ref={buttonRef} />;
}
