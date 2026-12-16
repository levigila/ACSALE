function toDate(value) {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function dateString(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(date, days) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + days);
  return result;
}

function daysBetween(first, second) {
  return Math.round((toDate(second) - toDate(first)) / 86400000);
}

function monthString(date) {
  return date.slice(0, 7);
}

function formatMoney(cents) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

function dateForDueDay(year, month, day) {
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
}

function accountBalanceOn(account, entries, today) {
  if (!account || account.openingBalanceCents === null || !account.balanceDate) return null;
  return entries
    .filter((entry) => entry.account === account.name && entry.status === "settled" &&
      (entry.paymentDate || entry.date) > account.balanceDate && (entry.paymentDate || entry.date) <= today)
    .reduce((balance, entry) => balance + (entry.kind === "income" ? entry.amountCents : -entry.amountCents), account.openingBalanceCents);
}

function projectedBalanceThrough(account, entries, today, dueDate) {
  const balance = accountBalanceOn(account, entries, today);
  if (balance === null) return null;
  return entries
    .filter((entry) => entry.account === account.name && entry.status === "planned" &&
      (entry.paymentDate || entry.date) >= today && (entry.paymentDate || entry.date) <= dueDate)
    .reduce((current, entry) => current + (entry.kind === "income" ? entry.amountCents : -entry.amountCents), balance);
}

function addDue(dueItems, item, today) {
  const daysUntil = daysBetween(today, item.dueDate);
  dueItems.push({ ...item, daysUntil });
}

function collectDueItems(data, today) {
  const dueItems = [];
  const bills = Array.isArray(data.recurringBills) ? data.recurringBills : [];
  const billById = new Map(bills.map((bill) => [bill.id, bill]));
  const entries = Array.isArray(data.entries) ? data.entries : [];

  for (const entry of entries) {
    if (entry.kind !== "expense" || entry.status !== "planned") continue;
    const bill = entry.recurringBillId ? billById.get(entry.recurringBillId) : undefined;
    const account = data.accounts?.find((candidate) => candidate.name === entry.account);
    if (bill && !bill.notificationsEnabled || account?.notificationsEnabled === false) continue;
    addDue(dueItems, {
      id: entry.id,
      sourceId: entry.id,
      dueDate: entry.date,
      amountCents: entry.amountCents,
      name: entry.description,
      account: entry.account,
      automaticDebit: bill?.automaticDebit === true,
      reminderDays: bill?.reminderDays ?? account?.reminderDays ?? [7, 3, 1, 0],
      recurringBillId: bill?.id ?? null,
      billMonth: monthString(entry.date),
      isTemplate: false
    }, today);
  }

  const lastDay = dateString(addDays(toDate(today), 7));
  const [currentYear, currentMonth] = today.split("-").map(Number);
  for (const bill of bills) {
    const account = data.accounts?.find((candidate) => candidate.name === bill.account);
    if (!bill.notificationsEnabled || account?.notificationsEnabled === false || !bill.dueDay || !bill.amountCents) continue;
    for (const offset of [0, 1]) {
      const monthDate = new Date(Date.UTC(currentYear, currentMonth - 1 + offset, 1));
      const dueDate = dateForDueDay(monthDate.getUTCFullYear(), monthDate.getUTCMonth() + 1, bill.dueDay);
      if (dueDate < today || dueDate > lastDay || (bill.endDate && dueDate > bill.endDate)) continue;
      const existing = entries.find((entry) => entry.recurringBillId === bill.id && monthString(entry.date) === monthString(dueDate));
      if (existing) continue;
      addDue(dueItems, {
        id: `${bill.id}:${monthString(dueDate)}`,
        sourceId: null,
        dueDate,
        amountCents: bill.amountCents,
        name: bill.name,
        account: bill.account,
        automaticDebit: bill.automaticDebit,
        reminderDays: bill.reminderDays,
        recurringBillId: bill.id,
        billMonth: monthString(dueDate),
        isTemplate: true
      }, today);
    }
  }
  return dueItems;
}

function dueAlerts(data, today, dueItems) {
  const alerts = [];
  const weeklyItems = dueItems.filter((item) => item.daysUntil >= 0 && item.daysUntil <= 7 && item.reminderDays.includes(7));
  if (weeklyItems.some((item) => item.daysUntil === 7)) {
    const weekStart = dateString(addDays(toDate(today), -((toDate(today).getUTCDay() + 6) % 7)));
    const total = weeklyItems.reduce((sum, item) => sum + item.amountCents, 0);
    alerts.push({
      alertKey: `weekly:${weekStart}`,
      type: "weekly",
      severity: "info",
      title: "Contas da próxima semana",
      body: `${weeklyItems.length} compromisso(s), total de ${formatMoney(total)}: ${weeklyItems.map((item) => `${item.name} (${item.dueDate})`).join("; ")}.`,
      targetPage: "entries"
    });
  }

  for (const item of dueItems) {
    if (item.automaticDebit) {
      const account = data.accounts?.find((candidate) => candidate.name === item.account);
      const forecast = projectedBalanceThrough(account, data.entries ?? [], today, item.dueDate);
      const predicted = forecast === null ? null : forecast - (item.isTemplate ? item.amountCents : 0);
      if (predicted !== null && predicted < 0) {
        alerts.push({
          alertKey: `autodebit-shortfall:${item.id}`,
          type: "due",
          severity: "critical",
          title: "Possível saldo insuficiente para débito automático",
          body: `${item.name}: saldo previsto de ${formatMoney(predicted)} até ${item.dueDate}. Confira os lançamentos; nenhum pagamento será executado.`,
          targetPage: "accounts"
        });
      }
      continue;
    }

    if (item.daysUntil < 0 && item.sourceId) {
      alerts.push({
        alertKey: `overdue:${item.sourceId}:${today}`,
        type: "due",
        severity: "critical",
        title: "Conta vencida",
        body: `${item.name}: ${formatMoney(item.amountCents)} venceu em ${item.dueDate} (há ${Math.abs(item.daysUntil)} dia(s)).`,
        targetPage: "entries"
      });
      continue;
    }
    if ([3, 1, 0].includes(item.daysUntil) && item.reminderDays.includes(item.daysUntil)) {
      const dayLabel = item.daysUntil === 0 ? "vence hoje" : `vence em ${item.daysUntil} dia(s)`;
      alerts.push({
        alertKey: `due:${item.id}:${item.daysUntil}`,
        type: "due",
        severity: item.daysUntil === 0 ? "warning" : "info",
        title: "Vencimento próximo",
        body: `${item.name}: ${formatMoney(item.amountCents)} ${dayLabel} (${item.dueDate}).`,
        targetPage: "entries"
      });
    }
  }
  return alerts;
}

function reserveAlerts(data, today) {
  const account = data.accounts?.find((candidate) => candidate.isEmergencyReserve);
  if (!account) return [];
  const balance = accountBalanceOn(account, data.entries ?? [], today);
  if (balance === null) return [];
  const target = Number.isSafeInteger(data.reserveTargetCents) ? data.reserveTargetCents : 137200;
  const critical = balance < 100000;
  if (!critical && balance >= target) return [];
  const shortfall = Math.max(target - balance, 0);
  return [{
    alertKey: `reserve:${account.id}:${critical ? "critical" : "target"}:${monthString(today)}`,
    type: "reserve",
    severity: critical ? "critical" : "warning",
    title: critical ? "Reserva de emergência abaixo de R$ 1.000" : "Reserva abaixo do alvo inicial",
    body: `${account.name}: saldo calculado de ${formatMoney(balance)}. ${shortfall > 0 ? `Faltam ${formatMoney(shortfall)} para o alvo de ${formatMoney(target)}.` : ""} O valor usa o saldo-base e lançamentos realizados; nenhum saldo foi duplicado.`,
    targetPage: "accounts"
  }];
}

function goalAlerts(data, today) {
  const alerts = [];
  const goals = data.goals ?? [];
  const entries = data.entries ?? [];
  for (const goal of goals) {
    if (!goal.targetCents || !goal.targetDate) continue;
    const monthsRemaining = Math.max(0, (Number(goal.targetDate.slice(0, 4)) - Number(today.slice(0, 4))) * 12 +
      Number(goal.targetDate.slice(5, 7)) - Number(today.slice(5, 7)));
    const remaining = Math.max(0, goal.targetCents - goal.currentCents);
    const plannedAllocations = entries
      .filter((entry) => entry.kind === "income" && entry.status === "planned" && (entry.paymentDate || entry.date) >= today)
      .flatMap((entry) => entry.goalAllocations ?? [])
      .filter((allocation) => allocation.destinationType === "goal" && allocation.destinationId === goal.id)
      .reduce((sum, allocation) => sum + allocation.amountCents, 0);
    const monthlyRequired = monthsRemaining > 0 ? Math.ceil(Math.max(remaining - plannedAllocations, 0) / monthsRemaining) : remaining;
    const planned = goal.monthlyContributionCents;
    const projectedTotal = goal.currentCents + plannedAllocations + planned * monthsRemaining;
    const deficit = Math.max(0, goal.targetCents - projectedTotal);
    const completionMonths = planned > 0 ? Math.ceil(Math.max(remaining - plannedAllocations, 0) / planned) : remaining > plannedAllocations ? Infinity : 0;
    const delayedMonths = Math.max(0, completionMonths - monthsRemaining);
    if (!deficit && !delayedMonths) continue;
    const atRisk = deficit > 10000 || delayedMonths >= 1;
    const estimatedDate = Number.isFinite(completionMonths)
      ? (() => {
        const completion = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + completionMonths, 1));
        return `${completion.getUTCFullYear()}-${String(completion.getUTCMonth() + 1).padStart(2, "0")}`;
      })()
      : "sem aporte mensal definido";
    alerts.push({
      alertKey: `goal:${goal.id}:${monthString(today)}`,
      type: "goal",
      severity: atRisk ? "critical" : "warning",
      title: `${goal.name}: ${atRisk ? "em risco" : "atenção"}`,
      body: `Faltam ${formatMoney(remaining)}; aporte necessário ${formatMoney(monthlyRequired)}/mês; planejado ${formatMoney(planned)}/mês; conclusão estimada: ${estimatedDate}.${deficit ? ` A projeção deixa ${formatMoney(deficit)} em aberto.` : ""}`,
      targetPage: "goals"
    });
  }
  return alerts;
}

export function createDailyAlerts(data, today) {
  const dueItems = collectDueItems(data, today);
  return [
    ...dueAlerts(data, today, dueItems),
    ...reserveAlerts(data, today),
    ...goalAlerts(data, today)
  ];
}
