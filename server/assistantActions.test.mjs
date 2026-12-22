import { describe, expect, it } from "vitest";
import { initialData } from "../src/finance";
import { documentSchema } from "./schema.mjs";
import { prepareLinkedAction } from "./assistantActions.mjs";

function fixture() {
  const data = structuredClone(initialData);
  data.goals.push({ id: "goal", scope: "personal", name: "Viagem", targetCents: 50000, currentCents: 10000, targetDate: "", monthlyContributionCents: 0, priority: "normal" });
  data.accounts.push(
    { id: "account", scope: "personal", name: "Banco teste", institution: "", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" },
    { id: "reserve", scope: "personal", name: "Reserva", institution: "", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal", isEmergencyReserve: true }
  );
  data.cards.push({ id: "card", scope: "personal", name: "Cartão teste", institution: "", limitCents: 10000, closingDay: null, dueDay: null, owner: "Pessoal" });
  data.recurringBills = [{ id: "bill", scope: "personal", name: "Luz", amountCents: 10000, category: "Moradia", account: "Banco teste", dueDay: 15, endDate: "", essential: true, automaticDebit: false, notificationsEnabled: true, reminderDays: [1] }];
  const base = { date: "2026-12-15", amountCents: 10000, category: "Moradia", account: "Banco teste", status: "settled", confidence: "confirmed", scope: "personal", note: "" };
  data.entries = [
    { ...base, id: "income", kind: "income", description: "Entrada", goalAllocations: [{ destinationType: "goal", destinationId: "goal", amountCents: 10000 }] },
    { ...base, id: "bill-entry", kind: "expense", description: "Luz", recurringBillId: "bill" },
    { ...base, id: "installment-1", kind: "expense", description: "Compra 1", installmentPlanId: "plan" },
    { ...base, id: "installment-2", kind: "expense", description: "Compra 2", installmentPlanId: "plan" }
  ];
  data.installmentPlans = [{ id: "plan", name: "Compra", category: "Moradia", account: "Banco teste", scope: "personal", totalCents: 20000, entryIds: ["installment-1", "installment-2"] }];
  data.transfers = [{ id: "transfer", date: "2026-12-15", amountCents: 1000, fromAccount: "Banco teste", toAccount: "Reserva", status: "settled", scope: "personal", description: "Transferência teste" }];
  expect(documentSchema.safeParse(data).success).toBe(true);
  return data;
}

function remove(data, targetType, targetId) {
  return prepareLinkedAction(data, { type: "delete", targetType, targetId, scope: "personal" });
}

describe("linked assistant operations", () => {
  it("deletes an allocated income and updates its goal", () => {
    const result = remove(fixture(), "entries", "income");
    expect(result.document.entries.some((item) => item.id === "income")).toBe(false);
    expect(result.document.goals.find((item) => item.id === "goal").currentCents).toBe(0);
    expect(result.effects.join(" ")).toContain("saldo da meta");
  });

  it("deletes a single installment and recalculates its plan", () => {
    const result = remove(fixture(), "entries", "installment-1");
    expect(result.document.installmentPlans[0]).toMatchObject({ totalCents: 10000, entryIds: ["installment-2"] });
  });

  it("deletes a plan and its installments", () => {
    const result = remove(fixture(), "installmentPlans", "plan");
    expect(result.document.installmentPlans).toEqual([]);
    expect(result.document.entries.some((item) => item.installmentPlanId === "plan")).toBe(false);
  });

  it("deletes a recurring bill and preserves linked entries", () => {
    const result = remove(fixture(), "recurringBills", "bill");
    expect(result.document.recurringBills).toEqual([]);
    expect(result.document.entries.find((item) => item.id === "bill-entry").recurringBillId).toBeUndefined();
  });

  it("deletes a goal and clears complete allocation splits", () => {
    const result = remove(fixture(), "goals", "goal");
    expect(result.document.goals.some((item) => item.id === "goal")).toBe(false);
    expect(result.document.entries.find((item) => item.id === "income").goalAllocations).toBeUndefined();
    expect(() => remove(fixture(), "goals", "wedding")).toThrow("obrigatória");
  });

  it("removes a category globally and updates plans, entries, bills and its style", () => {
    const data = fixture();
    data.categoryStyles = { Moradia: { icon: "🏠", color: "#123456" } };
    const result = remove(data, "categories", "Moradia");
    expect(result.document.categories).not.toContain("Moradia");
    expect(result.document.entries.every((item) => item.category === "Outros")).toBe(true);
    expect(result.document.installmentPlans[0].category).toBe("Outros");
    expect(result.document.recurringBills[0].category).toBe("Outros");
    expect(result.document.categoryStyles.Moradia).toBeUndefined();
    expect(() => remove(data, "categories", "Outros")).toThrow("não pode");
  });

  it("removes account links, preserves installments using a placeholder and removes transfers", () => {
    const result = remove(fixture(), "accounts", "account");
    expect(result.document.accounts.some((item) => item.id === "account")).toBe(false);
    expect(result.document.accounts.some((item) => item.name === "A confirmar" && item.scope === "personal")).toBe(true);
    expect(result.document.entries.every((item) => item.account === "A confirmar")).toBe(true);
    expect(result.document.installmentPlans[0].account).toBe("A confirmar");
    expect(result.document.recurringBills[0].account).toBe("A confirmar");
    expect(result.document.transfers).toEqual([]);
  });

  it("removes cards and transfers, and blocks ambiguous cross-scope references", () => {
    expect(remove(fixture(), "cards", "card").document.cards).toEqual([]);
    expect(remove(fixture(), "transfers", "transfer").document.transfers).toEqual([]);
    const data = fixture();
    data.entries.push({ ...data.entries[1], id: "partner", scope: "partner", recurringBillId: undefined });
    expect(() => remove(data, "accounts", "account")).toThrow("outro responsável");
  });

  it("updates goal allocations and adjusts the goal balance", () => {
    const data = fixture();
    const before = data.entries[0];
    const result = prepareLinkedAction(data, { type: "entry_update", entryId: before.id, before, changes: {
      amountCents: 15000, goalAllocations: [{ destinationType: "goal", destinationId: "goal", amountCents: 15000 }]
    } });
    expect(result.document.goals.find((item) => item.id === "goal").currentCents).toBe(15000);
    expect(result.document.entries[0].amountCents).toBe(15000);
  });

  it("updates an installment and synchronizes its plan and sibling category", () => {
    const data = fixture();
    const before = data.entries.find((item) => item.id === "installment-1");
    const result = prepareLinkedAction(data, { type: "entry_update", entryId: before.id, before, changes: { amountCents: 12000, category: "Educação" } });
    expect(result.document.installmentPlans[0]).toMatchObject({ totalCents: 22000, category: "Educação" });
    expect(result.document.entries.find((item) => item.id === "installment-2").category).toBe("Educação");
  });

  it("creates and renames accounts while preserving all account references", () => {
    const data = fixture();
    const created = prepareLinkedAction(data, { type: "record_create", record: {
      collection: "accounts", name: "Nova conta", scope: "personal", institution: "", type: "Conta",
      openingBalanceCents: null, balanceDate: "", isMealBenefit: false, isEmergencyReserve: false,
      notificationsEnabled: true, reminderDays: [7, 3, 1, 0]
    } });
    expect(created.document.accounts.some((item) => item.name === "Nova conta")).toBe(true);

    const before = data.accounts.find((item) => item.id === "account");
    const updated = prepareLinkedAction(data, {
      type: "record_update", recordId: before.id,
      update: { collection: "accounts", changes: { name: "Banco atualizado" } },
      before
    });
    expect(updated.document.entries.every((item) => item.account !== "Banco teste")).toBe(true);
    expect(updated.document.recurringBills[0].account).toBe("Banco atualizado");
    expect(updated.document.installmentPlans[0].account).toBe("Banco atualizado");
    expect(updated.document.transfers[0].fromAccount).toBe("Banco atualizado");
    expect(updated.effects.length).toBeGreaterThan(1);
  });

  it("renames categories globally and applies settings as linked changes", () => {
    const data = fixture();
    data.categoryStyles = { Moradia: { icon: "🏠", color: "#123456" } };
    const category = prepareLinkedAction(data, {
      type: "category_update", category: "Moradia", name: "Casa",
      before: "Moradia", documentVersion: 1
    });
    expect(category.document.categories).toContain("Casa");
    expect(category.document.entries.every((item) => item.category === "Casa")).toBe(true);
    expect(category.document.installmentPlans[0].category).toBe("Casa");
    expect(category.document.recurringBills[0].category).toBe("Casa");

    const settings = prepareLinkedAction(data, {
      type: "settings_update",
      changes: { reserveTargetCents: 250000, couple: { incomeOne: "5000" } },
      documentVersion: 1
    });
    expect(settings.document.reserveTargetCents).toBe(250000);
    expect(settings.document.couple.incomeOne).toBe("5000");
    expect(settings.effects.length).toBe(2);
  });
});
