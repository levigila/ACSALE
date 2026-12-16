import { describe, expect, it } from "vitest";
import {
  STORAGE_KEY,
  calculateAccountBalance,
  calculateGoalSuggestion,
  calculateMonth,
  calculateThreeMonthReserveTarget,
  detectReconciliationIssues,
  getCategoryStyle,
  initialData,
  isFoodCategory,
  isAppData,
  isMealBenefitAccount,
  loadAppData,
  parseMoneyToCents,
  saveAppData
} from "./finance";
import type { Entry } from "./finance";

const exampleEntries: Entry[] = [
  { id: "income", date: "2026-12-15", kind: "income", amountCents: 100000, category: "Salário", description: "Entrada de teste", account: "A confirmar", status: "planned", confidence: "estimated", scope: "personal", note: "" },
  { id: "expense", date: "2026-12-15", kind: "expense", amountCents: 25000, category: "Outros", description: "Despesa de teste", account: "A confirmar", status: "planned", confidence: "pending", scope: "personal", note: "" }
];

describe("money parsing", () => {
  it("converts Brazilian currency to integer cents", () => {
    expect(parseMoneyToCents("R$ 1.234,56")).toBe(123456);
    expect(parseMoneyToCents("0,09")).toBe(9);
    expect(parseMoneyToCents("-12,30")).toBe(-1230);
  });

  it("rejects malformed or empty values", () => {
    expect(parseMoneyToCents("")).toBeNull();
    expect(parseMoneyToCents("1.2.3,45")).toBeNull();
    expect(parseMoneyToCents("R$ 4,567")).toBeNull();
  });
});

describe("monthly cash flow", () => {
  it("separates realized totals from forecast totals", () => {
    const december = calculateMonth(exampleEntries, "2026-12");
    expect(december.settledIncome).toBe(0);
    expect(december.settledExpense).toBe(0);
    expect(december.plannedIncome).toBe(100000);
    expect(december.plannedExpense).toBe(25000);
    expect(december.actualNet).toBe(0);
    expect(december.projectedNet).toBe(75000);
  });

  it("only includes settled movements in the realized balance", () => {
    const entries = exampleEntries.map((entry) =>
      entry.id === "expense" ? { ...entry, status: "settled" as const } : entry
    );
    const december = calculateMonth(entries, "2026-12");
    expect(december.settledExpense).toBe(25000);
    expect(december.plannedExpense).toBe(0);
    expect(december.actualNet).toBe(-25000);
  });

  it("uses the expected payment date for planned totals and the effective date for realized totals", () => {
    const entries: Entry[] = [
      { ...exampleEntries[1], date: "2027-01-18", paymentDate: "2026-12-15", status: "settled" },
      { ...exampleEntries[0], id: "legacy-income", date: "2027-01-16", status: "settled" },
      { ...exampleEntries[1], id: "planned-expense", date: "2027-01-18", paymentDate: "2026-12-20" }
    ];

    expect(calculateMonth(entries, "2026-12")).toMatchObject({
      settledExpense: 25000,
      plannedExpense: 25000
    });
    expect(calculateMonth(entries, "2027-01")).toMatchObject({
      settledIncome: 100000,
      plannedExpense: 0
    });
    expect(calculateMonth(entries, "2027-01").settledExpense).toBe(0);
  });

  it("keeps a future expected payment pending while including it in the scheduled month", () => {
    const pending: Entry = {
      ...exampleEntries[1],
      date: "2027-01-18",
      paymentDate: "2027-02-02"
    };
    expect(pending.status).toBe("planned");
    expect(calculateMonth([pending], "2027-01").plannedExpense).toBe(0);
    expect(calculateMonth([pending], "2027-02").plannedExpense).toBe(pending.amountCents);
    expect(calculateMonth([pending], "2027-02").settledExpense).toBe(0);
  });

  it("includes personal, partner, and shared movements in combined totals", () => {
    const entries = [
      { ...exampleEntries[0], scope: "personal" as const, amountCents: 10000, status: "settled" as const },
      { ...exampleEntries[0], id: "partner-income", scope: "partner" as const, amountCents: 20000, status: "settled" as const },
      { ...exampleEntries[0], id: "shared-income", scope: "shared" as const, amountCents: 30000, status: "settled" as const }
    ];
    expect(calculateMonth(entries, "2026-12").settledIncome).toBe(60000);
  });
});

describe("account balance", () => {
  it("uses only settled movements after the balance date", () => {
    const account = {
      id: "checking",
      name: "Conta principal",
      institution: "Banco",
      type: "Conta corrente",
      openingBalanceCents: 50000,
      balanceDate: "2026-12-10",
      owner: "Pessoal"
    };
    const entries = [
      { ...exampleEntries[0], date: "2026-12-09", account: "Conta principal", status: "settled" as const },
      { ...exampleEntries[0], date: "2026-12-11", account: "Conta principal", status: "settled" as const },
      { ...exampleEntries[1], date: "2026-12-12", account: "Conta principal", status: "settled" as const },
      { ...exampleEntries[1], date: "2026-12-13", account: "Conta principal" }
    ];
    expect(calculateAccountBalance(account, entries)).toBe(125000);
    expect(calculateAccountBalance({ ...account, openingBalanceCents: null }, entries)).toBeNull();
    expect(calculateAccountBalance({ ...account, balanceDate: "" }, entries)).toBeNull();
  });

  it("uses payment date for balances and falls back to due date for legacy entries", () => {
    const account = {
      id: "checking",
      name: "Conta principal",
      institution: "Banco",
      type: "Conta corrente",
      openingBalanceCents: 50000,
      balanceDate: "2026-12-14",
      owner: "Pessoal"
    };
    const entries: Entry[] = [
      { ...exampleEntries[1], date: "2027-01-18", paymentDate: "2026-12-15", account: account.name, status: "settled" },
      { ...exampleEntries[0], id: "legacy-income", date: "2027-01-17", account: account.name, status: "settled" }
    ];

    expect(calculateAccountBalance(account, entries)).toBe(125000);
  });

  it("counts settled transfers between accounts without treating them as income or expense", () => {
    const source = {
      id: "checking", name: "Conta principal", institution: "Banco", type: "Conta corrente",
      openingBalanceCents: 50000, balanceDate: "2026-12-10", owner: "Pessoal"
    };
    const destination = { ...source, id: "savings", name: "Cofrinho", openingBalanceCents: 0 };
    const transfers = [
      { id: "out", amountCents: 10000, fromAccount: "Conta principal", toAccount: "Cofrinho", date: "2026-12-11", status: "settled" as const, scope: "personal" as const, description: "Aporte" },
      { id: "planned", amountCents: 5000, fromAccount: "Conta principal", toAccount: "Cofrinho", date: "2026-12-12", status: "planned" as const, scope: "personal" as const, description: "Aporte futuro" }
    ];
    expect(calculateAccountBalance(source, [], transfers)).toBe(40000);
    expect(calculateAccountBalance(destination, [], transfers)).toBe(10000);
    expect(calculateMonth([], "2026-12").actualNet).toBe(0);
  });

  it("recognizes restricted meal-benefit accounts, including legacy benefit accounts", () => {
    expect(isMealBenefitAccount({ id: "alelo", name: "Alelo", institution: "", type: "Conta de benefício", openingBalanceCents: 50000, balanceDate: "2026-12-10", owner: "Pessoal" })).toBe(true);
    expect(isMealBenefitAccount({ id: "wallet", name: "Carteira", institution: "", type: "Conta de benefício", isMealBenefit: false, openingBalanceCents: 50000, balanceDate: "2026-12-10", owner: "Pessoal" })).toBe(false);
    expect(isFoodCategory("Alimentação")).toBe(true);
    expect(isFoodCategory("alimentacao")).toBe(true);
    expect(isFoodCategory("Outros")).toBe(false);
  });

  it("includes no-due-date movements by payment date and accepts them in local data", () => {
    const entry: Entry = { ...exampleEntries[1], date: "", paymentDate: "2026-12-15", status: "settled" };
    expect(calculateMonth([entry], "2026-12").settledExpense).toBe(entry.amountCents);
    expect(isAppData({ ...initialData, entries: [entry] })).toBe(true);
  });

  it("keeps historical benefit-account entries loadable", () => {
    const account = {
      id: "alelo", name: "Alelo", institution: "Alelo", type: "Conta de benefício",
      openingBalanceCents: 50000, balanceDate: "2026-12-10", owner: "Pessoal"
    };
    const historicEntry = { ...exampleEntries[1], account: account.name };
    expect(isAppData({ ...initialData, accounts: [account], entries: [historicEntry] })).toBe(true);
  });
});

describe("emergency reserve targets", () => {
  it("calculates a three-month reserve only when all active essential amounts are known", () => {
    const bills = [
      { ...initialData.recurringBills[0], amountCents: 50000 },
      { ...initialData.recurringBills[1], amountCents: 25000 },
      { ...initialData.recurringBills[2], amountCents: 10000, endDate: "2026-12-01" }
    ];
    expect(calculateThreeMonthReserveTarget(bills, new Date(2026, 11, 15))).toBe(225000);
    expect(calculateThreeMonthReserveTarget(initialData.recurringBills, new Date(2026, 11, 15))).toBeNull();
  });
});

describe("category appearance", () => {
  it("provides category-specific defaults and honors valid saved styles", () => {
    expect(getCategoryStyle("Salário")).toEqual({ icon: "💰", color: "#2f9b72" });
    expect(getCategoryStyle("Nova categoria")).toEqual({ icon: "📁", color: "#7188e2" });
    expect(getCategoryStyle("Nova categoria", {
      "Nova categoria": { icon: "🎯", color: "#123abc" }
    })).toEqual({ icon: "🎯", color: "#123abc" });
    expect(getCategoryStyle("Nova categoria", {
      "Nova categoria": { icon: "invalid", color: "red" }
    })).toEqual({ icon: "📁", color: "#7188e2" });
  });
});

describe("goal contribution suggestions", () => {
  const asOf = new Date(2026, 11, 15);

  it("calculates a monthly contribution for the deadline and compares the current plan", () => {
    expect(calculateGoalSuggestion({
      targetCents: 120000,
      currentCents: 20000,
      targetDate: "2027-02-20",
      monthlyContributionCents: 30000
    }, asOf)).toEqual({
      remainingCents: 100000,
      targetReached: false,
      monthsRemaining: 3,
      requiredMonthlyCents: 33334,
      projectedMonths: 4,
      onTrack: false
    });
  });

  it("handles completed goals and refuses deadlines in the past or invalid dates", () => {
    expect(calculateGoalSuggestion({
      targetCents: 10000,
      currentCents: 10000,
      targetDate: "2026-12-01",
      monthlyContributionCents: 0
    }, asOf)).toMatchObject({ targetReached: true, requiredMonthlyCents: 0 });
    for (const targetDate of ["2026-12-14", "2026-02-30", ""]) {
      expect(calculateGoalSuggestion({
        targetCents: 10000,
        currentCents: 0,
        targetDate,
        monthlyContributionCents: 1000
      }, asOf).requiredMonthlyCents).toBeNull();
    }
  });
});

describe("reconciliation", () => {
  it("flags records awaiting confirmation", () => {
    const issues = detectReconciliationIssues(exampleEntries);
    expect(issues.some((issue) => issue.id === "pending-confirmation")).toBe(true);
  });

  it("flags possible duplicates", () => {
    const entries = [exampleEntries[0], { ...exampleEntries[0], id: "other" }];
    expect(detectReconciliationIssues(entries).some((issue) => issue.id.startsWith("duplicate-"))).toBe(true);
  });
});

describe("local persistence", () => {
  it("loads defaults as an isolated copy when storage is empty", () => {
    const loaded = loadAppData({ getItem: () => null });
    expect(loaded).toEqual(initialData);
    expect(loaded).not.toBe(initialData);
    expect(loaded.entries).not.toBe(initialData.entries);
  });

  it("saves and restores structured data", () => {
    let savedKey = "";
    let savedValue = "";
    saveAppData({ setItem: (key, value) => { savedKey = key; savedValue = value; } }, initialData);
    expect(savedKey).toBe(STORAGE_KEY);
    expect(loadAppData({ getItem: (key) => key === savedKey ? savedValue : null })).toEqual(initialData);
  });

  it("surfaces corrupted stored data instead of silently resetting it", () => {
    expect(() => loadAppData({ getItem: () => "not-json" })).toThrow();
    expect(() => loadAppData({ getItem: () => '{"entries":[]}' })).toThrow();
  });

  it("accepts existing data without the new couple planner and used-card-limit fields", () => {
    const legacy = structuredClone(initialData);
    delete legacy.couple;
    legacy.cards.push({
      id: "legacy-card",
      name: "Cartão antigo",
      institution: "Banco",
      limitCents: 100000,
      closingDay: null,
      dueDay: null,
      owner: "Pessoal"
    });
    expect(isAppData(legacy)).toBe(true);
    const loaded = loadAppData({ getItem: () => JSON.stringify(legacy) });
    expect(loaded.recurringBills).toEqual(initialData.recurringBills);
    expect(loaded.reserveTargetCents).toBe(137200);
    expect(loaded.categoryStyles).toEqual({});
  });
});
