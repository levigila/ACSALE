import { useState } from "react";
import {
  calculateAccountBalance, calculateGoalSuggestion, calculateMonth, calculateThreeMonthReserveTarget,
  formatMoney, parseMoneyToCents, resolveFinancialScope
} from "./finance";
import type { AppData, CoupleDistributionCategory, CoupleDistributionMethod, CouplePlan } from "./finance";
import { calculateCoupleDistribution, coupleMoneyText, defaultDistribution, distributionCategories } from "./coupleDistribution";

export function CoupleDistributionPanel({ data, plan, month, onChange }: {
  data: AppData;
  plan: CouplePlan;
  month: string;
  onChange: (plan: CouplePlan) => void;
}) {
  const distribution = plan.distribution ?? defaultDistribution(plan.essentials);
  const update = (changes: Partial<typeof distribution>) => onChange({
    ...plan, distribution: { ...distribution, ...changes }
  });
  const sharedEntries = data.entries.filter((entry) => entry.scope === "shared");
  const sharedBills = data.recurringBills.filter((bill) => bill.scope === "shared" && (!bill.endDate || bill.endDate.slice(0, 7) >= month));
  const essentials = sharedBills.filter((bill) => bill.essential);
  const unknownBills = essentials.some((bill) => bill.amountCents === null);
  const knownBills = essentials.reduce((sum, bill) => sum + (bill.amountCents ?? 0), 0);
  const totals = calculateMonth(sharedEntries, month);
  const reserveAccount = data.accounts.find((account) => account.isEmergencyReserve && resolveFinancialScope(account) === "shared");
  const reserveBalance = reserveAccount ? calculateAccountBalance(reserveAccount, sharedEntries, (data.transfers ?? []).filter((transfer) => transfer.scope === "shared")) : null;
  const reserveComplete = reserveBalance !== null && data.reserveTargetCents > 0 && reserveBalance >= data.reserveTargetCents;
  const result = calculateCoupleDistribution(plan, distribution, reserveComplete);
  const [edits, setEdits] = useState<{ signature: string; values: Partial<Record<CoupleDistributionCategory, string>> }>({ signature: "", values: {} });
  const signature = JSON.stringify({ incomeOne: plan.incomeOne, incomeTwo: plan.incomeTwo, distribution: { ...distribution, applied: undefined }, reserveComplete });
  const draft = edits.signature === signature ? edits.values : {};
  const amounts = result.ok ? { ...result.amounts } : null;
  let draftError = "";
  if (amounts && result.ok) {
    for (const { key } of distributionCategories) {
      if (key === "individual" || draft[key] === undefined) continue;
      const value = parseMoneyToCents(draft[key] ?? "");
      if (value === null || !Number.isSafeInteger(value) || value < 0 || value > 1_000_000_000_000) {
        draftError = "Informe valores válidos e não negativos em todas as categorias editadas.";
      } else amounts[key] = value;
    }
    const sharedOther = amounts.reserve + amounts.investments + amounts.goals + amounts.leisure + amounts.variable;
    if (sharedOther > result.available) draftError = "As categorias compartilhadas superam o saldo disponível.";
    amounts.individual = Math.max(0, result.available - sharedOther);
    if (Object.values(amounts).some((value) => value > 1_000_000_000_000) ||
        result.essential + amounts.variable > 1_000_000_000_000 ||
        amounts.reserve + amounts.investments + amounts.goals > 1_000_000_000_000) {
      draftError = "Os valores ultrapassam o limite de armazenamento do planejamento.";
    }
  }
  const applied = distribution.applied;
  const appliedMatches = applied &&
    parseMoneyToCents(plan.essentials) === applied.essentialCents + applied.amounts.variable &&
    parseMoneyToCents(plan.saving) === applied.amounts.reserve + applied.amounts.investments + applied.amounts.goals &&
    parseMoneyToCents(plan.leisure) === applied.amounts.leisure;
  const goals = data.goals.filter((goal) => resolveFinancialScope(goal) === "shared" || resolveFinancialScope(goal) === null);
  const monthDate = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1);
  const referenceTarget = calculateThreeMonthReserveTarget(essentials, monthDate);

  const apply = () => {
    if (!amounts || !result.ok || draftError) return;
    if (!window.confirm("Aplicar esta prévia aos valores do planejamento? Nenhuma movimentação financeira será criada.")) return;
    onChange({
      ...plan,
      essentials: coupleMoneyText(result.essential + amounts.variable),
      saving: coupleMoneyText(amounts.reserve + amounts.investments + amounts.goals),
      leisure: coupleMoneyText(amounts.leisure),
      distribution: { ...distribution, applied: { essentialCents: result.essential, amounts } }
    });
  };
  return <section className="panel couple-distribution">
    <div className="panel-heading"><div><h3>Distribuição inteligente do orçamento</h3><p>Prévia independente do planejamento aprovado. Nenhuma movimentação real é criada.</p></div></div>
    <div className="simulator-fields">
      <label className="field"><span>Metodologia</span><select value={distribution.method} onChange={(event) => update({ method: event.target.value as CoupleDistributionMethod })}>
        <option value="intelligent">Inteligente (recomendada)</option><option value="50-30-20">50/30/20 — referência</option>
        <option value="60-20-20">60/20/20 — referência</option><option value="custom">Personalizada</option>
      </select></label>
      <label className="field"><span>Despesas essenciais mensais para a prévia (R$)</span><input value={distribution.essentialBase} onChange={(event) => update({ essentialBase: event.target.value })} inputMode="decimal" placeholder="Não informado" /></label>
    </div>
    <p className="formula-note">Percentuais aplicados ao saldo após despesas essenciais; a soma deve ser 100%. Ao alterar rendas ou percentuais, ajustes não aplicados da prévia são reiniciados.</p>
    <div className="couple-distribution-list">
      {distributionCategories.map(({ key, label }) => <div className="couple-distribution-row" key={key}>
        <b>{label}</b>
        <label><span>Percentual (%)</span><input type="number" min="0" max="100" step="1" value={distribution.percentages[key]}
          onChange={(event) => {
            const value = event.target.valueAsNumber;
            if (Number.isInteger(value) && value >= 0 && value <= 100) update({ percentages: { ...distribution.percentages, [key]: value } });
          }} /></label>
        <label><span>{key === "individual" ? "Saldo calculado" : "Valor da prévia (R$)"}</span><input inputMode="decimal" readOnly={key === "individual"}
          value={amounts ? (draft[key] ?? coupleMoneyText(amounts[key])) : ""} onChange={(event) => setEdits({ signature, values: { ...draft, [key]: event.target.value } })} /></label>
        <span>Recomendado: {formatMoney(result.ok ? result.amounts[key] : null)}</span>
      </div>)}
    </div>
    {!result.ok && <p className="deficit-message" role="alert">{result.error}</p>}
    {draftError && <p className="deficit-message" role="alert">{draftError}</p>}
    {amounts && result.ok && <>
      <div className="formula-note">Renda conjunta: <b>{formatMoney(result.income)}</b> · Essenciais: <b>{formatMoney(result.essential)}</b> · Demais categorias compartilhadas: <b>{formatMoney(result.income - result.essential - amounts.individual)}</b> · Pote compartilhado: <b>{formatMoney(result.income - amounts.individual)}</b> · Individuais: <b>{formatMoney(Math.ceil(amounts.individual / 2))}</b> e <b>{formatMoney(Math.floor(amounts.individual / 2))}</b> · Não alocado: <b>{formatMoney(0)}</b>. Se houver centavo indivisível, ele vai ao participante 1.</div>
      {result.essential > result.income / 2 && <p className="deficit-message">Despesas essenciais acima de 50% da renda conjunta.</p>}
      {distribution.method !== "intelligent" && distribution.method !== "custom" && <p className="formula-note">
        Referência {distribution.method}: necessidades (essenciais + variáveis) {((result.essential + amounts.variable) * 100 / result.income).toFixed(1)}%; desejos (lazer + individuais) {((amounts.leisure + amounts.individual) * 100 / result.income).toFixed(1)}%; reserva, investimentos e metas {((amounts.reserve + amounts.investments + amounts.goals) * 100 / result.income).toFixed(1)}%. São indicadores, não gastos obrigatórios.
      </p>}
      <button type="button" className="button button-primary button-small" disabled={Boolean(draftError)} onClick={apply}>Aplicar distribuição recomendada</button>
    </>}
    {applied && !appliedMatches && <p className="deficit-message">Os campos aprovados foram alterados; a divisão detalhada anterior não representa mais o planejamento atual.</p>}
    {appliedMatches && applied && <p className="formula-note">Planejamento aplicado: reserva {formatMoney(applied.amounts.reserve)}, investimentos {formatMoney(applied.amounts.investments)}, metas {formatMoney(applied.amounts.goals)}, variáveis {formatMoney(applied.amounts.variable)}, lazer {formatMoney(applied.amounts.leisure)}.</p>}
    <h3>Referências de Juntos — {month}</h3>
    <p className="formula-note">Despesas essenciais recorrentes cadastradas: {formatMoney(knownBills)}{unknownBills ? " (há valores não informados)" : ""}. Não somamos lançamentos às recorrências para evitar duplicidade. No período: despesas previstas {formatMoney(totals.plannedExpense)} e realizadas {formatMoney(totals.settledExpense)}.</p>
    <button type="button" className="button button-outline button-small" disabled={unknownBills || essentials.length === 0} onClick={() => update({ essentialBase: coupleMoneyText(knownBills) })}>Usar recorrências essenciais na prévia</button>
    <p className="formula-note">Reserva: {reserveAccount ? `${reserveAccount.name}, saldo atual ${formatMoney(reserveBalance)}` : "conta compartilhada não definida"} · alvo global {formatMoney(data.reserveTargetCents)} · referência de três meses {formatMoney(referenceTarget)}. {reserveComplete ? "Alvo alcançado; percentual da reserva redirecionado aos potes individuais." : reserveBalance !== null && data.reserveTargetCents > reserveBalance ? `Faltam ${formatMoney(data.reserveTargetCents - reserveBalance)}.` : "Confira os dados da reserva."}</p>
    {goals.length > 0 && <div className="formula-note">Metas de Juntos:
      <ul>{goals.map((goal) => {
        const suggestion = calculateGoalSuggestion(goal, monthDate);
        return <li key={goal.id}>{goal.name}: {suggestion.targetReached ? "concluída" : suggestion.requiredMonthlyCents === null ? "sem prazo válido ou prazo vencido" : `${formatMoney(suggestion.requiredMonthlyCents)}/mês necessários${amounts && suggestion.requiredMonthlyCents > amounts.goals ? " — acima do orçamento total para metas" : ""}`}</li>;
      })}</ul>
    </div>}
  </section>;
}
