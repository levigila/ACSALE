import { describe, expect, it } from "vitest";
import { buildAssistantContext, extractAmountCandidates, extractAssistantResponse, filterFinancialDataByScope, inferExplicitDate } from "./assistant.mjs";
import { initialData } from "../src/finance";

describe("financial assistant context and validation helpers", () => {
  it("extracts numeric and spoken Brazilian amounts as cents", () => {
    expect(extractAmountCandidates("Recebi R$ 2.058,40 hoje")).toEqual([205840]);
    expect(extractAmountCandidates("Vendi por dois mil setecentos e noventa reais hoje")).toEqual([279000]);
    expect(extractAmountCandidates("Recebi dois mil reais e cinquenta centavos")).toEqual([200050]);
    expect(extractAmountCandidates("Paguei 559,68 em 15/12/2026")).toEqual([55968]);
  });

  it("does not treat dates as transaction amounts and requires explicit dates", () => {
    expect(extractAmountCandidates("Paguei 500 em 2026-12-15")).toEqual([50000]);
    expect(inferExplicitDate("Paguei ontem", "2026-12-15")).toBe("2026-12-14");
    expect(inferExplicitDate("Recebi o salário", "2026-12-15")).toBeNull();
  });

  it("calculates known totals and goal progress without filling unknown balances", () => {
    const data = structuredClone(initialData);
    data.goals[0] = {
      id: "wedding",
      name: "Casamento",
      targetCents: 7000000,
      currentCents: 246660,
      targetDate: "2028-01-31",
      monthlyContributionCents: 200000,
      priority: "high"
    };
    data.entries = [{
      id: "e1",
      date: "2026-12-10",
      kind: "income",
      amountCents: 250000,
      category: "Salário",
      description: "Salário",
      account: "A confirmar",
      status: "settled",
      confidence: "confirmed",
      scope: "personal",
      note: ""
    }];
    const context = buildAssistantContext(data, "Como está minha meta?", "2026-12-15");
    expect(context.currentMonth.incomeSettledCents).toBe(250000);
    expect(context.goals[0].remainingCents).toBe(6753340);
    expect(context.accounts).toEqual([]);
  });

  it("uses a planned payment date for monthly forecast without treating it as realized", () => {
    const data = structuredClone(initialData);
    data.entries = [{
      id: "scheduled",
      date: "2027-01-18",
      paymentDate: "2026-12-20",
      kind: "expense",
      amountCents: 55968,
      category: "Educação",
      description: "Pós",
      account: "A confirmar",
      status: "planned",
      confidence: "confirmed",
      scope: "personal",
      note: ""
    }];

    const december = buildAssistantContext(data, "Como está o mês?", "2026-12-16");
    const january = buildAssistantContext(data, "Como está o mês?", "2027-01-16");
    expect(december.currentMonth.expensePlannedCents).toBe(55968);
    expect(december.currentMonth.expenseSettledCents).toBe(0);
    expect(january.currentMonth.expensePlannedCents).toBe(0);
  });

  it("includes entity identifiers and settled transfers in the assistant context", () => {
    const data = structuredClone(initialData);
    data.accounts = [
      { id: "cash", name: "Conta", institution: "Banco", type: "checking", openingBalanceCents: 50000, balanceDate: "2026-12-10", owner: "Pessoal" },
      { id: "reserve", name: "Cofrinho", institution: "Banco", type: "savings", openingBalanceCents: 0, balanceDate: "2026-12-10", owner: "Pessoal" }
    ];
    data.cards.push({ id: "card-1", name: "Cartão", institution: "Banco", limitCents: 100000, usedLimitCents: 20000, closingDay: 15, dueDay: 25, owner: "Pessoal" });
    data.transfers = [{
      id: "transfer-1", date: "2026-12-11", amountCents: 10000, fromAccount: "Conta", toAccount: "Cofrinho",
      status: "settled", scope: "personal", description: "Aporte"
    }];
    const context = buildAssistantContext(data, "Consulte meus saldos e cartão", "2026-12-15");
    expect(context.accounts.find((account) => account.name === "Conta").balanceCents).toBe(40000);
    expect(context.accounts.find((account) => account.name === "Cofrinho").balanceCents).toBe(10000);
    expect(context.cards[0]).toMatchObject({ id: "card-1", name: "Cartão", usedLimitCents: 20000 });
    expect(context.goals[0]).toHaveProperty("id", "wedding");
  });

  it("limits the assistant financial context to the selected scope", () => {
    const data = structuredClone(initialData);
    data.goals = [
      { ...data.goals[0], id: "shared-goal", name: "Meta antiga" },
      { ...data.goals[0], id: "personal-goal", scope: "personal", name: "Meta pessoal" },
      { ...data.goals[0], id: "partner-goal", scope: "partner", name: "Meta Acsa" }
    ];
    data.entries = ["personal", "partner", "shared"].map((scope, index) => ({
      id: `entry-${scope}`,
      date: "2026-12-10",
      kind: "income",
      amountCents: (index + 1) * 10000,
      category: "Salário",
      description: scope,
      account: "A confirmar",
      status: "settled",
      confidence: "confirmed",
      scope,
      note: ""
    }));

    const personal = buildAssistantContext(data, "Como está o mês?", "2026-12-15", "personal");
    const shared = buildAssistantContext(data, "Como está minha meta?", "2026-12-15", "shared");
    expect(personal.currentMonth.incomeSettledCents).toBe(10000);
    expect(personal.goals.map((goal) => goal.name)).toEqual(["Meta pessoal"]);
    expect(shared.currentMonth.incomeSettledCents).toBe(30000);
    expect(shared.goals.map((goal) => goal.name)).toEqual(["Meta antiga"]);
    expect(filterFinancialDataByScope(data, "partner").entries.map((entry) => entry.scope)).toEqual(["partner"]);
  });

  it("provides exact historical detail and deterministically computed bills due in seven days", () => {
    const data = structuredClone(initialData);
    data.recurringBills[0] = {
      ...data.recurringBills[0],
      amountCents: 55968,
      account: "Conta principal",
      dueDay: 20
    };
    data.entries = [{
      id: "history",
      date: "2026-11-08",
      kind: "expense",
      amountCents: 12500,
      category: "Alimentação",
      description: "Mercado",
      account: "Conta principal",
      status: "settled",
      confidence: "confirmed",
      scope: "personal",
      note: ""
    }];
    const context = buildAssistantContext(data, "Quanto gastei em novembro de 2026?", "2026-12-15");
    expect(context.upcomingBills).toContainEqual(expect.objectContaining({
      name: "Pós-graduação",
      dueDate: "2026-12-20",
      amountCents: 55968
    }));
    expect(context.requestedPeriodEntries).toContainEqual(expect.objectContaining({
      date: "2026-11-08",
      amountCents: 12500,
      category: "Alimentação"
    }));
  });

  it("keeps the emergency reserve separate and excludes future-dated transactions from balances", () => {
    const data = structuredClone(initialData);
    data.accounts.push({
      id: "reserve",
      name: "Reserva",
      institution: "Banco",
      type: "Poupança",
      openingBalanceCents: 28081,
      balanceDate: "2026-12-10",
      owner: "Pessoal",
      isEmergencyReserve: true
    });
    data.entries = [
      {
        id: "settled-after-base",
        date: "2026-12-12",
        kind: "income",
        amountCents: 10000,
        category: "Renda extra",
        description: "Depósito confirmado",
        account: "Reserva",
        status: "settled",
        confidence: "confirmed",
        scope: "personal",
        note: ""
      },
      {
        id: "future-settled",
        date: "2026-12-20",
        kind: "income",
        amountCents: 50000,
        category: "Renda extra",
        description: "Entrada futura",
        account: "Reserva",
        status: "settled",
        confidence: "confirmed",
        scope: "personal",
        note: ""
      }
    ];
    const context = buildAssistantContext(data, "Como está a reserva?", "2026-12-15");
    expect(context.emergencyReserve).toEqual({
      account: "Reserva",
      targetCents: 137200,
      balanceCents: 38081,
      remainingCents: 99119
    });
    expect(context.recentEntries).toEqual([]);
  });

  it("accepts plain-text or aliased assistant replies without inventing write proposals", () => {
    expect(extractAssistantResponse("Para registrar, preciso confirmar os valores.")).toEqual({
      reply: "Para registrar, preciso confirmar os valores.",
      proposals: []
    });
    expect(extractAssistantResponse('```json\n{"answer":"Quais são os valores?","proposals":[]}\n```')).toEqual({
      reply: "Quais são os valores?",
      proposals: []
    });
    expect(extractAssistantResponse('{"reply":"Tudo certo","proposal":null}')).toEqual({
      reply: "Tudo certo",
      proposals: [],
      proposal: null
    });
  });

  it("rejects malformed structured output instead of treating it as a valid answer", () => {
    expect(extractAssistantResponse('{"reply":42,"proposal":null}')).toBeNull();
    expect(extractAssistantResponse('{"proposals":[{}]}')).toBeNull();
  });
});
