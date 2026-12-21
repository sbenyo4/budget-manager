import type { Transaction } from "../types";
import type { Period } from "./periods";
import { isCardDebit, isSavings } from "./flows";
import { createMerchantMatcher, merchantKey } from "./categoryOverrides";

export type PopupAlertKind = "watched" | "new_merchant";

export interface PopupAlert {
  id: string;
  kind: PopupAlertKind;
  transaction: Transaction;
  merchant: string;
  watchedPattern?: string;
}

function effectiveDateFor(tx: Transaction, parentDebitDate?: string): string {
  return tx.source === "card" ? tx.billingDate ?? parentDebitDate ?? tx.date : tx.date;
}

function isTrackableExpense(tx: Transaction): boolean {
  return tx.type !== "income" && !isCardDebit(tx) && !isSavings(tx) && !tx.notCharged;
}

export function detectPopupAlerts(
  transactions: Transaction[],
  periods: Period[],
  options: {
    watchedMerchants: string[];
    dismissedIds: string[];
    today?: string;
  }
): PopupAlert[] {
  if (transactions.length === 0 || periods.length === 0) return [];
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  const currentPeriod = periods.find((p) => today >= p.from && today <= p.to) ?? periods[0];
  if (!currentPeriod) return [];

  const periodFrom = currentPeriod.from;
  const dismissedSet = new Set(options.dismissedIds);
  const watchedCandidates = options.watchedMerchants
    .map((merchant) => merchant.trim())
    .filter(Boolean)
    .map((merchant) => ({ merchant }));
  const watchedMatcher = createMerchantMatcher(watchedCandidates);

  const uniqueTxs = new Map<string, { tx: Transaction; effectiveDate: string }>();
  const register = (tx: Transaction, parentDebitDate?: string) => {
    if (!isTrackableExpense(tx)) return;
    const effectiveDate = effectiveDateFor(tx, parentDebitDate);
    const existing = uniqueTxs.get(tx.id);
    if (!existing || (parentDebitDate && !existing.tx.billingDate)) {
      uniqueTxs.set(tx.id, { tx, effectiveDate });
    }
  };

  for (const tx of transactions) {
    register(tx);
    for (const detail of tx.detailTransactions ?? []) {
      register(detail, tx.date);
    }
  }

  const priorSeen = new Set<string>();
  const priorCandidates: Array<{ merchant: string }> = [];
  for (const { tx, effectiveDate } of uniqueTxs.values()) {
    if (effectiveDate >= periodFrom) continue;
    const merchant = merchantKey(tx);
    const key = merchant.toLocaleLowerCase("he-IL");
    if (!key || priorSeen.has(key)) continue;
    priorSeen.add(key);
    priorCandidates.push({ merchant });
  }
  const priorMatcher = createMerchantMatcher(priorCandidates);

  const alerts: PopupAlert[] = [];
  for (const { tx, effectiveDate } of uniqueTxs.values()) {
    if (effectiveDate < periodFrom) continue;
    if (dismissedSet.has(tx.id)) continue;
    const merchant = merchantKey(tx);
    if (!merchant) continue;

    const watchedMatch = watchedMatcher(merchant);
    if (watchedMatch) {
      alerts.push({
        id: tx.id,
        kind: "watched",
        transaction: tx,
        merchant,
        watchedPattern: watchedMatch.merchant,
      });
      continue;
    }

    if (!priorMatcher(merchant)) {
      alerts.push({
        id: tx.id,
        kind: "new_merchant",
        transaction: tx,
        merchant,
      });
    }
  }

  return alerts.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "watched" ? -1 : 1;
    return b.transaction.date.localeCompare(a.transaction.date) || b.transaction.amount - a.transaction.amount;
  });
}
