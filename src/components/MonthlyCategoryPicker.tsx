import { memo, useEffect, useState } from "react";
import type { Transaction } from "../types";

export const MonthlyCategoryPicker = memo(function MonthlyCategoryPicker({
  transaction,
  value,
  options,
  onChange,
}: {
  transaction: Transaction;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (transaction: Transaction, category: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [optimisticValue, setOptimisticValue] = useState(value);
  useEffect(() => setOptimisticValue(value), [value]);
  const isKnown = !optimisticValue || options.some((option) => option.value === optimisticValue);

  return (
    <span
      className="monthly-category-picker"
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <select
        value={isCreating || !isKnown ? "__new" : optimisticValue}
        onChange={(event) => {
          const next = event.target.value;
          if (next === "__new") {
            setDraft("");
            setIsCreating(true);
            return;
          }
          setOptimisticValue(next);
          setIsCreating(false);
          onChange(transaction, next);
        }}
        aria-label="בחירת קטגוריה לעסקה"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        <option value="__new">קטגוריה חדשה...</option>
      </select>
      {(isCreating || !isKnown) && (
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (draft.trim()) {
              setOptimisticValue(draft.trim());
              onChange(transaction, draft);
              setIsCreating(false);
            }
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && draft.trim()) {
              setOptimisticValue(draft.trim());
              onChange(transaction, draft);
              setIsCreating(false);
            }
          }}
          placeholder="שם קטגוריה"
          aria-label="שם קטגוריה חדשה"
        />
      )}
    </span>
  );
});
