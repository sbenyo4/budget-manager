import type { Transaction } from "../types";
import type { Period } from "./periods";
import { budgetDate, isConsumption } from "./flows";
import { merchantKey } from "./categoryOverrides";
import { canonicalWatchedMerchant } from "./popupAlerts";

export type TopMerchantsSort = "count" | "total";

export interface TopMerchantSummary {
  key: string;
  merchant: string;
  categoryMain: string;
  count: number;
  periodCount: number;
  total: number;
  average: number;
  share: number;
  lastDate: string;
  transactions: Transaction[];
}

export const DEFAULT_TOP_MERCHANT_MIN_COUNT = 2;
export const DEFAULT_TOP_MERCHANT_MIN_TOTAL = 50;

export function buildTopMerchants(
  transactions: Transaction[],
  periods: Period[],
  sortBy: TopMerchantsSort = "count",
  options: { minCount?: number; minTotal?: number } = {}
): TopMerchantSummary[] {
  const minCount = options.minCount ?? DEFAULT_TOP_MERCHANT_MIN_COUNT;
  const minTotal = options.minTotal ?? DEFAULT_TOP_MERCHANT_MIN_TOTAL;
  const seenTxIds = new Set<string>();
  const groups = new Map<
    string,
    {
      labelCounts: Map<string, number>;
      categoryMain: string;
      lastDate: string;
      total: number;
      periodKeys: Set<string>;
      transactions: Transaction[];
    }
  >();

  let grandTotal = 0;

  for (const tx of transactions) {
    if (tx.type === "income" || !isConsumption(tx) || tx.notCharged) continue;
    if (seenTxIds.has(tx.id)) continue;
    seenTxIds.add(tx.id);

    const rawLabel = merchantKey(tx);
    const label = canonicalWatchedMerchant(rawLabel);
    const key = label.toLocaleLowerCase("he-IL");
    if (!key) continue;

    const date = budgetDate(tx);
    const periodKey = periods.find((p) => date >= p.from && date <= p.to)?.key ?? date.slice(0, 7);

    let group = groups.get(key);
    if (!group) {
      group = {
        labelCounts: new Map(),
        categoryMain: tx.categoryMain,
        lastDate: tx.date,
        total: 0,
        periodKeys: new Set(),
        transactions: [],
      };
      groups.set(key, group);
    }

    group.labelCounts.set(label, (group.labelCounts.get(label) ?? 0) + 1);
    group.total += tx.amount;
    grandTotal += tx.amount;
    group.periodKeys.add(periodKey);
    group.transactions.push(tx);
    if (tx.date >= group.lastDate) {
      group.lastDate = tx.date;
      group.categoryMain = tx.categoryMain;
    }
  }

  const summaries: TopMerchantSummary[] = [];
  for (const [key, group] of groups.entries()) {
    let bestLabel = key;
    let bestLabelCount = -1;
    for (const [label, count] of group.labelCounts.entries()) {
      if (count > bestLabelCount) {
        bestLabel = label;
        bestLabelCount = count;
      }
    }
    const count = group.transactions.length;
    if (count < minCount || group.total < minTotal) continue;
    summaries.push({
      key,
      merchant: bestLabel,
      categoryMain: group.categoryMain,
      count,
      periodCount: group.periodKeys.size,
      total: group.total,
      average: count > 0 ? group.total / count : 0,
      share: grandTotal > 0 ? group.total / grandTotal : 0,
      lastDate: group.lastDate,
      transactions: [...group.transactions].sort(
        (a, b) => b.date.localeCompare(a.date) || b.amount - a.amount
      ),
    });
  }

  return summaries.sort((a, b) => {
    if (sortBy === "total") {
      return b.total - a.total || b.count - a.count || a.merchant.localeCompare(b.merchant, "he");
    }
    return b.count - a.count || b.total - a.total || a.merchant.localeCompare(b.merchant, "he");
  });
}
