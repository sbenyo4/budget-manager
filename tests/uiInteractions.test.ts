import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { JSDOM } from "jsdom";
import { emptyPreferences } from "../src/api/preferences.ts";
import { MonthlyView } from "../src/components/MonthlyView.tsx";
import { AIAnalysisView } from "../src/components/AIAnalysisView.tsx";
import { NotificationsModal } from "../src/components/NotificationsModal.tsx";
import { AdvancedSearchModal, EMPTY_ADVANCED_SEARCH } from "../src/components/AdvancedSearchModal.tsx";
import { transactionHighlightClass } from "../src/components/transactionHighlight.ts";
import { canonicalWatchedMerchant, detectPopupAlerts, suggestMerchantsFromHistory } from "../src/logic/popupAlerts.ts";
import { buildTopMerchants } from "../src/logic/topMerchants.ts";
import { TopMerchantsPanel } from "../src/components/TopMerchantsPanel.tsx";
import type { Transaction } from "../src/types.ts";

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost:5175/",
  });
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    HTMLElement: globalThis.HTMLElement,
    Node: globalThis.Node,
    MutationObserver: globalThis.MutationObserver,
  };
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: dom.window },
    document: { configurable: true, value: dom.window.document },
    navigator: { configurable: true, value: dom.window.navigator },
    HTMLElement: { configurable: true, value: dom.window.HTMLElement },
    Node: { configurable: true, value: dom.window.Node },
    MutationObserver: { configurable: true, value: dom.window.MutationObserver },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, writable: true, value: true },
  });
  return () => {
    dom.window.close();
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: previous.window },
      document: { configurable: true, value: previous.document },
      navigator: { configurable: true, value: previous.navigator },
      HTMLElement: { configurable: true, value: previous.HTMLElement },
      Node: { configurable: true, value: previous.Node },
      MutationObserver: { configurable: true, value: previous.MutationObserver },
    });
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  };
}

function futureCharge(id: string, merchant: string, amount: number, cardLast4: string): Transaction {
  return {
    id,
    date: "2026-09-10",
    billingDate: "2026-10-10",
    merchant,
    amount,
    status: "BOOKED",
    source: "card",
    type: "expense",
    cardLast4,
    categoryMain: "HOUSEHOLD_&_SERVICES",
    categorySub: "TV",
  };
}

test("the monthly search filters future charges only after their panel is opened", async () => {
  const restoreDom = installDom();
  const { cleanup, render } = await import("@testing-library/react");
  const userEvent = (await import("@testing-library/user-event")).default;
  const user = userEvent.setup({ document: globalThis.document });

  try {
    const view = render(createElement(MonthlyView, {
      transactions: [
        futureCharge("future-streaming", "Future Streaming", 29.9, "1234"),
        futureCharge("future-grocery", "Future Grocery", 81.4, "5678"),
      ],
      periods: [{ key: "sep", label: "ספטמבר", from: "2026-09-01", to: "2026-09-30", salaryBased: true }],
      bankBalance: null,
      preferences: emptyPreferences,
      onPreferencesChange: () => undefined,
    }));

    assert.equal(view.queryByText("Future Streaming"), null);
    assert.equal(view.queryByText("Future Grocery"), null);

    await user.click(view.getByRole("button", { name: /חיובים עתידיים מאושרים/ }));
    assert.ok(view.getByText("Future Streaming"));
    assert.ok(view.getByText("Future Grocery"));

    await user.type(view.getByRole("searchbox", { name: /חיפוש/ }), "Streaming");
    const visibleMerchants = Array.from(view.container.querySelectorAll(".pending-card-merchant"))
      .map((element) => element.textContent?.trim());
    assert.deepEqual(visibleMerchants, ["Future Streaming"]);
    assert.equal(view.queryByText("Future Grocery"), null);
  } finally {
    cleanup();
    restoreDom();
  }
});

test("advanced search intersects free text, date, and amount across periods", async () => {
  const restoreDom = installDom();
  const { cleanup, fireEvent, render } = await import("@testing-library/react");
  const userEvent = (await import("@testing-library/user-event")).default;
  const user = userEvent.setup({ document: globalThis.document });
  const bankTransaction = (id: string, date: string, merchant: string, amount: number): Transaction => ({
    id,
    date,
    merchant,
    amount,
    status: "BOOKED",
    source: "bank",
    type: "expense",
    categoryMain: "HOUSEHOLD_&_SERVICES",
    categorySub: "OTHER",
  });

  try {
    const view = render(createElement(MonthlyView, {
      transactions: [
        bankTransaction("july-match", "2026-07-15", "Coffee history", 25),
        bankTransaction("july-pricey", "2026-07-16", "Coffee expensive", 80),
        bankTransaction("september", "2026-09-10", "Coffee current", 25),
      ],
      periods: [{ key: "sep", label: "ספטמבר", from: "2026-09-01", to: "2026-09-30", salaryBased: true }],
      bankBalance: null,
      preferences: emptyPreferences,
      onPreferencesChange: () => undefined,
    }));

    await user.type(view.getByRole("searchbox", { name: /חיפוש/ }), "Coffee");
    await user.click(view.getByRole("button", { name: "סינון חיפוש מתקדם" }));
    assert.ok(view.getByRole("dialog", { name: "סינון חיפוש" }));
    await user.click(view.getByRole("radio", { name: "טווח תאריכים" }));

    fireEvent.change(view.getByLabelText("מתאריך"), { target: { value: "2026-07-01" } });
    assert.equal((view.getByLabelText("עד תאריך") as HTMLInputElement).value, "2026-07-01");
    fireEvent.change(view.getByLabelText("עד תאריך"), { target: { value: "2026-07-31" } });
    fireEvent.change(view.getByLabelText("סכום מקסימלי"), { target: { value: "30" } });
    await user.click(view.getByRole("button", { name: "החלת סינון" }));

    const visibleRows = Array.from(view.container.querySelectorAll(".tx-table tbody tr"))
      .map((row) => row.textContent ?? "")
      .join("\n");
    assert.match(visibleRows, /Coffee history/);
    assert.doesNotMatch(visibleRows, /Coffee expensive/);
    assert.doesNotMatch(visibleRows, /Coffee current/);
  } finally {
    cleanup();
    restoreDom();
  }
});

test("an AI response for an old selection cannot replace the active selection's result", async () => {
  const restoreDom = installDom();
  const originalFetch = globalThis.fetch;
  const { act, cleanup, render, waitFor } = await import("@testing-library/react");
  const userEvent = (await import("@testing-library/user-event")).default;
  const user = userEvent.setup({ document: globalThis.document });
  let resolveManual: ((response: Response) => void) | undefined;
  let manualStarted: (() => void) | undefined;
  const manualRequestStarted = new Promise<void>((resolve) => {
    manualStarted = resolve;
  });

  globalThis.fetch = async (_input, init) => {
    const payload = JSON.parse(String(init?.body ?? "{}")) as { cacheOnly?: boolean };
    if (payload.cacheOnly) {
      return new Response(JSON.stringify({ result: null, cached: false, updatedAt: null }), { status: 200 });
    }
    manualStarted?.();
    return new Promise<Response>((resolve) => {
      resolveManual = resolve;
    });
  };

  try {
    const view = render(createElement(AIAnalysisView, {
      transactions: [
        { ...futureCharge("sep", "September expense", 100, "1234"), source: "bank", date: "2026-09-10", billingDate: undefined },
        { ...futureCharge("aug", "August expense", 100, "1234"), source: "bank", date: "2026-08-10", billingDate: undefined },
      ],
      periods: [
        { key: "sep", label: "September", from: "2026-09-01", to: "2026-09-30", salaryBased: false },
        { key: "aug", label: "August", from: "2026-08-01", to: "2026-08-31", salaryBased: false },
      ],
      preferences: emptyPreferences,
    }));

    const runButton = await view.findByRole("button", { name: /AI/ });
    await waitFor(() => assert.equal((runButton as HTMLButtonElement).disabled, false));
    await user.click(runButton);
    await manualRequestStarted;
    await user.selectOptions(view.container.querySelector("#ai-month-select") as HTMLSelectElement, "aug");
    await act(async () => {
      resolveManual?.(new Response(JSON.stringify({
        result: { score: 1, summary: "STALE RESULT", strengths: [], risks: [], recommendations: [] },
        cached: false,
        updatedAt: "2026-09-15T00:00:00.000Z",
      }), { status: 200 }));
      await Promise.resolve();
    });

    assert.equal(view.queryByText("STALE RESULT"), null);
    await waitFor(() => assert.equal((view.getByRole("button", { name: /AI/ }) as HTMLButtonElement).disabled, false));
  } finally {
    globalThis.fetch = originalFetch;
    cleanup();
    restoreDom();
  }
});

test("a user can add, search, and delete a personal note inside transaction details", async () => {
  const restoreDom = installDom();
  const originalFetch = globalThis.fetch;
  const { cleanup, render } = await import("@testing-library/react");
  const userEvent = (await import("@testing-library/user-event")).default;
  const user = userEvent.setup({ document: globalThis.document });
  globalThis.fetch = async () => new Response(JSON.stringify({ details: null, cached: false }), { status: 200 });

  const transactions: Transaction[] = [
    {
      id: "tx-spark",
      date: "2026-09-10",
      merchant: "SPARK 800-4357435 US",
      amount: 506.54,
      status: "BOOKED",
      source: "bank",
      type: "expense",
      categoryMain: "LEISURE",
      categorySub: "OTHER",
    },
    {
      id: "tx-other",
      date: "2026-09-11",
      merchant: "Supermarket",
      amount: 120,
      status: "BOOKED",
      source: "bank",
      type: "expense",
      categoryMain: "GROCERIES",
      categorySub: "SUPERMARKET",
    },
  ];
  const periods = [{ key: "sep", label: "ספטמבר", from: "2026-09-01", to: "2026-09-30", salaryBased: true }];

  try {
    let currentPreferences = { ...emptyPreferences };
    const view = render(createElement(MonthlyView, {
      transactions,
      periods,
      bankBalance: null,
      preferences: currentPreferences,
      onPreferencesChange: (next) => {
        currentPreferences = next;
        view.rerender(createElement(MonthlyView, {
          transactions,
          periods,
          bankBalance: null,
          preferences: currentPreferences,
          onPreferencesChange: (updated) => {
            currentPreferences = updated;
          },
        }));
      },
    }));

    const infoButtons = view.getAllByRole("button", { name: "פתיחת פרטי העסקה ובית העסק" });
    await user.click(infoButtons[1]);

    const noteInput = view.getByLabelText("הערה אישית לעסקה");
    await user.type(noteInput, "מנוי תוכנה לעבודה");
    await user.click(view.getByRole("button", { name: "שמירת הערה" }));

    assert.equal(currentPreferences.transactionNotes["tx-spark"], "מנוי תוכנה לעבודה");
    assert.ok(view.getByRole("button", { name: "הערה לעסקה: מנוי תוכנה לעבודה" }));

    await user.type(view.getByRole("searchbox", { name: /חיפוש/ }), "תוכנה");
    assert.ok(view.getAllByText("SPARK 800-4357435 US").length > 0);
    assert.equal(view.queryByText("Supermarket"), null);

    await user.click(view.getByRole("button", { name: "מחיקת הערה" }));
    assert.equal(currentPreferences.transactionNotes["tx-spark"], undefined);
  } finally {
    globalThis.fetch = originalFetch;
    cleanup();
    restoreDom();
  }
});

test("transactionHighlightClass applies two-level expense highlights at 400 and 1000", () => {
  const base: Transaction = {
    id: "tx-1",
    date: "2026-01-10",
    merchant: "Shop",
    amount: 399,
    status: "BOOKED",
    source: "card",
    type: "expense",
    categoryMain: "SHOPPING",
    categorySub: "OTHER",
  };

  assert.equal(transactionHighlightClass(base, 400, 1000), "");
  assert.equal(transactionHighlightClass({ ...base, amount: 400 }, 400, 1000), "large-transaction");
  assert.equal(transactionHighlightClass({ ...base, amount: 999.99 }, 400, 1000), "large-transaction");
  assert.equal(transactionHighlightClass({ ...base, amount: 1000 }, 400, 1000), "very-large-transaction");
  assert.equal(transactionHighlightClass({ ...base, amount: 2500, type: "income" }, 400, 1000), "positive-transaction");
});

test("a user can save, select, and delete saved searches across any filter combination", async () => {
  const restoreDom = installDom();
  const { cleanup, fireEvent, render } = await import("@testing-library/react");
  const userEvent = (await import("@testing-library/user-event")).default;
  const user = userEvent.setup({ document: globalThis.document });
  const bankTx = (id: string, date: string, merchant: string, amount: number): Transaction => ({
    id,
    date,
    merchant,
    amount,
    status: "BOOKED",
    source: "bank",
    type: "expense",
    categoryMain: "LEISURE",
    categorySub: "OTHER",
  });
  const transactions = [
    bankTx("trip-hotel", "2026-07-10", "Hilton Spark", 520),
    bankTx("trip-snack", "2026-07-12", "Corner Cafe", 25),
    bankTx("sep-home", "2026-09-10", "Home Store", 520),
  ];
  const periods = [{ key: "sep", label: "ספטמבר", from: "2026-09-01", to: "2026-09-30", salaryBased: true }];

  try {
    let currentPreferences = { ...emptyPreferences };
    const rerenderWith = (next: typeof emptyPreferences) => {
      currentPreferences = next;
      view.rerender(createElement(MonthlyView, {
        transactions,
        periods,
        bankBalance: null,
        preferences: currentPreferences,
        onPreferencesChange: rerenderWith,
      }));
    };
    const view = render(createElement(MonthlyView, {
      transactions,
      periods,
      bankBalance: null,
      preferences: currentPreferences,
      onPreferencesChange: rerenderWith,
    }));

    await user.click(view.getByRole("button", { name: "סינון חיפוש מתקדם" }));
    await user.click(view.getByRole("radio", { name: "טווח תאריכים" }));
    fireEvent.change(view.getByLabelText("מתאריך"), { target: { value: "2026-07-01" } });
    fireEvent.change(view.getByLabelText("עד תאריך"), { target: { value: "2026-07-31" } });
    fireEvent.change(view.getByLabelText("סכום מינימלי"), { target: { value: "400" } });
    await user.type(view.getByLabelText("שם לחיפוש השמור"), "נסיעת עבודה");
    await user.click(view.getByRole("button", { name: "שמירת חיפוש" }));

    assert.equal(currentPreferences.savedSearches.length, 1);
    assert.equal(currentPreferences.savedSearches[0].name, "נסיעת עבודה");
    assert.ok(view.getByText("Hilton Spark"));
    assert.equal(view.queryByText("Corner Cafe"), null);
    assert.equal(view.queryByText("Home Store"), null);

    await user.click(view.getByRole("button", { name: /ניקוי סינון/ }));
    assert.ok(view.getAllByText("Home Store").length > 0);

    await user.click(view.getByRole("button", { name: "נסיעת עבודה" }));
    assert.ok(view.getByText("Hilton Spark"));
    assert.equal(view.queryByText("Home Store"), null);

    await user.click(view.getByRole("button", { name: "מחיקת חיפוש שמור נסיעת עבודה" }));
    assert.equal(currentPreferences.savedSearches.length, 0);
  } finally {
    cleanup();
    restoreDom();
  }
});

test("the bank outflow tile breaks down total outflow into non-securities and securities", async () => {
  const restoreDom = installDom();
  const { cleanup, render } = await import("@testing-library/react");
  const transactions: Transaction[] = [
    {
      id: "rent",
      date: "2026-09-05",
      merchant: "Rent",
      amount: 5000,
      status: "BOOKED",
      source: "bank",
      type: "expense",
      categoryMain: "HOUSING",
      categorySub: "RENT",
    },
    {
      id: "etf-buy",
      date: "2026-09-10",
      merchant: "S&P 500 ETF",
      amount: 3000,
      status: "BOOKED",
      source: "bank",
      type: "expense",
      categoryMain: "TRADING",
      categorySub: "SECURITIES",
    },
  ];
  const periods = [{ key: "sep", label: "ספטמבר", from: "2026-09-01", to: "2026-09-30", salaryBased: true }];

  try {
    const view = render(createElement(MonthlyView, {
      transactions,
      periods,
      bankBalance: null,
      preferences: emptyPreferences,
      onPreferencesChange: () => undefined,
    }));

    const outflowTile = view.getByText("יצא מהחשבון").closest(".stat-tile");
    assert.ok(outflowTile);
    const text = outflowTile.textContent ?? "";
    assert.match(text, /8,000/);
    assert.match(text, /ללא ני״ע:.*5,000/);
    assert.match(text, /ני״ע:.*3,000/);
  } finally {
    cleanup();
    restoreDom();
  }
});

test("a user can flag transactions to handle, view all flagged items across periods, and clear them", async () => {
  const restoreDom = installDom();
  const { cleanup, render } = await import("@testing-library/react");
  const userEvent = (await import("@testing-library/user-event")).default;
  const user = userEvent.setup({ document: globalThis.document });
  const bankTx = (id: string, date: string, merchant: string, amount: number): Transaction => ({
    id,
    date,
    merchant,
    amount,
    status: "BOOKED",
    source: "bank",
    type: "expense",
    categoryMain: "LEISURE",
    categorySub: "OTHER",
  });
  const transactions = [
    bankTx("july-flagged", "2026-07-10", "Old Dispute", 450),
    bankTx("sep-to-flag", "2026-09-12", "Check Subscription", 120),
    bankTx("sep-clean", "2026-09-15", "Normal Grocery", 80),
  ];
  const periods = [{ key: "sep", label: "ספטמבר", from: "2026-09-01", to: "2026-09-30", salaryBased: true }];

  try {
    let currentPreferences = { ...emptyPreferences, todoTransactionIds: ["july-flagged"] };
    const rerenderWith = (next: typeof emptyPreferences) => {
      currentPreferences = next;
      view.rerender(createElement(MonthlyView, {
        transactions,
        periods,
        bankBalance: null,
        preferences: currentPreferences,
        onPreferencesChange: rerenderWith,
      }));
    };
    const view = render(createElement(MonthlyView, {
      transactions,
      periods,
      bankBalance: null,
      preferences: currentPreferences,
      onPreferencesChange: rerenderWith,
    }));

    const flagButtons = view.getAllByRole("button", { name: "סימון העסקה לטיפול" });
    await user.click(flagButtons[1]);
    assert.deepEqual(currentPreferences.todoTransactionIds, ["july-flagged", "sep-to-flag"]);

    await user.click(view.getByRole("button", { name: /^לטיפול/ }));
    assert.ok(view.getAllByText("Old Dispute").length > 0);
    assert.ok(view.getAllByText("Check Subscription").length > 0);
    assert.equal(view.queryByText("Normal Grocery"), null);

    const unflagButtons = view.getAllByRole("button", { name: "הסרת סימון לטיפול" });
    await user.click(unflagButtons[0]);
    assert.deepEqual(currentPreferences.todoTransactionIds, ["july-flagged"]);
    assert.equal(view.queryByText("Check Subscription"), null);
    assert.ok(view.getAllByText("Old Dispute").length > 0);
  } finally {
    cleanup();
    restoreDom();
  }
});

test("the transactions header summarizes and filters level 1 and level 2 highlighted expenses", async () => {
  const restoreDom = installDom();
  const { cleanup, render } = await import("@testing-library/react");
  const userEvent = (await import("@testing-library/user-event")).default;
  const user = userEvent.setup({ document: globalThis.document });
  const bankTx = (id: string, date: string, merchant: string, amount: number): Transaction => ({
    id,
    date,
    merchant,
    amount,
    status: "BOOKED",
    source: "bank",
    type: "expense",
    categoryMain: "SHOPPING",
    categorySub: "OTHER",
  });
  const transactions = [
    bankTx("small", "2026-09-05", "Small Cafe", 100),
    bankTx("medium", "2026-09-10", "Medium Shoes", 500),
    bankTx("high", "2026-09-12", "High Flight", 1500),
  ];
  const periods = [{ key: "sep", label: "ספטמבר", from: "2026-09-01", to: "2026-09-30", salaryBased: true }];

  try {
    const view = render(createElement(MonthlyView, {
      transactions,
      periods,
      bankBalance: null,
      preferences: emptyPreferences,
      onPreferencesChange: () => undefined,
    }));

    const level1Btn = view.getByRole("button", { name: /400.*1,000/ });
    const level2Btn = view.getByRole("button", { name: /מעל.*1,000/ });
    assert.match(level1Btn.textContent ?? "", /1/);
    assert.match(level1Btn.textContent ?? "", /500/);
    assert.match(level2Btn.textContent ?? "", /1/);
    assert.match(level2Btn.textContent ?? "", /1,500/);

    await user.click(level1Btn);
    assert.equal(view.queryByText("Small Cafe"), null);
    assert.ok(view.getAllByText("Medium Shoes").length > 0);
    assert.equal(view.queryByText("High Flight"), null);

    await user.click(level2Btn);
    assert.equal(view.queryByText("Small Cafe"), null);
    assert.equal(view.queryByText("Medium Shoes"), null);
    assert.ok(view.getAllByText("High Flight").length > 0);
  } finally {
    cleanup();
    restoreDom();
  }
});

test("the new transactions button filters only merchants that never appeared before the current period", async () => {
  const restoreDom = installDom();
  const { cleanup, render } = await import("@testing-library/react");
  const userEvent = (await import("@testing-library/user-event")).default;
  const user = userEvent.setup({ document: globalThis.document });
  const bankTx = (id: string, date: string, merchant: string, amount: number): Transaction => ({
    id,
    date,
    merchant,
    amount,
    status: "BOOKED",
    source: "bank",
    type: "expense",
    categoryMain: "SHOPPING",
    categorySub: "OTHER",
  });
  const transactions: Transaction[] = [
    bankTx("aug-repeat", "2026-08-10", "ניצת הדובדבן ת\"א", 150),
    bankTx("sep-repeat", "2026-09-10", "ניצת הדובדבן רמת גן", 180),
    bankTx("aug-carrefour", "2026-08-15", "קרפור מרקט", 210),
    bankTx("sep-carrefour", "2026-09-15", "CARREFOUR CITY", 190),
    {
      id: "sep-debit",
      date: "2026-09-10",
      merchant: "חיוב אשראי",
      amount: 220,
      status: "BOOKED",
      source: "bank",
      type: "expense",
      categoryMain: "INCOMES_EXPENSES",
      categorySub: "CREDIT_CARD_CHECKING",
      detailTransactions: [
        {
          id: "sep-brand-new",
          date: "2026-08-28",
          billingDate: "2026-09-10",
          merchant: "עמל ומעבר",
          amount: 220,
          status: "BOOKED",
          source: "card",
          type: "expense",
          categoryMain: "SHOPPING",
          categorySub: "OTHER",
        },
      ],
    },
    {
      id: "sep-brand-new",
      date: "2026-08-28",
      billingDate: "2026-09-10",
      merchant: "עמל ומעבר",
      amount: 220,
      status: "BOOKED",
      source: "card",
      type: "expense",
      categoryMain: "SHOPPING",
      categorySub: "OTHER",
    },
  ];
  const periods = [{ key: "sep", label: "ספטמבר", from: "2026-09-01", to: "2026-09-30", salaryBased: true }];

  try {
    const view = render(createElement(MonthlyView, {
      transactions,
      periods,
      bankBalance: null,
      preferences: emptyPreferences,
      onPreferencesChange: () => undefined,
    }));

    const newBtn = view.getByRole("button", { name: /^עסקאות חדשות/ });
    assert.match(newBtn.textContent ?? "", /1/);

    await user.click(newBtn);
    assert.ok(view.getAllByText("עמל ומעבר").length > 0);
    assert.equal(view.queryByText("ניצת הדובדבן רמת גן"), null);
  } finally {
    cleanup();
    restoreDom();
  }
});

test("popup alerts surface new merchants once and watched merchants on every charge, with modal management", async () => {
  const restoreDom = installDom();
  const { cleanup, render } = await import("@testing-library/react");
  const userEvent = (await import("@testing-library/user-event")).default;
  const user = userEvent.setup({ document: globalThis.document });

  const tx = (id: string, date: string, merchant: string, amount: number): Transaction => ({
    id,
    date,
    merchant,
    amount,
    status: "BOOKED",
    source: "bank",
    type: "expense",
    categoryMain: "SHOPPING",
    categorySub: "OTHER",
  });
  const periods = [{ key: "sep", label: "ספטמבר", from: "2026-09-01", to: "2026-09-30", salaryBased: true }];
  const transactions: Transaction[] = [
    tx("aug-prime", "2026-08-10", "Amazon Prime", 49),
    tx("aug-regular", "2026-08-12", "Regular Grocery", 100),
    tx("sep-prime", "2026-09-10", "Amazon Prime", 49),
    tx("sep-regular", "2026-09-12", "Regular Grocery", 120),
    tx("sep-new", "2026-09-15", "New Boutique", 310),
  ];

  const detected = detectPopupAlerts(transactions, periods, {
    watchedMerchants: ["אמזון פריים"],
    dismissedIds: [],
    today: "2026-09-20",
  });
  assert.deepEqual(
    detected.map((a) => ({ id: a.id, kind: a.kind })),
    [
      { id: "sep-prime", kind: "watched" },
      { id: "sep-new", kind: "new_merchant" },
    ]
  );

  const afterApprove = detectPopupAlerts(transactions, periods, {
    watchedMerchants: ["אמזון פריים"],
    dismissedIds: ["sep-prime", "sep-new"],
    today: "2026-09-20",
  });
  assert.equal(afterApprove.length, 0);

  const approvedIds: string[] = [];
  const restoredIds: string[] = [];
  const addedWatched: string[] = [];
  const removedWatched: string[] = [];

  try {
    const view = render(createElement(NotificationsModal, {
      alerts: detected,
      approvedAlerts: [detected[0]],
      watchedMerchants: ["אמזון פריים"],
      onApproveAlert: (id) => approvedIds.push(id),
      onApproveAllAlerts: (ids) => approvedIds.push(...ids),
      onRestoreAlert: (id) => restoredIds.push(id),
      onKeepWatchingAlert: (alert) => addedWatched.push(alert.merchant),
      onAddWatchedMerchant: (merchant) => addedWatched.push(merchant),
      onRemoveWatchedMerchant: (merchant) => removedWatched.push(merchant),
      onClose: () => undefined,
    }));

    assert.ok(view.getByText("Amazon Prime"));
    assert.ok(view.getByText("New Boutique"));

    await user.click(view.getByRole("button", { name: "המשך מעקב" }));
    assert.deepEqual(addedWatched, ["New Boutique"]);

    await user.click(view.getByRole("tab", { name: /אושרו/ }));
    await user.click(view.getByRole("button", { name: "החזר לאישור" }));
    assert.deepEqual(restoredIds, ["sep-prime"]);

    await user.click(view.getByRole("tab", { name: /במעקב קבוע/ }));
    await user.type(view.getByLabelText("שם בית עסק למעקב קבוע"), "Netflix");
    await user.click(view.getByRole("button", { name: "הוספה למעקב" }));
    assert.deepEqual(addedWatched, ["New Boutique", "Netflix"]);

    await user.click(view.getByRole("button", { name: "מחיקת אמזון פריים ממעקב" }));
    assert.deepEqual(removedWatched, ["אמזון פריים"]);
  } finally {
    cleanup();
    restoreDom();
  }
});

test("watched merchant suggestions match substrings, bilingual brands, and typos from history", () => {
  const history = [
    "Amazon Prime",
    "מלון לינק תל אביב",
    "PAYPAL *TEMU",
    'ספרינט מוטורוס בע"מ - צו',
    "CARREFOUR CITY",
    "ניצת הדובדבן רמת גן",
    "Super Pharm",
  ];
  assert.deepEqual(suggestMerchantsFromHistory("אמזון", history), ["Amazon Prime"]);
  assert.deepEqual(suggestMerchantsFromHistory("temu", history), ["PAYPAL *TEMU"]);
  assert.deepEqual(suggestMerchantsFromHistory("קרפור", history), ["CARREFOUR CITY"]);
  assert.deepEqual(suggestMerchantsFromHistory("דובדב", history), ["ניצת הדובדבן רמת גן"]);
  assert.deepEqual(suggestMerchantsFromHistory("Amzon", history), ["Amazon Prime"]);
  assert.deepEqual(suggestMerchantsFromHistory("אמזון", history, ["Amazon Prime"]), []);
});

test("canonicalWatchedMerchant strips per-charge reference codes while preserving real merchant names", () => {
  assert.equal(canonicalWatchedMerchant("AMAZON PRIME*OX0RR7JQ3"), "AMAZON PRIME");
  assert.equal(canonicalWatchedMerchant("AMAZON PRIME*V10ZP4HD3"), "AMAZON PRIME");
  assert.equal(canonicalWatchedMerchant("PAYPAL *TEMU"), "PAYPAL *TEMU");
  assert.equal(canonicalWatchedMerchant("SPARK 800-4357435"), "SPARK");
});

test("buildTopMerchants groups recurring merchants, sums totals, and supports sorting by count or total", async () => {
  const restoreDom = installDom();
  const { cleanup, render } = await import("@testing-library/react");
  const userEvent = (await import("@testing-library/user-event")).default;
  const user = userEvent.setup({ document: globalThis.document });

  const periods = [
    { key: "aug", label: "אוגוסט", from: "2026-08-01", to: "2026-08-31", salaryBased: true },
    { key: "sep", label: "ספטמבר", from: "2026-09-01", to: "2026-09-30", salaryBased: true },
  ];
  const makeTx = (id: string, date: string, merchant: string, amount: number): Transaction => ({
    id,
    date,
    merchant,
    amount,
    status: "BOOKED",
    source: "card",
    type: "expense",
    categoryMain: "SHOPPING",
    categorySub: "OTHER",
  });
  const txs = [
    makeTx("1", "2026-08-05", "AMAZON PRIME*OX0RR7JQ3", 50),
    makeTx("2", "2026-09-05", "AMAZON PRIME*V10ZP4HD3", 50),
    makeTx("3", "2026-09-12", "AMAZON PRIME*ABC12345", 50),
    makeTx("4", "2026-09-10", "IKEA", 450),
    makeTx("5", "2026-09-15", "IKEA", 450),
    makeTx("6", "2026-09-11", "Single Purchase", 900),
    makeTx("7", "2026-09-13", "Tiny Coffee", 20),
    makeTx("8", "2026-09-14", "Tiny Coffee", 25),
  ];

  const byCount = buildTopMerchants(txs, periods, "count");
  assert.equal(byCount.length, 2);
  assert.equal(byCount[0].merchant, "AMAZON PRIME");
  assert.equal(byCount[0].count, 3);
  assert.equal(byCount[0].total, 150);
  assert.equal(byCount[0].periodCount, 2);
  assert.equal(byCount[1].merchant, "IKEA");
  assert.equal(byCount[1].count, 2);
  assert.equal(byCount[1].total, 900);

  const byTotal = buildTopMerchants(txs, periods, "total");
  assert.equal(byTotal[0].merchant, "IKEA");
  assert.equal(byTotal[0].total, 900);

  let currentSort: "count" | "total" = "count";
  try {
    const view = render(
      createElement(TopMerchantsPanel, {
        merchants: byCount,
        sortBy: "count",
        onSortChange: (next) => {
          currentSort = next;
        },
      })
    );
    assert.ok(view.getByText("AMAZON PRIME"));
    await user.click(view.getByText("AMAZON PRIME"));
    assert.ok(view.getByText("AMAZON PRIME*OX0RR7JQ3"));
    await user.click(view.getByRole("button", { name: "סכום כולל" }));
    assert.equal(currentSort, "total");
  } finally {
    cleanup();
    restoreDom();
  }
});

test("open modals lock background page scroll and restore it when the last modal closes", async () => {
  const restoreDom = installDom();
  const { cleanup, render } = await import("@testing-library/react");

  try {
    assert.equal(document.documentElement.style.overflow, "");
    assert.equal(document.body.style.overflow, "");
    assert.equal(document.body.classList.contains("modal-open"), false);

    const first = render(
      createElement(NotificationsModal, {
        alerts: [],
        watchedMerchants: [],
        onApproveAlert: () => undefined,
        onApproveAllAlerts: () => undefined,
        onKeepWatchingAlert: () => undefined,
        onAddWatchedMerchant: () => undefined,
        onRemoveWatchedMerchant: () => undefined,
        onClose: () => undefined,
      })
    );

    assert.equal(document.documentElement.style.overflow, "hidden");
    assert.equal(document.body.style.overflow, "hidden");
    assert.equal(document.documentElement.classList.contains("modal-open"), true);
    assert.equal(document.body.classList.contains("modal-open"), true);

    const second = render(
      createElement(AdvancedSearchModal, {
        draft: EMPTY_ADVANCED_SEARCH,
        setDraft: () => undefined,
        saveName: "",
        setSaveName: () => undefined,
        savedSearches: [],
        isSavedSearchActive: () => false,
        savedSearchSummary: () => "",
        onApplySavedSearch: () => undefined,
        onDeleteSavedSearch: () => undefined,
        onSaveAndApply: () => undefined,
        onApply: () => undefined,
        onClose: () => undefined,
      })
    );

    first.unmount();
    assert.equal(document.documentElement.style.overflow, "hidden");
    assert.equal(document.body.style.overflow, "hidden");
    assert.equal(document.body.classList.contains("modal-open"), true);

    second.unmount();
    assert.equal(document.documentElement.style.overflow, "");
    assert.equal(document.body.style.overflow, "");
    assert.equal(document.documentElement.classList.contains("modal-open"), false);
    assert.equal(document.body.classList.contains("modal-open"), false);
  } finally {
    cleanup();
    restoreDom();
  }
});

test("modals can be dragged by their header, ignore close button drags, and re-center on double click", async () => {
  const restoreDom = installDom();
  const { cleanup, fireEvent, render } = await import("@testing-library/react");

  try {
    const view = render(
      createElement(NotificationsModal, {
        alerts: [],
        watchedMerchants: [],
        onApproveAlert: () => undefined,
        onApproveAllAlerts: () => undefined,
        onKeepWatchingAlert: () => undefined,
        onAddWatchedMerchant: () => undefined,
        onRemoveWatchedMerchant: () => undefined,
        onClose: () => undefined,
      })
    );

    const dialog = view.getByRole("dialog") as HTMLElement;
    const header = dialog.querySelector(".settings-header") as HTMLElement;
    const closeBtn = view.getByRole("button", { name: "סגירת חלון ההתראות" });

    assert.equal(dialog.style.transform, "");

    // Dragging from the close button must not start a drag
    fireEvent.pointerDown(closeBtn, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 100 });
    assert.equal(dialog.classList.contains("is-dragging"), false);

    // Dragging from the header moves the modal
    fireEvent.pointerDown(header, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 200, clientY: 100 });
    assert.equal(dialog.classList.contains("is-dragging"), true);

    fireEvent.pointerMove(window, { pointerId: 1, pointerType: "mouse", clientX: 280, clientY: 145 });
    assert.equal(dialog.style.transform, "translate3d(80px, 45px, 0)");

    fireEvent.pointerUp(window, { pointerId: 1, pointerType: "mouse", clientX: 280, clientY: 145 });
    assert.equal(dialog.classList.contains("is-dragging"), false);
    assert.equal(dialog.style.transform, "translate3d(80px, 45px, 0)");

    // Double-clicking the header resets position to center
    fireEvent.doubleClick(header);
    assert.equal(dialog.style.transform, "");
  } finally {
    cleanup();
    restoreDom();
  }
});
