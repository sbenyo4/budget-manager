import type { Transaction } from "../types";
import { isSavings } from "../logic/flows";
import { isTodayIso } from "./format";

export function transactionHighlightClass(
  tx: Transaction,
  mediumHighlightThreshold = 400,
  highHighlightThreshold = 1000
): string {
  const isPositive = tx.type === "income";
  const isSecurityMovement = isSavings(tx);
  const isExpense = !isPositive && !isSecurityMovement;
  const isVeryLarge = isExpense && highHighlightThreshold > 0 && tx.amount >= highHighlightThreshold;
  const isLarge = isExpense && !isVeryLarge && mediumHighlightThreshold > 0 && tx.amount >= mediumHighlightThreshold;
  return [
    isTodayIso(tx.date) ? "today-transaction" : "",
    isPositive ? "positive-transaction" : "",
    isSecurityMovement ? "securities-transaction" : "",
    isVeryLarge ? "very-large-transaction" : "",
    isLarge ? "large-transaction" : "",
  ]
    .filter(Boolean)
    .join(" ");
}
