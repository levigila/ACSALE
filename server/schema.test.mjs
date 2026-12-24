import { describe, expect, it } from "vitest";
import { initialData } from "../src/finance.ts";
import { assistantEntryProposalSchema, documentSchema } from "./schema.mjs";
import { calculateCoupleDistribution, defaultDistribution } from "../src/coupleDistribution.ts";

function mealBenefitDocument(category = "Alimentação") {
  const data = JSON.parse(JSON.stringify(initialData));
  data.categories = [...new Set([...data.categories, "Alimentação", "Outros"])];
  data.accounts = [{
    id: "alelo",
    scope: "personal",
    name: "Alelo",
    institution: "Alelo",
    type: "Conta de benefício",
    openingBalanceCents: 50000,
    balanceDate: "2026-12-10",
    owner: "Pessoal",
    isMealBenefit: true,
    isEmergencyReserve: false,
    notificationsEnabled: true,
    reminderDays: [7, 3, 1, 0]
  }];
  data.entries = [{
    id: "lunch",
    date: "",
    paymentDate: "2026-12-15",
    kind: "expense",
    amountCents: 2500,
    category,
    description: "Almoço",
    account: "Alelo",
    status: "settled",
    confidence: "confirmed",
    scope: "personal",
    note: ""
  }];
  data.transfers = [];
  data.installmentPlans = [];
  return data;
}

describe("benefit-account and optional due-date validation", () => {
  it("accepts a food expense without a due date when its payment date is known", () => {
    expect(documentSchema.safeParse(mealBenefitDocument()).success).toBe(true);
    expect(assistantEntryProposalSchema.safeParse({
      type: "entry",
      kind: "expense",
      amountCents: 2500,
      category: "Alimentação",
      description: "Almoço",
      account: "Alelo",
      date: "",
      status: "settled",
      scope: "personal"
    }).success).toBe(true);
  });

  it("accepts persisted distribution settings and rejects malformed category values", () => {
    const data = structuredClone(initialData);
    const distribution = defaultDistribution("100,00");
    data.couple.incomeOne = "1000,00";
    data.couple.incomeTwo = "500,00";
    const recommendation = calculateCoupleDistribution(data.couple, distribution, false);
    expect(recommendation.ok).toBe(true);
    data.couple.distribution = { ...distribution, applied: { essentialCents: recommendation.essential, amounts: recommendation.amounts } };
    expect(documentSchema.safeParse(data).success).toBe(true);
    data.couple.distribution.applied.amounts.reserve = -1;
    expect(documentSchema.safeParse(data).success).toBe(false);
  });

  it("keeps historical non-food entries parseable for change-specific enforcement", () => {
    expect(documentSchema.safeParse(mealBenefitDocument("Outros")).success).toBe(true);
  });
});
