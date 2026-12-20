import type { Transaction } from "../types";
import { formatILS, formatILSWhole } from "./format";

export interface WeeklyExpenseBucket {
  key: string;
  label: string;
  total: number;
  count: number;
}

export interface AmountDistributionBin {
  key: string;
  label: string;
  total: number;
  count: number;
}

function formatShortDate(value: string): string {
  return new Date(`${value}T00:00:00`).toLocaleDateString("he-IL", { day: "numeric", month: "numeric" });
}

function addIsoDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function weeklyExpenseBuckets(expenses: Transaction[], throughDate: string): WeeklyExpenseBucket[] {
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

export function amountDistribution(expenses: Transaction[]): AmountDistributionBin[] {
  const bins = AMOUNT_DISTRIBUTION_RANGES.map(({ key, label }) => ({ key, label, total: 0, count: 0 }));
  for (const tx of expenses) {
    const index = AMOUNT_DISTRIBUTION_RANGES.findIndex((range) => tx.amount >= range.min && tx.amount < range.max);
    if (index < 0) continue;
    bins[index].total += tx.amount;
    bins[index].count += 1;
  }
  return bins;
}

export function CategoryExpenseStatistics({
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
