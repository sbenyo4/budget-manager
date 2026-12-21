import type { Dispatch, SetStateAction } from "react";
import type { SavedSearch } from "../api/preferences";
import { useBodyScrollLock } from "../hooks/useBodyScrollLock";
import { useDraggableModal } from "../hooks/useDraggableModal";
import { DeleteNoteIcon, SaveNoteIcon } from "./TransactionDetailsPanel";

export type AdvancedSearchDateMode = "none" | "range" | "months";

export interface AdvancedSearchFilters {
  dateMode: AdvancedSearchDateMode;
  dateFrom: string;
  dateTo: string;
  monthsBack: string;
  minAmount: string;
  maxAmount: string;
}

export const EMPTY_ADVANCED_SEARCH: AdvancedSearchFilters = {
  dateMode: "none",
  dateFrom: "",
  dateTo: "",
  monthsBack: "",
  minAmount: "",
  maxAmount: "",
};

export function normalizeAdvancedSearch(filters: AdvancedSearchFilters): AdvancedSearchFilters {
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

export function AdvancedSearchModal({
  draft,
  setDraft,
  saveName,
  setSaveName,
  savedSearches,
  isSavedSearchActive,
  savedSearchSummary,
  onApplySavedSearch,
  onDeleteSavedSearch,
  onSaveAndApply,
  onApply,
  onClose,
}: {
  draft: AdvancedSearchFilters;
  setDraft: Dispatch<SetStateAction<AdvancedSearchFilters>>;
  saveName: string;
  setSaveName: (name: string) => void;
  savedSearches: SavedSearch[];
  isSavedSearchActive: (saved: SavedSearch) => boolean;
  savedSearchSummary: (saved: SavedSearch) => string;
  onApplySavedSearch: (saved: SavedSearch) => void;
  onDeleteSavedSearch: (id: string) => void;
  onSaveAndApply: (name: string, filters: AdvancedSearchFilters) => void;
  onApply: (filters: AdvancedSearchFilters) => void;
  onClose: () => void;
}) {
  useBodyScrollLock();
  const { modalRef, modalStyle, isDragging, dragHandleProps } = useDraggableModal();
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
        className={`settings-modal advanced-search-modal${isDragging ? " is-dragging" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="advanced-search-title"
      >
        <div className="settings-header" {...dragHandleProps}>
          <h2 id="advanced-search-title">סינון חיפוש</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="סגירת חלון הסינון"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <form
          className="settings-form advanced-search-form"
          onSubmit={(event) => {
            event.preventDefault();
            onApply(normalizeAdvancedSearch(draft));
            onClose();
          }}
        >
          {savedSearches.length > 0 && (
            <fieldset className="saved-searches-modal-list-fieldset">
              <legend>חיפושים שמורים</legend>
              <ul className="saved-searches-modal-list" aria-label="רשימת חיפושים שמורים">
                {savedSearches.map((saved) => {
                  const isActive = isSavedSearchActive(saved);
                  const summary = savedSearchSummary(saved);
                  return (
                    <li key={saved.id} className={`saved-searches-modal-item ${isActive ? "active" : ""}`}>
                      <button
                        type="button"
                        className="saved-searches-modal-apply"
                        onClick={() => {
                          onApplySavedSearch(saved);
                          onClose();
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
                        onClick={() => onDeleteSavedSearch(saved.id)}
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
                  checked={draft.dateMode === "none"}
                  onChange={() => setDraft((current) => ({ ...current, dateMode: "none" }))}
                />
                ללא סינון
              </label>
              <label>
                <input
                  type="radio"
                  name="advanced-date-mode"
                  value="range"
                  checked={draft.dateMode === "range"}
                  onChange={() => setDraft((current) => ({ ...current, dateMode: "range" }))}
                />
                טווח תאריכים
              </label>
              <label>
                <input
                  type="radio"
                  name="advanced-date-mode"
                  value="months"
                  checked={draft.dateMode === "months"}
                  onChange={() => setDraft((current) => ({ ...current, dateMode: "months" }))}
                />
                חודשים אחורה
              </label>
            </div>
            {draft.dateMode === "range" && (
              <div className="advanced-search-fields two-columns">
                <label>
                  מתאריך
                  <input
                    type="date"
                    value={draft.dateFrom}
                    onChange={(event) => {
                      const nextFrom = event.target.value;
                      setDraft((current) => ({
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
                    value={draft.dateTo}
                    min={draft.dateFrom || undefined}
                    onChange={(event) => setDraft((current) => ({ ...current, dateTo: event.target.value }))}
                  />
                </label>
              </div>
            )}
            {draft.dateMode === "months" && (
              <label>
                מספר חודשים אחורה
                <input
                  type="number"
                  inputMode="numeric"
                  min="1"
                  max="120"
                  step="1"
                  value={draft.monthsBack}
                  placeholder="לדוגמה: 3"
                  onChange={(event) => setDraft((current) => ({ ...current, monthsBack: event.target.value }))}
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
                  value={draft.minAmount}
                  placeholder="0"
                  onChange={(event) => setDraft((current) => ({ ...current, minAmount: event.target.value }))}
                />
              </label>
              <label>
                סכום מקסימלי
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  value={draft.maxAmount}
                  placeholder="ללא הגבלה"
                  onChange={(event) => setDraft((current) => ({ ...current, maxAmount: event.target.value }))}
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
                value={saveName}
                onChange={(event) => setSaveName(event.target.value)}
                placeholder="שם לחיפוש (למשל: נסיעת עבודה)"
                aria-label="שם לחיפוש השמור"
              />
              <button
                type="button"
                className={`transaction-note-icon-btn save ${saveName.trim() ? "dirty" : ""}`}
                disabled={!saveName.trim()}
                aria-label="שמירת חיפוש"
                title="שמירת חיפוש והחלה"
                onClick={() => onSaveAndApply(saveName, normalizeAdvancedSearch(draft))}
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
              onClick={() => setDraft({ ...EMPTY_ADVANCED_SEARCH })}
            >
              ניקוי
            </button>
            <button type="button" className="table-toggle" onClick={onClose}>
              ביטול
            </button>
            <button type="submit" className="table-toggle primary-action">החלת סינון</button>
          </div>
        </form>
      </section>
    </div>
  );
}
