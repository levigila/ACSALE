import { describe, expect, it } from "vitest";
import { createDailyAlerts } from "./alerts.mjs";

const emptyData = {
  entries: [],
  goals: [],
  accounts: [],
  recurringBills: [],
  reserveTargetCents: 137200
};

describe("daily financial alerts", () => {
  it("generates reminders on the configured days, a weekly summary, and one overdue notice per day", () => {
    const data = {
      ...emptyData,
      entries: [
        { id: "due-3", kind: "expense", status: "planned", date: "2026-12-18", paymentDate: "2026-12-21", amountCents: 10000, description: "Três dias", account: "Conta" },
        { id: "due-1", kind: "expense", status: "planned", date: "2026-12-16", amountCents: 20000, description: "Um dia", account: "Conta" },
        { id: "due-0", kind: "expense", status: "planned", date: "2026-12-15", amountCents: 30000, description: "Hoje", account: "Conta" },
        { id: "overdue", kind: "expense", status: "planned", date: "2026-12-14", amountCents: 40000, description: "Vencida", account: "Conta" },
        { id: "due-7", kind: "expense", status: "planned", date: "2026-12-22", amountCents: 50000, description: "Próxima semana", account: "Conta" },
        { id: "no-due-date", kind: "expense", status: "planned", date: "", paymentDate: "2026-12-15", amountCents: 90000, description: "Sem vencimento", account: "Conta" }
      ]
    };

    const alerts = createDailyAlerts(data, "2026-12-15");
    const keys = alerts.map((alert) => alert.alertKey);
    expect(keys).toEqual(expect.arrayContaining([
      "due:due-3:3",
      "due:due-1:1",
      "due:due-0:0",
      "overdue:overdue:2026-12-15",
      "weekly:unknown:2026-12-14"
    ]));
    expect(keys.some((key) => key.includes("no-due-date"))).toBe(false);
    expect(alerts.find((alert) => alert.type === "weekly").body).toContain("R$ 1.100,00");
    expect(createDailyAlerts(data, "2026-12-16").map((alert) => alert.alertKey))
      .toContain("overdue:overdue:2026-12-16");
  });

  it("warns about a possible automatic-debit shortfall only when the account balance is known", () => {
    const data = {
      ...emptyData,
      accounts: [{ id: "checking", name: "Conta", openingBalanceCents: 10000, balanceDate: "2026-12-14", owner: "Pessoal" }],
      recurringBills: [{
        id: "internet",
        name: "Internet",
        amountCents: 12000,
        category: "Outros",
        account: "Conta",
        dueDay: 15,
        endDate: "",
        essential: false,
        automaticDebit: true,
        notificationsEnabled: true,
        reminderDays: [7, 3, 1, 0]
      }],
      entries: []
    };
    const alerts = createDailyAlerts(data, "2026-12-15");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].alertKey).toBe("autodebit-shortfall:internet:2026-12");

    const unknownBalance = { ...data, accounts: [{ ...data.accounts[0], openingBalanceCents: null }] };
    expect(createDailyAlerts(unknownBalance, "2026-12-15")).toEqual([]);
  });

  it("creates future recurring reminders only when their amount and due day are known", () => {
    const data = {
      ...emptyData,
      recurringBills: [{
        id: "phone",
        name: "Celular",
        amountCents: 8000,
        category: "Celular",
        account: "",
        dueDay: 22,
        endDate: "",
        essential: true,
        automaticDebit: false,
        notificationsEnabled: true,
        reminderDays: [7, 3, 1, 0]
      }]
    };
    const alerts = createDailyAlerts(data, "2026-12-15");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].type).toBe("weekly");
    expect(alerts[0].body).toContain("Celular");
    expect(createDailyAlerts({
      ...data,
      recurringBills: [{ ...data.recurringBills[0], amountCents: null }]
    }, "2026-12-15")).toEqual([]);
  });

  it("uses the linked reserve balance and flags a goal with a material shortfall", () => {
    const data = {
      ...emptyData,
      accounts: [{
        id: "reserve",
        name: "Cofrinho",
        openingBalanceCents: 28081,
        balanceDate: "2026-12-15",
        isEmergencyReserve: true
      }],
      goals: [{
        id: "wedding",
        name: "Casamento",
        targetCents: 700000,
        currentCents: 246660,
        targetDate: "2027-01-15",
        monthlyContributionCents: 300000,
        priority: "high"
      }]
    };
    const alerts = createDailyAlerts(data, "2026-12-15");
    const reserveAlert = alerts.find((alert) => alert.type === "reserve");
    const goalAlert = alerts.find((alert) => alert.type === "goal");
    expect(reserveAlert.severity).toBe("critical");
    expect(reserveAlert.body).toContain("R$ 280,81");
    expect(goalAlert.severity).toBe("critical");
    expect(goalAlert.body).toContain("R$ 4.533,40");
    expect(goalAlert.body).toContain("R$ 3.000,00/mês");
  });

  it("keeps weekly reminders and reserve alerts separated by financial scope", () => {
    const data = {
      ...emptyData,
      entries: [
        { id: "personal-due", kind: "expense", status: "planned", date: "2026-12-22", amountCents: 10000, description: "Minha conta", account: "Minha conta", scope: "personal" },
        { id: "partner-due", kind: "expense", status: "planned", date: "2026-12-22", amountCents: 25000, description: "Conta Acsa", account: "Conta Acsa", scope: "partner" }
      ],
      accounts: [
        { id: "personal-reserve", name: "Reserva pessoal", openingBalanceCents: 50000, balanceDate: "2026-12-15", isEmergencyReserve: true, scope: "personal" },
        { id: "partner-reserve", name: "Reserva Acsa", openingBalanceCents: 70000, balanceDate: "2026-12-15", isEmergencyReserve: true, scope: "partner" }
      ]
    };
    const alerts = createDailyAlerts(data, "2026-12-15");
    const weekly = alerts.filter((alert) => alert.type === "weekly");
    const reserves = alerts.filter((alert) => alert.type === "reserve");
    expect(weekly.map((alert) => alert.alertKey)).toEqual([
      "weekly:personal:2026-12-14",
      "weekly:partner:2026-12-14"
    ]);
    expect(weekly[0].body).toContain("R$ 100,00");
    expect(weekly[1].body).toContain("R$ 250,00");
    expect(reserves).toHaveLength(2);
    expect(reserves.map((alert) => alert.body)).toEqual(expect.arrayContaining([
      expect.stringContaining("Minhas"),
      expect.stringContaining("Acsa")
    ]));
  });
});
