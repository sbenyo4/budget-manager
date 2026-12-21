import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { CheckingBalance, Transaction } from "../types";
import type { Period } from "../logic/periods";
import { cardDebitCutoffsWithFallback, isCardDebit, isCardTransactionCharged, isConsumption, isSavings } from "../logic/flows";
import { fixedExpenseKey, fixedExpenseKeysFor } from "../logic/expenseScope";
import {
  partitionOpenCardTransactions,
  selectCardTransactionsInPendingDebits,
  selectPendingCardTransactions,
  summarizePendingBillingMonths,
} from "../logic/pendingBilling";
import type { BudgetPreferences, SavedSearch } from "../api/preferences";
import { displaySubLabel, mainColor } from "../logic/categoryNames";
import {
  categoryChoices,
  categoryLabel,
  createMerchantMatcher,
  customCategoryKey,
  merchantKey,
  overrideKey,
} from "../logic/categoryOverrides";
import { Donut, type DonutSlice } from "./Donut";
import { BellIcon } from "./NotificationsModal";
import { TopMerchantsPanel } from "./TopMerchantsPanel";
import { buildTopMerchants, type TopMerchantsSort } from "../logic/topMerchants";
import { canonicalWatchedMerchant } from "../logic/popupAlerts";
import { formatILS, formatILSWhole, formatSignedILS, todayIso } from "./format";
import { PowerIcon } from "./PowerIcon";
import { transactionHighlightClass } from "./transactionHighlight";
import { fetchMerchantDetails } from "../api/merchantDetails";
import {
  BookmarkIcon,
  hasContactMethod,
  NoteIcon,
  SaveNoteIcon,
  TransactionDetailsPanel,
  type MerchantLookupState,
} from "./TransactionDetailsPanel";
import {
  amountDistribution,
  CategoryExpenseStatistics,
  weeklyExpenseBuckets,
} from "./CategoryExpenseStatistics";
import { MonthlyCategoryPicker } from "./MonthlyCategoryPicker";
import {
  AdvancedSearchModal,
  EMPTY_ADVANCED_SEARCH,
  normalizeAdvancedSearch,
  type AdvancedSearchDateMode,
  type AdvancedSearchFilters,
} from "./AdvancedSearchModal";
export type { AdvancedSearchDateMode, AdvancedSearchFilters };
import {
  isBookedBankMovement,
  pendingBalanceAdjustment,
  pendingTransactionsMatchingBalance,
  reconcileBookedPeriod,
} from "../logic/accountBalance";

function OneTimeIcon() {
  return (
    <svg className="one-time-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M8 3v4" />
      <path d="M16 3v4" />
      <path d="M5 9h14" />
      <rect x="4" y="5" width="16" height="15" rx="3" />
      <path d="M12 13v4" />
      <path d="M10.5 14.5 12 13l1.5 1.5" />
    </svg>
  );
}

function FlagIcon() {
  return (
    <svg className="todo-flag-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M5 3v18" />
      <path className="todo-flag-banner" d="M5 4h11l-2.5 4.5L16 13H5" />
    </svg>
  );
}

function SparkleIcon() {
  return (
    <svg className="new-merchant-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
      <path d="M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z" />
    </svg>
  );
}

interface Props {
  /** Full (multi-month) transaction list — needed to find the last card debit */
  transactions: Transaction[];
  periods: Period[];
  /** Real current checking balance (null in demo mode → only period flow shown) */
  bankBalance: CheckingBalance | null;
  preferences: BudgetPreferences;
  onPreferencesChange: (preferences: BudgetPreferences) => void;
}

export function transactionForDisplayedDebitDetails(tx: Transaction, debitDetails: Transaction[]): Transaction {
  return isCardDebit(tx) && debitDetails.length === 1 ? debitDetails[0] : tx;
}

export function sortTransactionsByDisplayedDate(
  transactions: Transaction[],
  debitDetailsFor: (tx: Transaction) => Transaction[] = (tx) => tx.detailTransactions ?? []
): Transaction[] {
  return [...transactions].sort((a, b) => {
    const displayedA = transactionForDisplayedDebitDetails(a, debitDetailsFor(a));
    const displayedB = transactionForDisplayedDebitDetails(b, debitDetailsFor(b));
    return (
      displayedB.date.localeCompare(displayedA.date) ||
      b.date.localeCompare(a.date) ||
      a.id.localeCompare(b.id)
    );
  });
}

export function accountMovementsForDisplay(
  bookedTransactions: Transaction[],
  pendingTransactionsReflectedInBalance: Transaction[]
): Transaction[] {
  const bookedIds = new Set(bookedTransactions.map((transaction) => transaction.id));
  return [
    ...bookedTransactions,
    ...pendingTransactionsReflectedInBalance.filter((transaction) => !bookedIds.has(transaction.id)),
  ];
}

function sliceByMain(txs: Transaction[], categoryFor: (tx: Transaction) => string = (tx) => tx.categoryMain): DonutSlice[] {
  const totals = new Map<string, number>();
  for (const tx of txs) {
    const category = categoryFor(tx);
    totals.set(category, (totals.get(category) ?? 0) + tx.amount);
  }
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([main, value]) => ({ key: main, label: categoryLabel(main), value, color: mainColor(main) }));
}

const sum = (txs: Transaction[]) => txs.reduce((s, t) => s + t.amount, 0);
const amountCents = (value: number) => Math.round(value * 100);
const MIN_SEARCH_CHARS = 2;
const MAX_INFERRED_BILLING_DAYS = 45;
const PENDING_IDENTITY_VERSION = 1;
type ExpenseScope = "all" | "fixed" | "variable";
type HighlightLevelFilter = "medium" | "high" | null;
type CategoryViewMode = "transactions" | "summary" | "statistics";

interface CategoryExpenseGroup {
  key: string;
  merchant: string;
  transactions: Transaction[];
  total: number;
  average: number;
  firstDate: string;
  lastDate: string;
  recurring: boolean;
}

function expenseScopeLabel(expenseScope: ExpenseScope): string {
  if (expenseScope === "fixed") return "קבועות בלבד";
  if (expenseScope === "variable") return "חד פעמיות / לא קבועות";
  return "כל ההוצאות";
}

function isInExpenseScope(tx: Transaction, expenseScope: ExpenseScope, fixedExpenseKeys: Set<string>): boolean {
  if (expenseScope === "all") return true;
  if (tx.type === "income" || !isConsumption(tx)) return false;
  const isFixed = fixedExpenseKeys.has(fixedExpenseKey(tx));
  return expenseScope === "fixed" ? isFixed : !isFixed;
}

function normalizeSearchText(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function formatShortDate(value: string): string {
  return new Date(`${value}T00:00:00`).toLocaleDateString("he-IL", { day: "numeric", month: "numeric" });
}

function formatMonthLabel(value: string): string {
  return new Date(`${value}-01T00:00:00`).toLocaleDateString("he-IL", { month: "long", year: "numeric" });
}

function subtractIsoMonths(value: string, months: number): string {
  const [year, month, day] = value.split("-").map(Number);
  const targetMonth = month - 1 - months;
  const targetYear = year + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(targetYear, normalizedMonth, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

export function hasActiveAdvancedSearch(filters: AdvancedSearchFilters): boolean {
  const hasDateRange = filters.dateMode === "range" && Boolean(filters.dateFrom || filters.dateTo);
  const monthsBack = Number(filters.monthsBack);
  const hasMonthsBack = filters.dateMode === "months" && Number.isFinite(monthsBack) && monthsBack > 0;
  return hasDateRange || hasMonthsBack || filters.minAmount !== "" || filters.maxAmount !== "";
}

export function transactionMatchesAdvancedSearch(
  tx: Transaction,
  filters: AdvancedSearchFilters,
  today = todayIso()
): boolean {
  if (filters.dateMode === "range") {
    if (filters.dateFrom && tx.date < filters.dateFrom) return false;
    if (filters.dateTo && tx.date > filters.dateTo) return false;
  } else if (filters.dateMode === "months") {
    const monthsBack = Math.floor(Number(filters.monthsBack));
    if (Number.isFinite(monthsBack) && monthsBack > 0) {
      if (tx.date < subtractIsoMonths(today, monthsBack) || tx.date > today) return false;
    }
  }

  const amount = Math.abs(tx.amount);
  const minAmount = Number(filters.minAmount);
  const maxAmount = Number(filters.maxAmount);
  if (filters.minAmount !== "" && Number.isFinite(minAmount) && amount < minAmount) return false;
  if (filters.maxAmount !== "" && Number.isFinite(maxAmount) && amount > maxAmount) return false;
  return true;
}

function advancedSearchLabel(filters: AdvancedSearchFilters): string {
  const parts: string[] = [];
  if (filters.dateMode === "range" && (filters.dateFrom || filters.dateTo)) {
    parts.push(filters.dateFrom && filters.dateTo
      ? `${formatShortDate(filters.dateFrom)}–${formatShortDate(filters.dateTo)}`
      : filters.dateFrom
        ? `מ־${formatShortDate(filters.dateFrom)}`
        : `עד ${formatShortDate(filters.dateTo)}`);
  } else if (filters.dateMode === "months" && Number(filters.monthsBack) > 0) {
    parts.push(`${filters.monthsBack} חודשים אחורה`);
  }
  if (filters.minAmount || filters.maxAmount) {
    parts.push(filters.minAmount && filters.maxAmount
      ? `${filters.minAmount}–${filters.maxAmount} ₪`
      : filters.minAmount
        ? `מ־${filters.minAmount} ₪`
        : `עד ${filters.maxAmount} ₪`);
  }
  return parts.join(" · ");
}

function savedSearchAdvancedFilters(saved: SavedSearch): AdvancedSearchFilters {
  return {
    dateMode: saved.dateMode ?? "none",
    dateFrom: saved.dateFrom ?? "",
    dateTo: saved.dateTo ?? "",
    monthsBack: saved.monthsBack ?? "",
    minAmount: saved.minAmount ?? "",
    maxAmount: saved.maxAmount ?? "",
  };
}

function savedSearchSummary(saved: SavedSearch): string {
  const parts: string[] = [];
  if (saved.searchQuery) parts.push(`"${saved.searchQuery}"`);
  const advanced = advancedSearchLabel(savedSearchAdvancedFilters(saved));
  if (advanced) parts.push(advanced);
  if (saved.categoryFilter) parts.push(categoryLabel(saved.categoryFilter));
  if (saved.cardFilter) parts.push(`כרטיס ${saved.cardFilter}`);
  if (saved.expenseScope && saved.expenseScope !== "all") parts.push(expenseScopeLabel(saved.expenseScope));
  return parts.join(" · ") || saved.name;
}

function savedSearchMatchesState(
  saved: SavedSearch,
  state: {
    searchQuery: string;
    categoryFilter: string | null;
    cardFilter: string;
    expenseScope: ExpenseScope;
    advancedSearch: AdvancedSearchFilters;
  }
): boolean {
  const savedAdvanced = savedSearchAdvancedFilters(saved);
  return (
    (saved.searchQuery ?? "") === state.searchQuery.trim() &&
    (saved.categoryFilter ?? null) === state.categoryFilter &&
    (saved.cardFilter ?? "") === state.cardFilter &&
    (saved.expenseScope ?? "all") === state.expenseScope &&
    savedAdvanced.dateMode === state.advancedSearch.dateMode &&
    savedAdvanced.dateFrom === state.advancedSearch.dateFrom &&
    savedAdvanced.dateTo === state.advancedSearch.dateTo &&
    savedAdvanced.monthsBack === state.advancedSearch.monthsBack &&
    savedAdvanced.minAmount === state.advancedSearch.minAmount &&
    savedAdvanced.maxAmount === state.advancedSearch.maxAmount
  );
}

function inferredBillingDates(transactions: Transaction[]): Map<string, string> {
  const knownDatesByCard = new Map<string, Set<string>>();
  for (const tx of transactions) {
    if (!tx.cardLast4 || !tx.billingDate) continue;
    const dates = knownDatesByCard.get(tx.cardLast4) ?? new Set<string>();
    dates.add(tx.billingDate);
    knownDatesByCard.set(tx.cardLast4, dates);
  }

  const inferred = new Map<string, string>();
  for (const tx of transactions) {
    if (tx.billingDate || !tx.cardLast4) continue;
    const candidates = [...(knownDatesByCard.get(tx.cardLast4) ?? [])].sort();
    const purchaseTime = Date.parse(`${tx.date}T00:00:00Z`);
    const match = candidates.find((candidate) => {
      const daysAhead = (Date.parse(`${candidate}T00:00:00Z`) - purchaseTime) / (24 * 60 * 60 * 1000);
      return daysAhead >= 0 && daysAhead <= MAX_INFERRED_BILLING_DAYS;
    });
    if (match) inferred.set(tx.id, match);
  }
  return inferred;
}

function activeSearchQuery(value: string): string {
  const normalized = normalizeSearchText(value);
  return normalized.length >= MIN_SEARCH_CHARS ? normalized : "";
}

function visibleSearchTerm(value: string): string {
  const term = value.trim();
  return term.length >= MIN_SEARCH_CHARS ? term : "";
}

function subscriptionSearchAliases(value: string): string[] {
  const normalized = normalizeSearchText(value);
  return normalized.includes("מנוי") || normalized.includes("מינוי") ? ["מנוי", "מנויים", "מינוי", "מינויים"] : [];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function highlightSearchText(value: string | number, query: string): ReactNode {
  const text = String(value);
  const term = query.trim();
  if (!term) return text;

  const regex = new RegExp(`(${escapeRegExp(term)})`, "gi");
  const parts = text.split(regex);
  if (parts.length === 1) {
    const textAliases = subscriptionSearchAliases(text);
    const termAliases = subscriptionSearchAliases(term);
    const hasAliasMatch = textAliases.length > 0 && termAliases.some((alias) => textAliases.includes(alias));
    return hasAliasMatch ? <mark className="search-hit">{text}</mark> : text;
  }

  const normalizedTerm = term.toLowerCase();
  return parts.map((part, index) =>
    part.toLowerCase() === normalizedTerm ? (
      <mark key={`${part}-${index}`} className="search-hit">
        {part}
      </mark>
    ) : (
      <Fragment key={`${part}-${index}`}>{part}</Fragment>
    )
  );
}

function searchValuesFor(tx: Transaction, categoryMain = tx.categoryMain, note?: string): string[] {
  const date = new Date(`${tx.date}T00:00:00`).toLocaleDateString("he-IL", {
    day: "numeric",
    month: "numeric",
    year: "2-digit",
  });
  const mainLabel = categoryLabel(categoryMain);
  const subLabel = displaySubLabel(tx.categorySub);
  return [
    tx.date,
    date,
    tx.merchant,
    note ?? "",
    mainLabel,
    subLabel,
    ...subscriptionSearchAliases(mainLabel),
    ...subscriptionSearchAliases(subLabel),
    tx.source === "card" ? "אשראי" : "בנק",
    tx.type === "income" ? "הכנסה" : "הוצאה",
    String(tx.amount),
  ];
}

function detailSearchValuesFor(
  tx: Transaction,
  categoryMain = tx.categoryMain,
  includeCategory = false,
  note?: string
): string[] {
  const date = new Date(`${tx.date}T00:00:00`).toLocaleDateString("he-IL", {
    day: "numeric",
    month: "numeric",
    year: "2-digit",
  });
  const mainLabel = categoryLabel(categoryMain);
  const subLabel = displaySubLabel(tx.categorySub);
  return [
    tx.date,
    date,
    tx.merchant,
    note ?? "",
    ...(includeCategory
      ? [
          mainLabel,
          subLabel,
          ...subscriptionSearchAliases(mainLabel),
          ...subscriptionSearchAliases(subLabel),
        ]
      : []),
    tx.cardLast4 ? `כרטיס ${tx.cardLast4}` : "",
    String(tx.amount),
    formatILS(tx.amount),
  ];
}

function valuesMatchSearch(values: string[], query: string): boolean {
  return normalizeSearchText(values.join(" ")).includes(query);
}

function txSelfMatchesSearch(tx: Transaction, query: string, categoryMain = tx.categoryMain, note?: string): boolean {
  if (!query) return true;
  return valuesMatchSearch(searchValuesFor(tx, categoryMain, note), query);
}

export function pendingTransactionMatchesSearch(
  tx: Transaction,
  query: string,
  categoryMain = tx.categoryMain,
  note?: string
): boolean {
  if (!query) return true;
  const billingDate = tx.billingDate
    ? new Date(`${tx.billingDate}T00:00:00`).toLocaleDateString("he-IL", {
        day: "numeric",
        month: "numeric",
        year: "2-digit",
      })
    : "";
  return (
    txSelfMatchesSearch(tx, query, categoryMain, note) ||
    valuesMatchSearch([
      tx.cardLast4 ? `כרטיס ${tx.cardLast4}` : "",
      tx.billingDate ?? "",
      billingDate,
    ], query)
  );
}

function shouldSearchDetailCategory(query: string): boolean {
  return query.length >= 4 || subscriptionSearchAliases(query).length > 0;
}

function detailSelfMatchesSearch(
  tx: Transaction,
  query: string,
  categoryMain = tx.categoryMain,
  note?: string
): boolean {
  if (!query) return true;
  return valuesMatchSearch(detailSearchValuesFor(tx, categoryMain, shouldSearchDetailCategory(query), note), query);
}

function detailMatchesSearch(
  details: Transaction[],
  query: string,
  categoryFor: (tx: Transaction) => string = (tx) => tx.categoryMain,
  noteFor: (tx: Transaction) => string | undefined = () => undefined
): boolean {
  return Boolean(query) && details.some((detail) => detailSelfMatchesSearch(detail, query, categoryFor(detail), noteFor(detail)));
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && Boolean(target.closest("button, select, input, textarea, a, [role='button']"));
}

function validInstallmentTotal(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= 120;
}

function installmentMonthlyAmount(tx: Transaction, manualTotal?: number): number | null {
  if (!tx.installment?.monthlyAmountPending || !validInstallmentTotal(manualTotal)) return null;
  return (tx.originalAmount ?? tx.amount) / manualTotal;
}

function installmentText(tx: Transaction, manualTotal?: number): string | null {
  if (tx.installment?.monthlyAmountPending) {
    const monthlyAmount = installmentMonthlyAmount(tx, manualTotal);
    if (monthlyAmount !== null) {
      return `${manualTotal} תשלומים · חודשי ${formatILS(monthlyAmount)} · מקור: ${formatILS(tx.originalAmount ?? tx.amount)}`;
    }
    return "עסקת תשלומים · החיוב החודשי טרם דווח";
  }
  if (!tx.installment?.total || tx.installment.total <= 1) return null;
  const number = tx.installment.number ? `${tx.installment.number}/` : "";
  const original = tx.originalAmount ? ` · מקור: ${formatILS(tx.originalAmount)}` : "";
  return `תשלום ${number}${tx.installment.total}${original}`;
}

function hasPendingMonthlyInstallmentAmount(tx: Transaction, manualTotal?: number): boolean {
  return tx.installment?.monthlyAmountPending === true && !validInstallmentTotal(manualTotal);
}

function InstallmentOverrideControl({
  value,
  onSave,
}: {
  value?: number;
  onSave: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState(value ? String(value) : "");
  useEffect(() => setDraft(value ? String(value) : ""), [value]);
  const parsed = Number(draft);
  const canSave = validInstallmentTotal(parsed) && parsed !== value;

  return (
    <form
      className="installment-override-control"
      onClick={(event) => event.stopPropagation()}
      onSubmit={(event) => {
        event.preventDefault();
        if (validInstallmentTotal(parsed)) onSave(parsed);
      }}
    >
      <label>
        מספר תשלומים
        <input
          type="number"
          min="2"
          max="120"
          step="1"
          inputMode="numeric"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          aria-label="מספר תשלומים לעסקה"
        />
      </label>
      <button type="submit" disabled={!canSave}>שמור</button>
      {value && <button type="button" onClick={() => onSave(null)}>נקה</button>}
    </form>
  );
}

function cardDigitsText(tx: Transaction): string | null {
  return tx.cardLast4 ? tx.cardLast4 : null;
}

function sameCategoryChoices(
  previous: Array<{ value: string; label: string }>,
  next: Array<{ value: string; label: string }>
): boolean {
  return previous.length === next.length && previous.every(
    (option, index) => option.value === next[index].value && option.label === next[index].label
  );
}

function cardDigitsSummary(tx: Transaction, details: Transaction[]): string | null {
  if (tx.cardLast4) return cardDigitsText(tx);
  const last4s = [...new Set(details.map((detail) => detail.cardLast4).filter((last4): last4 is string => Boolean(last4)))];
  if (last4s.length === 0) return null;
  if (last4s.length === 1) return last4s[0];
  return last4s.join(", ");
}

function matchesCardFilter(tx: Transaction, cardFilter: string, details: Transaction[] = []): boolean {
  if (!cardFilter) return true;
  return tx.cardLast4 === cardFilter || details.some((detail) => detail.cardLast4 === cardFilter);
}

function fallbackCardDebitDetails(transactions: Transaction[]): Map<string, Transaction[]> {
  const cardGroupsByBillingDate = new Map<string, Array<{ totalCents: number; details: Transaction[] }>>();
  const debitsByDate = new Map<string, Transaction[]>();
  const assignments = new Map<string, Transaction[]>();

  for (const tx of transactions) {
    if (isCardDebit(tx)) {
      const debits = debitsByDate.get(tx.date) ?? [];
      debits.push(tx);
      debitsByDate.set(tx.date, debits);
    }

    if (tx.source !== "card" || !tx.billingDate || tx.status === "PENDING") continue;
    const groups = cardGroupsByBillingDate.get(tx.billingDate) ?? [];
    const key = `${tx.cardProvider ?? ""}:${tx.cardLast4 ?? ""}`;
    const group = groups.find(
      (candidate) => `${candidate.details[0]?.cardProvider ?? ""}:${candidate.details[0]?.cardLast4 ?? ""}` === key
    );
    if (group) {
      group.totalCents += amountCents(tx.amount);
      group.details.push(tx);
    } else {
      groups.push({ totalCents: amountCents(tx.amount), details: [tx] });
    }
    cardGroupsByBillingDate.set(tx.billingDate, groups);
  }

  for (const [date, debits] of debitsByDate) {
    const groups = cardGroupsByBillingDate.get(date) ?? [];
    const used = new Set<number>();

    for (const tx of debits) {
      if (!tx.cardLast4) continue;
      const groupIndex = groups.findIndex(
        (group, index) =>
          !used.has(index) &&
          Math.abs(group.totalCents - amountCents(tx.amount)) <= 1 &&
          group.details.some((detail) => detail.cardLast4 === tx.cardLast4)
      );
      if (groupIndex >= 0) {
        used.add(groupIndex);
        assignments.set(tx.id, [...groups[groupIndex].details].sort((a, b) => b.date.localeCompare(a.date)));
      }
    }

    for (const tx of debits) {
      if (assignments.has(tx.id)) continue;
      const groupIndex = groups.findIndex(
        (group, index) =>
          !used.has(index) &&
          Math.abs(group.totalCents - amountCents(tx.amount)) <= 1 &&
          (!tx.cardLast4 || group.details.some((detail) => detail.cardLast4 === tx.cardLast4))
      );
      if (groupIndex >= 0) {
        used.add(groupIndex);
        assignments.set(tx.id, [...groups[groupIndex].details].sort((a, b) => b.date.localeCompare(a.date)));
      }
    }
  }

  return assignments;
}

export function MonthlyView({
  transactions,
  periods,
  bankBalance,
  preferences,
  onPreferencesChange,
}: Props) {
  const [periodKey, setPeriodKey] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  const [cardFilter, setCardFilter] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [advancedSearch, setAdvancedSearch] = useState<AdvancedSearchFilters>(EMPTY_ADVANCED_SEARCH);
  const [advancedSearchDraft, setAdvancedSearchDraft] = useState<AdvancedSearchFilters>(EMPTY_ADVANCED_SEARCH);
  const [advancedSearchOpen, setAdvancedSearchOpen] = useState(false);
  const [saveSearchOpen, setSaveSearchOpen] = useState(false);
  const [saveSearchName, setSaveSearchName] = useState("");
  const [modalSaveSearchName, setModalSaveSearchName] = useState("");
  const [expandedDebitId, setExpandedDebitId] = useState<string | null>(null);
  const [expandedTransactionId, setExpandedTransactionId] = useState<string | null>(null);
  const [merchantLookups, setMerchantLookups] = useState<Record<string, MerchantLookupState>>({});
  const merchantLookupStarted = useRef(new Set<string>());
  const [excludedCategories, setExcludedCategories] = useState<Set<string>>(() => new Set());
  const [excludedTransactionIds, setExcludedTransactionIds] = useState<Set<string>>(() => new Set());
  const [pendingDetailsOpen, setPendingDetailsOpen] = useState(false);
  const [pendingMonthFilter, setPendingMonthFilter] = useState<string | null>(null);
  const [expenseScope, setExpenseScope] = useState<ExpenseScope>("all");
  const [todoOnly, setTodoOnly] = useState(false);
  const [newMerchantsOnly, setNewMerchantsOnly] = useState(false);
  const [highlightLevelFilter, setHighlightLevelFilter] = useState<HighlightLevelFilter>(null);
  const [topMerchantsSort, setTopMerchantsSort] = useState<TopMerchantsSort>("count");
  const [secondaryDonutTab, setSecondaryDonutTab] = useState<"income" | "merchants">("income");
  const [categoryViewMode, setCategoryViewMode] = useState<CategoryViewMode>("transactions");
  const normalizedSearchQuery = useMemo(() => activeSearchQuery(searchQuery), [searchQuery]);
  const visibleSearchQuery = visibleSearchTerm(searchQuery);
  const hasActiveSearch = Boolean(normalizedSearchQuery);
  const hasAdvancedSearch = hasActiveAdvancedSearch(advancedSearch);
  const hasAnySearch = hasActiveSearch || hasAdvancedSearch;
  const advancedFilterLabel = advancedSearchLabel(advancedSearch);
  const sectionOverrides = preferences.sectionOverrides;
  const installmentOverrides = preferences.installmentOverrides;
  const transactionNotes = preferences.transactionNotes ?? {};
  const savedSearches = preferences.savedSearches ?? [];
  const todoTransactionIds = useMemo(
    () => new Set(preferences.todoTransactionIds ?? []),
    [preferences.todoTransactionIds]
  );
  const watchedMerchants = preferences.watchedMerchants ?? [];
  const watchedMerchantMatcher = useMemo(
    () => createMerchantMatcher(watchedMerchants.map((merchant) => ({ merchant: canonicalWatchedMerchant(merchant) }))),
    [watchedMerchants]
  );
  const oneTimeExpenses = useMemo(() => new Set(preferences.oneTimeExpenses), [preferences.oneTimeExpenses]);
  const fixedExpenses = useMemo(() => new Set(preferences.fixedExpenses), [preferences.fixedExpenses]);
  const mediumHighlightThreshold = preferences.mediumHighlightThreshold;
  const highHighlightThreshold = preferences.highHighlightThreshold;
  const categorizedTransactions = transactions;
  const fallbackDebitDetails = useMemo(() => fallbackCardDebitDetails(categorizedTransactions), [categorizedTransactions]);
  const activeTodoCount = useMemo(() => {
    if (todoTransactionIds.size === 0) return 0;
    const matched = new Set<string>();
    for (const tx of categorizedTransactions) {
      if (todoTransactionIds.has(tx.id)) matched.add(tx.id);
      for (const detail of tx.detailTransactions ?? []) {
        if (todoTransactionIds.has(detail.id)) matched.add(detail.id);
      }
    }
    return matched.size;
  }, [categorizedTransactions, todoTransactionIds]);
  const effectiveCategoryMain = useCallback(
    (tx: Transaction) => sectionOverrides[overrideKey(tx.categoryMain, merchantKey(tx))] ?? tx.categoryMain,
    [sectionOverrides]
  );
  const loadMerchantDetails = useCallback((transaction: Transaction) => {
    if (hasContactMethod(transaction.merchantDetails) || merchantLookupStarted.current.has(transaction.id)) return;
    merchantLookupStarted.current.add(transaction.id);
    setMerchantLookups((current) => ({ ...current, [transaction.id]: { loading: true } }));
    fetchMerchantDetails(transaction.merchant, transaction.merchantDetails?.address, transaction.merchantCategoryCode)
      .then((details) => {
        setMerchantLookups((current) => ({ ...current, [transaction.id]: { loading: false, details } }));
      })
      .catch((error: unknown) => {
        // Drop the guard so the retry button can start a fresh attempt.
        merchantLookupStarted.current.delete(transaction.id);
        setMerchantLookups((current) => ({
          ...current,
          [transaction.id]: { loading: false, error: error instanceof Error ? error.message : String(error) },
        }));
      });
  }, []);

  const period = useMemo(() => {
    if (periodKey) return periods.find((p) => p.key === periodKey) ?? periods[0];
    const today = todayIso();
    return periods.find((p) => today >= p.from && today <= p.to) ?? periods[0] ?? null;
  }, [periodKey, periods]);
  const periodFrom = period?.from ?? "";
  const periodTo = period?.to ?? "";

  useEffect(() => {
    if (!advancedSearchOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAdvancedSearchOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [advancedSearchOpen]);

  // Card purchases after the last aggregate card debit haven't been charged
  // to the account yet — they're the upcoming bill
  const debitCutoffs = useMemo(
    () => cardDebitCutoffsWithFallback(categorizedTransactions, fallbackDebitDetails),
    [categorizedTransactions, fallbackDebitDetails]
  );

  const inPeriod = useMemo(
    () => categorizedTransactions.filter((tx) => tx.date >= periodFrom && tx.date <= periodTo),
    [categorizedTransactions, periodFrom, periodTo]
  );
  const bankTxs = useMemo(() => inPeriod.filter(isBookedBankMovement), [inPeriod]);
  const cardTxs = useMemo(() => inPeriod.filter((tx) => tx.source === "card"), [inPeriod]);
  const cardTxsByBillingPeriod = useMemo(
    () =>
      categorizedTransactions.filter((tx) => {
        if (tx.source !== "card") return false;
        const cardPeriodDate = tx.billingDate ?? tx.date;
        return cardPeriodDate >= periodFrom && cardPeriodDate <= periodTo;
      }),
    [categorizedTransactions, periodFrom, periodTo]
  );
  const filteredCardTxs = useMemo(
    () => (cardFilter ? cardTxsByBillingPeriod : cardTxs).filter((tx) => matchesCardFilter(tx, cardFilter)),
    [cardFilter, cardTxs, cardTxsByBillingPeriod]
  );
  const flowTxs = cardFilter ? filteredCardTxs : bankTxs;
  const cardOptions = useMemo(() => {
    const last4s = new Set<string>();
    for (const tx of cardTxsByBillingPeriod) {
      if (tx.cardLast4) last4s.add(tx.cardLast4);
    }
    return [...last4s].sort();
  }, [cardTxsByBillingPeriod]);

  const isPending = useCallback(
    (tx: Transaction) => tx.source === "card" && !isCardTransactionCharged(tx, debitCutoffs),
    [debitCutoffs]
  );
  const chargedCardTxsByBillingPeriod = useMemo(
    () => cardTxsByBillingPeriod.filter((tx) => !isPending(tx)),
    [cardTxsByBillingPeriod, isPending]
  );

  // Account state: what actually moved through the bank account
  const bankIncome = useMemo(() => sum(flowTxs.filter((t) => t.type === "income")), [flowTxs]);
  const bankExpense = useMemo(() => sum(flowTxs.filter((t) => t.type !== "income")), [flowTxs]);
  const bankSecuritiesExpense = useMemo(
    () => sum(flowTxs.filter((t) => t.type !== "income" && isSavings(t))),
    [flowTxs]
  );
  const bankExpenseWithoutSecurities = bankExpense - bankSecuritiesExpense;
  const net = bankIncome - bankExpense;
  const balanceReconciliation = useMemo(
    () => bankBalance ? reconcileBookedPeriod(bankBalance, categorizedTransactions, periodFrom, periodTo) : null,
    [bankBalance, categorizedTransactions, periodFrom, periodTo]
  );
  const balanceAtPeriodEnd = balanceReconciliation?.end ?? null;
  const balanceAtPeriodStart = balanceReconciliation?.start ?? null;
  const pendingAccountAdjustment = bankBalance ? pendingBalanceAdjustment(bankBalance) : null;
  const reflectedPendingTransactions = useMemo(
    () => bankBalance ? pendingTransactionsMatchingBalance(bankBalance, categorizedTransactions) : [],
    [bankBalance, categorizedTransactions]
  );
  const reflectedPendingTransactionIds = useMemo(
    () => new Set(reflectedPendingTransactions.map((transaction) => transaction.id)),
    [reflectedPendingTransactions]
  );
  const reflectedPendingHint = reflectedPendingTransactions.length === 1
    ? `${reflectedPendingTransactions[0].merchant} בוצעה וטרם נרשמה: ${formatILS(pendingAccountAdjustment ?? 0)} · ערך ${reflectedPendingTransactions[0].date.slice(8, 10)}.${reflectedPendingTransactions[0].date.slice(5, 7)}`
    : reflectedPendingTransactions.length > 1
      ? `תנועות שבוצעו וטרם נרשמו: ${formatILS(pendingAccountAdjustment ?? 0)}`
    : pendingAccountAdjustment !== null && Math.abs(pendingAccountAdjustment) >= 0.005
      ? `השפעת תנועות ממתינות: ${formatILS(pendingAccountAdjustment)}`
      : null;

  // Separate a pending aggregate bank debit from the genuinely next card cycle.
  // Both are unsettled, but the former is already represented in account state.
  const clearingCard = useMemo(
    () => selectCardTransactionsInPendingDebits(categorizedTransactions, fallbackDebitDetails, cardFilter),
    [cardFilter, categorizedTransactions, fallbackDebitDetails]
  );
  const clearingCardIds = useMemo(() => new Set(clearingCard.map((tx) => tx.id)), [clearingCard]);
  const pendingCard = useMemo(
    () => selectPendingCardTransactions(categorizedTransactions, debitCutoffs, cardFilter, clearingCardIds),
    [cardFilter, categorizedTransactions, clearingCardIds, debitCutoffs, PENDING_IDENTITY_VERSION]
  );
  const { confirmed: confirmedPendingCard, providerPending: providerPendingCard } = useMemo(
    () => partitionOpenCardTransactions(pendingCard),
    [pendingCard]
  );
  const pendingInstallmentDetails = useMemo(
    () => confirmedPendingCard.filter((tx) => hasPendingMonthlyInstallmentAmount(tx, installmentOverrides[tx.id])),
    [confirmedPendingCard, installmentOverrides]
  );
  const pendingTotal = useMemo(
    () => {
      return confirmedPendingCard.reduce((total, tx) => {
        if (hasPendingMonthlyInstallmentAmount(tx, installmentOverrides[tx.id])) return total;
        const amount = installmentMonthlyAmount(tx, installmentOverrides[tx.id]) ?? tx.amount;
        return total + (tx.type === "income" ? -amount : amount);
      }, 0);
    },
    [confirmedPendingCard, installmentOverrides]
  );
  const clearingTotal = useMemo(
    () => clearingCard.reduce((total, tx) => {
      if (hasPendingMonthlyInstallmentAmount(tx, installmentOverrides[tx.id])) return total;
      const amount = installmentMonthlyAmount(tx, installmentOverrides[tx.id]) ?? tx.amount;
      return total + (tx.type === "income" ? -amount : amount);
    }, 0),
    [clearingCard, installmentOverrides]
  );
  const inferredPendingBillingDates = useMemo(
    () => inferredBillingDates(confirmedPendingCard),
    [confirmedPendingCard]
  );
  const pendingGroups = useMemo(() => {
    const groups = new Map<string, {
      billingDate?: string;
      cardLast4?: string;
      total: number;
      transactions: Transaction[];
      inferredCount: number;
      pendingInstallmentCount: number;
    }>();
    for (const tx of confirmedPendingCard) {
      const inferredBillingDate = inferredPendingBillingDates.get(tx.id);
      const billingDate = tx.billingDate ?? inferredBillingDate;
      const key = `${billingDate ?? "next"}::${tx.cardLast4 ?? ""}`;
      const group = groups.get(key) ?? {
        billingDate,
        cardLast4: tx.cardLast4,
        total: 0,
        transactions: [],
        inferredCount: 0,
        pendingInstallmentCount: 0,
      };
      const manualInstallmentAmount = installmentMonthlyAmount(tx, installmentOverrides[tx.id]);
      if (hasPendingMonthlyInstallmentAmount(tx, installmentOverrides[tx.id])) {
        group.pendingInstallmentCount += 1;
      } else {
        const amount = manualInstallmentAmount ?? tx.amount;
        group.total += tx.type === "income" ? -amount : amount;
      }
      group.transactions.push(tx);
      if (inferredBillingDate) group.inferredCount += 1;
      groups.set(key, group);
    }
    return [...groups.values()]
      .map((group) => ({ ...group, transactions: [...group.transactions].sort((a, b) => b.date.localeCompare(a.date)) }))
      .sort((a, b) => (a.billingDate ?? "9999-99-99").localeCompare(b.billingDate ?? "9999-99-99"));
  }, [confirmedPendingCard, inferredPendingBillingDates, installmentOverrides]);
  const pendingBillingSummaries = useMemo(() => {
    const summaries = new Map<string, { billingDate?: string; total: number; count: number; pendingInstallmentCount: number }>();
    for (const group of pendingGroups) {
      const key = group.billingDate ?? "next";
      const summary = summaries.get(key) ?? {
        billingDate: group.billingDate,
        total: 0,
        count: 0,
        pendingInstallmentCount: 0,
      };
      summary.total += group.total;
      summary.count += group.transactions.length;
      summary.pendingInstallmentCount += group.pendingInstallmentCount;
      summaries.set(key, summary);
    }
    return [...summaries.values()].sort((a, b) => (a.billingDate ?? "9999-99-99").localeCompare(b.billingDate ?? "9999-99-99"));
  }, [pendingGroups]);
  const pendingMonthlySummaries = useMemo(
    () => summarizePendingBillingMonths(pendingBillingSummaries),
    [pendingBillingSummaries]
  );
  const visiblePendingGroups = useMemo(() => {
    const groupsForMonth = pendingMonthFilter === null
      ? pendingGroups
      : pendingGroups.filter((group) => (group.billingDate?.slice(0, 7) ?? "next") === pendingMonthFilter);
    if (!pendingDetailsOpen || !hasAnySearch) return groupsForMonth;

    return groupsForMonth
      .map((group) => {
        const transactions = group.transactions.filter((tx) =>
          pendingTransactionMatchesSearch(tx, normalizedSearchQuery, effectiveCategoryMain(tx), transactionNotes[tx.id]) &&
          transactionMatchesAdvancedSearch(tx, advancedSearch)
        );
        let total = 0;
        let pendingInstallmentCount = 0;
        for (const tx of transactions) {
          const override = installmentOverrides[tx.id];
          if (hasPendingMonthlyInstallmentAmount(tx, override)) {
            pendingInstallmentCount += 1;
          } else {
            const amount = installmentMonthlyAmount(tx, override) ?? tx.amount;
            total += tx.type === "income" ? -amount : amount;
          }
        }
        return {
          ...group,
          transactions,
          total,
          pendingInstallmentCount,
          inferredCount: transactions.filter((tx) => inferredPendingBillingDates.has(tx.id)).length,
        };
      })
      .filter((group) => group.transactions.length > 0);
  }, [
    effectiveCategoryMain,
    advancedSearch,
    hasAnySearch,
    inferredPendingBillingDates,
    installmentOverrides,
    normalizedSearchQuery,
    pendingDetailsOpen,
    pendingGroups,
    pendingMonthFilter,
    transactionNotes,
  ]);
  const providerPendingGroups = useMemo(() => {
    const groups = new Map<string, Transaction[]>();
    for (const tx of providerPendingCard) {
      const key = tx.cardLast4 ?? "unknown";
      const transactions = groups.get(key) ?? [];
      transactions.push(tx);
      groups.set(key, transactions);
    }
    return [...groups.entries()].map(([cardLast4, transactions]) => ({
      cardLast4: cardLast4 === "unknown" ? undefined : cardLast4,
      transactions: [...transactions].sort((a, b) => b.date.localeCompare(a.date)),
    }));
  }, [providerPendingCard]);
  const visibleProviderPendingGroups = useMemo(() => {
    if (!pendingDetailsOpen || !hasAnySearch) return providerPendingGroups;
    return providerPendingGroups
      .map((group) => ({
        ...group,
        transactions: group.transactions.filter((tx) =>
          pendingTransactionMatchesSearch(tx, normalizedSearchQuery, effectiveCategoryMain(tx), transactionNotes[tx.id]) &&
          transactionMatchesAdvancedSearch(tx, advancedSearch)
        ),
      }))
      .filter((group) => group.transactions.length > 0);
  }, [advancedSearch, effectiveCategoryMain, hasAnySearch, normalizedSearchQuery, pendingDetailsOpen, providerPendingGroups, transactionNotes]);
  useEffect(() => {
    if (
      pendingMonthFilter !== null &&
      !pendingMonthlySummaries.some((summary) => (summary.monthKey ?? "next") === pendingMonthFilter)
    ) {
      setPendingMonthFilter(null);
    }
  }, [pendingMonthFilter, pendingMonthlySummaries]);
  const pendingMonthlyBreakdown = pendingMonthlySummaries
    .map((summary) => `${summary.monthKey ? formatMonthLabel(summary.monthKey) : "מועד חיוב לא ידוע"}: ${formatILS(summary.total)}`)
    .join(" · ");

  // Category breakdown: replace the aggregate card debits with the card's
  // own transactions (incl. pending ones — they're real consumption)
  const breakdownExpenses = useMemo(
    () =>
      cardFilter
        ? filteredCardTxs.filter((t) => t.type !== "income" && !isPending(t))
        : [
            ...bankTxs.filter((t) => t.type !== "income" && !isCardDebit(t)),
            ...chargedCardTxsByBillingPeriod.filter((t) => t.type !== "income"),
          ],
    [bankTxs, cardFilter, chargedCardTxsByBillingPeriod, filteredCardTxs, isPending]
  );
  const fixedExpenseKeys = useMemo(
    () => fixedExpenseKeysFor(categorizedTransactions, periods, oneTimeExpenses, fixedExpenses),
    [categorizedTransactions, fixedExpenses, oneTimeExpenses, periods]
  );
  const scopedBreakdownExpenses = useMemo(
    () => breakdownExpenses.filter((tx) => isInExpenseScope(tx, expenseScope, fixedExpenseKeys)),
    [breakdownExpenses, expenseScope, fixedExpenseKeys]
  );
  const highlightTierSummary = useMemo(() => {
    let mediumCount = 0;
    let mediumTotal = 0;
    let highCount = 0;
    let highTotal = 0;
    const hasUpperBound = highHighlightThreshold > mediumHighlightThreshold;
    for (const tx of scopedBreakdownExpenses) {
      if (tx.type === "income" || isSavings(tx) || isCardDebit(tx)) continue;
      if (highHighlightThreshold > 0 && tx.amount >= highHighlightThreshold) {
        highCount += 1;
        highTotal += tx.amount;
      } else if (
        mediumHighlightThreshold > 0 &&
        tx.amount >= mediumHighlightThreshold &&
        (!hasUpperBound || tx.amount < highHighlightThreshold)
      ) {
        mediumCount += 1;
        mediumTotal += tx.amount;
      }
    }
    return {
      medium: { count: mediumCount, total: mediumTotal },
      high: { count: highCount, total: highTotal },
    };
  }, [highHighlightThreshold, mediumHighlightThreshold, scopedBreakdownExpenses]);
  const matchesHighlightLevel = useCallback(
    (tx: Transaction, level: HighlightLevelFilter): boolean => {
      if (!level) return true;
      if (tx.type === "income" || isSavings(tx) || isCardDebit(tx)) return false;
      if (level === "high") return highHighlightThreshold > 0 && tx.amount >= highHighlightThreshold;
      const belowHigh = !(highHighlightThreshold > mediumHighlightThreshold && tx.amount >= highHighlightThreshold);
      return mediumHighlightThreshold > 0 && tx.amount >= mediumHighlightThreshold && belowHigh;
    },
    [highHighlightThreshold, mediumHighlightThreshold]
  );
  const priorMerchantMatcher = useMemo(() => {
    if (!periodFrom) return () => undefined;
    const seen = new Set<string>();
    const candidates: Array<{ merchant: string }> = [];
    const recordIfPrior = (tx: Transaction, parentDebitDate?: string) => {
      if (tx.type === "income" || isCardDebit(tx) || isSavings(tx)) return;
      const effectiveDate = tx.source === "card" ? tx.billingDate ?? parentDebitDate ?? tx.date : tx.date;
      if (effectiveDate >= periodFrom) return;
      const merchant = merchantKey(tx);
      const key = merchant.toLocaleLowerCase("he-IL");
      if (!key || seen.has(key)) return;
      seen.add(key);
      candidates.push({ merchant });
    };
    for (const tx of categorizedTransactions) {
      recordIfPrior(tx);
      const debitDetails = tx.detailTransactions?.length ? tx.detailTransactions : fallbackDebitDetails.get(tx.id) ?? [];
      for (const detail of debitDetails) {
        recordIfPrior(detail, tx.date);
      }
    }
    return createMerchantMatcher(candidates);
  }, [categorizedTransactions, fallbackDebitDetails, periodFrom]);
  const isNewMerchantTransaction = useCallback(
    (tx: Transaction): boolean => {
      if (tx.type === "income" || isCardDebit(tx) || isSavings(tx)) return false;
      const merchant = merchantKey(tx);
      return Boolean(merchant) && !priorMerchantMatcher(merchant);
    },
    [priorMerchantMatcher]
  );
  const newMerchantCount = useMemo(
    () => scopedBreakdownExpenses.filter(isNewMerchantTransaction).length,
    [isNewMerchantTransaction, scopedBreakdownExpenses]
  );
  const calculatedBreakdownExpenses = useMemo(
    () => scopedBreakdownExpenses.filter((tx) => !excludedTransactionIds.has(tx.id)),
    [excludedTransactionIds, scopedBreakdownExpenses]
  );
  const activeBreakdownExpenses = useMemo(
    () => calculatedBreakdownExpenses.filter((tx) => !excludedCategories.has(effectiveCategoryMain(tx))),
    [calculatedBreakdownExpenses, effectiveCategoryMain, excludedCategories]
  );
  const breakdownIncomes = useMemo(
    () =>
      cardFilter
        ? filteredCardTxs.filter((t) => t.type === "income" && !isPending(t))
        : [
            ...inPeriod.filter((t) => t.type === "income" && t.source !== "card"),
            ...chargedCardTxsByBillingPeriod.filter((t) => t.type === "income"),
          ],
    [cardFilter, chargedCardTxsByBillingPeriod, filteredCardTxs, inPeriod, isPending]
  );
  const calculatedBreakdownIncomes = useMemo(
    () => breakdownIncomes.filter((tx) => !excludedTransactionIds.has(tx.id)),
    [breakdownIncomes, excludedTransactionIds]
  );
  const categoryOptions = useMemo(
    () => [...new Set([...scopedBreakdownExpenses, ...breakdownIncomes].map(effectiveCategoryMain))],
    [scopedBreakdownExpenses, breakdownIncomes, effectiveCategoryMain]
  );
  const nextCategoryEditorOptions = useMemo(
    () => categoryChoices(categoryOptions, sectionOverrides),
    [categoryOptions, sectionOverrides]
  );
  const categoryEditorOptionsRef = useRef(nextCategoryEditorOptions);
  if (!sameCategoryChoices(categoryEditorOptionsRef.current, nextCategoryEditorOptions)) {
    categoryEditorOptionsRef.current = nextCategoryEditorOptions;
  }
  const categoryEditorOptions = categoryEditorOptionsRef.current;
  const latestPreferencesRef = useRef(preferences);
  latestPreferencesRef.current = preferences;
  const expenseSlices = useMemo(() => sliceByMain(calculatedBreakdownExpenses, effectiveCategoryMain), [calculatedBreakdownExpenses, effectiveCategoryMain]);
  const incomeSlices = useMemo(() => sliceByMain(calculatedBreakdownIncomes, effectiveCategoryMain), [calculatedBreakdownIncomes, effectiveCategoryMain]);
  const expenseSummaryByCategory = useMemo(() => {
    const summary = new Map<string, { count: number; total: number }>();
    for (const tx of activeBreakdownExpenses) {
      const category = effectiveCategoryMain(tx);
      const current = summary.get(category) ?? { count: 0, total: 0 };
      current.count += 1;
      current.total += tx.amount;
      summary.set(category, current);
    }
    return summary;
  }, [activeBreakdownExpenses, effectiveCategoryMain]);
  const incomeSummaryByCategory = useMemo(() => {
    const summary = new Map<string, { count: number; total: number }>();
    for (const tx of calculatedBreakdownIncomes) {
      const category = effectiveCategoryMain(tx);
      const current = summary.get(category) ?? { count: 0, total: 0 };
      current.count += 1;
      current.total += tx.amount;
      summary.set(category, current);
    }
    return summary;
  }, [calculatedBreakdownIncomes, effectiveCategoryMain]);
  const allExpenseTotal = useMemo(() => sum(activeBreakdownExpenses), [activeBreakdownExpenses]);
  const categorySummary = useMemo(() => {
    if (!categoryFilter) return null;
    const categoryExpenses = expenseSummaryByCategory.get(categoryFilter) ?? { count: 0, total: 0 };
    const categoryIncomes = incomeSummaryByCategory.get(categoryFilter) ?? { count: 0, total: 0 };
    return {
      expenseCount: categoryExpenses.count,
      expenseTotal: categoryExpenses.total,
      incomeTotal: categoryIncomes.total,
      hasIncome: categoryIncomes.count > 0,
      share: allExpenseTotal > 0 ? Math.round((categoryExpenses.total / allExpenseTotal) * 100) : null,
      average: categoryExpenses.count > 0 ? categoryExpenses.total / categoryExpenses.count : null,
    };
  }, [allExpenseTotal, categoryFilter, expenseSummaryByCategory, incomeSummaryByCategory]);

  const txSortDate = useCallback((tx: Transaction) => tx.source === "card" ? tx.billingDate ?? tx.date : tx.date, []);
  const sortedAccountMovements = useMemo(
    () => accountMovementsForDisplay(flowTxs, reflectedPendingTransactions)
      .sort((a, b) => b.date.localeCompare(a.date)),
    [flowTxs, reflectedPendingTransactions]
  );
  const sortedCategoryMovements = useMemo(
    () =>
      [...scopedBreakdownExpenses, ...(expenseScope === "all" ? breakdownIncomes : [])]
        .filter((tx) => !categoryFilter || effectiveCategoryMain(tx) === categoryFilter)
        .sort((a, b) => txSortDate(b).localeCompare(txSortDate(a)) || b.date.localeCompare(a.date)),
    [breakdownIncomes, categoryFilter, effectiveCategoryMain, expenseScope, scopedBreakdownExpenses, txSortDate]
  );
  const categoryListed = useMemo(
    () => (categoryFilter || expenseScope !== "all" ? sortedCategoryMovements : sortedAccountMovements),
    [categoryFilter, expenseScope, sortedAccountMovements, sortedCategoryMovements]
  );
  const searchCandidates = useMemo(() => {
    if (todoOnly) {
      if (cardFilter) {
        return categorizedTransactions.filter((tx) => tx.source === "card" && matchesCardFilter(tx, cardFilter));
      }
      const accountMovements = accountMovementsForDisplay(
        categorizedTransactions.filter(isBookedBankMovement),
        reflectedPendingTransactions
      );
      const attachedDetailIds = new Set<string>();
      for (const tx of accountMovements) {
        const details = tx.detailTransactions?.length ? tx.detailTransactions : fallbackDebitDetails.get(tx.id) ?? [];
        for (const detail of details) attachedDetailIds.add(detail.id);
      }
      const unattachedTodoCards = categorizedTransactions.filter(
        (tx) => tx.source === "card" && todoTransactionIds.has(tx.id) && !attachedDetailIds.has(tx.id)
      );
      return [...accountMovements, ...unattachedTodoCards];
    }
    if (!hasAdvancedSearch) return categoryListed;
    if (cardFilter) {
      return categorizedTransactions.filter((tx) => tx.source === "card" && matchesCardFilter(tx, cardFilter));
    }
    return accountMovementsForDisplay(categorizedTransactions.filter(isBookedBankMovement), reflectedPendingTransactions);
  }, [cardFilter, categorizedTransactions, categoryListed, fallbackDebitDetails, hasAdvancedSearch, reflectedPendingTransactions, todoOnly, todoTransactionIds]);
  const txMatchesVisibleSearch = useCallback(
    (tx: Transaction) => {
      const debitDetails = tx.detailTransactions?.length ? tx.detailTransactions : fallbackDebitDetails.get(tx.id) ?? [];
      if (!hasAdvancedSearch && !todoOnly && !highlightLevelFilter && !newMerchantsOnly) {
        if (!normalizedSearchQuery) return true;
        return (
          txSelfMatchesSearch(tx, normalizedSearchQuery, effectiveCategoryMain(tx), transactionNotes[tx.id]) ||
          Boolean(
            debitDetails.some((detail) =>
              detailSelfMatchesSearch(detail, normalizedSearchQuery, effectiveCategoryMain(detail), transactionNotes[detail.id])
            )
          )
        );
      }
      const matchesAllFilters = (candidate: Transaction, detail = false) => {
        if (todoOnly && !todoTransactionIds.has(candidate.id)) return false;
        if (newMerchantsOnly && !isNewMerchantTransaction(candidate)) return false;
        if (highlightLevelFilter && !matchesHighlightLevel(candidate, highlightLevelFilter)) return false;
        if (categoryFilter && effectiveCategoryMain(candidate) !== categoryFilter) return false;
        if (!isInExpenseScope(candidate, expenseScope, fixedExpenseKeys)) return false;
        if (hasAdvancedSearch && !transactionMatchesAdvancedSearch(candidate, advancedSearch)) return false;
        return detail
          ? detailSelfMatchesSearch(candidate, normalizedSearchQuery, effectiveCategoryMain(candidate), transactionNotes[candidate.id])
          : txSelfMatchesSearch(candidate, normalizedSearchQuery, effectiveCategoryMain(candidate), transactionNotes[candidate.id]);
      };
      return (
        matchesAllFilters(tx) || debitDetails.some((detail) => matchesAllFilters(detail, true))
      );
    },
    [advancedSearch, categoryFilter, effectiveCategoryMain, expenseScope, fallbackDebitDetails, fixedExpenseKeys, hasAdvancedSearch, highlightLevelFilter, isNewMerchantTransaction, matchesHighlightLevel, newMerchantsOnly, normalizedSearchQuery, todoOnly, todoTransactionIds, transactionNotes]
  );
  const monthlyTopMerchants = useMemo(() => {
    const txs = activeBreakdownExpenses.filter((tx) => {
      if (categoryFilter && effectiveCategoryMain(tx) !== categoryFilter) return false;
      if (todoOnly && !todoTransactionIds.has(tx.id)) return false;
      if (newMerchantsOnly && !isNewMerchantTransaction(tx)) return false;
      if (highlightLevelFilter && !matchesHighlightLevel(tx, highlightLevelFilter)) return false;
      if (hasAdvancedSearch && !transactionMatchesAdvancedSearch(tx, advancedSearch)) return false;
      if (
        normalizedSearchQuery &&
        !txSelfMatchesSearch(tx, normalizedSearchQuery, effectiveCategoryMain(tx), transactionNotes[tx.id])
      ) {
        return false;
      }
      return true;
    });
    return buildTopMerchants(txs, period ? [period] : [], topMerchantsSort);
  }, [
    activeBreakdownExpenses,
    advancedSearch,
    categoryFilter,
    effectiveCategoryMain,
    hasAdvancedSearch,
    highlightLevelFilter,
    isNewMerchantTransaction,
    matchesHighlightLevel,
    newMerchantsOnly,
    normalizedSearchQuery,
    period,
    todoOnly,
    todoTransactionIds,
    topMerchantsSort,
    transactionNotes,
  ]);
  const toggleCategoryInCalculation = useCallback((key: string) => {
    setExcludedCategories((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);
  const toggleTransactionInCalculation = useCallback((id: string) => {
    setExcludedTransactionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const selectCategoryFilter = useCallback((key: string) => {
    setCategoryFilter((current) => (current === key ? null : key));
  }, []);
  const visibleDebitDetailsFor = useCallback(
    (tx: Transaction) => {
      const all = tx.detailTransactions?.length ? tx.detailTransactions : fallbackDebitDetails.get(tx.id) ?? [];
      return all.filter((detail) => {
        if (todoOnly && !todoTransactionIds.has(detail.id)) return false;
        if (newMerchantsOnly && !isNewMerchantTransaction(detail)) return false;
        if (highlightLevelFilter && !matchesHighlightLevel(detail, highlightLevelFilter)) return false;
        if (categoryFilter && effectiveCategoryMain(detail) !== categoryFilter) return false;
        if (!isInExpenseScope(detail, expenseScope, fixedExpenseKeys)) return false;
        if (cardFilter && !matchesCardFilter(detail, cardFilter)) return false;
        if (hasAdvancedSearch && !transactionMatchesAdvancedSearch(detail, advancedSearch)) return false;
        if (normalizedSearchQuery && !detailSelfMatchesSearch(detail, normalizedSearchQuery, effectiveCategoryMain(detail), transactionNotes[detail.id])) {
          return false;
        }
        return true;
      });
    },
    [
      advancedSearch,
      cardFilter,
      categoryFilter,
      effectiveCategoryMain,
      expenseScope,
      fallbackDebitDetails,
      fixedExpenseKeys,
      hasAdvancedSearch,
      highlightLevelFilter,
      isNewMerchantTransaction,
      matchesHighlightLevel,
      newMerchantsOnly,
      normalizedSearchQuery,
      todoOnly,
      todoTransactionIds,
      transactionNotes,
    ]
  );
  const listed = useMemo(
    () => sortTransactionsByDisplayedDate(searchCandidates.filter(txMatchesVisibleSearch), visibleDebitDetailsFor),
    [searchCandidates, txMatchesVisibleSearch, visibleDebitDetailsFor]
  );
  const debitDetailsByTransactionId = useMemo(() => {
    const detailsById = new Map<string, { all: Transaction[]; visible: Transaction[] }>();
    for (const tx of listed) {
      const all = tx.detailTransactions?.length ? tx.detailTransactions : fallbackDebitDetails.get(tx.id) ?? [];
      const visible = visibleDebitDetailsFor(tx);
      detailsById.set(tx.id, { all, visible });
    }
    return detailsById;
  }, [
    fallbackDebitDetails,
    listed,
    visibleDebitDetailsFor,
  ]);
  const categoryExpenseGroups = useMemo<CategoryExpenseGroup[]>(() => {
    if (!categoryFilter) return [];

    const groups = new Map<string, { merchant: string; transactions: Transaction[]; total: number; recurring: boolean }>();
    for (const tx of listed) {
      const category = effectiveCategoryMain(tx);
      if (
        tx.type === "income" ||
        excludedTransactionIds.has(tx.id) ||
        excludedCategories.has(category)
      ) {
        continue;
      }

      const merchant = merchantKey(tx);
      const key = merchant.toLocaleLowerCase("he-IL");
      const group = groups.get(key) ?? { merchant, transactions: [], total: 0, recurring: false };
      group.transactions.push(tx);
      group.total += tx.amount;
      group.recurring = group.recurring || Boolean(tx.recurring) || fixedExpenseKeys.has(fixedExpenseKey(tx));
      groups.set(key, group);
    }

    return [...groups.entries()]
      .map(([key, group]) => {
        const transactions = [...group.transactions].sort((a, b) => b.date.localeCompare(a.date));
        const dates = transactions.map((tx) => tx.date).sort();
        return {
          key,
          merchant: group.merchant,
          transactions,
          total: group.total,
          average: group.total / transactions.length,
          firstDate: dates[0],
          lastDate: dates[dates.length - 1],
          recurring: group.recurring,
        };
      })
      .sort((a, b) => b.total - a.total || a.merchant.localeCompare(b.merchant, "he"));
  }, [categoryFilter, effectiveCategoryMain, excludedCategories, excludedTransactionIds, fixedExpenseKeys, listed]);
  const categoryChartExpenses = useMemo(
    () => categoryExpenseGroups.flatMap((group) => group.transactions),
    [categoryExpenseGroups]
  );
  const weeklyCategoryExpenses = useMemo(
    () => weeklyExpenseBuckets(categoryChartExpenses, periodTo),
    [categoryChartExpenses, periodTo]
  );
  const categoryAmountDistribution = useMemo(
    () => amountDistribution(categoryChartExpenses),
    [categoryChartExpenses]
  );

  const categorizeMerchant = useCallback((tx: Transaction, category: string) => {
    const merchant = merchantKey(tx);
    const raw = category.trim();
    const isKnownCategory = categoryEditorOptionsRef.current.some((option) => option.value === raw);
    const value = raw && isKnownCategory ? raw : raw ? customCategoryKey(raw) : "";
    const currentPreferences = latestPreferencesRef.current;
    const next = { ...currentPreferences.sectionOverrides };
    const key = overrideKey(tx.categoryMain, merchant);
    if (value) next[key] = value;
    else delete next[key];
    onPreferencesChange({ ...currentPreferences, sectionOverrides: next });
  }, [onPreferencesChange]);

  function oneTimeKey(tx: Transaction): string {
    return overrideKey(tx.categoryMain, merchantKey(tx));
  }

  const toggleOneTime = useCallback((tx: Transaction) => {
    const key = oneTimeKey(tx);
    const nextFixed = new Set(preferences.fixedExpenses);
    nextFixed.delete(key);
    const nextOneTime = new Set(oneTimeExpenses);
    if (nextOneTime.has(key)) nextOneTime.delete(key);
    else nextOneTime.add(key);
    onPreferencesChange({
      ...preferences,
      fixedExpenses: [...nextFixed],
      oneTimeExpenses: [...nextOneTime],
    });
  }, [oneTimeExpenses, onPreferencesChange, preferences]);

  const setInstallmentOverride = useCallback((tx: Transaction, total: number | null) => {
    const next = { ...installmentOverrides };
    if (total === null) delete next[tx.id];
    else next[tx.id] = total;
    onPreferencesChange({ ...preferences, installmentOverrides: next });
  }, [installmentOverrides, onPreferencesChange, preferences]);

  const setTransactionNote = useCallback((tx: Transaction, note: string) => {
    const currentPreferences = latestPreferencesRef.current;
    const next = { ...(currentPreferences.transactionNotes ?? {}) };
    const trimmed = note.trim().slice(0, 500);
    if (trimmed) next[tx.id] = trimmed;
    else delete next[tx.id];
    onPreferencesChange({ ...currentPreferences, transactionNotes: next });
  }, [onPreferencesChange]);

  const toggleTodoTransaction = useCallback((transactionId: string) => {
    const currentPreferences = latestPreferencesRef.current;
    const next = new Set(currentPreferences.todoTransactionIds ?? []);
    if (next.has(transactionId)) next.delete(transactionId);
    else next.add(transactionId);
    onPreferencesChange({ ...currentPreferences, todoTransactionIds: [...next] });
  }, [onPreferencesChange]);

  const toggleWatchMerchant = useCallback((tx: Transaction) => {
    const merchant = canonicalWatchedMerchant(merchantKey(tx));
    if (!merchant) return;
    const currentPreferences = latestPreferencesRef.current;
    const existing = currentPreferences.watchedMerchants ?? [];
    const matched = createMerchantMatcher(
      existing.map((item) => ({ merchant: canonicalWatchedMerchant(item), raw: item }))
    )(merchant);
    const next = matched
      ? existing.filter((item) => item !== matched.raw)
      : [...existing, merchant];
    onPreferencesChange({ ...currentPreferences, watchedMerchants: next });
  }, [onPreferencesChange]);

  const clearAllFilters = useCallback(() => {
    setCategoryFilter(null);
    setCategoryViewMode("transactions");
    setCardFilter("");
    setSearchQuery("");
    setAdvancedSearch(EMPTY_ADVANCED_SEARCH);
    setExpenseScope("all");
    setTodoOnly(false);
    setNewMerchantsOnly(false);
    setHighlightLevelFilter(null);
    setSaveSearchOpen(false);
    setSaveSearchName("");
  }, []);

  const saveFilterPreset = useCallback((name: string, overrideAdvanced?: AdvancedSearchFilters) => {
    const trimmedName = name.trim().slice(0, 80);
    if (!trimmedName) return false;
    const normalizedAdvanced = normalizeAdvancedSearch(overrideAdvanced ?? advancedSearch);
    const trimmedQuery = searchQuery.trim();
    const entry: SavedSearch = {
      id: `search-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: trimmedName,
      ...(trimmedQuery ? { searchQuery: trimmedQuery } : {}),
      ...(categoryFilter ? { categoryFilter } : {}),
      ...(cardFilter ? { cardFilter } : {}),
      ...(expenseScope !== "all" ? { expenseScope } : {}),
      ...(normalizedAdvanced.dateMode !== "none" ? { dateMode: normalizedAdvanced.dateMode } : {}),
      ...(normalizedAdvanced.dateMode === "range" && normalizedAdvanced.dateFrom ? { dateFrom: normalizedAdvanced.dateFrom } : {}),
      ...(normalizedAdvanced.dateMode === "range" && normalizedAdvanced.dateTo ? { dateTo: normalizedAdvanced.dateTo } : {}),
      ...(normalizedAdvanced.dateMode === "months" && normalizedAdvanced.monthsBack ? { monthsBack: normalizedAdvanced.monthsBack } : {}),
      ...(normalizedAdvanced.minAmount ? { minAmount: normalizedAdvanced.minAmount } : {}),
      ...(normalizedAdvanced.maxAmount ? { maxAmount: normalizedAdvanced.maxAmount } : {}),
    };
    const currentPreferences = latestPreferencesRef.current;
    const existing = currentPreferences.savedSearches ?? [];
    const existingIndex = existing.findIndex((item) => item.name === trimmedName);
    const next =
      existingIndex >= 0
        ? existing.map((item, index) => (index === existingIndex ? { ...entry, id: item.id } : item))
        : [...existing, entry];
    onPreferencesChange({ ...currentPreferences, savedSearches: next });
    return true;
  }, [advancedSearch, cardFilter, categoryFilter, expenseScope, onPreferencesChange, searchQuery]);

  const applySavedSearch = useCallback((saved: SavedSearch) => {
    const isAlreadyActive = savedSearchMatchesState(saved, {
      searchQuery,
      categoryFilter,
      cardFilter,
      expenseScope,
      advancedSearch,
    });
    if (isAlreadyActive) {
      clearAllFilters();
      return;
    }
    setSearchQuery(saved.searchQuery ?? "");
    setCategoryFilter(saved.categoryFilter ?? null);
    setCategoryViewMode("transactions");
    setCardFilter(saved.cardFilter ?? "");
    setExpenseScope(saved.expenseScope ?? "all");
    setAdvancedSearch(savedSearchAdvancedFilters(saved));
    setSaveSearchOpen(false);
  }, [advancedSearch, cardFilter, categoryFilter, clearAllFilters, expenseScope, searchQuery]);

  const deleteSavedSearch = useCallback((id: string) => {
    const currentPreferences = latestPreferencesRef.current;
    const next = (currentPreferences.savedSearches ?? []).filter((item) => item.id !== id);
    onPreferencesChange({ ...currentPreferences, savedSearches: next });
  }, [onPreferencesChange]);

  if (!period) {
    return <p className="loading">אין נתונים להצגה.</p>;
  }

  return (
    <div className="monthly-view">
      <div className="period-row">
        <label htmlFor="period-select">תקופה:</label>
        <select
          id="period-select"
          value={period.key}
          onChange={(e) => {
            setPeriodKey(e.target.value);
            setCategoryFilter(null);
            setCategoryViewMode("transactions");
            setCardFilter("");
            setSearchQuery("");
            setAdvancedSearch(EMPTY_ADVANCED_SEARCH);
            setExpandedDebitId(null);
            setExpandedTransactionId(null);
          }}
        >
          {periods.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </select>
        <label htmlFor="category-select">קטגוריה:</label>
        <select
          id="category-select"
          value={categoryFilter ?? ""}
          onChange={(e) => setCategoryFilter(e.target.value || null)}
        >
          <option value="">הכל</option>
          {categoryOptions.map((m) => (
            <option key={m} value={m}>
              {categoryLabel(m)}
            </option>
          ))}
        </select>
        <label htmlFor="card-select">כרטיס:</label>
        <select
          id="card-select"
          className="card-select"
          value={cardFilter}
          onChange={(e) => setCardFilter(e.target.value)}
        >
          <option value="">הכל</option>
          {cardOptions.map((last4) => (
            <option key={last4} value={last4}>
              כרטיס {last4}
            </option>
          ))}
        </select>
        <span className="search-control">
          <label htmlFor="monthly-search">חיפוש:</label>
          <input
            id="monthly-search"
            className="monthly-search"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="חיפוש חופשי"
          />
          <button
            type="button"
            className={`icon-button search-filter-button ${hasAdvancedSearch ? "active" : ""}`}
            aria-label="סינון חיפוש מתקדם"
            title="סינון לפי תאריך וסכום"
            aria-haspopup="dialog"
            aria-expanded={advancedSearchOpen}
            onClick={() => {
              setAdvancedSearchDraft({ ...advancedSearch });
              setModalSaveSearchName("");
              setAdvancedSearchOpen(true);
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M4 6h16M7 12h10M10 18h4" />
            </svg>
          </button>
        </span>
        <div className="scope-toggle" role="group" aria-label="סינון הוצאות">
          <button type="button" className={expenseScope === "all" ? "active" : ""} onClick={() => setExpenseScope("all")}>
            הכל
          </button>
          <button type="button" className={expenseScope === "fixed" ? "active" : ""} onClick={() => setExpenseScope("fixed")}>
            קבועות
          </button>
          <button type="button" className={expenseScope === "variable" ? "active" : ""} onClick={() => setExpenseScope("variable")}>
            חד פעמי
          </button>
        </div>
        <button
          type="button"
          className={`todo-filter-button ${todoOnly ? "active" : ""} ${activeTodoCount > 0 ? "has-items" : ""}`}
          aria-pressed={todoOnly}
          onClick={() => setTodoOnly((current) => !current)}
          title={todoOnly ? "הצגת כל העסקאות" : "הצגת כל העסקאות שסומנו לטיפול"}
        >
          <FlagIcon />
          <span>לטיפול</span>
          {activeTodoCount > 0 && <span className="todo-filter-count">{activeTodoCount}</span>}
        </button>
        <button
          type="button"
          className={`new-merchants-filter-button ${newMerchantsOnly ? "active" : ""} ${newMerchantCount > 0 ? "has-items" : ""}`}
          aria-pressed={newMerchantsOnly}
          onClick={() => setNewMerchantsOnly((current) => !current)}
          title={newMerchantsOnly ? "הצגת כל העסקאות" : "סינון עסקאות מבתי עסק שלא הופיעו בעבר כלל"}
        >
          <SparkleIcon />
          <span>עסקאות חדשות</span>
          {newMerchantCount > 0 && <span className="new-merchants-filter-count">{newMerchantCount}</span>}
        </button>
        <span className="period-hint">{expenseScopeLabel(expenseScope)}</span>
      </div>

      {savedSearches.length > 0 && (
        <div className="saved-searches-bar" aria-label="חיפושים שמורים">
          <span className="saved-searches-label">
            <BookmarkIcon />
            <span>חיפושים שמורים:</span>
          </span>
          <div className="saved-searches-list">
            {savedSearches.map((saved) => {
              const isActive = savedSearchMatchesState(saved, {
                searchQuery,
                categoryFilter,
                cardFilter,
                expenseScope,
                advancedSearch,
              });
              const summary = savedSearchSummary(saved);
              return (
                <span key={saved.id} className={`saved-search-chip ${isActive ? "active" : ""}`}>
                  <button
                    type="button"
                    className="saved-search-select"
                    aria-pressed={isActive}
                    title={summary}
                    onClick={() => applySavedSearch(saved)}
                  >
                    {saved.name}
                  </button>
                  <button
                    type="button"
                    className="saved-search-delete"
                    aria-label={`מחיקת חיפוש שמור ${saved.name}`}
                    title={`מחיקת "${saved.name}"`}
                    onClick={() => deleteSavedSearch(saved.id)}
                  >
                    ×
                  </button>
                </span>
              );
            })}
          </div>
          <select
            id="saved-search-select"
            className="saved-search-select-control"
            aria-label="בחירת חיפוש שמור"
            value={
              savedSearches.find((saved) =>
                savedSearchMatchesState(saved, {
                  searchQuery,
                  categoryFilter,
                  cardFilter,
                  expenseScope,
                  advancedSearch,
                })
              )?.id ?? ""
            }
            onChange={(event) => {
              const selectedId = event.target.value;
              if (!selectedId) {
                clearAllFilters();
                return;
              }
              const found = savedSearches.find((saved) => saved.id === selectedId);
              if (found) applySavedSearch(found);
            }}
          >
            <option value="">חיפוש שמור</option>
            {savedSearches.map((saved) => (
              <option key={saved.id} value={saved.id}>
                {saved.name}
              </option>
            ))}
          </select>
        </div>
      )}

      {advancedSearchOpen && (
        <AdvancedSearchModal
          draft={advancedSearchDraft}
          setDraft={setAdvancedSearchDraft}
          saveName={modalSaveSearchName}
          setSaveName={setModalSaveSearchName}
          savedSearches={savedSearches}
          isSavedSearchActive={(saved) =>
            savedSearchMatchesState(saved, {
              searchQuery,
              categoryFilter,
              cardFilter,
              expenseScope,
              advancedSearch,
            })
          }
          savedSearchSummary={savedSearchSummary}
          onApplySavedSearch={applySavedSearch}
          onDeleteSavedSearch={deleteSavedSearch}
          onSaveAndApply={(name, normalized) => {
            if (saveFilterPreset(name, normalized)) {
              setAdvancedSearch(normalized);
              setModalSaveSearchName("");
              setAdvancedSearchOpen(false);
            }
          }}
          onApply={setAdvancedSearch}
          onClose={() => setAdvancedSearchOpen(false)}
        />
      )}

      {categoryFilter && (
        <div className="stat-tiles category-summary">
          <div className="stat-tile highlight">
            <span className="stat-label">
              <span className="swatch" style={{ background: mainColor(categoryFilter) }} aria-hidden />{" "}
              {categoryLabel(categoryFilter)} בתקופה זו
            </span>
            <span className="stat-value">
              {formatILSWhole(categorySummary?.expenseTotal ?? 0)}
            </span>
            <span className="stat-hint">
              {categorySummary?.expenseCount ?? 0} עסקאות הוצאה
              {categorySummary?.hasIncome && ` · הכנסות: ${formatILS(categorySummary.incomeTotal)}`}
            </span>
          </div>
          <div className="stat-tile">
            <span className="stat-label">חלק מהוצאות התקופה</span>
            <span className="stat-value">{(categorySummary?.share ?? null) !== null ? `${categorySummary?.share}%` : "—"}</span>
            <span className="stat-hint">מסך ההוצאות כולל פירוט אשראי</span>
          </div>
          <div className="stat-tile">
            <span className="stat-label">ממוצע לעסקה</span>
            <span className="stat-value">{(categorySummary?.average ?? null) !== null ? formatILSWhole(categorySummary?.average ?? 0) : "—"}</span>
            <span className="stat-hint">בקטגוריה זו</span>
          </div>
        </div>
      )}

      <div className="stat-tiles">
        <div className="stat-tile">
          <span className="stat-label">{cardFilter ? "זיכויים בכרטיס" : "הכנסות לחשבון"}</span>
          <span className="stat-value">{formatILSWhole(bankIncome)}</span>
          <span className="stat-hint">{cardFilter ? `כרטיס ${cardFilter}` : "כל מה שנכנס לעו״ש"}</span>
        </div>
        <div className="stat-tile">
          <span className="stat-label">{cardFilter ? "הוצאות בכרטיס" : "יצא מהחשבון"}</span>
          <span className="stat-value">{formatILSWhole(bankExpense)}</span>
          {cardFilter ? (
            <span className="stat-hint">כל עסקאות הכרטיס בתקופה</span>
          ) : (
            <>
              <span className="stat-hint stat-hint-non-securities">ללא ני״ע: {formatILSWhole(bankExpenseWithoutSecurities)}</span>
              <span className="stat-hint">ני״ע: {formatILSWhole(bankSecuritiesExpense)}</span>
            </>
          )}
        </div>
        <div className="stat-tile highlight">
          <span className="stat-label">{cardFilter ? "נטו בכרטיס" : "תזרים בתקופה"}</span>
          <span className={`stat-value ${net >= 0 ? "net-positive" : "net-negative"}`}>
            {net >= 0 ? "▲" : "▼"} {formatILSWhole(Math.abs(net))}
          </span>
          <span className="stat-hint">{cardFilter ? "זיכויים פחות עסקאות בכרטיס" : "הכנסות לעו״ש פחות יציאות אמיתיות מהעו״ש"}</span>
        </div>
        <div className="stat-tile">
          <span className="stat-label">יתרה רשומה בסוף התקופה</span>
          <span className={`stat-value ${balanceAtPeriodEnd !== null && balanceAtPeriodEnd < 0 ? "net-negative" : ""}`}>
            {balanceAtPeriodEnd !== null ? formatILSWhole(balanceAtPeriodEnd) : "—"}
          </span>
          <span className="stat-hint">
            {balanceAtPeriodStart !== null
              ? `תחילת תקופה: ${formatILS(balanceAtPeriodStart)}${bankBalance?.bookedDate ? ` · נכון ל-${bankBalance.bookedDate.slice(8, 10)}.${bankBalance.bookedDate.slice(5, 7)}` : ""}`
              : "מחושבת מהיתרה הנוכחית ותנועות הבנק"}
          </span>
          {reflectedPendingHint && <span className="stat-hint">{reflectedPendingHint}</span>}
        </div>
        <button
          type="button"
          className={`stat-tile pending-stat-tile ${pendingDetailsOpen ? "active" : ""}`}
          onClick={() => setPendingDetailsOpen((open) => !open)}
          aria-expanded={pendingDetailsOpen}
        >
          <span className="stat-label">חיובים עתידיים מאושרים</span>
          <span className="stat-value">{formatILSWhole(pendingTotal)}</span>
          <span className="stat-hint">
            {confirmedPendingCard.length === 0
              ? "אין חיובים מאושרים"
              : `${confirmedPendingCard.length} עסקאות שטרם חויבו בחשבון`}
          </span>
          {pendingMonthlyBreakdown && (
            <span className="stat-hint pending-next-charge">
              <span>{pendingMonthlyBreakdown}</span>
            </span>
          )}
          {providerPendingCard.length > 0 && (
            <span className="stat-hint pending-next-charge">
              {providerPendingCard.length} עסקאות ממתינות לאישור ואינן כלולות בסכומים
            </span>
          )}
          {pendingInstallmentDetails.length > 0 && (
            <span className="stat-hint">
              {pendingInstallmentDetails.length} עסקאות תשלומים ממתינות לפירוט חודשי
            </span>
          )}
          {clearingCard.length > 0 && (
            <span className="stat-hint pending-next-charge">
              כבר בדרך לחשבון: {formatILS(clearingTotal)} ({clearingCard.length})
            </span>
          )}
          <span className="stat-action-icon" aria-hidden>{pendingDetailsOpen ? "▴" : "▾"}</span>
        </button>
      </div>

      {pendingDetailsOpen && (
        <section className="pending-card-detail" aria-label="פירוט חיובי אשראי פתוחים">
          <div className="pending-card-detail-header">
            <h3>חיובים עתידיים מאושרים</h3>
            <span>
              {confirmedPendingCard.length > 0
                ? `${confirmedPendingCard.length} עסקאות מאושרות · חיובים ידועים ${formatILS(pendingTotal)}${pendingInstallmentDetails.length > 0 ? ` · ${pendingInstallmentDetails.length} ממתינות לפירוט תשלומים` : ""}`
                : "אין חיובים מאושרים להצגה"}
            </span>
          </div>
          {clearingCard.length > 0 && (
            <div className="pending-clearing-summary" role="status">
              <span>בדרך לחשבון · חיוב בנקאי טרם סופי</span>
              <strong>{formatILS(clearingTotal)}</strong>
              <small>{clearingCard.length} עסקאות שכבר משויכות לשורת חיוב ממתינה ואינן נספרות במחזור הבא</small>
            </div>
          )}
          {pendingMonthlySummaries.length > 0 && (
            <div className="pending-month-summary" aria-label="סיכום חיובים לפי חודש">
              {pendingMonthlySummaries.map((summary) => (
                <button
                  type="button"
                  key={summary.monthKey ?? "next"}
                  className={`pending-month-summary-item ${pendingMonthFilter === (summary.monthKey ?? "next") ? "active" : ""}`}
                  onClick={() => setPendingMonthFilter((selected) =>
                    selected === (summary.monthKey ?? "next") ? null : (summary.monthKey ?? "next")
                  )}
                  aria-pressed={pendingMonthFilter === (summary.monthKey ?? "next")}
                  title={pendingMonthFilter === (summary.monthKey ?? "next") ? "הצגת כל החודשים" : "סינון הפירוט לחודש זה"}
                >
                  <span>{summary.monthKey ? formatMonthLabel(summary.monthKey) : "החיוב הבא"}</span>
                  <strong>{formatILS(summary.total)}</strong>
                  <small>
                    {summary.count} עסקאות
                    {summary.pendingInstallmentCount > 0
                      ? ` · ${summary.pendingInstallmentCount} תשלומים ללא סכום חודשי`
                      : ""}
                  </small>
                </button>
              ))}
            </div>
          )}
          {visiblePendingGroups.length > 0 ? (
            <div className="pending-card-groups">
              {visiblePendingGroups.map((group) => (
                <div key={`${group.billingDate ?? "next"}-${group.cardLast4 ?? "card"}`} className="pending-card-group">
                  <div className="pending-card-group-head">
                    <span>
                      {group.billingDate ? `יחויב ב-${formatShortDate(group.billingDate)}` : "בחיוב הבא"}
                      {group.cardLast4 && <span className="sub-label"> · כרטיס {group.cardLast4}</span>}
                      {group.inferredCount > 0 && (
                        <span className="sub-label"> · כולל {group.inferredCount} {group.inferredCount === 1 ? "שיוך משוער" : "שיוכים משוערים"}</span>
                      )}
                    </span>
                    <strong>
                      {formatILS(group.total)}
                      {group.pendingInstallmentCount > 0 && (
                        <span className="sub-label"> + {group.pendingInstallmentCount} עסקאות תשלומים ללא סכום חודשי</span>
                      )}
                    </strong>
                  </div>
                  <ul className="pending-card-list">
                    {group.transactions.map((tx) => {
                      const categoryMain = effectiveCategoryMain(tx);
                      const manualInstallmentTotal = installmentOverrides[tx.id];
                      const manualInstallmentAmount = installmentMonthlyAmount(tx, manualInstallmentTotal);
                      const installment = installmentText(tx, manualInstallmentTotal);
                      return (
                        <li key={tx.id} className={`pending-card-item ${transactionHighlightClass(tx, mediumHighlightThreshold, highHighlightThreshold)}`.trim()}>
                          <span className="pending-card-date">{highlightSearchText(formatShortDate(tx.date), visibleSearchQuery)}</span>
                          <span className="pending-card-merchant">
                            <button
                              type="button"
                              className={`todo-flag-action compact ${todoTransactionIds.has(tx.id) ? "active" : ""}`}
                              aria-pressed={todoTransactionIds.has(tx.id)}
                              aria-label={todoTransactionIds.has(tx.id) ? "הסרת סימון לטיפול" : "סימון העסקה לטיפול"}
                              title={todoTransactionIds.has(tx.id) ? "הסרת סימון לטיפול" : "סימון לטיפול"}
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleTodoTransaction(tx.id);
                              }}
                            >
                              <FlagIcon />
                            </button>
                            {highlightSearchText(tx.merchant, visibleSearchQuery)}
                            {installment && <span className="sub-label"> · {installment}</span>}
                            {tx.installment?.monthlyAmountPending && (
                              <InstallmentOverrideControl
                                value={manualInstallmentTotal}
                                onSave={(total) => setInstallmentOverride(tx, total)}
                              />
                            )}
                          </span>
                          <span className="pending-card-category">
                            <span className="swatch" style={{ background: mainColor(categoryMain) }} aria-hidden />
                            {highlightSearchText(categoryLabel(categoryMain), visibleSearchQuery)}
                          </span>
                          <strong className="pending-card-amount">
                            {hasPendingMonthlyInstallmentAmount(tx, manualInstallmentTotal)
                              ? `סה״כ עסקה ${formatILS(tx.originalAmount ?? tx.amount)}`
                              : formatSignedILS(manualInstallmentAmount ?? tx.amount, tx.type === "income" ? "income" : "expense")}
                          </strong>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          ) : (
            <p className="empty-row">
              {hasAnySearch
                ? hasActiveSearch
                  ? `לא נמצאו חיובים עתידיים שמתאימים לחיפוש „${visibleSearchQuery}” ולמסננים שנבחרו.`
                  : "לא נמצאו חיובים עתידיים שמתאימים למסננים שנבחרו."
                : "אין חיובי אשראי מאושרים שטרם חויבו בתקופה הזו."}
            </p>
          )}
          {visibleProviderPendingGroups.length > 0 && (
            <div className="pending-card-groups" aria-label="עסקאות אשראי ממתינות לאישור">
              {visibleProviderPendingGroups.map((group) => (
                <div key={`provider-pending-${group.cardLast4 ?? "card"}`} className="pending-card-group">
                  <div className="pending-card-group-head">
                    <span>
                      ממתינות לאישור חברת האשראי
                      {group.cardLast4 && <span className="sub-label"> · כרטיס {group.cardLast4}</span>}
                    </span>
                    <strong>{group.transactions.length} עסקאות · אינן כלולות בסכומים</strong>
                  </div>
                  <ul className="pending-card-list">
                    {group.transactions.map((tx) => {
                      const categoryMain = effectiveCategoryMain(tx);
                      const manualInstallmentTotal = installmentOverrides[tx.id];
                      const manualInstallmentAmount = installmentMonthlyAmount(tx, manualInstallmentTotal);
                      const installment = installmentText(tx, manualInstallmentTotal);
                      return (
                        <li key={tx.id} className={`pending-card-item ${transactionHighlightClass(tx, mediumHighlightThreshold, highHighlightThreshold)}`.trim()}>
                          <span className="pending-card-date">{highlightSearchText(formatShortDate(tx.date), visibleSearchQuery)}</span>
                          <span className="pending-card-merchant">
                            <button
                              type="button"
                              className={`todo-flag-action compact ${todoTransactionIds.has(tx.id) ? "active" : ""}`}
                              aria-pressed={todoTransactionIds.has(tx.id)}
                              aria-label={todoTransactionIds.has(tx.id) ? "הסרת סימון לטיפול" : "סימון העסקה לטיפול"}
                              title={todoTransactionIds.has(tx.id) ? "הסרת סימון לטיפול" : "סימון לטיפול"}
                              onClick={(event) => {
                                event.stopPropagation();
                                toggleTodoTransaction(tx.id);
                              }}
                            >
                              <FlagIcon />
                            </button>
                            {highlightSearchText(tx.merchant, visibleSearchQuery)}
                            {installment && <span className="sub-label"> · {installment}</span>}
                          </span>
                          <span className="pending-card-category">
                            <span className="swatch" style={{ background: mainColor(categoryMain) }} aria-hidden />
                            {highlightSearchText(categoryLabel(categoryMain), visibleSearchQuery)}
                          </span>
                          <strong className="pending-card-amount">
                            {formatSignedILS(manualInstallmentAmount ?? tx.amount, tx.type === "income" ? "income" : "expense")}
                          </strong>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="donut-grid">
        <Donut
          title="הוצאות לפי קטגוריה — כולל פירוט האשראי"
          slices={expenseSlices}
          selectedKey={categoryFilter}
          onSelect={setCategoryFilter}
          excludedKeys={excludedCategories}
          onToggleKey={toggleCategoryInCalculation}
          mediumHighlightThreshold={mediumHighlightThreshold}
          highHighlightThreshold={highHighlightThreshold}
        />
        <div className="donut-card donut-tabbed-card">
          <div className="category-view-tabs donut-card-tabs" role="tablist" aria-label="תצוגת צד">
            <button
              type="button"
              role="tab"
              aria-selected={secondaryDonutTab === "income"}
              className={secondaryDonutTab === "income" ? "active" : ""}
              onClick={() => setSecondaryDonutTab("income")}
            >
              הכנסות לפי קטגוריה
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={secondaryDonutTab === "merchants"}
              className={secondaryDonutTab === "merchants" ? "active" : ""}
              onClick={() => setSecondaryDonutTab("merchants")}
            >
              עסקים מובילים ({monthlyTopMerchants.length})
            </button>
          </div>
          {secondaryDonutTab === "income" ? (
            <Donut
              title="הכנסות לפי קטגוריה"
              slices={incomeSlices}
              selectedKey={categoryFilter}
              onSelect={setCategoryFilter}
              mediumHighlightThreshold={mediumHighlightThreshold}
              highHighlightThreshold={highHighlightThreshold}
            />
          ) : (
            <TopMerchantsPanel
              merchants={monthlyTopMerchants}
              sortBy={topMerchantsSort}
              onSortChange={setTopMerchantsSort}
              subtitle={categoryFilter ? categoryLabel(categoryFilter) : undefined}
              compact
              hideTitle
            />
          )}
        </div>
      </div>

      <section className="period-detail">
        <div className="detail-header">
          <h2>
            {todoOnly ? "עסקאות לטיפול" : categoryFilter ? "תנועות בקטגוריה" : cardFilter ? "עסקאות בכרטיס" : "תנועות חשבון בפועל"}
            {todoOnly && <span className="filter-tag"> · לטיפול ({activeTodoCount})</span>}
            {newMerchantsOnly && <span className="filter-tag"> · עסקאות חדשות</span>}
            {highlightLevelFilter === "medium" && (
              <span className="filter-tag">
                {" · "}
                {highHighlightThreshold > mediumHighlightThreshold
                  ? `${formatILSWhole(mediumHighlightThreshold)}–${formatILSWhole(highHighlightThreshold)}`
                  : `מעל ${formatILSWhole(mediumHighlightThreshold)}`}
              </span>
            )}
            {highlightLevelFilter === "high" && <span className="filter-tag"> · מעל {formatILSWhole(highHighlightThreshold)}</span>}
            {categoryFilter && <span className="filter-tag"> · {categoryLabel(categoryFilter)}</span>}
            {cardFilter && <span className="filter-tag"> · כרטיס {cardFilter}</span>}
            {hasActiveSearch && <span className="filter-tag"> · "{visibleSearchQuery}"</span>}
            {hasAdvancedSearch && <span className="filter-tag"> · {advancedFilterLabel}</span>}
            {expenseScope !== "all" && <span className="filter-tag"> · {expenseScopeLabel(expenseScope)}</span>}
          </h2>
          {(mediumHighlightThreshold > 0 || highHighlightThreshold > 0) && (
            <div className="highlight-tier-summary" role="group" aria-label="סיכום וסינון לפי ספי הדגשה">
              {mediumHighlightThreshold > 0 && (
                <button
                  type="button"
                  className={`highlight-tier-pill level-1 ${highlightLevelFilter === "medium" ? "active" : ""}`}
                  aria-pressed={highlightLevelFilter === "medium"}
                  onClick={() => setHighlightLevelFilter((current) => (current === "medium" ? null : "medium"))}
                  title={
                    highHighlightThreshold > mediumHighlightThreshold
                      ? `סינון עסקאות מ־${formatILSWhole(mediumHighlightThreshold)} ועד ${formatILSWhole(highHighlightThreshold)} (לא כולל)`
                      : `סינון עסקאות מעל ${formatILSWhole(mediumHighlightThreshold)}`
                  }
                >
                  <span>
                    {highHighlightThreshold > mediumHighlightThreshold
                      ? `${formatILSWhole(mediumHighlightThreshold)}–${formatILSWhole(highHighlightThreshold)}:`
                      : `מעל ${formatILSWhole(mediumHighlightThreshold)}:`}
                  </span>
                  <strong>{highlightTierSummary.medium.count}</strong>
                  <span className="highlight-tier-total">({formatILSWhole(highlightTierSummary.medium.total)})</span>
                </button>
              )}
              {highHighlightThreshold > 0 && (
                <button
                  type="button"
                  className={`highlight-tier-pill level-2 ${highlightLevelFilter === "high" ? "active" : ""}`}
                  aria-pressed={highlightLevelFilter === "high"}
                  onClick={() => setHighlightLevelFilter((current) => (current === "high" ? null : "high"))}
                  title={`סינון עסקאות מעל ${formatILSWhole(highHighlightThreshold)}`}
                >
                  <span>מעל {formatILSWhole(highHighlightThreshold)}:</span>
                  <strong>{highlightTierSummary.high.count}</strong>
                  <span className="highlight-tier-total">({formatILSWhole(highlightTierSummary.high.total)})</span>
                </button>
              )}
            </div>
          )}
          {(todoOnly || newMerchantsOnly || highlightLevelFilter || categoryFilter || cardFilter || hasAnySearch || expenseScope !== "all") && (
            <div className="detail-header-actions">
              {saveSearchOpen ? (
                <form
                  className="save-search-inline-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (saveFilterPreset(saveSearchName)) {
                      setSaveSearchName("");
                      setSaveSearchOpen(false);
                    }
                  }}
                >
                  <input
                    type="text"
                    maxLength={80}
                    value={saveSearchName}
                    onChange={(event) => setSaveSearchName(event.target.value)}
                    placeholder="שם לחיפוש (למשל: נסיעת עבודה)"
                    aria-label="שם לחיפוש לשמירה"
                    autoFocus
                  />
                  <button
                    type="submit"
                    className={`transaction-note-icon-btn save ${saveSearchName.trim() ? "dirty" : ""}`}
                    disabled={!saveSearchName.trim()}
                    aria-label="שמירת חיפוש"
                    title="שמירת חיפוש"
                  >
                    <SaveNoteIcon />
                  </button>
                  <button
                    type="button"
                    className="transaction-note-icon-btn"
                    aria-label="ביטול שמירת חיפוש"
                    title="ביטול"
                    onClick={() => {
                      setSaveSearchOpen(false);
                      setSaveSearchName("");
                    }}
                  >
                    ×
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  className="icon-button save-search-trigger"
                  aria-label="שמירת חיפוש"
                  title="שמירת חיפוש נוכחי"
                  onClick={() => {
                    setSaveSearchName("");
                    setSaveSearchOpen(true);
                  }}
                >
                  <BookmarkIcon />
                </button>
              )}
              <button className="table-toggle" onClick={clearAllFilters}>
                ניקוי סינון ✕
              </button>
            </div>
          )}
        </div>
        {categoryFilter && (
          <div className="category-view-tabs" role="tablist" aria-label="אופן הצגת הקטגוריה">
            <button
              type="button"
              role="tab"
              aria-selected={categoryViewMode === "transactions"}
              className={categoryViewMode === "transactions" ? "active" : ""}
              onClick={() => setCategoryViewMode("transactions")}
            >
              תנועות
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={categoryViewMode === "summary"}
              className={categoryViewMode === "summary" ? "active" : ""}
              onClick={() => setCategoryViewMode("summary")}
            >
              תצוגה מרוכזת
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={categoryViewMode === "statistics"}
              className={categoryViewMode === "statistics" ? "active" : ""}
              onClick={() => setCategoryViewMode("statistics")}
            >
              סטטיסטיקות
            </button>
          </div>
        )}
        {categoryFilter && categoryViewMode === "summary" ? (
          <div className="category-grouped-view" role="tabpanel" aria-label="תצוגה מרוכזת לפי בית עסק">
            {categoryExpenseGroups.map((group) => (
              <details key={group.key} className="category-expense-group">
                <summary>
                  <span className="category-group-expander" aria-hidden>›</span>
                  <span className="category-group-identity">
                    <strong>{highlightSearchText(group.merchant, visibleSearchQuery)}</strong>
                    <span className="category-group-meta">
                      {group.transactions.length} תנועות
                      {group.firstDate !== group.lastDate && ` · ${formatShortDate(group.firstDate)}–${formatShortDate(group.lastDate)}`}
                      {group.recurring && <span className="recurring-tag"> · קבועה / חוזרת</span>}
                    </span>
                  </span>
                  <span className="category-group-average">
                    ממוצע {formatILSWhole(group.average)}
                  </span>
                  <strong className="category-group-total">{formatILS(group.total)}</strong>
                </summary>
                <ul className="category-group-transactions">
                  {group.transactions.map((tx) => (
                    <li key={tx.id}>
                      <span className="category-group-transaction-date">{formatShortDate(tx.date)}</span>
                      <span className="category-group-transaction-merchant">
                        {highlightSearchText(tx.merchant, visibleSearchQuery)}
                        {installmentText(tx, installmentOverrides[tx.id]) && (
                          <span className="sub-label"> · {installmentText(tx, installmentOverrides[tx.id])}</span>
                        )}
                        {transactionNotes[tx.id] && (
                          <span className="transaction-note-inline" title={transactionNotes[tx.id]}>
                            {" · "}
                            {highlightSearchText(transactionNotes[tx.id], visibleSearchQuery)}
                          </span>
                        )}
                      </span>
                      <span className="category-group-transaction-source">
                        {tx.source === "card" ? (tx.cardLast4 ? `כרטיס ${tx.cardLast4}` : "אשראי") : "בנק"}
                      </span>
                      <strong>{formatILS(tx.amount)}</strong>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
            {categoryExpenseGroups.length === 0 && (
              <p className="empty-row">אין הוצאות תואמות להצגה מרוכזת</p>
            )}
          </div>
        ) : categoryFilter && categoryViewMode === "statistics" ? (
          <CategoryExpenseStatistics
            weeklyBuckets={weeklyCategoryExpenses}
            distribution={categoryAmountDistribution}
            expenses={categoryChartExpenses}
            color={mainColor(categoryFilter)}
            throughDate={periodTo}
          />
        ) : (
        <div className="table-wrap" role={categoryFilter ? "tabpanel" : undefined} aria-label={categoryFilter ? "תנועות בקטגוריה" : undefined}>
          <table className="tx-table">
            <colgroup>
              <col className="tx-col-date" />
              <col className="tx-col-merchant" />
              <col className="tx-col-category" />
              <col className="tx-col-source" />
              <col className="tx-col-amount" />
            </colgroup>
            <thead>
              <tr>
                <th>תאריך</th>
                <th>בית עסק</th>
                <th>קטגוריה</th>
                <th>מקור</th>
                <th className="num">סכום</th>
              </tr>
            </thead>
            <tbody>
              {listed.map((tx) => {
                const { all: allDebitDetails, visible: debitDetails } = debitDetailsByTransactionId.get(tx.id) ?? { all: [], visible: [] };
                const displayTx = transactionForDisplayedDebitDetails(tx, debitDetails);
                const singleDebitDetail = displayTx === tx ? null : displayTx;
                const displayCategoryMain = effectiveCategoryMain(displayTx);
                const categoryMainLabel = categoryLabel(displayCategoryMain);
                const categorySubLabel = displaySubLabel(displayTx.categorySub);
                const isCategoryExcluded = excludedCategories.has(displayCategoryMain);
                const isReportedPending = tx.status?.toUpperCase() === "PENDING";
                const isPendingBankMovement = tx.source !== "card" && isReportedPending;
                const isBalanceReflectedBankMovement = isPendingBankMovement && reflectedPendingTransactionIds.has(tx.id);
                const isFutureBankMovement = isPendingBankMovement && tx.date > periodTo;
                const canToggleTransaction = (!isCardDebit(tx) || Boolean(singleDebitDetail)) && !isPendingBankMovement;
                const isTransactionExcluded = canToggleTransaction && excludedTransactionIds.has(displayTx.id);
                const displayDate = new Date(`${displayTx.date}T00:00:00`).toLocaleDateString("he-IL", { day: "numeric", month: "numeric" });
                const canExpandDebit = isCardDebit(tx) && debitDetails.length > 1;
                const isExpandedBySearch = canExpandDebit && (
                  todoOnly ||
                  newMerchantsOnly ||
                  Boolean(highlightLevelFilter) ||
                  detailMatchesSearch(
                    debitDetails,
                    normalizedSearchQuery,
                    effectiveCategoryMain,
                    (detail) => transactionNotes[detail.id]
                  )
                );
                const isExpanded = expandedDebitId === tx.id || isExpandedBySearch;
                const toggleDebitDetails = () => setExpandedDebitId(isExpanded ? null : tx.id);
                const canExpandTransactionDetails = !isCardDebit(tx) || Boolean(singleDebitDetail);
                const isTransactionDetailsExpanded = expandedTransactionId === displayTx.id;
                const displayNote = transactionNotes[displayTx.id];
                const isDisplayTodo = todoTransactionIds.has(displayTx.id);
                const isDisplayWatched = Boolean(watchedMerchantMatcher(merchantKey(displayTx)));
                const cardSummary =
                  isCardDebit(tx) || displayTx.source === "card" ? cardDigitsSummary(displayTx, debitDetails) : null;
                const sourceLabel = cardSummary ?? (tx.source === "card" ? "אשראי" : "");
                const sourceClass = cardSummary ? "card-digits" : tx.source === "card" ? "card" : "bank";
                return (
                <Fragment key={tx.id}>
                <tr
                  className={`${isCardDebit(tx) ? "aggregate-row" : ""} ${canExpandDebit ? "expandable-row" : ""} ${isPendingBankMovement && !isBalanceReflectedBankMovement ? "pending-bank-row" : ""} ${isTransactionExcluded ? "excluded-transaction" : ""} ${canExpandDebit ? "" : transactionHighlightClass(displayTx, mediumHighlightThreshold, highHighlightThreshold)}`.trim()}
                  onClick={
                    canExpandDebit
                      ? (event) => {
                          if (!isInteractiveTarget(event.target)) toggleDebitDetails();
                        }
                      : undefined
                  }
                  tabIndex={canExpandDebit ? 0 : undefined}
                  onKeyDown={
                    canExpandDebit
                      ? (event) => {
                          if (isInteractiveTarget(event.target)) return;
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            toggleDebitDetails();
                          }
                        }
                      : undefined
                  }
                >
                  <td>{highlightSearchText(displayDate, visibleSearchQuery)}</td>
                  <td className="merchant-cell">
                    <span className="merchant-inline">
                    {canToggleTransaction && (
                      <button
                        type="button"
                        className={`category-power transaction-power row-transaction-power ${isTransactionExcluded ? "excluded" : ""}`}
                        title={isTransactionExcluded ? "החזרת התנועה לחישוב" : "הוצאת התנועה מהחישוב"}
                        aria-label={isTransactionExcluded ? "החזרת התנועה לחישוב" : "הוצאת התנועה מהחישוב"}
                        aria-pressed={!isTransactionExcluded}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleTransactionInCalculation(displayTx.id);
                        }}
                      >
                        <PowerIcon />
                      </button>
                    )}
                    {canExpandDebit && (
                      <button
                        type="button"
                        className="row-expander"
                        aria-label={isExpanded ? "סגירת פירוט חיוב אשראי" : "פתיחת פירוט חיוב אשראי"}
                        aria-expanded={isExpanded}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleDebitDetails();
                        }}
                      >
                        {isExpanded ? "▾" : "▸"}
                      </button>
                    )}
                    <span className="merchant-text">{highlightSearchText(displayTx.merchant, visibleSearchQuery)}
                    {singleDebitDetail && <span className="sub-label"> · עסקת אשראי יחידה</span>}
                    {canExpandDebit && <span className="sub-label"> · {debitDetails.length} עסקאות בכרטיס</span>}
                    {installmentText(displayTx, installmentOverrides[displayTx.id]) && (
                      <span className="sub-label"> · {installmentText(displayTx, installmentOverrides[displayTx.id])}</span>
                    )}
                    {displayTx.recurring && <span className="recurring-tag"> · מנוי / קבוע</span>}
                    {isCardDebit(tx) && allDebitDetails.length === 0 && isReportedPending && (
                      <span className="sub-label"> · החיוב דווח בסטטוס זמני והפירוט עשוי להתעדכן</span>
                    )}
                    {isCardDebit(tx) && allDebitDetails.length === 0 && !isReportedPending && (
                      <span className="sub-label"> · לא נמצא פירוט תואם בדיווח חברת האשראי</span>
                    )}
                      </span>
                    {canExpandTransactionDetails && (
                      <button
                        type="button"
                        className={`watch-merchant-action ${isDisplayWatched ? "active" : ""}`}
                        aria-pressed={isDisplayWatched}
                        aria-label={isDisplayWatched ? "הסרת בית העסק ממעקב התראות" : "סימון בית העסק להתראות קבועות"}
                        title={isDisplayWatched ? "במעקב התראות קבוע — לחיצה להסרה" : "התרעה קבועה בכל חיוב מבית עסק זה"}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleWatchMerchant(displayTx);
                        }}
                      >
                        <BellIcon className="watch-merchant-icon" />
                      </button>
                    )}
                    {canExpandTransactionDetails && (
                      <button
                        type="button"
                        className={`todo-flag-action ${isDisplayTodo ? "active" : ""}`}
                        aria-pressed={isDisplayTodo}
                        aria-label={isDisplayTodo ? "הסרת סימון לטיפול" : "סימון העסקה לטיפול"}
                        title={isDisplayTodo ? "הסרת סימון לטיפול" : "סימון לטיפול"}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleTodoTransaction(displayTx.id);
                        }}
                      >
                        <FlagIcon />
                      </button>
                    )}
                    {canExpandTransactionDetails && (
                      <button
                        type="button"
                        className={`transaction-details-toggle ${displayNote ? "has-note" : ""}`}
                        aria-label={isTransactionDetailsExpanded ? "סגירת פרטי העסקה ובית העסק" : "פתיחת פרטי העסקה ובית העסק"}
                        aria-expanded={isTransactionDetailsExpanded}
                        title={displayNote ? `הערה: ${displayNote}` : "פרטי העסקה ובית העסק"}
                        onClick={(event) => {
                          event.stopPropagation();
                          setExpandedTransactionId(isTransactionDetailsExpanded ? null : displayTx.id);
                        }}
                      >
                        <span aria-hidden="true">i</span>
                      </button>
                    )}
                    {canExpandTransactionDetails && displayNote && (
                      <button
                        type="button"
                        className="transaction-note-chip"
                        title={displayNote}
                        aria-label={`הערה לעסקה: ${displayNote}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setExpandedTransactionId(isTransactionDetailsExpanded ? null : displayTx.id);
                        }}
                      >
                        <NoteIcon />
                        <span className="transaction-note-chip-text">{highlightSearchText(displayNote, visibleSearchQuery)}</span>
                      </button>
                    )}
                    {isBalanceReflectedBankMovement && (
                      <span className="balance-reflected-chip" title="הסכום כבר משתקף ביתרה הזמינה, אך הבנק טרם רשם את התנועה סופית">
                        ✓ בוצעה · טרם נרשמה
                      </span>
                    )}
                    {isReportedPending && !isBalanceReflectedBankMovement && (
                      <span className="pending-chip" title="התנועה התקבלה מהבנק בסטטוס PENDING ואינה נכללת עדיין בסיכומי התזרים">
                        ⏳ {isFutureBankMovement ? "אירוע עתידי · ממתינה" : "ממתינה"}
                      </span>
                    )}
                    {!isReportedPending && isPending(tx) && (
                      <span className="pending-chip" title="עסקת אשראי שטרם חויבה בחשבון">
                        ⏳ טרם חויב
                      </span>
                    )}
                    </span>
                  </td>
                  <td>
                      <span className="cat-cell">
                      <span className="cat-current">
                        <button
                          type="button"
                          style={{ display: categoryFilter ? "none" : undefined }}
                          className={`category-power row-category-power ${isCategoryExcluded ? "excluded" : ""}`}
                          title={isCategoryExcluded ? `החזרת ${categoryMainLabel} לחישוב` : `הוצאת ${categoryMainLabel} מהחישוב`}
                          aria-label={isCategoryExcluded ? `החזרת ${categoryMainLabel} לחישוב` : `הוצאת ${categoryMainLabel} מהחישוב`}
                          aria-pressed={!isCategoryExcluded}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleCategoryInCalculation(displayCategoryMain);
                          }}
                        >
                          <PowerIcon />
                        </button>
                        <button
                          type="button"
                          className={`category-filter-action ${categoryFilter === displayCategoryMain ? "active" : ""}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            selectCategoryFilter(displayCategoryMain);
                          }}
                        >
                          <span className="swatch" style={{ background: mainColor(displayCategoryMain) }} aria-hidden />
                          <span className="cat-main-label">{highlightSearchText(categoryMainLabel, visibleSearchQuery)}</span>
                        </button>
                        {categorySubLabel && <span className="sub-label">{highlightSearchText(categorySubLabel, visibleSearchQuery)}</span>}
                      </span>
                      {displayTx.type !== "income" && isConsumption(displayTx) && (
                        <button
                          type="button"
                          className={`legend-state-action one-time-action ${oneTimeExpenses.has(oneTimeKey(displayTx)) ? "active" : ""}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleOneTime(displayTx);
                          }}
                          aria-pressed={oneTimeExpenses.has(oneTimeKey(displayTx))}
                          title="סימון העסקה כחד פעמית"
                          aria-label="סימון העסקה כחד פעמית"
                        >
                          <OneTimeIcon />
                        </button>
                      )}
                      {(!isCardDebit(tx) || singleDebitDetail) && (
                        <MonthlyCategoryPicker
                          transaction={displayTx}
                          value={sectionOverrides[overrideKey(displayTx.categoryMain, merchantKey(displayTx))] ?? displayTx.categoryMain}
                          options={categoryEditorOptions}
                          onChange={categorizeMerchant}
                        />
                      )}
                    </span>
                  </td>
                  <td className="source-cell">
                    {sourceLabel && <span className={`source-chip ${sourceClass}`}>{highlightSearchText(sourceLabel, visibleSearchQuery)}</span>}
                  </td>
                  <td className={`num ${displayTx.type === "income" ? "net-positive" : ""}`}>
                    {displayTx.notCharged ? (
                      <span className="not-charged-amount">
                        <strong>לא חויב</strong>
                        {displayTx.originalAmount !== undefined && <small>עמלה מקורית {formatILS(displayTx.originalAmount)}</small>}
                      </span>
                    ) : highlightSearchText(
                      formatSignedILS(displayTx.amount, displayTx.type === "income" ? "income" : "expense"),
                      visibleSearchQuery
                    )}
                  </td>
                </tr>
                {canExpandTransactionDetails && isTransactionDetailsExpanded && (
                  <tr className="transaction-details-row">
                    <td colSpan={5}>
                      <TransactionDetailsPanel
                        transaction={displayTx}
                        lookup={merchantLookups[displayTx.id]}
                        onLookup={() => loadMerchantDetails(displayTx)}
                        note={displayNote}
                        onSaveNote={(note) => setTransactionNote(displayTx, note)}
                      />
                    </td>
                  </tr>
                )}
                {canExpandDebit && isExpanded && (
                  <tr className="debit-detail-row">
                    <td colSpan={5}>
                      <ul className="debit-detail-list" aria-label="פירוט עסקאות חיוב אשראי">
                        {debitDetails.map((detail) => {
                          const detailInstallment = installmentText(detail, installmentOverrides[detail.id]);
                          const detailDate = new Date(`${detail.date}T00:00:00`).toLocaleDateString("he-IL", {
                            day: "numeric",
                            month: "numeric",
                          });
                          const detailCategoryMain = effectiveCategoryMain(detail);
                          const detailCategoryMainLabel = categoryLabel(detailCategoryMain);
                          const isDetailCategoryExcluded = excludedCategories.has(detailCategoryMain);
                          const isDetailTransactionExcluded = excludedTransactionIds.has(detail.id);
                          const detailCard = cardDigitsText(detail);
                          const detailSubLabel = displaySubLabel(detail.categorySub);
                          const detailAmount = detail.notCharged ? "לא חויב" : formatILS(detail.amount);
                          const isDetailInformationExpanded = expandedTransactionId === detail.id;
                          const detailNote = transactionNotes[detail.id];
                          const isDetailTodo = todoTransactionIds.has(detail.id);
                          const isDetailWatched = Boolean(watchedMerchantMatcher(merchantKey(detail)));
                          return (
                            <li key={detail.id} className={`debit-detail-item ${isDetailTransactionExcluded ? "excluded-transaction" : ""} ${transactionHighlightClass(detail, mediumHighlightThreshold, highHighlightThreshold)}`.trim()}>
                              <span className="debit-detail-date">
                                {highlightSearchText(detailDate, visibleSearchQuery)}
                                {detailCard && (
                                  <span className="debit-detail-card">{highlightSearchText(detailCard, visibleSearchQuery)}</span>
                                )}
                              </span>
                              <span className="debit-detail-merchant">
                                <button
                                  type="button"
                                  className={`category-power transaction-power row-transaction-power ${isDetailTransactionExcluded ? "excluded" : ""}`}
                                  title={isDetailTransactionExcluded ? "החזרת התנועה לחישוב" : "הוצאת התנועה מהחישוב"}
                                  aria-label={isDetailTransactionExcluded ? "החזרת התנועה לחישוב" : "הוצאת התנועה מהחישוב"}
                                  aria-pressed={!isDetailTransactionExcluded}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    toggleTransactionInCalculation(detail.id);
                                  }}
                                >
                                  <PowerIcon />
                                </button>
                                <span className="debit-detail-merchant-text">{highlightSearchText(detail.merchant, visibleSearchQuery)}</span>
                                <button
                                  type="button"
                                  className={`watch-merchant-action compact ${isDetailWatched ? "active" : ""}`}
                                  aria-pressed={isDetailWatched}
                                  aria-label={isDetailWatched ? "הסרת בית העסק ממעקב התראות" : "סימון בית העסק להתראות קבועות"}
                                  title={isDetailWatched ? "במעקב התראות קבוע — לחיצה להסרה" : "התרעה קבועה בכל חיוב מבית עסק זה"}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    toggleWatchMerchant(detail);
                                  }}
                                >
                                  <BellIcon className="watch-merchant-icon" />
                                </button>
                                <button
                                  type="button"
                                  className={`todo-flag-action compact ${isDetailTodo ? "active" : ""}`}
                                  aria-pressed={isDetailTodo}
                                  aria-label={isDetailTodo ? "הסרת סימון לטיפול" : "סימון העסקה לטיפול"}
                                  title={isDetailTodo ? "הסרת סימון לטיפול" : "סימון לטיפול"}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    toggleTodoTransaction(detail.id);
                                  }}
                                >
                                  <FlagIcon />
                                </button>
                                <button
                                  type="button"
                                  className={`transaction-details-toggle compact ${detailNote ? "has-note" : ""}`}
                                  aria-label={isDetailInformationExpanded ? "סגירת פרטי העסקה ובית העסק" : "פתיחת פרטי העסקה ובית העסק"}
                                  aria-expanded={isDetailInformationExpanded}
                                  title={detailNote ? `הערה: ${detailNote}` : "פרטי העסקה ובית העסק"}
                                  onClick={() => {
                                    setExpandedTransactionId(isDetailInformationExpanded ? null : detail.id);
                                  }}
                                >
                                  <span aria-hidden="true">i</span>
                                </button>
                                {detailNote && (
                                  <button
                                    type="button"
                                    className="transaction-note-chip compact"
                                    title={detailNote}
                                    aria-label={`הערה לעסקה: ${detailNote}`}
                                    onClick={() => {
                                      setExpandedTransactionId(isDetailInformationExpanded ? null : detail.id);
                                    }}
                                  >
                                    <NoteIcon />
                                    <span className="transaction-note-chip-text">{highlightSearchText(detailNote, visibleSearchQuery)}</span>
                                  </button>
                                )}
                              </span>
                              <span className="debit-detail-category">
                                <span className="cat-current compact">
                                  <button
                                    type="button"
                                    style={{ display: categoryFilter ? "none" : undefined }}
                                    className={`category-power row-category-power ${isDetailCategoryExcluded ? "excluded" : ""}`}
                                    title={isDetailCategoryExcluded ? `החזרת ${detailCategoryMainLabel} לחישוב` : `הוצאת ${detailCategoryMainLabel} מהחישוב`}
                                    aria-label={isDetailCategoryExcluded ? `החזרת ${detailCategoryMainLabel} לחישוב` : `הוצאת ${detailCategoryMainLabel} מהחישוב`}
                                    aria-pressed={!isDetailCategoryExcluded}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      toggleCategoryInCalculation(detailCategoryMain);
                                    }}
                                  >
                                    <PowerIcon />
                                  </button>
                                  <button
                                    type="button"
                                    className={`category-filter-action ${categoryFilter === detailCategoryMain ? "active" : ""}`}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      selectCategoryFilter(detailCategoryMain);
                                    }}
                                  >
                                    <span className="swatch" style={{ background: mainColor(detailCategoryMain) }} aria-hidden />
                                    <span className="cat-main-label">{highlightSearchText(detailCategoryMainLabel, visibleSearchQuery)}</span>
                                  </button>
                                </span>
                                {detailSubLabel && <span className="sub-label">{highlightSearchText(detailSubLabel, visibleSearchQuery)}</span>}
                                {detailInstallment && (
                                  <span className="sub-label"> · {highlightSearchText(detailInstallment, visibleSearchQuery)}</span>
                                )}
                              </span>
                              <span className="debit-detail-actions">
                                {detail.type !== "income" && isConsumption(detail) && (
                                  <button
                                    type="button"
                                    className={`legend-state-action one-time-action ${oneTimeExpenses.has(oneTimeKey(detail)) ? "active" : ""}`}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      toggleOneTime(detail);
                                    }}
                                    aria-pressed={oneTimeExpenses.has(oneTimeKey(detail))}
                                    title="סימון העסקה כחד פעמית"
                                    aria-label="סימון העסקה כחד פעמית"
                                  >
                                    <OneTimeIcon />
                                  </button>
                                )}
                                <MonthlyCategoryPicker
                                  transaction={detail}
                                  value={sectionOverrides[overrideKey(detail.categoryMain, merchantKey(detail))] ?? detail.categoryMain}
                                  options={categoryEditorOptions}
                                  onChange={categorizeMerchant}
                                />
                              </span>
                              <span className={`debit-detail-amount ${detail.notCharged ? "not-charged-amount" : ""}`}>
                                <strong>{highlightSearchText(detailAmount, visibleSearchQuery)}</strong>
                                {detail.notCharged && detail.originalAmount !== undefined && <small>עמלה מקורית {formatILS(detail.originalAmount)}</small>}
                              </span>
                              {isDetailInformationExpanded && (
                                <TransactionDetailsPanel
                                  transaction={detail}
                                  lookup={merchantLookups[detail.id]}
                                  onLookup={() => loadMerchantDetails(detail)}
                                  note={detailNote}
                                  onSaveNote={(note) => setTransactionNote(detail, note)}
                                />
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </td>
                  </tr>
                )}
                </Fragment>
                );
              })}
              {listed.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty-row">אין תנועות תואמות</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        )}
      </section>
    </div>
  );
}
