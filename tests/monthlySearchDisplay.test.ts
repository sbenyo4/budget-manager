import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyPreferences } from "../src/api/preferences";
import {
  MonthlyView,
  accountMovementsForDisplay,
  pendingTransactionMatchesSearch,
  sortTransactionsByDisplayedDate,
  transactionMatchesAdvancedSearch,
  transactionForDisplayedDebitDetails,
} from "../src/components/MonthlyView";
import { formatSignedILS } from "../src/components/format";
import type { Transaction } from "../src/types";

const monthlyViewSource = readFileSync(new URL("../src/components/MonthlyView.tsx", import.meta.url), "utf8");

const aggregateDebit: Transaction = {
  id: "debit-5961",
  date: "2026-07-10",
  merchant: "aggregate card debit",
  amount: 584.12,
  categoryMain: "INCOMES_EXPENSES",
  categorySub: "CREDIT_CARD_CHECKING",
  source: "bank",
};

const matchedPurchase: Transaction = {
  id: "free-tv",
  date: "2026-07-09",
  billingDate: "2026-08-10",
  merchant: "Free TV",
  amount: 29.9,
  categoryMain: "HOUSEHOLD",
  categorySub: "TV",
  source: "card",
};

test("a single matching card detail replaces the aggregate debit in the displayed row", () => {
  assert.equal(transactionForDisplayedDebitDetails(aggregateDebit, [matchedPurchase]), matchedPurchase);
  assert.equal(transactionForDisplayedDebitDetails(aggregateDebit, [matchedPurchase]).amount, 29.9);
  assert.equal(transactionForDisplayedDebitDetails(aggregateDebit, [matchedPurchase]).date, "2026-07-09");
});

test("multiple matching card details keep the aggregate row for expansion", () => {
  assert.equal(transactionForDisplayedDebitDetails(aggregateDebit, [matchedPurchase, { ...matchedPurchase, id: "other" }]), aggregateDebit);
});

test("a single matched card transaction supplies every displayed row value", () => {
  assert.match(monthlyViewSource, /new Date\(`\$\{displayTx\.date\}T00:00:00`\)/);
  assert.match(monthlyViewSource, /transactionHighlightClass\(displayTx, mediumHighlightThreshold, highHighlightThreshold\)/);
  assert.match(monthlyViewSource, /className=\{`num \$\{displayTx\.type === "income"/);
  assert.match(monthlyViewSource, /formatSignedILS\(displayTx\.amount,/);
});

test("formatSignedILS places the sign on the left of the number before the currency symbol", () => {
  assert.equal(formatSignedILS(506.54, "expense"), "\u200f\u200e-506.54\u00a0\u200f₪");
  assert.equal(formatSignedILS(506.54, "income"), "\u200f\u200e+506.54\u00a0\u200f₪");
});

test("free search matches future charges by their visible transaction fields", () => {
  assert.equal(pendingTransactionMatchesSearch(matchedPurchase, "free tv"), true);
  assert.equal(pendingTransactionMatchesSearch(matchedPurchase, "משק בית", "HOUSEHOLD_&_SERVICES"), true);
  assert.equal(pendingTransactionMatchesSearch({ ...matchedPurchase, cardLast4: "1234" }, "כרטיס 1234"), true);
  assert.equal(pendingTransactionMatchesSearch(matchedPurchase, "10.8.26"), true);
  assert.equal(pendingTransactionMatchesSearch(matchedPurchase, "29.9"), true);
  assert.equal(pendingTransactionMatchesSearch(matchedPurchase, "עסקה אחרת"), false);
});

test("advanced search applies date and amount ranges inclusively", () => {
  const filters = {
    dateMode: "range" as const,
    dateFrom: "2026-07-01",
    dateTo: "2026-07-31",
    monthsBack: "",
    minAmount: "25",
    maxAmount: "30",
  };

  assert.equal(transactionMatchesAdvancedSearch(matchedPurchase, filters, "2026-10-17"), true);
  assert.equal(transactionMatchesAdvancedSearch({ ...matchedPurchase, date: "2026-06-30" }, filters, "2026-10-17"), false);
  assert.equal(transactionMatchesAdvancedSearch({ ...matchedPurchase, amount: 30.01 }, filters, "2026-10-17"), false);
});

test("months-back search is clamped to the same calendar day and excludes future transactions", () => {
  const filters = {
    dateMode: "months" as const,
    dateFrom: "",
    dateTo: "",
    monthsBack: "3",
    minAmount: "",
    maxAmount: "",
  };

  assert.equal(transactionMatchesAdvancedSearch({ ...matchedPurchase, date: "2026-07-17" }, filters, "2026-10-17"), true);
  assert.equal(transactionMatchesAdvancedSearch({ ...matchedPurchase, date: "2026-07-16" }, filters, "2026-10-17"), false);
  assert.equal(transactionMatchesAdvancedSearch({ ...matchedPurchase, date: "2026-10-18" }, filters, "2026-10-17"), false);
});

test("future-charge filtering is activated only while its details are open", () => {
  assert.match(monthlyViewSource, /if \(!pendingDetailsOpen \|\| !hasAnySearch\) return groupsForMonth/);
  assert.match(monthlyViewSource, /visibleProviderPendingGroups/);
});

test("rows are sorted by the date the table actually displays", () => {
  const newerBankMovement: Transaction = {
    ...aggregateDebit,
    id: "bank-transfer",
    date: "2026-08-25",
    merchant: "bank transfer",
    categorySub: "BANK_TRANSFER",
  };
  const laterCardDebitWithOlderDisplayedPurchase: Transaction = {
    ...aggregateDebit,
    id: "card-debit",
    date: "2026-08-26",
  };
  const olderDisplayedPurchase: Transaction = {
    ...matchedPurchase,
    id: "purchase",
    date: "2026-08-21",
    billingDate: "2026-08-26",
  };

  const sorted = sortTransactionsByDisplayedDate(
    [laterCardDebitWithOlderDisplayedPurchase, newerBankMovement],
    (tx) => tx.id === laterCardDebitWithOlderDisplayedPurchase.id ? [olderDisplayedPurchase] : []
  );

  assert.deepEqual(sorted.map((tx) => tx.id), ["bank-transfer", "card-debit"]);
});

test("aggregate debits with multiple displayed details stay sorted by their debit date", () => {
  const aggregateWithTwoDetails: Transaction = { ...aggregateDebit, id: "card-debit", date: "2026-08-26" };
  const olderBankMovement: Transaction = { ...aggregateDebit, id: "bank-transfer", date: "2026-08-25" };
  const secondPurchase: Transaction = { ...matchedPurchase, id: "second-purchase", date: "2026-08-20" };

  const sorted = sortTransactionsByDisplayedDate(
    [olderBankMovement, aggregateWithTwoDetails],
    (tx) => tx.id === aggregateWithTwoDetails.id ? [matchedPurchase, secondPurchase] : []
  );

  assert.deepEqual(sorted.map((tx) => tx.id), ["card-debit", "bank-transfer"]);
});

test("a pending bank movement reflected in the balance is appended and shown as executed but unbooked", () => {
  const pendingMovement: Transaction = {
    ...aggregateDebit,
    id: "pending-securities",
    date: "2026-09-03",
    merchant: "ני\"ע-קניה",
    amount: 19_999.01,
    status: "PENDING",
  };

  assert.deepEqual(
    accountMovementsForDisplay([aggregateDebit], [pendingMovement]).map((transaction) => transaction.id),
    [aggregateDebit.id, pendingMovement.id]
  );
  assert.equal(accountMovementsForDisplay([pendingMovement], [pendingMovement]).length, 1);
  assert.doesNotMatch(monthlyViewSource, /balance-reconciliation-title/);
  assert.match(monthlyViewSource, /בוצעה · טרם נרשמה/);
  assert.match(monthlyViewSource, /pending-bank-row/);
});

test("the incident renders as a marked future row without changing the booked period totals", () => {
  const incidentTransactions: Transaction[] = [
    { ...aggregateDebit, categorySub: "OTHER", id: "salary", date: "2026-08-31", merchant: "משכורת", amount: 31_040.18, type: "income", status: "BOOKED" },
    { ...aggregateDebit, categorySub: "OTHER", id: "fee-1", date: "2026-09-01", merchant: "עמלה", amount: 6.75, type: "expense", status: "BOOKED" },
    { ...aggregateDebit, categorySub: "OTHER", id: "fee-2", date: "2026-09-01", merchant: "עמלה", amount: 9, type: "expense", status: "BOOKED" },
    { ...aggregateDebit, categorySub: "SECURITIES", id: "securities", date: "2026-09-03", merchant: "ני\"ע-קניה", amount: 19_999.01, type: "expense", status: "PENDING" },
  ];
  const markup = renderToStaticMarkup(createElement(MonthlyView, {
    transactions: incidentTransactions,
    periods: [{ key: "incident", label: "בדיקה", from: "2026-08-31", to: "2026-09-02", salaryBased: true }],
    bankBalance: { balance: 14_507.76, date: "2026-09-02", bookedBalance: 34_506.77, bookedDate: "2026-09-01" },
    preferences: emptyPreferences,
    onPreferencesChange: () => undefined,
  }));

  assert.match(markup, /ני&quot;ע-קניה/);
  assert.match(markup, /19,999\.01/);
  assert.match(markup, /בוצעה · טרם נרשמה/);
  assert.doesNotMatch(markup, /אירוע עתידי · ממתינה/);
  assert.match(markup, /31,040\.18/);
  assert.match(markup, /יצא מהחשבון[\s\S]*?16/);
  assert.doesNotMatch(markup, /התאמת יתרת הבנק/);
});
