import { useEffect, useMemo, useState } from "react";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import { useDraggableModal } from "../hooks/useDraggableModal";
import { suggestMerchantsFromHistory, type PopupAlert } from "../logic/popupAlerts";
import { formatILS } from "./format";
import { DeleteNoteIcon, SaveNoteIcon } from "./TransactionDetailsPanel";

export function BellIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

export function NotificationsModal({
  alerts,
  approvedAlerts = [],
  watchedMerchants,
  knownMerchants = [],
  onApproveAlert,
  onApproveAllAlerts,
  onRestoreAlert,
  onKeepWatchingAlert,
  onAddWatchedMerchant,
  onRemoveWatchedMerchant,
  onClose,
}: {
  alerts: PopupAlert[];
  approvedAlerts?: PopupAlert[];
  watchedMerchants: string[];
  knownMerchants?: string[];
  onApproveAlert: (alertId: string) => void;
  onApproveAllAlerts: (alertIds: string[]) => void;
  onRestoreAlert?: (alertId: string) => void;
  onKeepWatchingAlert: (alert: PopupAlert) => void;
  onAddWatchedMerchant: (merchant: string) => void;
  onRemoveWatchedMerchant: (merchant: string) => void;
  onClose: () => void;
}) {
  useBodyScrollLock();
  const { modalRef, modalStyle, isDragging, dragHandleProps } = useDraggableModal();
  const [tab, setTab] = useState<"pending" | "watched" | "approved">(alerts.length > 0 ? "pending" : "watched");
  const [newWatchDraft, setNewWatchDraft] = useState("");
  const merchantSuggestions = useMemo(
    () => suggestMerchantsFromHistory(newWatchDraft, knownMerchants, watchedMerchants),
    [knownMerchants, newWatchDraft, watchedMerchants]
  );

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  const formatDate = (iso: string) =>
    new Date(`${iso}T00:00:00`).toLocaleDateString("he-IL", { day: "numeric", month: "numeric", year: "2-digit" });

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={modalRef}
        style={modalStyle}
        className={`settings-modal notifications-modal${isDragging ? " is-dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="notifications-modal-title"
      >
        <div className="settings-header" {...dragHandleProps}>
          <div className="notifications-header-title">
            <BellIcon className="notifications-title-icon" />
            <h2 id="notifications-modal-title">התראות עסקאות</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="סגירת חלון ההתראות"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="category-view-tabs notifications-tabs" role="tablist" aria-label="ניהול התראות">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "pending"}
            className={tab === "pending" ? "active" : ""}
            onClick={() => setTab("pending")}
          >
            ממתינות לאישור ({alerts.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "watched"}
            className={tab === "watched" ? "active" : ""}
            onClick={() => setTab("watched")}
          >
            במעקב קבוע ({watchedMerchants.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "approved"}
            className={tab === "approved" ? "active" : ""}
            onClick={() => setTab("approved")}
          >
            אושרו ({approvedAlerts.length})
          </button>
        </div>

        {tab === "pending" ? (
          <div className="notifications-body" role="tabpanel" aria-label="התראות ממתינות לאישור">
            {alerts.length === 0 ? (
              <p className="notifications-empty">אין כרגע התראות חדשות הממתינות לאישור.</p>
            ) : (
              <ul className="notifications-list">
                {alerts.map((alert) => (
                  <li key={alert.id} className={`notification-item ${alert.kind}`}>
                    <div className="notification-item-main">
                      <div className="notification-item-top">
                        <span className={`notification-badge ${alert.kind}`}>
                          {alert.kind === "watched" ? "במעקב קבוע" : "בית עסק חדש"}
                        </span>
                        <span className="notification-date">{formatDate(alert.transaction.date)}</span>
                        {alert.transaction.cardLast4 && (
                          <span className="notification-source">כרטיס {alert.transaction.cardLast4}</span>
                        )}
                      </div>
                      <div className="notification-item-row">
                        <strong className="notification-merchant">{alert.merchant}</strong>
                        <strong className="notification-amount">{formatILS(alert.transaction.amount)}</strong>
                      </div>
                    </div>
                    <div className="notification-item-actions">
                      <button
                        type="button"
                        className="table-toggle primary-action notification-action-btn"
                        onClick={() => onApproveAlert(alert.id)}
                        title={
                          alert.kind === "watched"
                            ? "אישור חיוב זה (המעקב הקבוע יימשך לחיובים הבאים)"
                            : "אישור העסקה — לא תקפוץ שוב"
                        }
                      >
                        אישור
                      </button>
                      {alert.kind === "new_merchant" ? (
                        <button
                          type="button"
                          className="table-toggle notification-action-btn"
                          onClick={() => onKeepWatchingAlert(alert)}
                          title="הוספת בית העסק למעקב קבוע כך שגם חיובים עתידיים יקפצו"
                        >
                          המשך מעקב
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="table-toggle notification-action-btn danger"
                          onClick={() => {
                            if (alert.watchedPattern) onRemoveWatchedMerchant(alert.watchedPattern);
                            onApproveAlert(alert.id);
                          }}
                          title="הסרת בית העסק ממעקב קבוע ואישור ההתראה"
                        >
                          הסרה ממעקב
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="settings-actions notifications-footer">
              {alerts.length > 1 && (
                <button
                  type="button"
                  className="table-toggle primary-action"
                  onClick={() => onApproveAllAlerts(alerts.map((alert) => alert.id))}
                >
                  אישור הכל ({alerts.length})
                </button>
              )}
              <button type="button" className="table-toggle" onClick={onClose}>
                סגירה
              </button>
            </div>
          </div>
        ) : tab === "approved" ? (
          <div className="notifications-body" role="tabpanel" aria-label="התראות שאושרו">
            {approvedAlerts.length === 0 ? (
              <p className="notifications-empty">אין עסקאות שאושרו בתקופה הנוכחית.</p>
            ) : (
              <ul className="notifications-list">
                {approvedAlerts.map((alert) => (
                  <li key={alert.id} className={`notification-item ${alert.kind}`}>
                    <div className="notification-item-main">
                      <div className="notification-item-top">
                        <span className={`notification-badge ${alert.kind}`}>
                          {alert.kind === "watched" ? "במעקב קבוע" : "בית עסק חדש"}
                        </span>
                        <span className="notification-date">{formatDate(alert.transaction.date)}</span>
                        {alert.transaction.cardLast4 && (
                          <span className="notification-source">כרטיס {alert.transaction.cardLast4}</span>
                        )}
                      </div>
                      <div className="notification-item-row">
                        <strong className="notification-merchant">{alert.merchant}</strong>
                        <strong className="notification-amount">{formatILS(alert.transaction.amount)}</strong>
                      </div>
                    </div>
                    <div className="notification-item-actions">
                      <button
                        type="button"
                        className="table-toggle notification-action-btn"
                        onClick={() => onRestoreAlert?.(alert.id)}
                        title="החזרת ההתראה לרשימת הממתינות לאישור"
                      >
                        החזר לאישור
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <div className="settings-actions notifications-footer">
              <button type="button" className="table-toggle" onClick={onClose}>
                סגירה
              </button>
            </div>
          </div>
        ) : (
          <div className="notifications-body" role="tabpanel" aria-label="בתי עסק במעקב קבוע">
            <div className="watched-merchant-add-wrap">
              <form
                className="watched-merchant-add-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  const trimmed = newWatchDraft.trim();
                  if (!trimmed) return;
                  onAddWatchedMerchant(trimmed);
                  setNewWatchDraft("");
                }}
              >
                <input
                  type="text"
                  maxLength={120}
                  value={newWatchDraft}
                  onChange={(event) => setNewWatchDraft(event.target.value)}
                  placeholder="הוספת בית עסק למעקב (למשל: אמזון פריים)"
                  aria-label="שם בית עסק למעקב קבוע"
                  autoComplete="off"
                />
                <button
                  type="submit"
                  className={`transaction-note-icon-btn save ${newWatchDraft.trim() ? "dirty" : ""}`}
                  disabled={!newWatchDraft.trim()}
                  aria-label="הוספה למעקב"
                  title="הוספה למעקב קבוע"
                >
                  <SaveNoteIcon />
                </button>
              </form>
              {merchantSuggestions.length > 0 && (
                <ul className="watched-merchant-suggestions" role="listbox" aria-label="הצעות מעסקאות קודמות">
                  {merchantSuggestions.map((merchant) => (
                    <li key={merchant}>
                      <button
                        type="button"
                        className="watched-merchant-suggestion-btn"
                        title={`הוספת "${merchant}" למעקב קבוע`}
                        onClick={() => {
                          onAddWatchedMerchant(merchant);
                          setNewWatchDraft("");
                        }}
                      >
                        <span className="watched-merchant-suggestion-label">{merchant}</span>
                        <BellIcon className="watched-merchant-suggestion-icon" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {watchedMerchants.length === 0 ? (
              <p className="notifications-empty">
                עדיין לא סומנו בתי עסק למעקב קבוע. ניתן להוסיף כאן או ללחוץ על אייקון הפעמון ליד כל עסקה.
              </p>
            ) : (
              <ul className="watched-merchants-list">
                {watchedMerchants.map((merchant) => (
                  <li key={merchant} className="watched-merchant-item">
                    <span>{merchant}</span>
                    <button
                      type="button"
                      className="transaction-note-icon-btn delete"
                      aria-label={`מחיקת ${merchant} ממעקב`}
                      title={`הסרת "${merchant}" ממעקב`}
                      onClick={() => onRemoveWatchedMerchant(merchant)}
                    >
                      <DeleteNoteIcon />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="settings-actions notifications-footer">
              <button type="button" className="table-toggle" onClick={onClose}>
                סגירה
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
