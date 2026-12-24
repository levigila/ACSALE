import { describe, expect, it } from "vitest";
import { calculateCoupleDistribution, defaultDistribution } from "./coupleDistribution";
import { initialData, isAppData, loadAppData, saveAppData } from "./finance";
import type { CouplePlan } from "./finance";

const plan: CouplePlan = { incomeOne: "1000,01", incomeTwo: "500,00", essentials: "400,00", saving: "", leisure: "" };

describe("distribuição do orçamento do casal", () => {
  it("divides the exact available cents and assigns the odd cent deterministically", () => {
    const result = calculateCoupleDistribution(plan, defaultDistribution("400,00"), false);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(Object.values(result.amounts).reduce((sum, amount) => sum + amount, 0)).toBe(110001);
    expect(result.shared + result.individualOne + result.individualTwo).toBe(150001);
    expect(result.individualOne - result.individualTwo).toBeLessThanOrEqual(1);
    expect(result.individualOne).toBeGreaterThanOrEqual(result.individualTwo);
  });

  it("preserves the three pots and redirects the reserve allocation only when the reserve is complete", () => {
    const normal = calculateCoupleDistribution(plan, defaultDistribution("400,00"), false);
    const completed = calculateCoupleDistribution(plan, defaultDistribution("400,00"), true);
    expect(normal.ok && completed.ok).toBe(true);
    if (!normal.ok || !completed.ok) return;
    expect(completed.amounts.reserve).toBe(0);
    expect(completed.amounts.individual).toBe(normal.amounts.individual + normal.amounts.reserve);
    expect(completed.shared + completed.individualOne + completed.individualTwo).toBe(completed.income);
  });

  it("rejects incomplete or negative income, deficits, and invalid percentages", () => {
    expect(calculateCoupleDistribution({ ...plan, incomeOne: "" }, defaultDistribution("400,00"), false).ok).toBe(false);
    expect(calculateCoupleDistribution({ ...plan, incomeOne: "-1" }, defaultDistribution("400,00"), false).ok).toBe(false);
    expect(calculateCoupleDistribution({ ...plan, incomeOne: "0", incomeTwo: "0" }, defaultDistribution("0"), false).ok).toBe(false);
    expect(calculateCoupleDistribution(plan, defaultDistribution("2000,00"), false).ok).toBe(false);
    const distribution = defaultDistribution("400,00");
    distribution.percentages.goals = 99;
    expect(calculateCoupleDistribution(plan, distribution, false).ok).toBe(false);
  });

  it("recalculates after income or percentage changes without changing the saved plan", () => {
    const distribution = defaultDistribution("400,00");
    const original = calculateCoupleDistribution(plan, distribution, false);
    const changed = calculateCoupleDistribution({ ...plan, incomeTwo: "800,00" }, {
      ...distribution, method: "custom",
      percentages: { ...distribution.percentages, goals: 20, individual: 25 }
    }, false);
    expect(original.ok && changed.ok).toBe(true);
    if (!original.ok || !changed.ok) return;
    expect(changed.amounts.goals).toBeGreaterThan(original.amounts.goals);
    expect(plan.saving).toBe("");
    expect(distribution.percentages.goals).toBe(10);
  });

  it("persists preferences and approved detail while accepting old documents", () => {
    const data = structuredClone(initialData);
    expect(isAppData(data)).toBe(true);
    const distribution = defaultDistribution("400,00");
    const result = calculateCoupleDistribution(plan, distribution, false);
    if (!result.ok) throw new Error(result.error);
    data.couple = { ...plan, distribution: { ...distribution, applied: { essentialCents: result.essential, amounts: result.amounts } } };
    expect(isAppData(data)).toBe(true);
    let stored = "";
    saveAppData({ setItem: (_key, value) => { stored = value; } }, data);
    expect(loadAppData({ getItem: () => stored }).couple).toEqual(data.couple);
  });
});
