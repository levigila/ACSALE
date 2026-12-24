export type EntryKind = "income" | "expense";
export type EntryStatus = "planned" | "settled";
export type DataConfidence = "confirmed" | "estimated" | "pending" | "historical" | "simulated";
export type FinancialScope = "personal" | "shared" | "partner";

export interface Entry {
  id: string;
  date: string;
  paymentDate?: string;
  kind: EntryKind;
  amountCents: number;
  category: string;
  description: string;
  account: string;
  status: EntryStatus;
  confidence: DataConfidence;
  scope: FinancialScope;
  note: string;
  recurringBillId?: string;
  installmentPlanId?: string;
  goalAllocations?: GoalAllocation[];
}

export interface AccountTransfer {
  id: string;
  date: string;
  amountCents: number;
  fromAccount: string;
  toAccount: string;
  status: EntryStatus;
  scope: FinancialScope;
  description: string;
}

export interface InstallmentPlan {
  id: string;
  name: string;
  category: string;
  account: string;
  scope: FinancialScope;
  totalCents: number;
  entryIds: string[];
}

export interface GoalAllocation {
  destinationType: "goal" | "reserve";
  destinationId: string;
  amountCents: number;
}

export interface RecurringBill {
  id: string;
  scope?: FinancialScope;
  name: string;
  amountCents: number | null;
  category: string;
  account: string;
  dueDay: number | null;
  endDate: string;
  essential: boolean;
  automaticDebit: boolean;
  notificationsEnabled: boolean;
  reminderDays: number[];
}

export interface FinancialNotification {
  id: string;
  alertKey: string;
  type: "due" | "weekly" | "reserve" | "goal";
  severity: "info" | "warning" | "critical";
  title: string;
  body: string;
  createdAt: string;
  readAt: string | null;
  targetPage: "entries" | "accounts" | "goals";
}

export interface CategoryStyle {
  icon: string;
  color: string;
}

export interface FinancialGoal {
  id: string;
  scope?: FinancialScope;
  name: string;
  targetCents: number;
  currentCents: number;
  targetDate: string;
  monthlyContributionCents: number;
  priority: "high" | "normal";
}

export interface Account {
  id: string;
  scope?: FinancialScope;
  name: string;
  institution: string;
  type: string;
  openingBalanceCents: number | null;
  balanceDate: string;
  owner: string;
  isMealBenefit?: boolean;
  isEmergencyReserve?: boolean;
  notificationsEnabled?: boolean;
  reminderDays?: number[];
}

export interface Card {
  id: string;
  scope?: FinancialScope;
  name: string;
  institution: string;
  limitCents: number | null;
  usedLimitCents?: number | null;
  closingDay: number | null;
  dueDay: number | null;
  owner: string;
}

export interface CouplePlan {
  incomeOne: string;
  incomeTwo: string;
  essentials: string;
  saving: string;
  leisure: string;
  distribution?: CoupleDistribution;
}

export type CoupleDistributionCategory = "reserve" | "investments" | "goals" | "leisure" | "variable" | "individual";
export type CoupleDistributionMethod = "intelligent" | "50-30-20" | "60-20-20" | "custom";
export type CoupleDistributionValues = Record<CoupleDistributionCategory, number>;

export interface CoupleDistribution {
  method: CoupleDistributionMethod;
  essentialBase: string;
  percentages: CoupleDistributionValues;
  applied?: {
    essentialCents: number;
    amounts: CoupleDistributionValues;
  };
}

export interface AppData {
  entries: Entry[];
  goals: FinancialGoal[];
  accounts: Account[];
  cards: Card[];
  categories: string[];
  categoryStyles: Record<string, CategoryStyle>;
  weddingAmountConfirmed: boolean;
  couple?: CouplePlan;
  recurringBills: RecurringBill[];
  reserveTargetCents: number;
  transfers?: AccountTransfer[];
  installmentPlans?: InstallmentPlan[];
}

export function resolveFinancialScope(record: { scope?: FinancialScope; owner?: string }): FinancialScope | null {
  if (record.scope === "personal" || record.scope === "partner" || record.scope === "shared") return record.scope;
  const owner = record.owner?.trim().toLocaleLowerCase("pt-BR");
  if (owner === "pessoal" || owner === "minhas" || owner === "meu") return "personal";
  if (owner === "acsa" || owner === "dela") return "partner";
  if (owner === "juntos" || owner === "compartilhado" || owner === "compartilhada") return "shared";
  return null;
}

export const STORAGE_KEY = "acsale.v1";

export const categoryIcons = ["📁", "💰", "✨", "🏠", "🛒", "🚗", "💊", "📚", "💳", "🔁", "💍", "📱", "🛡️", "🎁", "✈️", "🍽️", "🐾", "🎓", "💡", "🎯"];

const defaultCategoryStyles: Record<string, CategoryStyle> = {
  "Salário": { icon: "💰", color: "#2f9b72" },
  "Renda extra": { icon: "✨", color: "#8a63d2" },
  "Décimo terceiro": { icon: "🎁", color: "#c27b35" },
  "Moradia": { icon: "🏠", color: "#5477d8" },
  "Alimentação": { icon: "🛒", color: "#53a36d" },
  "Transporte": { icon: "🚗", color: "#4085b8" },
  "Saúde": { icon: "💊", color: "#d45f67" },
  "Educação": { icon: "📚", color: "#8a63d2" },
  "Cartão de crédito": { icon: "💳", color: "#58678e" },
  "Assinaturas": { icon: "🔁", color: "#a16ab4" },
  "Casamento": { icon: "💍", color: "#d17b9b" },
  "Celular": { icon: "📱", color: "#438eaa" },
  "Seguro do carro": { icon: "🛡️", color: "#54838c" },
  "Outros": { icon: "📁", color: "#7b879a" }
};

export function getCategoryStyle(category: string, styles?: Record<string, CategoryStyle>): CategoryStyle {
  const saved = styles?.[category];
  if (saved && categoryIcons.includes(saved.icon) && /^#[\da-f]{6}$/i.test(saved.color)) return saved;
  return defaultCategoryStyles[category] ?? { icon: "📁", color: "#7188e2" };
}

export const initialData: AppData = {
  entries: [],
  goals: [
    { id: "wedding", name: "Minha meta prioritária", targetCents: 0, currentCents: 0, targetDate: "", monthlyContributionCents: 0, priority: "high" }
  ],
  accounts: [],
  cards: [],
  categories: ["Salário", "Renda extra", "Décimo terceiro", "Moradia", "Alimentação", "Transporte", "Saúde", "Educação", "Cartão de crédito", "Assinaturas", "Casamento", "Celular", "Seguro do carro", "Outros"],
  categoryStyles: {},
  weddingAmountConfirmed: false,
  couple: { incomeOne: "", incomeTwo: "", essentials: "", saving: "", leisure: "" },
  recurringBills: [
    { id: "essential-postgrad", name: "Pós-graduação", amountCents: null, category: "Educação", account: "", dueDay: null, endDate: "", essential: true, automaticDebit: false, notificationsEnabled: true, reminderDays: [7, 3, 1, 0] },
    { id: "essential-car-insurance", name: "Seguro do carro", amountCents: null, category: "Seguro do carro", account: "", dueDay: null, endDate: "", essential: true, automaticDebit: false, notificationsEnabled: true, reminderDays: [7, 3, 1, 0] },
    { id: "essential-phone", name: "Celular", amountCents: null, category: "Celular", account: "", dueDay: null, endDate: "", essential: true, automaticDebit: false, notificationsEnabled: true, reminderDays: [7, 3, 1, 0] },
    { id: "essential-vivo", name: "VIVO", amountCents: null, category: "Outros", account: "", dueDay: null, endDate: "", essential: true, automaticDebit: false, notificationsEnabled: true, reminderDays: [7, 3, 1, 0] },
    { id: "essential-avia", name: "AVIA", amountCents: null, category: "Outros", account: "", dueDay: null, endDate: "", essential: true, automaticDebit: false, notificationsEnabled: true, reminderDays: [7, 3, 1, 0] }
  ],
  reserveTargetCents: 137200,
  transfers: [],
  installmentPlans: []
};

export function parseMoneyToCents(value: string): number | null {
  const normalized = value.trim().replace(/\s/g, "").replace(/^R\$\s?/, "");
  if (!normalized) return null;
  const isBrazilianFormat = normalized.includes(",");
  if (isBrazilianFormat && !/^-?(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/.test(normalized)) return null;
  if (!isBrazilianFormat && !/^-?\d+(?:\.\d{1,2})?$/.test(normalized)) return null;
  const cleaned = isBrazilianFormat
    ? normalized.replace(/\./g, "").replace(",", ".")
    : normalized;
  const numeric = Number(cleaned);
  if (!Number.isFinite(numeric)) return null;
  return Math.round(numeric * 100);
}

export function formatMoney(cents: number | null): string {
  if (cents === null) return "—";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(cents / 100);
}

export function calculateMonth(entries: Entry[], month: string) {
  const selected = entries.filter((entry) => getEntryActivityDate(entry).startsWith(month));
  const settledIncome = selected.filter((entry) => entry.kind === "income" && entry.status === "settled").reduce((sum, entry) => sum + entry.amountCents, 0);
  const settledExpense = selected.filter((entry) => entry.kind === "expense" && entry.status === "settled").reduce((sum, entry) => sum + entry.amountCents, 0);
  const plannedIncome = selected.filter((entry) => entry.kind === "income" && entry.status === "planned").reduce((sum, entry) => sum + entry.amountCents, 0);
  const plannedExpense = selected.filter((entry) => entry.kind === "expense" && entry.status === "planned").reduce((sum, entry) => sum + entry.amountCents, 0);
  return { settledIncome, settledExpense, plannedIncome, plannedExpense, actualNet: settledIncome - settledExpense, projectedNet: settledIncome + plannedIncome - settledExpense - plannedExpense };
}

export function getEntryActivityDate(entry: Entry): string {
  return entry.paymentDate || entry.date;
}

export function calculateAccountBalance(account: Account, entries: Entry[], transfers: AccountTransfer[] = []): number | null {
  if (account.openingBalanceCents === null || !account.balanceDate) return null;
  const entryMovementCents = entries
    .filter((entry) => entry.account === account.name && entry.status === "settled" && getEntryActivityDate(entry) > account.balanceDate)
    .reduce((sum, entry) => sum + (entry.kind === "income" ? entry.amountCents : -entry.amountCents), 0);
  const transferMovementCents = transfers
    .filter((transfer) => transfer.status === "settled" && transfer.date > account.balanceDate)
    .reduce((sum, transfer) => sum + (transfer.toAccount === account.name ? transfer.amountCents : 0) -
      (transfer.fromAccount === account.name ? transfer.amountCents : 0), 0);
  return account.openingBalanceCents + entryMovementCents + transferMovementCents;
}

export function isMealBenefitAccount(account: Account | undefined): boolean {
  return account?.isMealBenefit ?? account?.type === "Conta de benefício";
}

export function isFoodCategory(category: string): boolean {
  return category.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("pt-BR") === "alimentacao";
}

export function calculateThreeMonthReserveTarget(bills: RecurringBill[], asOf = new Date()): number | null {
  const date = `${asOf.getFullYear()}-${String(asOf.getMonth() + 1).padStart(2, "0")}-${String(asOf.getDate()).padStart(2, "0")}`;
  const activeEssentials = bills.filter((bill) => bill.essential && (!bill.endDate || bill.endDate >= date));
  if (!activeEssentials.length || activeEssentials.some((bill) => bill.amountCents === null)) return null;
  return activeEssentials.reduce((sum, bill) => sum + (bill.amountCents ?? 0), 0) * 3;
}

export function getWeddingProgress(goal: FinancialGoal, confirmedBalance: boolean) {
  const remainingCents = Math.max(goal.targetCents - goal.currentCents, 0);
  const monthsRemaining = goal.targetDate ? Math.max(
    0,
    (new Date(`${goal.targetDate}T00:00:00`).getFullYear() - new Date().getFullYear()) * 12 +
      (new Date(`${goal.targetDate}T00:00:00`).getMonth() - new Date().getMonth())
  ) : 0;
  const requiredMonthlyCents = monthsRemaining ? Math.ceil(remainingCents / monthsRemaining) : remainingCents;
  return {
    remainingCents,
    percent: goal.targetCents ? Math.min((goal.currentCents / goal.targetCents) * 100, 100) : 0,
    requiredMonthlyCents,
    monthsRemaining,
    confirmedBalance
  };
}

export function calculateGoalSuggestion(
  goal: Pick<FinancialGoal, "targetCents" | "currentCents" | "targetDate" | "monthlyContributionCents">,
  asOf = new Date()
) {
  const remainingCents = Math.max(goal.targetCents - goal.currentCents, 0);
  const [targetYear, targetMonth, targetDay] = goal.targetDate.split("-").map(Number);
  const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(goal.targetDate)
    ? new Date(targetYear, targetMonth - 1, targetDay)
    : null;
  const validTargetDate = targetDate && !Number.isNaN(targetDate.getTime()) &&
    targetDate.getFullYear() === targetYear && targetDate.getMonth() === targetMonth - 1 &&
    targetDate.getDate() === targetDay ? targetDate : null;
  const deadlineReached = validTargetDate !== null && validTargetDate < new Date(asOf.getFullYear(), asOf.getMonth(), asOf.getDate());
  const targetReached = goal.targetCents > 0 && remainingCents === 0;
  const monthsRemaining = validTargetDate && !deadlineReached
    ? (validTargetDate.getFullYear() - asOf.getFullYear()) * 12 + validTargetDate.getMonth() - asOf.getMonth() + 1
    : null;
  const requiredMonthlyCents = monthsRemaining && remainingCents
    ? Math.ceil(remainingCents / monthsRemaining)
    : targetReached ? 0 : null;
  const projectedMonths = targetReached
    ? 0
    : goal.targetCents > 0 && goal.monthlyContributionCents > 0
      ? Math.ceil(remainingCents / goal.monthlyContributionCents)
      : null;

  return {
    remainingCents,
    targetReached,
    monthsRemaining,
    requiredMonthlyCents,
    projectedMonths,
    onTrack: requiredMonthlyCents !== null && goal.monthlyContributionCents >= requiredMonthlyCents
  };
}

export function detectReconciliationIssues(entries: Entry[]) {
  const issues: { id: string; title: string; detail: string; severity: "warning" | "info" }[] = [];
  const incomplete = entries.filter((entry) => entry.confidence === "pending");
  if (incomplete.length) {
    issues.push({
      id: "pending-confirmation",
      title: `${incomplete.length} lançamento(s) aguardam confirmação`,
      detail: "Os valores pendentes não são tratados como pagos nem entram no saldo realizado.",
      severity: "info"
    });
  }
  const duplicateKeys = new Map<string, Entry[]>();
  for (const entry of entries) {
    const key = `${getEntryActivityDate(entry)}|${entry.kind}|${entry.amountCents}|${entry.description.trim().toLowerCase()}`;
    duplicateKeys.set(key, [...(duplicateKeys.get(key) ?? []), entry]);
  }
  for (const [key, duplicates] of duplicateKeys) {
    if (duplicates.length > 1) {
      issues.push({
        id: `duplicate-${key}`,
        title: "Possível lançamento duplicado",
        detail: `${duplicates.map((entry) => entry.description).join(", ")} — confira antes de consolidar.`,
        severity: "warning"
      });
    }
  }
  return issues;
}

export function loadAppData(storage: Pick<Storage, "getItem">): AppData {
  const raw = storage.getItem(STORAGE_KEY);
  if (!raw) return structuredClone(initialData);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error("Os dados locais do ACSALE não puderam ser lidos. Preserve uma cópia antes de reiniciar o armazenamento.");
    }
    throw error;
  }
  if (!isAppData(parsed)) throw new Error("Os dados salvos do ACSALE estão em formato inválido. Preserve uma cópia local antes de reiniciar o armazenamento.");
  return normalizeAppData(parsed);
}

export function saveAppData(storage: Pick<Storage, "setItem">, data: AppData): void {
  storage.setItem(STORAGE_KEY, JSON.stringify(data));
}

export function isAppData(value: unknown): value is AppData {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<AppData>;
  return Array.isArray(candidate.entries) && candidate.entries.every(isEntry) &&
    Array.isArray(candidate.goals) && candidate.goals.every(isGoal) && candidate.goals.some((goal) => goal.id === "wedding") &&
    Array.isArray(candidate.accounts) && candidate.accounts.every(isAccount) &&
    Array.isArray(candidate.cards) && candidate.cards.every(isCard) &&
    Array.isArray(candidate.categories) && candidate.categories.every((category) => typeof category === "string") &&
    (candidate.categoryStyles === undefined || (isRecord(candidate.categoryStyles) && Object.entries(candidate.categoryStyles).every(([name, style]) => {
      if (!name || !isRecord(style)) return false;
      return isText(style.icon) && categoryIcons.includes(style.icon) &&
        isText(style.color) && /^#[\da-f]{6}$/i.test(style.color);
    }))) &&
    typeof candidate.weddingAmountConfirmed === "boolean" &&
    (candidate.couple === undefined || isCouplePlan(candidate.couple)) &&
    (candidate.recurringBills === undefined || (Array.isArray(candidate.recurringBills) && candidate.recurringBills.every(isRecurringBill))) &&
    (candidate.transfers === undefined || (Array.isArray(candidate.transfers) && candidate.transfers.every(isAccountTransfer))) &&
    (candidate.installmentPlans === undefined || (Array.isArray(candidate.installmentPlans) && candidate.installmentPlans.every(isInstallmentPlan))) &&
    (candidate.reserveTargetCents === undefined || (isCents(candidate.reserveTargetCents) && candidate.reserveTargetCents >= 0));
}

export function normalizeAppData(value: AppData): AppData {
  return {
    ...structuredClone(initialData),
    ...value,
    categoryStyles: value.categoryStyles ?? {},
    recurringBills: value.recurringBills ?? structuredClone(initialData.recurringBills),
    reserveTargetCents: value.reserveTargetCents ?? initialData.reserveTargetCents,
    transfers: value.transfers ?? [],
    installmentPlans: value.installmentPlans ?? []
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isCents(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

export function isEntry(value: unknown): value is Entry {
  if (!isRecord(value)) return false;
  return isText(value.id) && (value.date === "" || /^\d{4}-\d{2}-\d{2}$/.test(String(value.date))) &&
    (value.paymentDate === undefined || value.paymentDate === "" || /^\d{4}-\d{2}-\d{2}$/.test(String(value.paymentDate))) &&
    (value.kind === "income" || value.kind === "expense") && isCents(value.amountCents) && value.amountCents > 0 &&
    isText(value.category) && isText(value.description) && isText(value.account) &&
    (value.status === "planned" || value.status === "settled") &&
    ["confirmed", "estimated", "pending", "historical", "simulated"].includes(String(value.confidence)) &&
    ["personal", "shared", "partner"].includes(String(value.scope)) && isText(value.note) &&
    (value.recurringBillId === undefined || isText(value.recurringBillId)) &&
    (value.installmentPlanId === undefined || isText(value.installmentPlanId)) &&
    (value.goalAllocations === undefined || (Array.isArray(value.goalAllocations) && value.goalAllocations.every(isGoalAllocation)));
}

function isAccountTransfer(value: unknown): value is AccountTransfer {
  if (!isRecord(value)) return false;
  return isText(value.id) && /^\d{4}-\d{2}-\d{2}$/.test(String(value.date)) &&
    isCents(value.amountCents) && value.amountCents > 0 &&
    isText(value.fromAccount) && isText(value.toAccount) && value.fromAccount !== value.toAccount &&
    (value.status === "planned" || value.status === "settled") &&
    ["personal", "shared", "partner"].includes(String(value.scope)) && isText(value.description);
}

function isInstallmentPlan(value: unknown): value is InstallmentPlan {
  return isRecord(value) && isText(value.id) && isText(value.name) && isText(value.category) &&
    isText(value.account) && ["personal", "shared", "partner"].includes(String(value.scope)) &&
    isCents(value.totalCents) && value.totalCents > 0 &&
    Array.isArray(value.entryIds) && value.entryIds.length > 0 && value.entryIds.every(isText);
}

function isGoalAllocation(value: unknown): value is GoalAllocation {
  return isRecord(value) && (value.destinationType === "goal" || value.destinationType === "reserve") &&
    isText(value.destinationId) && isCents(value.amountCents) && value.amountCents > 0;
}

function isRecurringBill(value: unknown): value is RecurringBill {
  if (!isRecord(value)) return false;
  return isText(value.id) && isText(value.name) &&
    (value.scope === undefined || ["personal", "shared", "partner"].includes(String(value.scope))) &&
    (value.amountCents === null || (isCents(value.amountCents) && value.amountCents > 0)) &&
    isText(value.category) && isText(value.account) &&
    (value.dueDay === null || (Number.isInteger(value.dueDay) && Number(value.dueDay) >= 1 && Number(value.dueDay) <= 31)) &&
    isText(value.endDate) && typeof value.essential === "boolean" &&
    typeof value.automaticDebit === "boolean" && typeof value.notificationsEnabled === "boolean" &&
    Array.isArray(value.reminderDays) && value.reminderDays.every((day) => [0, 1, 3, 7].includes(Number(day)));
}

function isGoal(value: unknown): value is FinancialGoal {
  if (!isRecord(value)) return false;
  return isText(value.id) && (value.scope === undefined || ["personal", "shared", "partner"].includes(String(value.scope))) &&
    isText(value.name) && isCents(value.targetCents) && value.targetCents >= 0 &&
    isCents(value.currentCents) && value.currentCents >= 0 && isText(value.targetDate) &&
    isCents(value.monthlyContributionCents) && value.monthlyContributionCents >= 0 &&
    (value.priority === "high" || value.priority === "normal");
}

function isAccount(value: unknown): value is Account {
  if (!isRecord(value)) return false;
  return isText(value.id) && (value.scope === undefined || ["personal", "shared", "partner"].includes(String(value.scope))) &&
    isText(value.name) && isText(value.institution) && isText(value.type) &&
    (value.openingBalanceCents === null || isCents(value.openingBalanceCents)) &&
    isText(value.balanceDate) && isText(value.owner) &&
    (value.isMealBenefit === undefined || typeof value.isMealBenefit === "boolean") &&
    (value.isEmergencyReserve === undefined || typeof value.isEmergencyReserve === "boolean") &&
    (value.notificationsEnabled === undefined || typeof value.notificationsEnabled === "boolean") &&
    (value.reminderDays === undefined || (Array.isArray(value.reminderDays) && value.reminderDays.every((day) => [0, 1, 3, 7].includes(Number(day)))));
}

function isCard(value: unknown): value is Card {
  if (!isRecord(value)) return false;
  return isText(value.id) && (value.scope === undefined || ["personal", "shared", "partner"].includes(String(value.scope))) &&
    isText(value.name) && isText(value.institution) &&
    (value.limitCents === null || isCents(value.limitCents)) &&
    (value.usedLimitCents === undefined || value.usedLimitCents === null || (isCents(value.usedLimitCents) && value.usedLimitCents >= 0)) &&
    (value.closingDay === null || (Number.isInteger(value.closingDay) && Number(value.closingDay) >= 1 && Number(value.closingDay) <= 31)) &&
    (value.dueDay === null || (Number.isInteger(value.dueDay) && Number(value.dueDay) >= 1 && Number(value.dueDay) <= 31)) &&
    isText(value.owner);
}

function isCouplePlan(value: unknown): value is CouplePlan {
  if (!isRecord(value)) return false;
  return isText(value.incomeOne) && isText(value.incomeTwo) && isText(value.essentials) &&
    isText(value.saving) && isText(value.leisure) &&
    (value.distribution === undefined || isCoupleDistribution(value.distribution));
}

function isCoupleDistribution(value: unknown): value is CoupleDistribution {
  if (!isRecord(value) || !["intelligent", "50-30-20", "60-20-20", "custom"].includes(String(value.method)) ||
      !isText(value.essentialBase) || !isRecord(value.percentages)) return false;
  const keys = ["reserve", "investments", "goals", "leisure", "variable", "individual"];
  if (!keys.every((key) => isCents((value.percentages as Record<string, unknown>)[key]) &&
      Number((value.percentages as Record<string, unknown>)[key]) >= 0 &&
      Number((value.percentages as Record<string, unknown>)[key]) <= 100)) return false;
  if (value.applied === undefined) return true;
  if (!isRecord(value.applied) || !isCents(value.applied.essentialCents) || value.applied.essentialCents < 0 ||
      !isRecord(value.applied.amounts)) return false;
  const amounts = value.applied.amounts;
  return keys.every((key) => isCents(amounts[key]) && Number(amounts[key]) >= 0);
}
