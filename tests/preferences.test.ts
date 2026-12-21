import assert from "node:assert/strict";
import test from "node:test";
import { normalizePreferences, normalizePreferencesPatch } from "../server/preferences.ts";
import {
  loadPreferences,
  patchPreferences,
  singleSectionOverrideDelta,
  wereAlertApprovalsPersisted,
  wereTransactionNotesPersisted,
} from "../src/api/preferences.ts";

test("preference normalization rejects malformed nested values and impossible dates", () => {
  const normalized = normalizePreferences({
    sectionOverrides: ["not", "a", "record"] as unknown as Record<string, string>,
    oneTimeExpenses: ["valid", 42] as unknown as string[],
    fixedExpenses: ["fixed"],
    highAmountThreshold: Number.POSITIVE_INFINITY,
    highCheckingBalanceThreshold: Number.POSITIVE_INFINITY,
    householdBirthDate: "2026-02-31",
    householdAge: 999,
    householdSize: 2.5,
    autoPinLockMinutes: 0,
    autoLogoutMinutes: 0,
    theme: "dark",
  });

  assert.deepEqual(normalized.sectionOverrides, {});
  assert.deepEqual(normalized.oneTimeExpenses, ["valid"]);
  assert.equal(normalized.householdBirthDate, null);
  assert.equal(normalized.householdAge, null);
  assert.equal(normalized.householdSize, null);
  assert.equal(normalized.autoPinLockMinutes, 5);
  assert.equal(normalized.autoLogoutMinutes, 10);
  assert.equal(normalized.highCheckingBalanceThreshold, 15_000);
  assert.equal(normalized.theme, "dark");
});

test("checking balance alert threshold defaults to 15000 and accepts a configured value", () => {
  assert.equal(normalizePreferences({}).highCheckingBalanceThreshold, 15_000);
  assert.equal(
    normalizePreferences({ highCheckingBalanceThreshold: 22_500 })
      .highCheckingBalanceThreshold,
    22_500,
  );
});

test("preference normalization accepts bounded auto-PIN-lock and auto-logout durations", () => {
  assert.equal(normalizePreferences({ autoPinLockMinutes: 7 }).autoPinLockMinutes, 7);
  assert.equal(normalizePreferences({ autoPinLockMinutes: 1_441 }).autoPinLockMinutes, 5);
  assert.equal(normalizePreferences({ autoLogoutMinutes: 17 }).autoLogoutMinutes, 17);
  assert.equal(normalizePreferences({ autoLogoutMinutes: 1_441 }).autoLogoutMinutes, 10);
});

test("preference PATCH normalization never clears fields that were not sent or were malformed", () => {
  const patch = normalizePreferencesPatch({
    autoPinLockMinutes: 4,
    autoLogoutMinutes: 9,
    householdBirthDate: "not-a-date",
    householdSize: 2.5,
  });

  assert.deepEqual(patch, { autoPinLockMinutes: 4, autoLogoutMinutes: 9 });
  assert.equal("householdBirthDate" in patch, false);
  assert.equal("householdSize" in patch, false);
});

test("installment overrides retain only bounded integer installment counts", () => {
  const normalized = normalizePreferences({
    installmentOverrides: {
      "card:real-transaction": 4,
      "card:fractional": 3.5,
      "card:too-small": 1,
      "card:too-large": 121,
    },
  });

  assert.deepEqual(normalized.installmentOverrides, { "card:real-transaction": 4 });
});

test("alert approvals retain only safe numeric baselines", () => {
  const normalized = normalizePreferences({
    alertApprovals: {
      "price:netflix": 65,
      "transaction:approved": 7_500,
      "transaction:invalid": Number.POSITIVE_INFINITY,
      "merchant:invalid": -1,
    },
  });

  assert.deepEqual(normalized.alertApprovals, {
    "price:netflix": 65,
    "transaction:approved": 7_500,
  });
});

test("transaction notes trim whitespace, drop empty notes, and bound length", () => {
  const longNote = "א".repeat(600);
  const normalized = normalizePreferences({
    transactionNotes: {
      "card:tx-1": "  מתנה ליום הולדת  ",
      "card:tx-empty": "   ",
      "card:tx-long": longNote,
      "": "missing key",
    },
  });

  assert.deepEqual(normalized.transactionNotes, {
    "card:tx-1": "מתנה ליום הולדת",
    "card:tx-long": "א".repeat(500),
  });
});

test("transaction highlight thresholds default to 400 and 1000 and accept configured values", () => {
  const defaults = normalizePreferences({});
  assert.equal(defaults.mediumHighlightThreshold, 400);
  assert.equal(defaults.highHighlightThreshold, 1000);

  const configured = normalizePreferences({
    mediumHighlightThreshold: 350,
    highHighlightThreshold: 1200,
  });
  assert.equal(configured.mediumHighlightThreshold, 350);
  assert.equal(configured.highHighlightThreshold, 1200);
});

test("the client accepts transaction notes only when the server echoes them back", () => {
  const requested = { "card:tx-1": "מלון Hilton Spark" };
  assert.equal(wereTransactionNotesPersisted(requested, undefined), false);
  assert.equal(wereTransactionNotesPersisted(requested, {}), false);
  assert.equal(wereTransactionNotesPersisted(requested, { "card:tx-1": "מלון Hilton Spark" }), true);
});

test("saved searches sanitize malformed entries and retain valid filter combinations", () => {
  const normalized = normalizePreferences({
    savedSearches: [
      {
        id: "work-trip",
        name: "  נסיעת עבודה  ",
        searchQuery: "מלון",
        dateMode: "range",
        dateFrom: "2026-10-01",
        dateTo: "2026-10-15",
        minAmount: "400",
        cardFilter: "9699",
        expenseScope: "variable",
      },
      {
        id: "invalid-blank-name",
        name: "   ",
      },
      {
        id: "work-trip",
        name: "duplicate id should be ignored",
      },
    ],
  });

  assert.deepEqual(normalized.savedSearches, [
    {
      id: "work-trip",
      name: "נסיעת עבודה",
      searchQuery: "מלון",
      cardFilter: "9699",
      expenseScope: "variable",
      dateMode: "range",
      dateFrom: "2026-10-01",
      dateTo: "2026-10-15",
      minAmount: "400",
    },
  ]);
});

test("todo transaction IDs deduplicate, trim, and drop blank values", () => {
  const normalized = normalizePreferences({
    todoTransactionIds: [" tx-1 ", "tx-2", "tx-1", "   ", 42 as unknown as string],
  });

  assert.deepEqual(normalized.todoTransactionIds, ["tx-1", "tx-2"]);
});

test("watched merchants and dismissed popup alert IDs deduplicate and trim", () => {
  const normalized = normalizePreferences({
    watchedMerchants: [" אמזון פריים ", "Netflix", "אמזון פריים", "   "],
    dismissedPopupAlertIds: [" tx-1 ", "tx-1", "tx-2", ""],
  });

  assert.deepEqual(normalized.watchedMerchants, ["אמזון פריים", "Netflix"]);
  assert.deepEqual(normalized.dismissedPopupAlertIds, ["tx-1", "tx-2"]);
});

test("the client accepts an alert approval only when the server echoes every saved baseline", () => {
  const requested = {
    "price:netflix": 65,
    "transaction:approved": 7_500,
  };

  assert.equal(wereAlertApprovalsPersisted(requested, undefined), false);
  assert.equal(wereAlertApprovalsPersisted({}, undefined), false);
  assert.equal(wereAlertApprovalsPersisted({}, {}), true);
  assert.equal(wereAlertApprovalsPersisted(requested, { "price:netflix": 65 }), false);
  assert.equal(
    wereAlertApprovalsPersisted(requested, {
      "price:netflix": 65,
      "transaction:approved": 7_500,
      "merchant:existing": 1,
    }),
    true
  );
});

test("a single category change is represented as a small merchant delta", () => {
  const delta = singleSectionOverrideDelta(
      { "Merchant A": "SHOPPING", "Merchant B": "TRANSPORT" },
      { "Merchant A": "FOOD_&_DRINKS", "Merchant B": "TRANSPORT" }
    );
  assert.deepEqual(delta, { merchant: "Merchant A", category: "FOOD_&_DRINKS" });
  assert.ok(Buffer.byteLength(JSON.stringify(delta)) < 1_024);
  assert.deepEqual(
    singleSectionOverrideDelta({ "Merchant A": "SHOPPING" }, {}),
    { merchant: "Merchant A", category: null }
  );
});

test("multiple category changes retain the full-map fallback", () => {
  assert.equal(
    singleSectionOverrideDelta(
      { "Merchant A": "SHOPPING", "Merchant B": "TRANSPORT" },
      { "Merchant A": "FOOD_&_DRINKS", "Merchant B": "SHOPPING" }
    ),
    null
  );
});

test("category saving falls back to the full preferences patch when the delta endpoint is unavailable", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; method: string }> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requests.push({ url, method });
    if (url === "/api/preferences" && method === "GET") {
      return new Response(JSON.stringify({ sectionOverrides: {} }), { status: 200 });
    }
    if (url === "/api/category-override") {
      return new Response(JSON.stringify({ error: "NOT_FOUND" }), { status: 404 });
    }
    return new Response(JSON.stringify({ sectionOverrides: { "Merchant A": "TRANSPORT" } }), { status: 200 });
  };

  try {
    await loadPreferences();
    const saved = await patchPreferences({ sectionOverrides: { "Merchant A": "TRANSPORT" } });
    assert.equal(saved.sectionOverrides["Merchant A"], "TRANSPORT");
    assert.deepEqual(requests, [
      { url: "/api/preferences", method: "GET" },
      { url: "/api/category-override", method: "PATCH" },
      { url: "/api/preferences", method: "PATCH" },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
