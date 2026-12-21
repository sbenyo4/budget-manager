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
    .map((merchant) => canonicalWatchedMerchant(merchant))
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

function normalizeForSuggestion(value: string): string {
  return value
    .toLowerCase()
    .replace(/["'״׳`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function boundedEditDistance(a: string, b: string, maxDistance: number): number {
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr.push(val);
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    prev = curr;
  }
  return prev[b.length];
}

export function canonicalWatchedMerchant(merchant: string): string {
  const cleaned = merchant
    .trim()
    .replace(/\s+/g, " ")
    // Strip trailing per-charge reference/invoice codes after '*' (e.g. "AMAZON PRIME*OX0RR7JQ3" -> "AMAZON PRIME")
    // while keeping real merchant names like "PAYPAL *TEMU" (which contain no digits).
    .replace(/\*[A-Za-z0-9_-]*\d[A-Za-z0-9_-]*$/g, "")
    // Strip trailing order/reference numbers like "#12345" or standalone 4+ digit suffixes.
    .replace(/(?:[\s\-–—]+(?:#\s*)?\d[\d\-/]{3,})+$/g, "")
    .replace(/[\s*\-–—]+$/g, "")
    .trim();
  return cleaned || merchant.trim();
}

export function collectKnownMerchants(transactions: Transaction[]): string[] {
  const counts = new Map<string, { label: string; count: number }>();
  const add = (tx: Transaction) => {
    if (tx.type === "income" || isCardDebit(tx) || isSavings(tx)) return;
    const label = canonicalWatchedMerchant(merchantKey(tx));
    const key = label.toLocaleLowerCase("he-IL");
    if (!key) return;
    const entry = counts.get(key);
    if (entry) entry.count += 1;
    else counts.set(key, { label, count: 1 });
  };
  for (const tx of transactions) {
    add(tx);
    for (const detail of tx.detailTransactions ?? []) add(detail);
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "he"))
    .map((entry) => entry.label);
}

export function suggestMerchantsFromHistory(
  query: string,
  knownMerchants: string[],
  excludedMerchants: string[] = [],
  limit = 6
): string[] {
  const normalizedQuery = normalizeForSuggestion(query);
  if (normalizedQuery.length < 2 || knownMerchants.length === 0) return [];

  const compactQuery = normalizedQuery.replace(/\s+/g, "");
  const queryTokens = normalizedQuery.split(/\s+/).filter((token) => token.length >= 2);
  const excludedSet = new Set(excludedMerchants.map((item) => item.toLocaleLowerCase("he-IL")));
  const brandMatcher = createMerchantMatcher([{ merchant: query }]);

  const scored: Array<{ merchant: string; score: number }> = [];
  for (const merchant of knownMerchants) {
    if (excludedSet.has(merchant.toLocaleLowerCase("he-IL"))) continue;
    const normalized = normalizeForSuggestion(merchant);
    if (!normalized) continue;
    const compact = normalized.replace(/\s+/g, "");
    const tokens = normalized.split(/\s+/).filter(Boolean);

    let score = 0;
    if (normalized === normalizedQuery) {
      score = 1000;
    } else if (normalized.startsWith(normalizedQuery) || compact.startsWith(compactQuery)) {
      score = 900;
    } else if (normalized.includes(normalizedQuery) || compact.includes(compactQuery)) {
      score = 800;
    } else if (brandMatcher(merchant)) {
      score = 750;
    } else if (queryTokens.length > 0) {
      let matchedTokens = 0;
      let fuzzyBonus = 0;
      for (const qToken of queryTokens) {
        let bestTokenScore = 0;
        for (const mToken of tokens) {
          if (mToken.startsWith(qToken)) {
            bestTokenScore = Math.max(bestTokenScore, 100);
          } else if (mToken.includes(qToken)) {
            bestTokenScore = Math.max(bestTokenScore, 80);
          } else if (qToken.length >= 4 && mToken.length >= 4) {
            const minLen = Math.min(qToken.length, mToken.length);
            const maxDist = minLen >= 7 ? 2 : 1;
            const dist = boundedEditDistance(qToken, mToken, maxDist);
            if (dist <= maxDist) {
              bestTokenScore = Math.max(bestTokenScore, dist === 1 ? 65 : 45);
            }
          }
        }
        if (bestTokenScore > 0) {
          matchedTokens += 1;
          fuzzyBonus += bestTokenScore;
        }
      }
      if (matchedTokens > 0 && matchedTokens === queryTokens.length) {
        score = 500 + fuzzyBonus;
      } else if (matchedTokens > 0) {
        score = 300 + fuzzyBonus;
      }
    }

    if (score > 0) scored.push({ merchant, score });
  }

  return scored
    .sort((a, b) => b.score - a.score || a.merchant.length - b.merchant.length)
    .slice(0, limit)
    .map((entry) => entry.merchant);
}
