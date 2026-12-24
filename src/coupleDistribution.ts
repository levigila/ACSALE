import { parseMoneyToCents } from "./finance";
import type { CoupleDistribution, CoupleDistributionCategory, CoupleDistributionValues, CouplePlan } from "./finance";

export const distributionCategories: { key: CoupleDistributionCategory; label: string }[] = [
  { key: "reserve", label: "Reserva de emergência" },
  { key: "investments", label: "Investimentos conjuntos" },
  { key: "goals", label: "Metas financeiras" },
  { key: "leisure", label: "Lazer compartilhado" },
  { key: "variable", label: "Despesas variáveis" },
  { key: "individual", label: "Saldo para os potes individuais" }
];

export function defaultDistribution(essentialBase: string): CoupleDistribution {
  return {
    method: "intelligent",
    essentialBase,
    percentages: { reserve: 20, investments: 15, goals: 10, leisure: 10, variable: 10, individual: 35 }
  };
}

export function calculateCoupleDistribution(plan: CouplePlan, distribution: CoupleDistribution, reserveComplete: boolean) {
  const parsed = [plan.incomeOne, plan.incomeTwo, distribution.essentialBase].map((value) => parseMoneyToCents(value));
  if (parsed.some((value) => value === null || !Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000_000)) {
    return { ok: false, error: "Informe as duas rendas e as despesas essenciais com valores válidos e não negativos." } as const;
  }
  const [incomeOne, incomeTwo, essential] = parsed as [number, number, number];
  const income = incomeOne + incomeTwo;
  if (income === 0) return { ok: false, error: "A renda conjunta deve ser maior que zero para calcular uma recomendação." } as const;
  const weights = distributionCategories.map(({ key }) => distribution.percentages[key]);
  if (weights.some((value) => !Number.isInteger(value) || value < 0 || value > 100) ||
      weights.reduce((sum, value) => sum + value, 0) !== 100) {
    return { ok: false, error: "Os percentuais devem ser inteiros entre 0 e 100 e somar 100%." } as const;
  }
  if (essential > income) return { ok: false, error: `As despesas essenciais superam a renda em ${((essential - income) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}. Nenhuma categoria adicional foi recomendada.` } as const;

  const available = income - essential;
  const effective = { ...distribution.percentages };
  if (reserveComplete) {
    effective.individual += effective.reserve;
    effective.reserve = 0;
  }
  const shares = distributionCategories.map(({ key }, index) => {
    const raw = available * effective[key];
    return { key, index, cents: Math.floor(raw / 100), remainder: raw % 100 };
  });
  let remainder = available - shares.reduce((sum, item) => sum + item.cents, 0);
  for (const item of [...shares].sort((a, b) => b.remainder - a.remainder || a.index - b.index)) {
    if (remainder <= 0) break;
    item.cents += 1;
    remainder -= 1;
  }
  const amounts = Object.fromEntries(shares.map(({ key, cents }) => [key, cents])) as CoupleDistributionValues;
  const individualOne = Math.ceil(amounts.individual / 2);
  const individualTwo = Math.floor(amounts.individual / 2);
  const shared = income - amounts.individual;
  return { ok: true, income, essential, available, amounts, shared, individualOne, individualTwo, effective } as const;
}

export function coupleMoneyText(cents: number): string {
  return `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, "0")}`;
}
