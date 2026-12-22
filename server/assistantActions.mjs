import { isDeepStrictEqual } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { documentSchema } from "./schema.mjs";

export class AssistantActionError extends Error {}

export function accountReferences(document, name) {
  return {
    entries: document.entries.filter((item) => item.account === name).map((item) => item.id).sort(),
    recurringBills: (document.recurringBills ?? []).filter((item) => item.account === name).map((item) => item.id).sort(),
    installmentPlans: (document.installmentPlans ?? []).filter((item) => item.account === name).map((item) => item.id).sort(),
    transfers: (document.transfers ?? []).filter((item) => item.fromAccount === name || item.toAccount === name).map((item) => item.id).sort()
  };
}

const labels = {
  entries: "Movimentação", goals: "Meta", accounts: "Conta", cards: "Cartão",
  transfers: "Transferência", recurringBills: "Despesa recorrente",
  installmentPlans: "Plano de parcelas", categories: "Categorias", categoryStyles: "Estilos de categorias",
  reserveTargetCents: "Alvo da reserva", couple: "Planejamento do casal", weddingAmountConfirmed: "Saldo da meta prioritária"
};
const fields = {
  amountCents: "valor", currentCents: "saldo da meta", totalCents: "total das parcelas",
  targetCents: "valor da meta", monthlyContributionCents: "aporte mensal",
  openingBalanceCents: "saldo inicial", limitCents: "limite", usedLimitCents: "limite utilizado",
  category: "categoria", account: "conta", date: "vencimento", paymentDate: "pagamento/recebimento",
  status: "status", description: "descrição", note: "observação",
  goalAllocations: "destinações", recurringBillId: "vínculo recorrente", entryIds: "parcelas",
  scope: "responsável", name: "nome", kind: "tipo", owner: "titular", institution: "instituição",
  type: "tipo", balanceDate: "data do saldo", fromAccount: "origem", toAccount: "destino"
};

function display(value, key = "", data = null) {
  if (value === undefined || value === null || value === "") return "não informado";
  if (key.endsWith("Cents") && typeof value === "number") return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value / 100);
  if (key === "status") return value === "settled" ? "realizado" : "previsto";
  if (key === "scope") return ({ personal: "Minhas", partner: "Acsa", shared: "Juntos" })[value] ?? String(value);
  if (key === "goalAllocations" && Array.isArray(value)) return value.map((item) => {
    const destination = item.destinationType === "goal" ? data?.goals.find((goal) => goal.id === item.destinationId) : data?.accounts.find((account) => account.id === item.destinationId);
    return `${destination?.name ?? item.destinationId}: ${display(item.amountCents, "amountCents")}`;
  }).join(", ") || "nenhuma";
  if (key === "entryIds" && Array.isArray(value)) return value.map((id) => data?.entries.find((entry) => entry.id === id)?.description ?? id).join(", ");
  if (Array.isArray(value)) return value.map((item) => display(item, "", data)).join(", ");
  if (typeof value === "object") return Object.entries(value)
    .filter(([field]) => field !== "id")
    .map(([field, item]) => `${fields[field] ?? field}: ${display(item, field, data)}`).join("; ");
  return String(value);
}

function describe(change, source) {
  const label = labels[change.collection] ?? change.collection;
  const item = change.before ?? change.after;
  const name = item?.description ?? item?.name ?? change.id;
  if (change.property && change.collection === "categories") {
    const removed = change.before.filter((item) => !change.after.includes(item));
    const added = change.after.filter((item) => !change.before.includes(item));
    return `${label}: ${removed.length ? `remover ${removed.join(", ")}` : ""}${removed.length && added.length ? "; " : ""}${added.length ? `adicionar ${added.join(", ")}` : ""}`;
  }
  if (change.property && change.collection === "categoryStyles") {
    const keys = [...new Set([...Object.keys(change.before ?? {}), ...Object.keys(change.after ?? {})])]
      .filter((key) => !isDeepStrictEqual(change.before?.[key], change.after?.[key]));
    return `${label}: ${keys.map((key) => `${key}: ${display(change.before?.[key], "", source)} → ${display(change.after?.[key], "", source)}`).join("; ")}`;
  }
  if (change.property) return `${label}: ${display(change.before, "", source)} → ${display(change.after, "", source)}`;
  if (change.after === null) return `${label} "${name}": excluir (${display(change.before, "", source)})`;
  if (change.before === null) return `${label} "${name}": adicionar (${display(change.after, "", source)})`;
  const differences = [...new Set([...Object.keys(change.before), ...Object.keys(change.after)])]
    .filter((key) => key !== "id" && !isDeepStrictEqual(change.before[key], change.after[key]))
    .map((key) => `${fields[key] ?? key}: ${display(change.before[key], key, source)} → ${display(change.after[key], key, source)}`);
  return `${label} "${name}": ${differences.join("; ")}`;
}

export function prepareLinkedAction(source, proposal) {
  const document = structuredClone(source);
  const changeSet = [];
  function record(collection, before, after) {
    if (isDeepStrictEqual(before, after)) return;
    const id = after?.id ?? before?.id;
    const items = document[collection] ?? [];
    const index = items.findIndex((item) => item.id === id);
    if (index >= 0) items.splice(index, 1, ...(after ? [after] : []));
    else if (after) items.push(after);
    document[collection] = items;
    changeSet.push({ collection, id, index: index < 0 ? items.length - 1 : index, before: before ?? null, after: after ?? null });
  }
  function property(key, after) {
    const before = document[key] ?? null;
    if (isDeepStrictEqual(before, after)) return;
    document[key] = after;
    changeSet.push({ collection: key, id: key, property: true, before, after });
  }
  function adjustGoals(before, after) {
    const contribution = (entry, goalId) => entry?.kind === "income" && entry.status === "settled"
      ? (entry.goalAllocations ?? []).filter((item) => item.destinationType === "goal" && item.destinationId === goalId)
        .reduce((sum, item) => sum + item.amountCents, 0)
      : 0;
    for (const goal of [...document.goals]) {
      const delta = contribution(after, goal.id) - contribution(before, goal.id);
      if (delta) record("goals", goal, { ...goal, currentCents: Math.max(0, goal.currentCents + delta) });
    }
  }
  function editEntry(before, after) {
    record("entries", before, after);
    adjustGoals(before, after);
  }
  function unlinkAllocations(predicate) {
    for (const entry of [...document.entries]) {
      if (entry.goalAllocations?.some(predicate)) {
        const { goalAllocations: _removed, ...updated } = entry;
        editEntry(entry, updated);
      }
    }
  }
  function removeEntry(entry) {
    editEntry(entry, null);
    if (entry.installmentPlanId) {
      const plan = document.installmentPlans.find((item) => item.id === entry.installmentPlanId);
      if (!plan) throw new AssistantActionError("Plano de parcelas não encontrado.");
      const entryIds = plan.entryIds.filter((id) => id !== entry.id);
      const totalCents = entryIds.reduce((sum, id) => sum + document.entries.find((item) => item.id === id).amountCents, 0);
      record("installmentPlans", plan, entryIds.length ? { ...plan, entryIds, totalCents } : null);
    }
  }
  function owner(scope) {
    return scope === "partner" ? "Acsa" : scope === "shared" ? "Juntos" : "Pessoal";
  }
  function assertUniqueAccountName(name, excludedId = null) {
    if ([...document.accounts, ...document.cards].some((item) => item.id !== excludedId && item.name === name)) {
      throw new AssistantActionError("Já existe uma conta ou cartão com esse nome.");
    }
  }
  function updateAccountReferences(previousName, nextName, includeTransfers) {
    for (const entry of [...document.entries]) if (entry.account === previousName) {
      record("entries", entry, { ...entry, account: nextName });
    }
    for (const bill of [...(document.recurringBills ?? [])]) if (bill.account === previousName) {
      record("recurringBills", bill, { ...bill, account: nextName });
    }
    for (const plan of [...(document.installmentPlans ?? [])]) if (plan.account === previousName) {
      record("installmentPlans", plan, { ...plan, account: nextName });
    }
    if (includeTransfers) for (const transfer of [...(document.transfers ?? [])]) {
      if (transfer.fromAccount === previousName || transfer.toAccount === previousName) record("transfers", transfer, {
        ...transfer,
        fromAccount: transfer.fromAccount === previousName ? nextName : transfer.fromAccount,
        toAccount: transfer.toAccount === previousName ? nextName : transfer.toAccount
      });
    }
  }
  function normalizeCreatedRecord(recordValue) {
    const { collection, ...values } = recordValue;
    const id = randomUUID();
    if (collection === "accounts") {
      assertUniqueAccountName(values.name);
      if (values.openingBalanceCents !== null && !values.balanceDate) throw new AssistantActionError("Informe a data-base do saldo inicial da conta.");
      if (values.isEmergencyReserve && (values.openingBalanceCents === null || !values.balanceDate)) throw new AssistantActionError("A reserva de emergência exige saldo-base e data confirmados.");
      if (values.isEmergencyReserve && values.isMealBenefit) throw new AssistantActionError("Uma conta de benefício restrita não pode ser a reserva de emergência.");
      return {
        collection,
        item: {
          id, ...values,
          isMealBenefit: values.isMealBenefit || values.type === "Conta de benefício",
          owner: owner(values.scope)
        }
      };
    }
    if (collection === "cards") {
      assertUniqueAccountName(values.name);
      return { collection, item: { id, ...values, owner: owner(values.scope) } };
    }
    if (collection === "recurringBills") return { collection, item: { id, ...values } };
    throw new AssistantActionError("Tipo de cadastro não suportado.");
  }
  function renameCategoryReferences(before, after) {
    for (const entry of [...document.entries]) if (entry.category === before) record("entries", entry, { ...entry, category: after });
    for (const bill of [...(document.recurringBills ?? [])]) if (bill.category === before) record("recurringBills", bill, { ...bill, category: after });
    for (const plan of [...(document.installmentPlans ?? [])]) if (plan.category === before) record("installmentPlans", plan, { ...plan, category: after });
  }
  if (proposal.type === "entry_update") {
    const before = document.entries.find((item) => item.id === proposal.entryId);
    if (!before || !isDeepStrictEqual(before, proposal.before)) throw new AssistantActionError("Movimentação alterada desde a proposta.");
    const after = { ...before, ...proposal.changes };
    if (before.goalAllocations?.length && after.amountCents !== before.amountCents && !proposal.changes.goalAllocations) {
      throw new AssistantActionError("Para mudar o valor desta entrada, informe também como dividir o novo valor entre as metas.");
    }
    editEntry(before, after);
    if (before.installmentPlanId) {
      const plan = document.installmentPlans.find((item) => item.id === before.installmentPlanId);
      if (!plan) throw new AssistantActionError("Plano de parcelas não encontrado.");
      if (after.account !== before.account || after.category !== before.category) {
        for (const other of [...document.entries]) if (other.installmentPlanId === plan.id && other.id !== before.id) {
          record("entries", other, { ...other, account: after.account, category: after.category });
        }
      }
      record("installmentPlans", plan, {
        ...plan, account: after.account, category: after.category,
        totalCents: plan.totalCents + after.amountCents - before.amountCents
      });
    }
  } else if (proposal.type === "record_create") {
    const { collection, item } = normalizeCreatedRecord(proposal.record);
    if (collection === "accounts" && item.isEmergencyReserve) {
      for (const account of [...document.accounts]) if ((account.scope ?? "personal") === item.scope && account.isEmergencyReserve) {
        record("accounts", account, { ...account, isEmergencyReserve: false });
      }
    }
    record(collection, null, item);
  } else if (proposal.type === "record_update") {
    const { collection, changes } = proposal.update;
    const before = (document[collection] ?? []).find((item) => item.id === proposal.recordId);
    if (!before || (proposal.before && !isDeepStrictEqual(before, proposal.before))) {
      throw new AssistantActionError("Registro alterado desde a proposta.");
    }
    const after = { ...before, ...changes };
    if (collection === "accounts" || collection === "cards") {
      if (changes.name !== undefined) assertUniqueAccountName(changes.name, before.id);
      if (changes.scope !== undefined) after.owner = owner(changes.scope);
      if (collection === "accounts" && after.type === "Conta de benefício") after.isMealBenefit = true;
      if (collection === "accounts" &&
          (changes.openingBalanceCents !== undefined || changes.balanceDate !== undefined) &&
          after.openingBalanceCents !== null && !after.balanceDate) {
        throw new AssistantActionError("Informe a data-base do saldo inicial da conta.");
      }
      if (collection === "accounts" && after.isEmergencyReserve &&
          (changes.isEmergencyReserve === true || changes.openingBalanceCents !== undefined ||
            changes.balanceDate !== undefined || changes.isMealBenefit === true || changes.type === "Conta de benefício") &&
          (after.openingBalanceCents === null || !after.balanceDate || after.isMealBenefit)) {
        throw new AssistantActionError("A reserva de emergência exige saldo-base confirmado e não pode ser uma conta de benefício.");
      }
      if (before.name !== after.name) updateAccountReferences(before.name, after.name, collection === "accounts");
      record(collection, before, after);
      if (collection === "accounts" && after.isEmergencyReserve) {
        for (const account of [...document.accounts]) if (account.id !== after.id &&
            (account.scope ?? "personal") === (after.scope ?? "personal") && account.isEmergencyReserve) {
          record("accounts", account, { ...account, isEmergencyReserve: false });
        }
      }
    } else {
      record(collection, before, after);
    }
  } else if (proposal.type === "category_create") {
    if (document.categories.some((item) => item.toLocaleLowerCase("pt-BR") === proposal.name.toLocaleLowerCase("pt-BR"))) {
      throw new AssistantActionError("Já existe uma categoria com esse nome.");
    }
    property("categories", [...document.categories, proposal.name]);
    if (proposal.style) {
      property("categoryStyles", { ...(document.categoryStyles ?? {}), [proposal.name]: proposal.style });
    }
  } else if (proposal.type === "category_update") {
    if (!document.categories.includes(proposal.category)) throw new AssistantActionError("Categoria não encontrada.");
    if (proposal.category === "Outros" && proposal.name && proposal.name !== proposal.category) {
      throw new AssistantActionError("A categoria Outros é necessária como destino seguro para movimentações.");
    }
    const name = proposal.name ?? proposal.category;
    if (name !== proposal.category && document.categories.some((item) =>
      item !== proposal.category && item.toLocaleLowerCase("pt-BR") === name.toLocaleLowerCase("pt-BR"))) {
      throw new AssistantActionError("Já existe uma categoria com esse nome.");
    }
    if (name !== proposal.category) {
      renameCategoryReferences(proposal.category, name);
      property("categories", document.categories.map((item) => item === proposal.category ? name : item));
    }
    const styles = { ...(document.categoryStyles ?? {}) };
    if (name !== proposal.category && styles[proposal.category]) {
      styles[name] = styles[proposal.category];
      delete styles[proposal.category];
    }
    if (proposal.style) styles[name] = proposal.style;
    if (proposal.style || name !== proposal.category) property("categoryStyles", styles);
  } else if (proposal.type === "settings_update") {
    if (proposal.changes.reserveTargetCents !== undefined) property("reserveTargetCents", proposal.changes.reserveTargetCents);
    if (proposal.changes.weddingAmountConfirmed !== undefined) property("weddingAmountConfirmed", proposal.changes.weddingAmountConfirmed);
    if (proposal.changes.couple) property("couple", {
      incomeOne: "", incomeTwo: "", essentials: "", saving: "", leisure: "",
      ...(document.couple ?? {}),
      ...proposal.changes.couple
    });
  } else if (proposal.type === "delete") {
    const collection = proposal.targetType;
    if (collection === "categories") {
      const name = proposal.targetId;
      if (name === "Outros" || !document.categories.includes(name)) throw new AssistantActionError("A categoria Outros não pode ser removida.");
      for (const entry of [...document.entries]) if (entry.category === name) record("entries", entry, { ...entry, category: "Outros" });
      for (const bill of [...(document.recurringBills ?? [])]) if (bill.category === name) record("recurringBills", bill, { ...bill, category: "Outros" });
      for (const plan of [...(document.installmentPlans ?? [])]) if (plan.category === name) record("installmentPlans", plan, { ...plan, category: "Outros" });
      property("categories", [...document.categories.filter((item) => item !== name), ...(!document.categories.includes("Outros") ? ["Outros"] : [])]);
      if (document.categoryStyles?.[name]) {
        const styles = { ...document.categoryStyles };
        delete styles[name];
        property("categoryStyles", styles);
      }
    } else {
      const target = document[collection]?.find((item) => item.id === proposal.targetId);
      if (!target) throw new AssistantActionError("Registro não encontrado.");
      if (collection === "entries") removeEntry(target);
      else if (collection === "goals") {
        if (target.id === "wedding") throw new AssistantActionError("A meta obrigatória Casamento não pode ser removida.");
        if (document.entries.some((entry) => entry.scope !== proposal.scope && entry.goalAllocations?.some((item) => item.destinationType === "goal" && item.destinationId === target.id))) {
          throw new AssistantActionError("Há destinações de outro responsável para esta meta. Revise-as antes de excluir.");
        }
        unlinkAllocations((item) => item.destinationType === "goal" && item.destinationId === target.id);
        record(collection, document.goals.find((item) => item.id === target.id), null);
      } else if (collection === "recurringBills") {
        for (const entry of [...document.entries]) if (entry.recurringBillId === target.id) {
          const { recurringBillId: _removed, ...after } = entry;
          record("entries", entry, after);
        }
        record(collection, target, null);
      } else if (collection === "installmentPlans") {
        for (const entry of [...document.entries]) if (entry.installmentPlanId === target.id) editEntry(entry, null);
        record(collection, target, null);
      } else if (collection === "accounts" || collection === "cards") {
        const sameName = [...document.accounts, ...document.cards].filter((item) => item.name === target.name);
        if (sameName.length !== 1) throw new AssistantActionError("Há contas ou cartões com o mesmo nome. Resolva a ambiguidade antes de excluir.");
        if (document.entries.some((entry) => entry.account === target.name && entry.scope !== proposal.scope) ||
            (document.transfers ?? []).some((transfer) => (transfer.fromAccount === target.name || transfer.toAccount === target.name) && transfer.scope !== proposal.scope) ||
            (document.recurringBills ?? []).some((bill) => bill.account === target.name && (bill.scope ?? "personal") !== proposal.scope) ||
            (document.installmentPlans ?? []).some((plan) => plan.account === target.name && plan.scope !== proposal.scope) ||
            (collection === "accounts" && document.entries.some((entry) => entry.scope !== proposal.scope && entry.goalAllocations?.some((item) => item.destinationType === "reserve" && item.destinationId === target.id)))) {
          throw new AssistantActionError("Há vínculos de outro responsável com este nome. Revise-os antes de excluir.");
        }
        const plans = (document.installmentPlans ?? []).filter((plan) => plan.account === target.name);
        if (plans.length) {
          if (target.name === "A confirmar") throw new AssistantActionError("A conta A confirmar está vinculada a parcelas; escolha outra conta para esses planos antes de excluí-la.");
          const ownerScope = (item) => item.scope ?? ({ pessoal: "personal", minhas: "personal", meu: "personal", acsa: "partner", dela: "partner", juntos: "shared", compartilhado: "shared", compartilhada: "shared" }[String(item.owner ?? "").trim().toLowerCase()]);
          const placeholders = document.accounts.filter((item) => item.name === "A confirmar" && ownerScope(item) === proposal.scope);
          if (placeholders.length > 1) throw new AssistantActionError("Há mais de uma conta A confirmar nesta aba. Resolva a ambiguidade antes de excluir.");
          if (!placeholders.length) {
            const id = `unassigned-${createHash("sha256").update(target.id).update(proposal.scope).digest("hex").slice(0, 32)}`;
            if (document.accounts.some((item) => item.id === id)) throw new AssistantActionError("Não foi possível criar uma conta provisória para as parcelas.");
            record("accounts", null, { id, scope: proposal.scope, name: "A confirmar", institution: "", type: "Conta", openingBalanceCents: null, balanceDate: "", owner: proposal.scope === "partner" ? "Acsa" : proposal.scope === "shared" ? "Juntos" : "Pessoal" });
            changeSet[changeSet.length - 1].referencesBefore = accountReferences(source, "A confirmar");
          }
          for (const plan of plans) record("installmentPlans", plan, { ...plan, account: "A confirmar" });
        }
        if (collection === "accounts" && target.isEmergencyReserve) unlinkAllocations((item) => item.destinationType === "reserve" && item.destinationId === target.id);
        for (const entry of [...document.entries]) if (entry.account === target.name) record("entries", entry, { ...entry, account: "A confirmar" });
        for (const bill of [...(document.recurringBills ?? [])]) if (bill.account === target.name) record("recurringBills", bill, { ...bill, account: "A confirmar" });
        if (collection === "accounts") for (const transfer of [...(document.transfers ?? [])]) {
          if (transfer.fromAccount === target.name || transfer.toAccount === target.name) record("transfers", transfer, null);
        }
        record(collection, target, null);
      } else record(collection, target, null);
    }
  } else throw new AssistantActionError("Ação vinculada não suportada.");
  if (!changeSet.length) throw new AssistantActionError("A proposta não altera nenhum dado.");
  if (!documentSchema.safeParse(document).success) throw new AssistantActionError("A operação deixaria dados vinculados inconsistentes.");
  return { document, changeSet, effects: changeSet.map((change) => describe(change, source)) };
}
