import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  customCategoryKey,
  merchantKey,
  overrideKey,
} from "../logic/categoryOverrides";
import { Donut, type DonutSlice } from "./Donut";
import { formatILS, formatILSWhole, formatSignedILS, todayIso } from "./format";
import { PowerIcon } from "./PowerIcon";
import { transactionHighlightClass } from "./transactionHighlight";
import { fetchMerchantDetails, type MerchantDetails } from "../api/merchantDetails";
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

function safeWebsiteHref(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const cleaned = value.trim().replace(/^\/+((?:https?):\/\/)/i, "$1");
    const url = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function phoneHref(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const normalized = value.trim().replace(/(?!^\+)\D/g, "");
  return normalized.replace(/\D/g, "").length >= 7 ? `tel:${normalized}` : undefined;
}

function emailHref(value: string | undefined): string | undefined {
  if (!value || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return undefined;
  return `mailto:${value}`;
}

function transactionStatusLabel(status: string | undefined): string {
  if (status === "BOOKED") return "סופית";
  if (status === "PENDING") return "טרם סופית";
  return status || "לא נמסר";
}

interface MerchantLookupState {
  loading: boolean;
  details?: MerchantDetails | null;
  error?: string;
}

function hasContactMethod(details: Transaction["merchantDetails"]): boolean {
  return Boolean(details?.phone || details?.email || details?.supportUrl);
}

function isUnchargedCardFee(transaction: Transaction): boolean {
  return Boolean(transaction.notCharged && transaction.categorySub === "CARD_FEES");
}

function NoteIcon() {
  return (
    <svg className="transaction-note-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M5 4h14a1 1 0 0 1 1 1v10.5L15.5 20H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z" />
      <path d="M15 20v-4.5a.5.5 0 0 1 .5-.5H20" />
      <path d="M8 9h8" />
      <path d="M8 13h5" />
    </svg>
  );
}

function SaveNoteIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M5 12.5 9.5 17 19 7.5" />
    </svg>
  );
}

function BookmarkIcon() {
  return (
    <svg className="saved-search-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M6 4h12a1 1 0 0 1 1 1v15l-7-4.5L5 20V5a1 1 0 0 1 1-1Z" />
    </svg>
  );
}

function DeleteNoteIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M4 7h16" />
      <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
      <path d="M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12" />
      <path d="M10 11v5" />
      <path d="M14 11v5" />
    </svg>
  );
}

function TransactionDetailsPanel({
  transaction,
  lookup,
  onLookup,
  note,
  onSaveNote,
}: {
  transaction: Transaction;
  lookup?: MerchantLookupState;
  onLookup: () => void;
  note?: string;
  onSaveNote: (note: string) => void;
}) {
  // Look the merchant up as soon as the panel opens, so contact details are simply
  // there — the same way the card issuer's own transaction page shows them.
  const lookupRef = useRef(onLookup);
  lookupRef.current = onLookup;
  useEffect(() => {
    lookupRef.current();
  }, [transaction.id]);

  const savedNote = (note ?? "").trim();
  const [noteDraft, setNoteDraft] = useState(savedNote);
  useEffect(() => {
    setNoteDraft(savedNote);
  }, [savedNote, transaction.id]);
  const trimmedDraft = noteDraft.trim();
  const isNoteDirty = trimmedDraft !== savedNote;

  const contact = lookup?.details
    ? { ...lookup.details, ...transaction.merchantDetails, source: lookup.details.source }
    : transaction.merchantDetails;
  const website = safeWebsiteHref(contact?.website);
  const supportUrl = safeWebsiteHref(contact?.supportUrl);
  const sourceUrl = safeWebsiteHref(contact?.sourceUrl);
  const phone = phoneHref(contact?.phone);
  const email = emailHref(contact?.email);
  const mapsUrl = safeWebsiteHref(contact?.mapsUrl)
    ?? (contact?.address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(contact.address)}` : undefined);
  const transactionDate = new Date(`${transaction.date}T00:00:00`).toLocaleDateString("he-IL");
  const billingDate = transaction.billingDate
    ? new Date(`${transaction.billingDate}T00:00:00`).toLocaleDateString("he-IL")
    : null;
  const installment = installmentText(transaction);
  const unchargedCardFee = isUnchargedCardFee(transaction);

  return (
    <div className="transaction-details-panel">
      <div className="transaction-details-section">
        <strong className="transaction-details-title">{unchargedCardFee ? "פרטי מנפיק הכרטיס" : "פרטי בית העסק"}</strong>
        <dl className="transaction-details-list">
          <div><dt>שם</dt><dd>{transaction.merchant}</dd></div>
          {contact?.displayName && contact.displayName !== transaction.merchant && <div><dt>שם מזוהה</dt><dd>{contact.displayName}</dd></div>}
          {contact?.address && <div><dt>כתובת</dt><dd>{contact.address}</dd></div>}
          {contact?.phone && <div><dt>טלפון</dt><dd>{contact.phone}</dd></div>}
          {contact?.email && <div><dt>דוא״ל</dt><dd>{contact.email}</dd></div>}
          {website && <div><dt>אתר</dt><dd>{website}</dd></div>}
        </dl>
        {lookup?.loading && <p className="transaction-details-empty" role="status">מחפש פרטי התקשרות לבית העסק…</p>}
        {lookup?.error && (
          <p className="transaction-details-empty">
            לא ניתן היה להשלים כרגע את חיפוש פרטי ההתקשרות.{" "}
            <button type="button" className="merchant-lookup-retry" onClick={onLookup}>נסה שוב</button>
          </p>
        )}
        {lookup && !lookup.loading && !lookup.error && !hasContactMethod(contact) && (
          <p className="transaction-details-empty">לא נמצאו פרטי התקשרות מאומתים לבית העסק.</p>
        )}
        <div className="transaction-details-actions" aria-label="פעולות ליצירת קשר עם בית העסק">
          {phone && <a href={phone}>חיוג</a>}
          {email && <a href={email}>שליחת דוא״ל</a>}
          {supportUrl && <a href={supportUrl} target="_blank" rel="noreferrer">פתיחת עמוד תמיכה</a>}
          {website && <a href={website} target="_blank" rel="noreferrer">פתיחת האתר</a>}
          {mapsUrl && <a href={mapsUrl} target="_blank" rel="noreferrer">ניווט במפות</a>}
        </div>
        {contact?.source === "openstreetmap" && (
          <p className="transaction-details-attribution">
            מידע עסקי: <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
          </p>
        )}
        {contact?.source === "google_places" && <p className="transaction-details-attribution">מידע עסקי: Google Places</p>}
        {contact?.source === "anthropic_web_search" && (
          <p className="transaction-details-attribution">
            מידע שאותר ברשת{sourceUrl ? <>: <a href={sourceUrl} target="_blank" rel="noreferrer">מקור לפרטי ההתקשרות</a></> : ""}
          </p>
        )}
      </div>
      <div className="transaction-details-section">
        <strong className="transaction-details-title">פרטי העסקה</strong>
        <dl className="transaction-details-list compact">
          <div><dt>תאריך עסקה</dt><dd>{transactionDate}</dd></div>
          {billingDate && <div><dt>מועד חיוב</dt><dd>{billingDate}</dd></div>}
          <div><dt>מקור</dt><dd>{transaction.source === "card" ? "כרטיס אשראי" : "חשבון בנק"}</dd></div>
          {transaction.cardProvider && <div><dt>ספק</dt><dd>{transaction.cardProvider}</dd></div>}
          {transaction.cardLast4 && <div><dt>כרטיס</dt><dd>מסתיים ב־{transaction.cardLast4}</dd></div>}
          <div><dt>סטטוס</dt><dd>{transactionStatusLabel(transaction.status)}</dd></div>
          {transaction.notCharged && <div><dt>חיוב בפועל</dt><dd>לא חויב</dd></div>}
          {transaction.notCharged && transaction.originalAmount !== undefined && <div><dt>סכום מקורי</dt><dd>{formatILS(transaction.originalAmount)} — ניתן פטור / החיוב אופס</dd></div>}
          {transaction.providerReference && <div><dt>מזהה עסקה אצל הספק</dt><dd>{transaction.providerReference}</dd></div>}
          {installment && <div><dt>תשלומים</dt><dd>{installment}</dd></div>}
          <div><dt>קטגוריה</dt><dd>{categoryLabel(transaction.categoryMain)}{displaySubLabel(transaction.categorySub) ? ` · ${displaySubLabel(transaction.categorySub)}` : ""}</dd></div>
        </dl>
      </div>
      <div className="transaction-details-section transaction-note-section">
        <form
          className="transaction-note-form"
          onClick={(event) => event.stopPropagation()}
          onSubmit={(event) => {
            event.preventDefault();
            if (isNoteDirty) onSaveNote(trimmedDraft);
          }}
        >
          <label className="transaction-note-label" htmlFor={`tx-note-${transaction.id}`}>
            <NoteIcon />
            <span>הערה אישית לעסקה</span>
          </label>
          <input
            id={`tx-note-${transaction.id}`}
            type="text"
            className="transaction-note-input"
            maxLength={500}
            value={noteDraft}
            onChange={(event) => setNoteDraft(event.target.value)}
            placeholder="הוסף הערה לזכירה (מה נרכש, מי בית העסק או סימון למעקב)..."
          />
          <div className="transaction-note-actions">
            <button
              type="submit"
              className={`transaction-note-icon-btn save ${isNoteDirty ? "dirty" : ""}`}
              disabled={!isNoteDirty}
              aria-label="שמירת הערה"
              title="שמירת הערה (Enter)"
            >
              <SaveNoteIcon />
            </button>
            <button
              type="button"
              className="transaction-note-icon-btn delete"
              disabled={!savedNote && !noteDraft}
              aria-label="מחיקת הערה"
              title="מחיקת הערה"
              onClick={() => {
                setNoteDraft("");
                if (savedNote) onSaveNote("");
              }}
            >
              <DeleteNoteIcon />
            </button>
          </div>
        </form>
      </div>
    </div>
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
type CategoryViewMode = "transactions" | "summary" | "statistics";
export type AdvancedSearchDateMode = "none" | "range" | "months";

export interface AdvancedSearchFilters {
  dateMode: AdvancedSearchDateMode;
  dateFrom: string;
  dateTo: string;
  monthsBack: string;
  minAmount: string;
  maxAmount: string;
}

const EMPTY_ADVANCED_SEARCH: AdvancedSearchFilters = {
  dateMode: "none",
  dateFrom: "",
  dateTo: "",
  monthsBack: "",
  minAmount: "",
  maxAmount: "",
};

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

interface WeeklyExpenseBucket {
  key: string;
  label: string;
  total: number;
  count: number;
}

interface AmountDistributionBin {
  key: string;
  label: string;
  total: number;
  count: number;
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

function addIsoDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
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

function normalizeAdvancedSearch(filters: AdvancedSearchFilters): AdvancedSearchFilters {
  const normalized = {
    ...filters,
    dateFrom: filters.dateFrom.trim(),
    dateTo: filters.dateTo.trim(),
    monthsBack: filters.monthsBack.trim(),
    minAmount: filters.minAmount.trim(),
    maxAmount: filters.maxAmount.trim(),
  };
  const min = Number(normalized.minAmount);
  const max = Number(normalized.maxAmount);
  if (normalized.minAmount !== "" && normalized.maxAmount !== "" && min > max) {
    normalized.minAmount = String(max);
    normalized.maxAmount = String(min);
  }
  return normalized;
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

function weeklyExpenseBuckets(expenses: Transaction[], throughDate: string): WeeklyExpenseBucket[] {
  if (expenses.length === 0) return [];

  const dates = expenses.map((tx) => tx.date).sort();
  const firstDate = dates[0];
  const lastDate = throughDate > dates[dates.length - 1] ? throughDate : dates[dates.length - 1];
  const buckets: WeeklyExpenseBucket[] = [];
  for (let weekStart = firstDate; weekStart <= lastDate; weekStart = addIsoDays(weekStart, 7)) {
    const weekEnd = addIsoDays(weekStart, 6);
    const visibleTo = weekEnd > lastDate ? lastDate : weekEnd;
    buckets.push({
      key: weekStart,
      label: `${formatShortDate(weekStart)}–${formatShortDate(visibleTo)}`,
      total: 0,
      count: 0,
    });
  }

  const firstTimestamp = Date.parse(`${firstDate}T00:00:00Z`);
  for (const tx of expenses) {
    const transactionTimestamp = Date.parse(`${tx.date}T00:00:00Z`);
    const bucketIndex = Math.floor((transactionTimestamp - firstTimestamp) / (7 * 24 * 60 * 60 * 1000));
    const bucket = buckets[bucketIndex];
    if (!bucket) continue;
    bucket.total += tx.amount;
    bucket.count += 1;
  }

  return buckets;
}

const AMOUNT_DISTRIBUTION_RANGES = [
  { key: "under-50", label: "עד 50 ₪", min: 0, max: 50 },
  { key: "50-100", label: "50–100 ₪", min: 50, max: 100 },
  { key: "100-250", label: "100–250 ₪", min: 100, max: 250 },
  { key: "250-500", label: "250–500 ₪", min: 250, max: 500 },
  { key: "500-1000", label: "500–1,000 ₪", min: 500, max: 1000 },
  { key: "over-1000", label: "מעל 1,000 ₪", min: 1000, max: Number.POSITIVE_INFINITY },
] as const;

function amountDistribution(expenses: Transaction[]): AmountDistributionBin[] {
  const bins = AMOUNT_DISTRIBUTION_RANGES.map(({ key, label }) => ({ key, label, total: 0, count: 0 }));
  for (const tx of expenses) {
    const index = AMOUNT_DISTRIBUTION_RANGES.findIndex((range) => tx.amount >= range.min && tx.amount < range.max);
    if (index < 0) continue;
    bins[index].total += tx.amount;
    bins[index].count += 1;
  }
  return bins;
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
  const oneTimeExpenses = useMemo(() => new Set(preferences.oneTimeExpenses), [preferences.oneTimeExpenses]);
  const fixedExpenses = useMemo(() => new Set(preferences.fixedExpenses), [preferences.fixedExpenses]);
  const mediumHighlightThreshold = preferences.mediumHighlightThreshold;
  const highHighlightThreshold = preferences.highHighlightThreshold;
  const categorizedTransactions = transactions;
  const fallbackDebitDetails = useMemo(() => fallbackCardDebitDetails(categorizedTransactions), [categorizedTransactions]);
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
    if (!hasAdvancedSearch) return categoryListed;
    if (cardFilter) {
      return categorizedTransactions.filter((tx) => tx.source === "card" && matchesCardFilter(tx, cardFilter));
    }
    return accountMovementsForDisplay(categorizedTransactions.filter(isBookedBankMovement), reflectedPendingTransactions);
  }, [cardFilter, categorizedTransactions, categoryListed, hasAdvancedSearch, reflectedPendingTransactions]);
  const txMatchesVisibleSearch = useCallback(
    (tx: Transaction) => {
      const debitDetails = tx.detailTransactions?.length ? tx.detailTransactions : fallbackDebitDetails.get(tx.id) ?? [];
      if (!hasAdvancedSearch) {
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
        if (categoryFilter && effectiveCategoryMain(candidate) !== categoryFilter) return false;
        if (!isInExpenseScope(candidate, expenseScope, fixedExpenseKeys)) return false;
        if (!transactionMatchesAdvancedSearch(candidate, advancedSearch)) return false;
        return detail
          ? detailSelfMatchesSearch(candidate, normalizedSearchQuery, effectiveCategoryMain(candidate), transactionNotes[candidate.id])
          : txSelfMatchesSearch(candidate, normalizedSearchQuery, effectiveCategoryMain(candidate), transactionNotes[candidate.id]);
      };
      return (
        matchesAllFilters(tx) || debitDetails.some((detail) => matchesAllFilters(detail, true))
      );
    },
    [advancedSearch, categoryFilter, effectiveCategoryMain, expenseScope, fallbackDebitDetails, fixedExpenseKeys, hasAdvancedSearch, normalizedSearchQuery, transactionNotes]
  );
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
      normalizedSearchQuery,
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

  const clearAllFilters = useCallback(() => {
    setCategoryFilter(null);
    setCategoryViewMode("transactions");
    setCardFilter("");
    setSearchQuery("");
    setAdvancedSearch(EMPTY_ADVANCED_SEARCH);
    setExpenseScope("all");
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
        {savedSearches.length > 0 && (
          <>
            <label htmlFor="saved-search-select">שמורים:</label>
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
              <option value="">בחירת חיפוש שמור...</option>
              {savedSearches.map((saved) => (
                <option key={saved.id} value={saved.id}>
                  {saved.name}
                </option>
              ))}
            </select>
          </>
        )}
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
        </div>
      )}

      {advancedSearchOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setAdvancedSearchOpen(false);
          }}
        >
          <section
            className="settings-modal advanced-search-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="advanced-search-title"
          >
            <div className="settings-header">
              <h2 id="advanced-search-title">סינון חיפוש</h2>
              <button
                type="button"
                className="icon-button"
                aria-label="סגירת חלון הסינון"
                onClick={() => setAdvancedSearchOpen(false)}
              >
                ×
              </button>
            </div>
            <form
              className="settings-form advanced-search-form"
              onSubmit={(event) => {
                event.preventDefault();
                setAdvancedSearch(normalizeAdvancedSearch(advancedSearchDraft));
                setAdvancedSearchOpen(false);
              }}
            >
              {savedSearches.length > 0 && (
                <fieldset className="saved-searches-modal-list-fieldset">
                  <legend>חיפושים שמורים</legend>
                  <ul className="saved-searches-modal-list" aria-label="רשימת חיפושים שמורים">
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
                        <li key={saved.id} className={`saved-searches-modal-item ${isActive ? "active" : ""}`}>
                          <button
                            type="button"
                            className="saved-searches-modal-apply"
                            onClick={() => {
                              applySavedSearch(saved);
                              setAdvancedSearchOpen(false);
                            }}
                          >
                            <strong>{saved.name}</strong>
                            {summary !== saved.name && <span>{summary}</span>}
                          </button>
                          <button
                            type="button"
                            className="transaction-note-icon-btn delete"
                            aria-label={`מחיקת ${saved.name} מהרשימה`}
                            title={`מחיקת "${saved.name}"`}
                            onClick={() => deleteSavedSearch(saved.id)}
                          >
                            <DeleteNoteIcon />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </fieldset>
              )}
              <fieldset>
                <legend>תאריך עסקה</legend>
                <div className="advanced-search-date-modes" role="radiogroup" aria-label="אופן סינון תאריך">
                  <label>
                    <input
                      type="radio"
                      name="advanced-date-mode"
                      value="none"
                      checked={advancedSearchDraft.dateMode === "none"}
                      onChange={() => setAdvancedSearchDraft((current) => ({ ...current, dateMode: "none" }))}
                    />
                    ללא סינון
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="advanced-date-mode"
                      value="range"
                      checked={advancedSearchDraft.dateMode === "range"}
                      onChange={() => setAdvancedSearchDraft((current) => ({ ...current, dateMode: "range" }))}
                    />
                    טווח תאריכים
                  </label>
                  <label>
                    <input
                      type="radio"
                      name="advanced-date-mode"
                      value="months"
                      checked={advancedSearchDraft.dateMode === "months"}
                      onChange={() => setAdvancedSearchDraft((current) => ({ ...current, dateMode: "months" }))}
                    />
                    חודשים אחורה
                  </label>
                </div>
                {advancedSearchDraft.dateMode === "range" && (
                  <div className="advanced-search-fields two-columns">
                    <label>
                      מתאריך
                      <input
                        type="date"
                        value={advancedSearchDraft.dateFrom}
                        onChange={(event) => {
                          const nextFrom = event.target.value;
                          setAdvancedSearchDraft((current) => ({
                            ...current,
                            dateFrom: nextFrom,
                            dateTo:
                              nextFrom &&
                              (!current.dateTo || current.dateTo < nextFrom || current.dateTo === current.dateFrom)
                                ? nextFrom
                                : current.dateTo,
                          }));
                        }}
                      />
                    </label>
                    <label>
                      עד תאריך
                      <input
                        type="date"
                        value={advancedSearchDraft.dateTo}
                        min={advancedSearchDraft.dateFrom || undefined}
                        onChange={(event) => setAdvancedSearchDraft((current) => ({ ...current, dateTo: event.target.value }))}
                      />
                    </label>
                  </div>
                )}
                {advancedSearchDraft.dateMode === "months" && (
                  <label>
                    מספר חודשים אחורה
                    <input
                      type="number"
                      inputMode="numeric"
                      min="1"
                      max="120"
                      step="1"
                      value={advancedSearchDraft.monthsBack}
                      placeholder="לדוגמה: 3"
                      onChange={(event) => setAdvancedSearchDraft((current) => ({ ...current, monthsBack: event.target.value }))}
                    />
                  </label>
                )}
              </fieldset>
              <fieldset>
                <legend>טווח סכום</legend>
                <div className="advanced-search-fields two-columns">
                  <label>
                    סכום מינימלי
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      value={advancedSearchDraft.minAmount}
                      placeholder="0"
                      onChange={(event) => setAdvancedSearchDraft((current) => ({ ...current, minAmount: event.target.value }))}
                    />
                  </label>
                  <label>
                    סכום מקסימלי
                    <input
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="0.01"
                      value={advancedSearchDraft.maxAmount}
                      placeholder="ללא הגבלה"
                      onChange={(event) => setAdvancedSearchDraft((current) => ({ ...current, maxAmount: event.target.value }))}
                    />
                  </label>
                </div>
              </fieldset>
              <fieldset className="saved-search-modal-fieldset">
                <legend>שמירת סינון לחזרה מהירה</legend>
                <div className="saved-search-modal-row">
                  <input
                    type="text"
                    maxLength={80}
                    value={modalSaveSearchName}
                    onChange={(event) => setModalSaveSearchName(event.target.value)}
                    placeholder="שם לחיפוש (למשל: נסיעת עבודה)"
                    aria-label="שם לחיפוש השמור"
                  />
                  <button
                    type="button"
                    className={`transaction-note-icon-btn save ${modalSaveSearchName.trim() ? "dirty" : ""}`}
                    disabled={!modalSaveSearchName.trim()}
                    aria-label="שמירת חיפוש"
                    title="שמירת חיפוש והחלה"
                    onClick={() => {
                      const normalized = normalizeAdvancedSearch(advancedSearchDraft);
                      if (saveFilterPreset(modalSaveSearchName, normalized)) {
                        setAdvancedSearch(normalized);
                        setModalSaveSearchName("");
                        setAdvancedSearchOpen(false);
                      }
                    }}
                  >
                    <SaveNoteIcon />
                  </button>
                </div>
              </fieldset>
              <p className="advanced-search-hint">הסינון יחול יחד עם החיפוש החופשי ועל כל היסטוריית העסקאות הזמינה.</p>
              <div className="settings-actions advanced-search-actions">
                <button
                  type="button"
                  className="table-toggle"
                  onClick={() => setAdvancedSearchDraft({ ...EMPTY_ADVANCED_SEARCH })}
                >
                  ניקוי
                </button>
                <button type="button" className="table-toggle" onClick={() => setAdvancedSearchOpen(false)}>
                  ביטול
                </button>
                <button type="submit" className="table-toggle primary-action">החלת סינון</button>
              </div>
            </form>
          </section>
        </div>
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
              <span className="stat-hint">ללא ני״ע: {formatILSWhole(bankExpenseWithoutSecurities)}</span>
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
        <div className={bankBalance ? "stat-tile highlight" : "stat-tile"}>
          <span className="stat-label">יתרה צפויה בבנק</span>
          <span className={`stat-value ${bankBalance && bankBalance.balance < 0 ? "net-negative" : "net-positive"}`}>
            {bankBalance ? formatILSWhole(bankBalance.balance) : "—"}
          </span>
          <span className="stat-hint">
            {bankBalance
              ? reflectedPendingHint ?? `מהבנק, נכון ל-${bankBalance.date.slice(8, 10)}.${bankBalance.date.slice(5, 7)}`
              : "לא זמין במצב הדגמה"}
          </span>
        </div>
        <div className="stat-tile">
          <span className="stat-label">יתרה רשומה בסוף התקופה</span>
          <span className={`stat-value ${balanceAtPeriodEnd !== null && balanceAtPeriodEnd < 0 ? "net-negative" : ""}`}>
            {balanceAtPeriodEnd !== null ? formatILSWhole(balanceAtPeriodEnd) : "—"}
          </span>
          <span className="stat-hint">
            {balanceAtPeriodStart !== null
              ? `תחילת תקופה: ${formatILS(balanceAtPeriodStart)}${bankBalance?.bookedDate ? ` · לפי יתרה סגורה ל-${bankBalance.bookedDate.slice(8, 10)}.${bankBalance.bookedDate.slice(5, 7)}` : ""}`
              : "מחושבת מהיתרה הנוכחית ותנועות הבנק"}
          </span>
        </div>
        <button
          type="button"
          className={`stat-tile pending-stat-tile ${pendingDetailsOpen ? "active" : ""}`}
          onClick={() => setPendingDetailsOpen((open) => !open)}
          aria-expanded={pendingDetailsOpen}
        >
          <span className="stat-label">חיובים עתידיים מאושרים ⏳</span>
          <span className="stat-value">{formatILS(pendingTotal)}</span>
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
        <Donut
          title="הכנסות לפי קטגוריה"
          slices={incomeSlices}
          selectedKey={categoryFilter}
          onSelect={setCategoryFilter}
          mediumHighlightThreshold={mediumHighlightThreshold}
          highHighlightThreshold={highHighlightThreshold}
        />
      </div>

      <section className="period-detail">
        <div className="detail-header">
          <h2>
            {categoryFilter ? "תנועות בקטגוריה" : cardFilter ? "עסקאות בכרטיס" : "תנועות חשבון בפועל"}
            {categoryFilter && <span className="filter-tag"> · {categoryLabel(categoryFilter)}</span>}
            {cardFilter && <span className="filter-tag"> · כרטיס {cardFilter}</span>}
            {hasActiveSearch && <span className="filter-tag"> · "{visibleSearchQuery}"</span>}
            {hasAdvancedSearch && <span className="filter-tag"> · {advancedFilterLabel}</span>}
            {expenseScope !== "all" && <span className="filter-tag"> · {expenseScopeLabel(expenseScope)}</span>}
          </h2>
          {(categoryFilter || cardFilter || hasAnySearch || expenseScope !== "all") && (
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
                const isExpandedBySearch = canExpandDebit && detailMatchesSearch(
                  debitDetails,
                  normalizedSearchQuery,
                  effectiveCategoryMain,
                  (detail) => transactionNotes[detail.id]
                );
                const isExpanded = expandedDebitId === tx.id || isExpandedBySearch;
                const toggleDebitDetails = () => setExpandedDebitId(isExpanded ? null : tx.id);
                const canExpandTransactionDetails = !isCardDebit(tx) || Boolean(singleDebitDetail);
                const isTransactionDetailsExpanded = expandedTransactionId === displayTx.id;
                const displayNote = transactionNotes[displayTx.id];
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

function CategoryExpenseStatistics({
  weeklyBuckets,
  distribution,
  expenses,
  color,
  throughDate,
}: {
  weeklyBuckets: WeeklyExpenseBucket[];
  distribution: AmountDistributionBin[];
  expenses: Transaction[];
  color: string;
  throughDate: string;
}) {
  if (expenses.length === 0) {
    return (
      <div className="category-charts empty-row" role="tabpanel">
        אין הוצאות תואמות להצגה בסטטיסטיקות
      </div>
    );
  }

  const total = expenses.reduce((sum, tx) => sum + tx.amount, 0);
  const sortedAmounts = expenses.map((tx) => tx.amount).sort((a, b) => a - b);
  const middle = Math.floor(sortedAmounts.length / 2);
  const median = sortedAmounts.length % 2
    ? sortedAmounts[middle]
    : (sortedAmounts[middle - 1] + sortedAmounts[middle]) / 2;
  const averageTransaction = total / expenses.length;
  const firstExpenseDate = expenses.reduce((earliest, tx) => tx.date < earliest ? tx.date : earliest, expenses[0].date);
  const lastAnalysisDate = throughDate > firstExpenseDate ? throughDate : firstExpenseDate;
  const analysisDays = Math.max(
    Math.floor((Date.parse(`${lastAnalysisDate}T00:00:00Z`) - Date.parse(`${firstExpenseDate}T00:00:00Z`)) / 86_400_000) + 1,
    1
  );
  const averageDay = total / analysisDays;
  const averageWeek = averageDay * 7;
  const averageWeeklyCount = (expenses.length / analysisDays) * 7;
  const maxWeeklyTotal = Math.max(...weeklyBuckets.map((bucket) => bucket.total), 1);
  const maxWeeklyCount = Math.max(...weeklyBuckets.map((bucket) => bucket.count), 1);
  const maxBinCount = Math.max(...distribution.map((bin) => bin.count), 1);

  return (
    <div className="category-charts" role="tabpanel" aria-label="סטטיסטיקות של הוצאות הקטגוריה">
      <section className="category-statistics-summary" aria-label="ממוצעי הוצאה">
        <div className="category-statistic-card">
          <span>ממוצע הוצאה ליום</span>
          <strong>{formatILS(averageDay)}</strong>
          <small>לפי {analysisDays} ימים מההוצאה הראשונה</small>
        </div>
        <div className="category-statistic-card">
          <span>ממוצע הוצאה לשבוע</span>
          <strong>{formatILS(averageWeek)}</strong>
          <small>קצב שבועי מנורמל ל־7 ימים</small>
        </div>
      </section>
      <section className="category-chart-section">
        <div className="category-chart-heading">
          <h3>הוצאות לפי שבוע</h3>
          <span>ממוצע שבועי {formatILSWhole(averageWeek)}</span>
        </div>
        <div
          className="weekly-expense-chart"
          role="img"
          aria-label={`הוצאות שבועיות, ממוצע ${formatILSWhole(averageWeek)}`}
          style={{ gridTemplateColumns: `repeat(${weeklyBuckets.length}, minmax(0, 1fr))` }}
        >
          {weeklyBuckets.map((bucket) => {
            const height = bucket.total > 0 ? Math.max((bucket.total / maxWeeklyTotal) * 100, 3) : 0;
            return (
              <div
                key={bucket.key}
                className="weekly-expense-column"
                aria-label={`${bucket.label}: ${formatILS(bucket.total)}, ${bucket.count} עסקאות`}
              >
                <strong>{formatILSWhole(bucket.total)}</strong>
                <div className="weekly-expense-track" aria-hidden>
                  <span style={{ height: `${height}%`, backgroundColor: color }} />
                </div>
                <span className="weekly-expense-label">{bucket.label}</span>
                <span className="weekly-expense-count">{bucket.count} עסקאות</span>
              </div>
            );
          })}
        </div>
      </section>

      <section className="category-chart-section">
        <div className="category-chart-heading">
          <h3>כמות הוצאות לפי שבוע</h3>
          <span>ממוצע {averageWeeklyCount.toFixed(1)} עסקאות בשבוע</span>
        </div>
        <div
          className="weekly-expense-chart weekly-count-chart"
          role="img"
          aria-label={`כמות עסקאות לפי שבוע, ממוצע ${averageWeeklyCount.toFixed(1)}`}
          style={{ gridTemplateColumns: `repeat(${weeklyBuckets.length}, minmax(0, 1fr))` }}
        >
          {weeklyBuckets.map((bucket) => {
            const height = bucket.count > 0 ? Math.max((bucket.count / maxWeeklyCount) * 100, 3) : 0;
            return (
              <div
                key={bucket.key}
                className="weekly-expense-column"
                aria-label={`${bucket.label}: ${bucket.count} עסקאות בסך ${formatILS(bucket.total)}`}
              >
                <strong>{bucket.count}</strong>
                <div className="weekly-expense-track" aria-hidden>
                  <span style={{ height: `${height}%`, backgroundColor: color }} />
                </div>
                <span className="weekly-expense-label">{bucket.label}</span>
                <span className="weekly-expense-count">{formatILSWhole(bucket.total)}</span>
              </div>
            );
          })}
        </div>
      </section>

      <section className="category-chart-section amount-distribution-section">
        <div className="category-chart-heading">
          <h3>התפלגות סכומי העסקאות</h3>
          <span>חציון {formatILSWhole(median)} · ממוצע {formatILSWhole(averageTransaction)}</span>
        </div>
        <div
          className="amount-distribution-chart"
          role="img"
          aria-label={`התפלגות של ${expenses.length} עסקאות, חציון ${formatILSWhole(median)}`}
        >
          {distribution.map((bin) => (
            <div key={bin.key} className="amount-distribution-row">
              <span className="amount-distribution-label">{bin.label}</span>
              <span className="amount-distribution-track" aria-hidden>
                <span style={{ width: `${(bin.count / maxBinCount) * 100}%`, backgroundColor: color }} />
              </span>
              <span className="amount-distribution-count">
                {bin.count} · {Math.round((bin.count / expenses.length) * 100)}%
              </span>
              <strong>{formatILSWhole(bin.total)}</strong>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

const MonthlyCategoryPicker = memo(function MonthlyCategoryPicker({
  transaction,
  value,
  options,
  onChange,
}: {
  transaction: Transaction;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (transaction: Transaction, category: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [optimisticValue, setOptimisticValue] = useState(value);
  useEffect(() => setOptimisticValue(value), [value]);
  const isKnown = !optimisticValue || options.some((option) => option.value === optimisticValue);

  return (
    <span
      className="monthly-category-picker"
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <select
        value={isCreating || !isKnown ? "__new" : optimisticValue}
        onChange={(event) => {
          const next = event.target.value;
          if (next === "__new") {
            setDraft("");
            setIsCreating(true);
            return;
          }
          setOptimisticValue(next);
          setIsCreating(false);
          onChange(transaction, next);
        }}
        aria-label="בחירת קטגוריה לעסקה"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        <option value="__new">קטגוריה חדשה...</option>
      </select>
      {(isCreating || !isKnown) && (
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (draft.trim()) {
              setOptimisticValue(draft.trim());
              onChange(transaction, draft);
              setIsCreating(false);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && draft.trim()) {
              setOptimisticValue(draft.trim());
              onChange(transaction, draft);
              setIsCreating(false);
            }
          }}
          placeholder="שם קטגוריה"
          aria-label="שם קטגוריה חדשה"
        />
      )}
    </span>
  );
});
