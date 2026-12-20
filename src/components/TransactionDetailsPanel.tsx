import { useEffect, useRef, useState } from "react";
import type { Transaction } from "../types";
import type { MerchantDetails } from "../api/merchantDetails";
import { displaySubLabel } from "../logic/categoryNames";
import { categoryLabel } from "../logic/categoryOverrides";
import { formatILS } from "./format";

export interface MerchantLookupState {
  loading: boolean;
  details?: MerchantDetails | null;
  error?: string;
}

export function hasContactMethod(details: Transaction["merchantDetails"]): boolean {
  return Boolean(details?.phone || details?.email || details?.supportUrl);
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

function isUnchargedCardFee(transaction: Transaction): boolean {
  return Boolean(transaction.notCharged && transaction.categorySub === "CARD_FEES");
}

function installmentSummary(tx: Transaction): string | null {
  if (tx.installment?.monthlyAmountPending) {
    return "עסקת תשלומים · החיוב החודשי טרם דווח";
  }
  if (!tx.installment?.total || tx.installment.total <= 1) return null;
  const number = tx.installment.number ? `${tx.installment.number}/` : "";
  const original = tx.originalAmount ? ` · מקור: ${formatILS(tx.originalAmount)}` : "";
  return `תשלום ${number}${tx.installment.total}${original}`;
}

export function NoteIcon() {
  return (
    <svg className="transaction-note-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M5 4h14a1 1 0 0 1 1 1v10.5L15.5 20H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z" />
      <path d="M15 20v-4.5a.5.5 0 0 1 .5-.5H20" />
      <path d="M8 9h8" />
      <path d="M8 13h5" />
    </svg>
  );
}

export function SaveNoteIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M5 12.5 9.5 17 19 7.5" />
    </svg>
  );
}

export function BookmarkIcon() {
  return (
    <svg className="saved-search-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M6 4h12a1 1 0 0 1 1 1v15l-7-4.5L5 20V5a1 1 0 0 1 1-1Z" />
    </svg>
  );
}

export function DeleteNoteIcon() {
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

export function TransactionDetailsPanel({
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
  const installment = installmentSummary(transaction);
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
