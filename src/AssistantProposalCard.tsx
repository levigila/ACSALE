import { useState } from "react";
import { formatMoney, parseMoneyToCents } from "./finance";
import type { Card, FinancialGoal } from "./finance";
import type { AssistantActionProposal, AssistantProposalRecord } from "./serverStorage";

function moneyText(cents: number | null | undefined) {
  return cents === null || cents === undefined ? "" : (cents / 100).toFixed(2).replace(".", ",");
}

function updateValue(field: string, value: unknown) {
  if (field === "amountCents" && typeof value === "number") return formatMoney(value);
  if (field === "status") return value === "settled" ? "Realizada" : "Planejada";
  if (field === "goalAllocations") return "Veja as destinações detalhadas nos efeitos abaixo";
  return String(value ?? "") || "Não informado";
}

function auditText(value: Record<string, unknown> | null) {
  if (!value) return "sem registro anterior";
  const fields = Object.entries(value)
    .filter(([key]) => key !== "id" && key !== "entryIds")
    .slice(0, 5)
    .map(([key, item]) => `${key}: ${key.toLowerCase().includes("cents") && typeof item === "number" ? formatMoney(item) : String(item)}`);
  return fields.join(" · ") || "registro atualizado";
}

function proposalFieldLabel(key: string) {
  return ({
    name: "Nome", scope: "Responsável", institution: "Instituição", type: "Tipo",
    openingBalanceCents: "Saldo inicial", balanceDate: "Data do saldo",
    isMealBenefit: "Benefício restrito", isEmergencyReserve: "Reserva de emergência",
    notificationsEnabled: "Notificações", reminderDays: "Lembretes",
    limitCents: "Limite", usedLimitCents: "Limite utilizado", closingDay: "Fechamento",
    dueDay: "Vencimento", amountCents: "Valor", category: "Categoria", account: "Conta",
    endDate: "Data final", essential: "Essencial", automaticDebit: "Débito automático",
    fromAccount: "Origem", toAccount: "Destino", date: "Data", status: "Status",
    description: "Descrição", reserveTargetCents: "Alvo da reserva",
    weddingAmountConfirmed: "Saldo conciliado", incomeOne: "Renda participante 1",
    incomeTwo: "Renda participante 2", essentials: "Despesas essenciais",
    saving: "Metas e investimentos", leisure: "Lazer"
  } as Record<string, string>)[key] ?? key;
}

function proposalFieldValue(key: string, value: unknown) {
  if (key.endsWith("Cents") && (typeof value === "number" || value === null)) return formatMoney(value);
  if (key === "scope") return value === "shared" ? "Juntos" : value === "partner" ? "Acsa" : "Minhas";
  if (typeof value === "boolean") return value ? "Sim" : "Não";
  if (key === "reminderDays" && Array.isArray(value)) return value.map((day) => day === 0 ? "no dia" : `${day}d`).join(", ") || "nenhum";
  if (value === null || value === "") return "Não informado";
  return String(value);
}

function hasEffects(proposal: AssistantActionProposal): proposal is AssistantActionProposal & { effects: string[] } {
  return "effects" in proposal && Array.isArray(proposal.effects);
}

function proposalLabel(proposal: AssistantActionProposal) {
  if (proposal.type === "entry") return proposal.kind === "income" ? "Entrada" : "Saída";
  if (proposal.type === "entry_update") return "Editar movimentação";
  if (proposal.type === "delete") return "Excluir registro";
  if (proposal.type === "transfer") return "Transferência";
  if (proposal.type === "record_create") return `Novo ${proposal.record.collection === "accounts" ? "cadastro de conta" : proposal.record.collection === "cards" ? "cartão" : "despesa recorrente"}`;
  if (proposal.type === "record_update") return "Editar cadastro";
  if (proposal.type === "category_create") return "Nova categoria";
  if (proposal.type === "category_update") return "Editar categoria";
  if (proposal.type === "settings_update") return "Alterar planejamento";
  if (proposal.type === "goal") return "Alteração de meta";
  if (proposal.type === "goal_create") return "Nova meta";
  if (proposal.type === "card") return "Limite do cartão";
  return "Parcelamento";
}

export function AssistantProposalCard({
  record,
  busy,
  writesReady,
  categories,
  accounts,
  transferAccounts,
  goals,
  cards,
  onConfirm,
  onCancel,
  onEdit,
  onUndo,
  onInvalid
}: {
  record: AssistantProposalRecord;
  busy: boolean;
  writesReady: boolean;
  categories: string[];
  accounts: string[];
  transferAccounts: string[];
  goals: FinancialGoal[];
  cards: Card[];
  onConfirm: (id: string) => void;
  onCancel: (id: string) => void;
  onEdit: (id: string, proposal: AssistantActionProposal) => Promise<boolean>;
  onUndo: (id: string) => void;
  onInvalid: (message: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<AssistantActionProposal>(record.proposal);
  const [amount, setAmount] = useState(moneyText("amountCents" in record.proposal ? record.proposal.amountCents : undefined));
  const [moneyFields, setMoneyFields] = useState<Record<string, string>>(() => {
    const proposal = record.proposal;
    if (proposal.type === "goal") return {
      ...(proposal.targetCents !== undefined ? { targetCents: moneyText(proposal.targetCents) } : {}),
      ...(proposal.currentCents !== undefined ? { currentCents: moneyText(proposal.currentCents) } : {}),
      ...(proposal.monthlyContributionCents !== undefined ? { monthlyContributionCents: moneyText(proposal.monthlyContributionCents) } : {})
    };
    if (proposal.type === "goal_create") return {
      targetCents: moneyText(proposal.targetCents),
      monthlyContributionCents: moneyText(proposal.monthlyContributionCents)
    };
    if (proposal.type === "card") return {
      ...(proposal.limitCents !== undefined ? { limitCents: moneyText(proposal.limitCents) } : {}),
      ...(proposal.usedLimitCents !== undefined ? { usedLimitCents: moneyText(proposal.usedLimitCents) } : {})
    };
    return {};
  });
  const [installments, setInstallments] = useState(() => record.proposal.type === "installment"
    ? record.proposal.installments.map((item) => ({ ...item, amount: moneyText(item.amountCents) }))
    : []);
  const beginEditing = () => {
    setDraft(record.proposal);
    setAmount(moneyText("amountCents" in record.proposal ? record.proposal.amountCents : undefined));
    if (record.proposal.type === "goal") {
      setMoneyFields({
        ...(record.proposal.targetCents !== undefined ? { targetCents: moneyText(record.proposal.targetCents) } : {}),
        ...(record.proposal.currentCents !== undefined ? { currentCents: moneyText(record.proposal.currentCents) } : {}),
        ...(record.proposal.monthlyContributionCents !== undefined ? { monthlyContributionCents: moneyText(record.proposal.monthlyContributionCents) } : {})
      });
    } else if (record.proposal.type === "goal_create") {
      setMoneyFields({
        targetCents: moneyText(record.proposal.targetCents),
        monthlyContributionCents: moneyText(record.proposal.monthlyContributionCents)
      });
    } else if (record.proposal.type === "card") {
      setMoneyFields({
        ...(record.proposal.limitCents !== undefined ? { limitCents: moneyText(record.proposal.limitCents) } : {}),
        ...(record.proposal.usedLimitCents !== undefined ? { usedLimitCents: moneyText(record.proposal.usedLimitCents) } : {})
      });
    } else {
      setMoneyFields({});
    }
    setInstallments(record.proposal.type === "installment"
      ? record.proposal.installments.map((item) => ({ ...item, amount: moneyText(item.amountCents) }))
      : []);
    setEditing(true);
  };

  const setField = (key: string, value: unknown) => {
    setDraft((current) => ({ ...current, [key]: value }) as AssistantActionProposal);
  };
  const proposalForLookup = record.proposal;
  const goalForProposal = proposalForLookup.type === "goal"
    ? goals.find((item) => item.id === proposalForLookup.goalId)
    : undefined;
  const cardForProposal = proposalForLookup.type === "card"
    ? cards.find((item) => item.id === proposalForLookup.cardId)
    : undefined;
  const entryUpdate = record.proposal.type === "entry_update" ? record.proposal : undefined;
  const linkedAction = hasEffects(record.proposal) ? record.proposal : undefined;
  const setMoneyField = (key: string, value: string) => setMoneyFields((current) => ({ ...current, [key]: value }));
  const parseNonNegative = (value: string) => {
    const parsed = parseMoneyToCents(value);
    return parsed !== null && parsed >= 0 ? parsed : null;
  };
  const save = async () => {
    let updated = draft;
    if (draft.type === "entry" || draft.type === "transfer") {
      const amountCents = parseMoneyToCents(amount);
      if (amountCents === null || amountCents <= 0) {
        onInvalid("Informe um valor válido e maior que zero.");
        return;
      }
      updated = { ...draft, amountCents };
    } else if (draft.type === "goal" || draft.type === "goal_create") {
      const values: Record<string, number> = {};
      for (const [key, value] of Object.entries(moneyFields)) {
        const cents = parseNonNegative(value);
        if (cents === null) {
          onInvalid("Informe valores válidos e não negativos.");
          return;
        }
        values[key] = cents;
      }
      updated = { ...draft, ...values };
    } else if (draft.type === "card") {
      const values: Record<string, number | null> = {};
      for (const [key, value] of Object.entries(moneyFields)) {
        values[key] = value.trim() ? parseNonNegative(value) : null;
        if (value.trim() && values[key] === null) {
          onInvalid("Informe um limite válido e não negativo.");
          return;
        }
      }
      updated = { ...draft, ...values };
    } else if (draft.type === "installment") {
      const updatedInstallments = installments.map(({ amount: amountText, ...item }) => {
        const amountCents = parseMoneyToCents(amountText);
        return { ...item, amountCents };
      });
      if (updatedInstallments.some((item) => item.amountCents === null || item.amountCents <= 0)) {
        onInvalid("Informe valores válidos e maiores que zero em todas as parcelas.");
        return;
      }
      updated = {
        ...draft,
        installments: updatedInstallments.map((item) => ({
          amountCents: item.amountCents as number,
          date: item.date,
          status: item.status
        }))
      };
    }
    if (await onEdit(record.proposalId, updated)) setEditing(false);
  };

  const scopeLabel = (scope: "personal" | "partner" | "shared") =>
    scope === "personal" ? "Minhas" : scope === "partner" ? "Acsa" : "Juntos";
  const selectOptions = (values: string[], selected: string) => [...new Set([selected, ...values])];

  return <div className={`assistant-proposal ${record.proposalStatus}`}>
    <div className="assistant-proposal-heading"><b>Proposta para confirmar</b><span>{proposalLabel(record.proposal)}</span></div>
    {editing ? <div className="assistant-edit-form">
      {draft.type === "entry" && <>
        <label>Tipo<select value={draft.kind} onChange={(event) => setField("kind", event.target.value)}><option value="income">Entrada</option><option value="expense">Saída</option></select></label>
        <label>Valor (R$)<input value={amount} inputMode="decimal" onChange={(event) => setAmount(event.target.value)} /></label>
        <label>Categoria<select value={draft.category} onChange={(event) => setField("category", event.target.value)}>{selectOptions(categories, draft.category).map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Conta/cofrinho<select value={draft.account} onChange={(event) => setField("account", event.target.value)}>{selectOptions(accounts, draft.account).map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Data de vencimento (opcional)<input type="date" value={draft.date} onChange={(event) => setField("date", event.target.value)} /></label>
        <label>Data de pagamento/recebimento<input type="date" value={draft.paymentDate ?? ""} onChange={(event) => setField("paymentDate", event.target.value)} /></label>
        <label>Descrição<input value={draft.description} onChange={(event) => setField("description", event.target.value)} /></label>
        <label>Responsável<select value={draft.scope} onChange={(event) => setField("scope", event.target.value)}><option value="personal">Minhas</option><option value="partner">Acsa</option><option value="shared">Juntos</option></select></label>
        <label>Status<select value={draft.status} onChange={(event) => setField("status", event.target.value)}><option value="settled">Realizado</option><option value="planned">Planejado</option></select></label>
      </>}
      {draft.type === "transfer" && <>
        <label>Valor (R$)<input value={amount} inputMode="decimal" onChange={(event) => setAmount(event.target.value)} /></label>
        <label>Origem<select value={draft.fromAccount} onChange={(event) => setField("fromAccount", event.target.value)}>{selectOptions(transferAccounts, draft.fromAccount).map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Destino<select value={draft.toAccount} onChange={(event) => setField("toAccount", event.target.value)}>{selectOptions(transferAccounts, draft.toAccount).map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Data<input type="date" value={draft.date} onChange={(event) => setField("date", event.target.value)} /></label>
        <label>Descrição<input value={draft.description} onChange={(event) => setField("description", event.target.value)} /></label>
        <label>Responsável<select value={draft.scope} onChange={(event) => setField("scope", event.target.value)}><option value="personal">Minhas</option><option value="partner">Acsa</option><option value="shared">Juntos</option></select></label>
        <label>Status<select value={draft.status} onChange={(event) => setField("status", event.target.value)}><option value="settled">Realizado</option><option value="planned">Planejado</option></select></label>
      </>}
      {draft.type === "goal" && <>
        {draft.name !== undefined && <label>Nome<input value={draft.name} onChange={(event) => setField("name", event.target.value)} /></label>}
        {draft.targetCents !== undefined && <label>Valor-alvo (R$)<input value={moneyFields.targetCents ?? ""} inputMode="decimal" onChange={(event) => setMoneyField("targetCents", event.target.value)} /></label>}
        {draft.currentCents !== undefined && <label>Valor atual (R$)<input value={moneyFields.currentCents ?? ""} inputMode="decimal" onChange={(event) => setMoneyField("currentCents", event.target.value)} /></label>}
        {draft.targetDate !== undefined && <label>Data-alvo<input type="date" value={draft.targetDate} onChange={(event) => setField("targetDate", event.target.value)} /></label>}
        {draft.monthlyContributionCents !== undefined && <label>Aporte mensal (R$)<input value={moneyFields.monthlyContributionCents ?? ""} inputMode="decimal" onChange={(event) => setMoneyField("monthlyContributionCents", event.target.value)} /></label>}
      </>}
      {draft.type === "goal_create" && <>
        <label>Nome<input value={draft.name} onChange={(event) => setField("name", event.target.value)} /></label>
        <label>Valor-alvo (R$)<input value={moneyFields.targetCents ?? ""} inputMode="decimal" onChange={(event) => setMoneyField("targetCents", event.target.value)} /></label>
        <label>Data-alvo<input type="date" value={draft.targetDate} onChange={(event) => setField("targetDate", event.target.value)} /></label>
        <label>Aporte mensal (R$)<input value={moneyFields.monthlyContributionCents ?? ""} inputMode="decimal" onChange={(event) => setMoneyField("monthlyContributionCents", event.target.value)} /></label>
        <label>Responsável<select value={draft.scope} onChange={(event) => setField("scope", event.target.value)}><option value="personal">Minhas</option><option value="partner">Acsa</option><option value="shared">Juntos</option></select></label>
      </>}
      {draft.type === "card" && <>
        {draft.limitCents !== undefined && <label>Limite total (R$)<input value={moneyFields.limitCents ?? ""} inputMode="decimal" onChange={(event) => setMoneyField("limitCents", event.target.value)} /></label>}
        {draft.usedLimitCents !== undefined && <label>Limite utilizado (R$)<input value={moneyFields.usedLimitCents ?? ""} inputMode="decimal" onChange={(event) => setMoneyField("usedLimitCents", event.target.value)} /></label>}
      </>}
      {draft.type === "installment" && <>
        <label>Descrição<input value={draft.name} onChange={(event) => setField("name", event.target.value)} /></label>
        <label>Categoria<select value={draft.category} onChange={(event) => setField("category", event.target.value)}>{selectOptions(categories, draft.category).map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Conta/cartão<select value={draft.account} onChange={(event) => setField("account", event.target.value)}>{selectOptions(accounts, draft.account).map((item) => <option key={item}>{item}</option>)}</select></label>
        <label>Responsável<select value={draft.scope} onChange={(event) => setField("scope", event.target.value)}><option value="personal">Minhas</option><option value="partner">Acsa</option><option value="shared">Juntos</option></select></label>
        {installments.map((item, index) => <div className="assistant-installment-edit" key={index}>
          <label>Parcela {index + 1} (R$)<input value={item.amount} inputMode="decimal" onChange={(event) => setInstallments((current) => current.map((part, partIndex) => partIndex === index ? { ...part, amount: event.target.value } : part))} /></label>
          <label>Vencimento<input type="date" value={item.date} onChange={(event) => setInstallments((current) => current.map((part, partIndex) => partIndex === index ? { ...part, date: event.target.value } : part))} /></label>
          <label>Status<select value={item.status} onChange={(event) => setInstallments((current) => current.map((part, partIndex) => partIndex === index ? { ...part, status: event.target.value as "planned" | "settled" } : part))}><option value="planned">Planejado</option><option value="settled">Realizado</option></select></label>
        </div>)}
      </>}
      <div className="assistant-card-actions">
        <button type="button" className="button button-primary button-small" disabled={busy} onClick={() => void save()}>Salvar edição</button>
        <button type="button" className="button button-ghost button-small" disabled={busy} onClick={() => setEditing(false)}>Voltar</button>
      </div>
    </div> : <>
      <dl className="assistant-proposal-details">
        {record.proposal.type === "entry" && <>
          <div><dt>Valor</dt><dd>{formatMoney(record.proposal.amountCents)}</dd></div>
          <div><dt>Categoria</dt><dd>{record.proposal.category}</dd></div>
          <div><dt>Conta/cofrinho</dt><dd>{record.proposal.account}</dd></div>
          <div><dt>Vencimento</dt><dd>{record.proposal.date || "Sem vencimento"}</dd></div>
          <div><dt>Pagamento/recebimento</dt><dd>{record.proposal.paymentDate || "Não informado"}</dd></div>
          <div><dt>Descrição</dt><dd>{record.proposal.description}</dd></div>
          <div><dt>Responsável</dt><dd>{scopeLabel(record.proposal.scope)}</dd></div>
          <div><dt>Status</dt><dd>{record.proposal.status === "settled" ? "Realizado" : "Planejado"}</dd></div>
        </>}
        {entryUpdate && <>
          <div><dt>Movimentação</dt><dd>{entryUpdate.before.description} · {formatMoney(entryUpdate.before.amountCents)} · {entryUpdate.before.account}</dd></div>
          <div><dt>Responsável</dt><dd>{scopeLabel(entryUpdate.before.scope)}</dd></div>
          {Object.entries(entryUpdate.changes).map(([field, value]) => <div key={field}>
            <dt>{({ amountCents: "Valor", category: "Categoria", description: "Descrição", account: "Conta", date: "Vencimento", paymentDate: "Pagamento/recebimento", status: "Status", note: "Observação" } as Record<string, string>)[field] ?? field}</dt>
            <dd>{updateValue(field, Object.entries(entryUpdate.before).find(([key]) => key === field)?.[1])} → {updateValue(field, value)}</dd>
          </div>)}
        </>}
        {linkedAction && <div>
          <dt>{linkedAction.type === "delete" ? "Exclusão e efeitos" : "Efeitos da alteração"}</dt>
          <dd>{linkedAction.type === "delete" && linkedAction.targetType === "categories" && <strong>Categoria global: afeta todas as abas. </strong>}
            <ul>{linkedAction.effects.map((effect, index) => <li key={index}>{effect}</li>)}</ul>
          </dd>
        </div>}
        {record.proposal.type === "transfer" && <>
          <div><dt>Valor</dt><dd>{formatMoney(record.proposal.amountCents)}</dd></div>
          <div><dt>Origem → destino</dt><dd>{record.proposal.fromAccount} → {record.proposal.toAccount}</dd></div>
          <div><dt>Data</dt><dd>{record.proposal.date}</dd></div>
          <div><dt>Descrição</dt><dd>{record.proposal.description}</dd></div>
          <div><dt>Responsável</dt><dd>{scopeLabel(record.proposal.scope)}</dd></div>
          <div><dt>Status</dt><dd>{record.proposal.status === "settled" ? "Realizada" : "Planejada"}</dd></div>
        </>}
        {record.proposal.type === "record_create" && <>
          <div><dt>Cadastro</dt><dd>{proposalLabel(record.proposal)}</dd></div>
          {Object.entries(record.proposal.record)
            .filter(([key]) => key !== "collection")
            .map(([key, value]) => <div key={key}><dt>{proposalFieldLabel(key)}</dt><dd>{proposalFieldValue(key, value)}</dd></div>)}
        </>}
        {record.proposal.type === "category_create" && <>
          <div><dt>Categoria</dt><dd>{record.proposal.name}</dd></div>
          {record.proposal.style && <div><dt>Estilo</dt><dd>{record.proposal.style.icon} · {record.proposal.style.color}</dd></div>}
        </>}
        {record.proposal.type === "category_update" && <>
          <div><dt>Categoria</dt><dd>{record.proposal.category}{record.proposal.name ? ` → ${record.proposal.name}` : ""}</dd></div>
          {record.proposal.style && <div><dt>Estilo</dt><dd>{record.proposal.style.icon} · {record.proposal.style.color}</dd></div>}
        </>}
        {record.proposal.type === "goal" && <>
          <div><dt>Meta</dt><dd>{record.proposal.name ?? goalForProposal?.name ?? record.proposal.goalId}</dd></div>
          {goalForProposal && <div><dt>Responsável</dt><dd>{scopeLabel(goalForProposal.scope ?? "shared")}</dd></div>}
          <div><dt>{record.proposal.targetCents === undefined ? "Alvo atual" : "Novo alvo"}</dt><dd>{formatMoney(record.proposal.targetCents ?? goalForProposal?.targetCents ?? null)}</dd></div>
          <div><dt>{record.proposal.currentCents === undefined ? "Valor atual" : "Novo valor atual"}</dt><dd>{formatMoney(record.proposal.currentCents ?? goalForProposal?.currentCents ?? null)}</dd></div>
          <div><dt>{record.proposal.targetDate === undefined ? "Prazo atual" : "Novo prazo"}</dt><dd>{(record.proposal.targetDate ?? goalForProposal?.targetDate) || "Não definido"}</dd></div>
          <div><dt>{record.proposal.monthlyContributionCents === undefined ? "Aporte mensal atual" : "Novo aporte mensal"}</dt><dd>{formatMoney(record.proposal.monthlyContributionCents ?? goalForProposal?.monthlyContributionCents ?? null)}</dd></div>
        </>}
        {record.proposal.type === "goal_create" && <>
          <div><dt>Meta</dt><dd>{record.proposal.name}</dd></div>
          <div><dt>Alvo</dt><dd>{formatMoney(record.proposal.targetCents)}</dd></div>
          <div><dt>Saldo inicial</dt><dd>{formatMoney(0)}</dd></div>
          <div><dt>Prazo</dt><dd>{record.proposal.targetDate || "Não definido"}</dd></div>
          <div><dt>Aporte mensal</dt><dd>{formatMoney(record.proposal.monthlyContributionCents)}</dd></div>
          <div><dt>Responsável</dt><dd>{scopeLabel(record.proposal.scope)}</dd></div>
        </>}
        {record.proposal.type === "card" && <>
          <div><dt>Cartão</dt><dd>{cardForProposal?.name ?? record.proposal.cardId}</dd></div>
          <div><dt>{record.proposal.limitCents === undefined ? "Limite total atual" : "Novo limite total"}</dt><dd>{formatMoney(record.proposal.limitCents !== undefined ? record.proposal.limitCents : cardForProposal?.limitCents ?? null)}</dd></div>
          <div><dt>{record.proposal.usedLimitCents === undefined ? "Limite utilizado atual" : "Novo limite utilizado"}</dt><dd>{formatMoney(record.proposal.usedLimitCents !== undefined ? record.proposal.usedLimitCents : cardForProposal?.usedLimitCents ?? null)}</dd></div>
        </>}
        {record.proposal.type === "installment" && <>
          <div><dt>Compra</dt><dd>{record.proposal.name}</dd></div>
          <div><dt>Categoria / conta</dt><dd>{record.proposal.category} · {record.proposal.account}</dd></div>
          <div><dt>Responsável</dt><dd>{scopeLabel(record.proposal.scope)}</dd></div>
          <div><dt>Total parcelado</dt><dd>{formatMoney(record.proposal.installments.reduce((sum, item) => sum + item.amountCents, 0))}</dd></div>
          {record.proposal.installments.map((item, index) => <div key={index}><dt>Parcela {index + 1}</dt><dd>{formatMoney(item.amountCents)} · {item.date} · {item.status === "settled" ? "Realizada" : "Planejada"}</dd></div>)}
        </>}
      </dl>
      {record.proposalStatus === "pending" && <div className="assistant-card-actions">
        <button type="button" className="button button-primary button-small" disabled={busy || !writesReady} title={!writesReady ? "Aguarde o salvamento das alterações atuais." : undefined} onClick={() => onConfirm(record.proposalId)}>Confirmar</button>
        {["entry", "transfer", "goal", "goal_create", "card", "installment"].includes(record.proposal.type) && <button type="button" className="button button-outline button-small" disabled={busy} onClick={beginEditing}>Editar</button>}
        <button type="button" className="button button-ghost button-small" disabled={busy} onClick={() => onCancel(record.proposalId)}>Cancelar</button>
      </div>}
      {record.proposalStatus === "confirmed" && <div className="assistant-card-actions">
        <span className="assistant-action-status">Ação confirmada e registrada.</span>
        {record.auditId && !record.undoneAt && <button type="button" className="button button-outline button-small" disabled={busy || !writesReady} title={!writesReady ? "Aguarde o salvamento das alterações atuais." : undefined} onClick={() => onUndo(record.auditId!)}>Desfazer</button>}
        {record.undoneAt && <span className="assistant-action-status">Ação desfeita.</span>}
      </div>}
      {record.auditId && record.auditActor && record.auditCreatedAt && <div className="assistant-audit">
        <span>Auditoria: {record.auditActor} · {new Date(record.auditCreatedAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</span>
        <span>Antes: {auditText(record.auditBefore)} → depois: {auditText(record.auditAfter)}.</span>
        {record.undoneAt && <span>Desfeito em {new Date(record.undoneAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}.</span>}
      </div>}
      {record.proposalStatus === "cancelled" && <span className="assistant-action-status">Proposta cancelada; nada foi salvo.</span>}
    </>}
  </div>;
}
