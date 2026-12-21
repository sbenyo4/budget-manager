import { Fragment, useState } from "react";
import { mainColor } from "../logic/categoryNames";
import { categoryLabel } from "../logic/categoryOverrides";
import type { TopMerchantSummary, TopMerchantsSort } from "../logic/topMerchants";
import { formatILS } from "./format";

const DEFAULT_VISIBLE_COUNT = 10;

function formatShortDate(iso: string): string {
  return new Date(`${iso}T00:00:00`).toLocaleDateString("he-IL", {
    day: "numeric",
    month: "numeric",
    year: "2-digit",
  });
}

export function TopMerchantsPanel({
  merchants,
  sortBy,
  onSortChange,
  subtitle,
  compact = false,
  hideTitle = false,
}: {
  merchants: TopMerchantSummary[];
  sortBy: TopMerchantsSort;
  onSortChange: (next: TopMerchantsSort) => void;
  subtitle?: string;
  compact?: boolean;
  hideTitle?: boolean;
}) {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  const visible = compact || showAll ? merchants : merchants.slice(0, DEFAULT_VISIBLE_COUNT);
  const totalAmount = merchants.reduce((sum, item) => sum + item.total, 0);

  return (
    <section
      className={compact ? "donut-card top-merchants-card compact" : "chart-card top-merchants-card"}
      aria-label="עסקים מובילים"
    >
      <div className="chart-header top-merchants-header">
        <div>
          {!hideTitle && <h3>עסקים מובילים</h3>}
          <p className="top-merchants-subtitle">
            {merchants.length} בתי עסק · סה״כ {formatILS(totalAmount)}
            {subtitle ? ` · ${subtitle}` : ""}
          </p>
        </div>
        <div className="scope-toggle" role="group" aria-label="מיון עסקים מובילים">
          <button
            type="button"
            className={sortBy === "count" ? "active" : ""}
            onClick={() => onSortChange("count")}
          >
            הכי חוזרים
          </button>
          <button
            type="button"
            className={sortBy === "total" ? "active" : ""}
            onClick={() => onSortChange("total")}
          >
            סכום כולל
          </button>
        </div>
      </div>

      {merchants.length === 0 ? (
        <p className="top-merchants-empty">אין עסקאות להצגה לפי המסננים שנבחרו.</p>
      ) : compact ? (
        <div className="top-merchants-scroll-host">
          <ul className="top-merchants-compact-list">
            {visible.map((item, index) => {
              const isExpanded = expandedKey === item.key;
              return (
                <li key={item.key} className={`top-merchant-compact-item ${isExpanded ? "expanded" : ""}`}>
                  <button
                    type="button"
                    className="top-merchant-compact-row"
                    aria-expanded={isExpanded}
                    onClick={() => setExpandedKey(isExpanded ? null : item.key)}
                  >
                    <span className="top-merchant-rank">{index + 1}</span>
                    <span
                      className="swatch"
                      style={{ background: mainColor(item.categoryMain) }}
                      aria-hidden="true"
                    />
                    <span className="top-merchant-compact-name" title={item.merchant}>
                      {item.merchant}
                    </span>
                    <span className="top-merchant-compact-count">{item.count}×</span>
                    <strong className="top-merchant-compact-total">{formatILS(item.total)}</strong>
                  </button>
                  {isExpanded && (
                    <ul className="top-merchant-tx-list compact">
                      {item.transactions.map((tx) => (
                        <li key={tx.id}>
                          <span className="top-merchant-tx-date">{formatShortDate(tx.date)}</span>
                          <span className="top-merchant-tx-label">
                            {tx.merchant}
                            {tx.cardLast4 ? ` · כרטיס ${tx.cardLast4}` : ""}
                          </span>
                          <strong className="num">{formatILS(tx.amount)}</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <>
          <div className="table-wrap">
            <table className="tx-table top-merchants-table">
              <thead>
                <tr>
                  <th className="top-merchant-rank-col">#</th>
                  <th>בית עסק</th>
                  <th className="num">חיובים</th>
                  <th className="num">ממוצע לחיוב</th>
                  <th className="num">סה״כ חיוב</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((item, index) => {
                  const isExpanded = expandedKey === item.key;
                  const sharePct = Math.round(item.share * 100);
                  return (
                    <Fragment key={item.key}>
                      <tr
                        className={`top-merchant-row ${isExpanded ? "expanded" : ""}`}
                        onClick={() => setExpandedKey(isExpanded ? null : item.key)}
                      >
                        <td className="top-merchant-rank">{index + 1}</td>
                        <td>
                          <div className="top-merchant-name-cell">
                            <span
                              className="swatch"
                              style={{ background: mainColor(item.categoryMain) }}
                              aria-hidden="true"
                            />
                            <div className="top-merchant-name-stack">
                              <strong>{item.merchant}</strong>
                              <span className="top-merchant-meta">
                                {categoryLabel(item.categoryMain)}
                                {item.periodCount > 1 ? ` · ${item.periodCount} תקופות` : ""}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="num top-merchant-count">{item.count}</td>
                        <td className="num">{formatILS(item.average)}</td>
                        <td className="num top-merchant-total">
                          <strong>{formatILS(item.total)}</strong>
                          {sharePct > 0 && <span className="top-merchant-share">{sharePct}%</span>}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="top-merchant-details-row">
                          <td colSpan={5}>
                            <ul className="top-merchant-tx-list">
                              {item.transactions.map((tx) => (
                                <li key={tx.id}>
                                  <span className="top-merchant-tx-date">{formatShortDate(tx.date)}</span>
                                  <span className="top-merchant-tx-label">
                                    {tx.merchant}
                                    {tx.cardLast4 ? ` · כרטיס ${tx.cardLast4}` : ""}
                                  </span>
                                  <strong className="num">{formatILS(tx.amount)}</strong>
                                </li>
                              ))}
                            </ul>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
          {merchants.length > DEFAULT_VISIBLE_COUNT && (
            <div className="top-merchants-footer">
              <button
                type="button"
                className="table-toggle"
                onClick={() => setShowAll((current) => !current)}
              >
                {showAll
                  ? `הצג ${DEFAULT_VISIBLE_COUNT} מובילים`
                  : `הצג את כל ${merchants.length} בתי העסק`}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
