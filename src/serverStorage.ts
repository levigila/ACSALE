import { isAppData, isEntry, normalizeAppData } from "./finance";
import type { Account, AccountTransfer, AppData, Card, FinancialNotification, RecurringBill } from "./finance";

export const serverMode = import.meta.env.VITE_STORAGE_MODE === "server";

async function request(path: string, method = "GET", body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    });
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new ServerError("Não foi possível conectar ao servidor. Verifique sua conexão.", 0);
  }
  let result: unknown;
  try {
    result = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const message = response.status === 401
      ? "Sua sessão expirou. Entre novamente."
      : response.status === 413
        ? "O envio excedeu o limite aceito pelo servidor."
        : response.status === 429
          ? "Muitas solicitações. Aguarde um pouco e tente novamente."
          : response.status >= 500
            ? "O servidor está temporariamente indisponível."
            : "O servidor retornou uma resposta inesperada.";
    throw new ServerError(`${message} (HTTP ${response.status})`, response.status);
  }
  if (!response.ok) {
    const message = result && typeof result === "object" && "error" in result && typeof result.error === "string"
      ? result.error : `Não foi possível acessar o servidor. (HTTP ${response.status})`;
    throw new ServerError(message, response.status);
  }
  return result;
}

export class ServerError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export interface FinancialInsightsSummary {
  period: string;
  settledIncomeCents: number;
  settledExpenseCents: number;
  plannedIncomeCents: number;
  plannedExpenseCents: number;
  goals: {
    targetCents: number;
    currentCents: number | null;
    monthlyContributionCents: number;
    monthsRemaining: number | null;
    requiredMonthlyCents: number | null;
  }[];
}

export interface AssistantEntryProposal {
  type: "entry";
  kind: "income" | "expense";
  amountCents: number;
  category: string;
  description: string;
  account: string;
  date: string;
  paymentDate?: string;
  status: "planned" | "settled";
  scope: "personal" | "partner" | "shared";
}

export interface AssistantTransferProposal {
  type: "transfer";
  amountCents: number;
  fromAccount: string;
  toAccount: string;
  date: string;
  status: "planned" | "settled";
  scope: "personal" | "partner" | "shared";
  description: string;
}

export interface AssistantGoalProposal {
  type: "goal";
  goalId: string;
  name?: string;
  targetCents?: number;
  currentCents?: number;
  targetDate?: string;
  monthlyContributionCents?: number;
}

export interface AssistantGoalCreateProposal {
  type: "goal_create";
  name: string;
  scope: "personal" | "partner" | "shared";
  targetCents: number;
  targetDate: string;
  monthlyContributionCents: number;
}

export interface AssistantRecordCreateProposal {
  type: "record_create";
  record: (
    | (Omit<Account, "id" | "owner"> & { collection: "accounts" })
    | (Omit<Card, "id" | "owner"> & { collection: "cards" })
    | (Omit<RecurringBill, "id"> & { collection: "recurringBills" })
  );
  documentVersion?: number;
  effects?: string[];
}

export interface AssistantRecordUpdateProposal {
  type: "record_update";
  recordId: string;
  update: (
    | { collection: "accounts"; changes: Partial<Omit<Account, "id" | "owner">> }
    | { collection: "cards"; changes: Partial<Omit<Card, "id" | "owner">> }
    | { collection: "recurringBills"; changes: Partial<Omit<RecurringBill, "id">> }
    | { collection: "transfers"; changes: Partial<Omit<AccountTransfer, "id">> }
  );
  before?: Record<string, unknown>;
  documentVersion?: number;
  effects?: string[];
}

export interface AssistantCategoryCreateProposal {
  type: "category_create";
  name: string;
  style?: import("./finance").CategoryStyle;
  documentVersion?: number;
  effects?: string[];
}

export interface AssistantCategoryUpdateProposal {
  type: "category_update";
  category: string;
  name?: string;
  style?: import("./finance").CategoryStyle;
  before?: string;
  documentVersion?: number;
  effects?: string[];
}

export interface AssistantSettingsUpdateProposal {
  type: "settings_update";
  changes: {
    reserveTargetCents?: number;
    couple?: Partial<NonNullable<AppData["couple"]>>;
    weddingAmountConfirmed?: boolean;
  };
  documentVersion?: number;
  effects?: string[];
}

export interface AssistantCardProposal {
  type: "card";
  cardId: string;
  limitCents?: number | null;
  usedLimitCents?: number | null;
}

export interface AssistantInstallmentProposal {
  type: "installment";
  name: string;
  category: string;
  account: string;
  scope: "personal" | "partner" | "shared";
  installments: { amountCents: number; date: string; status: "planned" | "settled" }[];
}

export interface AssistantEntryUpdateProposal {
  type: "entry_update";
  entryId: string;
  documentVersion: number;
  before: import("./finance").Entry;
  effects: string[];
  changes: {
    amountCents?: number;
    category?: string;
    description?: string;
    account?: string;
    date?: string;
    paymentDate?: string;
    status?: "planned" | "settled";
    note?: string;
    goalAllocations?: import("./finance").GoalAllocation[];
  };
}

export interface AssistantDeleteProposal {
  type: "delete";
  targetType: "entries" | "accounts" | "cards" | "goals" | "transfers" | "recurringBills" | "categories" | "installmentPlans";
  targetId: string;
  scope: "personal" | "partner" | "shared";
  documentVersion: number;
  effects: string[];
}

export type AssistantActionProposal =
  | AssistantEntryProposal
  | AssistantEntryUpdateProposal
  | AssistantDeleteProposal
  | AssistantTransferProposal
  | AssistantGoalProposal
  | AssistantGoalCreateProposal
  | AssistantRecordCreateProposal
  | AssistantRecordUpdateProposal
  | AssistantCategoryCreateProposal
  | AssistantCategoryUpdateProposal
  | AssistantSettingsUpdateProposal
  | AssistantCardProposal
  | AssistantInstallmentProposal;

export interface AssistantProposalRecord {
  proposalId: string;
  proposal: AssistantActionProposal;
  proposalStatus: "pending" | "confirmed" | "cancelled" | "undone";
  auditId: string | null;
  auditActor: string | null;
  auditCreatedAt: string | null;
  auditBefore: Record<string, unknown> | null;
  auditAfter: Record<string, unknown> | null;
  auditChangeSet: unknown[] | null;
  undoneAt: string | null;
}

export interface AssistantMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  proposals: AssistantProposalRecord[];
}

function isAuditEntry(value: unknown): value is Record<string, unknown> | null {
  if (value === null) return true;
  return Boolean(value && typeof value === "object");
}

function isAssistantProposal(value: unknown): value is AssistantProposalRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const proposal = record.proposal as Record<string, unknown> | null;
  const isCents = (amount: unknown, positive = false): boolean =>
    typeof amount === "number" && Number.isSafeInteger(amount) && (positive ? amount > 0 : amount >= 0);
  const isDate = (date: unknown): boolean => typeof date === "string" &&
    (date === "" || /^\d{4}-\d{2}-\d{2}$/.test(date));
  const isScope = (scope: unknown): boolean => ["personal", "partner", "shared"].includes(String(scope));
  const isEffects = (effects: unknown): effects is string[] => Array.isArray(effects) &&
    effects.length > 0 && effects.every((item) => typeof item === "string");
  const isObject = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === "object" && !Array.isArray(value));
  const isReminderDays = (value: unknown): boolean => Array.isArray(value) &&
    value.every((day) => [0, 1, 3, 7].includes(Number(day)));
  const isCategoryStyle = (value: unknown): boolean => isObject(value) &&
    typeof value.icon === "string" && typeof value.color === "string" && /^#[\da-fA-F]{6}$/.test(value.color);
  const isInstallments = (items: unknown): boolean => Array.isArray(items) && items.length >= 2 &&
    items.every((item) => item && typeof item === "object" &&
      isCents((item as Record<string, unknown>).amountCents, true) &&
      isDate((item as Record<string, unknown>).date) &&
      ["planned", "settled"].includes(String((item as Record<string, unknown>).status)));
  const validProposal = proposal && typeof proposal === "object" && (
    proposal.type === "entry"
      ? ["income", "expense"].includes(String(proposal.kind)) &&
        isCents(proposal.amountCents, true) && typeof proposal.category === "string" &&
        typeof proposal.description === "string" && typeof proposal.account === "string" &&
        isDate(proposal.date) && (proposal.paymentDate === undefined || isDate(proposal.paymentDate)) &&
        ["planned", "settled"].includes(String(proposal.status)) && isScope(proposal.scope)
      : proposal.type === "entry_update"
        ? typeof proposal.entryId === "string" && Number.isSafeInteger(proposal.documentVersion) &&
          isEntry(proposal.before) && proposal.before.id === proposal.entryId && isEffects(proposal.effects) &&
          Boolean(proposal.changes && typeof proposal.changes === "object" && !Array.isArray(proposal.changes) &&
            Object.keys(proposal.changes).length > 0 &&
            Object.keys(proposal.changes).every((key) => ["amountCents", "category", "description", "account", "date", "paymentDate", "status", "note", "goalAllocations"].includes(key)) &&
            isEntry({ ...proposal.before, ...proposal.changes }))
      : proposal.type === "delete"
        ? ["entries", "accounts", "cards", "goals", "transfers", "recurringBills", "categories", "installmentPlans"].includes(String(proposal.targetType)) &&
          typeof proposal.targetId === "string" && isScope(proposal.scope) &&
          Number.isSafeInteger(proposal.documentVersion) && isEffects(proposal.effects)
      : proposal.type === "transfer"
        ? isCents(proposal.amountCents, true) && typeof proposal.fromAccount === "string" &&
          typeof proposal.toAccount === "string" && proposal.fromAccount !== proposal.toAccount &&
          isDate(proposal.date) && ["planned", "settled"].includes(String(proposal.status)) &&
          isScope(proposal.scope) && typeof proposal.description === "string"
        : proposal.type === "goal"
          ? typeof proposal.goalId === "string" &&
            (proposal.name === undefined || typeof proposal.name === "string") &&
            (proposal.targetCents === undefined || isCents(proposal.targetCents)) &&
            (proposal.currentCents === undefined || isCents(proposal.currentCents)) &&
            (proposal.targetDate === undefined || isDate(proposal.targetDate)) &&
            (proposal.monthlyContributionCents === undefined || isCents(proposal.monthlyContributionCents))
          : proposal.type === "goal_create"
            ? typeof proposal.name === "string" && proposal.name.length > 0 && isScope(proposal.scope) &&
              isCents(proposal.targetCents, true) && isDate(proposal.targetDate) &&
              isCents(proposal.monthlyContributionCents)
            : proposal.type === "record_create"
              ? isObject(proposal.record) && (
                proposal.record.collection === "accounts"
                  ? typeof proposal.record.name === "string" && isScope(proposal.record.scope) &&
                    typeof proposal.record.institution === "string" && typeof proposal.record.type === "string" &&
                    (proposal.record.openingBalanceCents === null || isCents(proposal.record.openingBalanceCents)) &&
                    isDate(proposal.record.balanceDate) && typeof proposal.record.isMealBenefit === "boolean" &&
                    typeof proposal.record.isEmergencyReserve === "boolean" && typeof proposal.record.notificationsEnabled === "boolean" &&
                    isReminderDays(proposal.record.reminderDays)
                  : proposal.record.collection === "cards"
                    ? typeof proposal.record.name === "string" && isScope(proposal.record.scope) &&
                      typeof proposal.record.institution === "string" &&
                      (proposal.record.limitCents === null || isCents(proposal.record.limitCents)) &&
                      (proposal.record.usedLimitCents === null || isCents(proposal.record.usedLimitCents)) &&
                      (proposal.record.closingDay === null || Number.isInteger(proposal.record.closingDay)) &&
                      (proposal.record.dueDay === null || Number.isInteger(proposal.record.dueDay))
                    : proposal.record.collection === "recurringBills" &&
                      typeof proposal.record.name === "string" && isScope(proposal.record.scope) &&
                      (proposal.record.amountCents === null || isCents(proposal.record.amountCents, true)) &&
                      typeof proposal.record.category === "string" && typeof proposal.record.account === "string" &&
                      (proposal.record.dueDay === null || Number.isInteger(proposal.record.dueDay)) &&
                      isDate(proposal.record.endDate) && typeof proposal.record.essential === "boolean" &&
                      typeof proposal.record.automaticDebit === "boolean" &&
                      typeof proposal.record.notificationsEnabled === "boolean" && isReminderDays(proposal.record.reminderDays)
              ) && (proposal.documentVersion === undefined || Number.isSafeInteger(proposal.documentVersion)) &&
                (proposal.effects === undefined || isEffects(proposal.effects))
            : proposal.type === "record_update"
              ? typeof proposal.recordId === "string" && isObject(proposal.update) &&
                ["accounts", "cards", "recurringBills", "transfers"].includes(String(proposal.update.collection)) &&
                isObject(proposal.update.changes) && Object.keys(proposal.update.changes).length > 0 &&
                (proposal.before === undefined || isObject(proposal.before)) &&
                Number.isSafeInteger(proposal.documentVersion) && isEffects(proposal.effects)
            : proposal.type === "category_create"
              ? typeof proposal.name === "string" && proposal.name.length > 0 &&
                (proposal.style === undefined || isCategoryStyle(proposal.style)) &&
                Number.isSafeInteger(proposal.documentVersion) && isEffects(proposal.effects)
            : proposal.type === "category_update"
              ? typeof proposal.category === "string" &&
                (proposal.name === undefined || typeof proposal.name === "string") &&
                (proposal.style === undefined || isCategoryStyle(proposal.style)) &&
                typeof proposal.before === "string" && Number.isSafeInteger(proposal.documentVersion) && isEffects(proposal.effects)
            : proposal.type === "settings_update"
              ? isObject(proposal.changes) &&
                (proposal.changes.reserveTargetCents === undefined || isCents(proposal.changes.reserveTargetCents)) &&
                (proposal.changes.weddingAmountConfirmed === undefined || typeof proposal.changes.weddingAmountConfirmed === "boolean") &&
                (proposal.changes.couple === undefined || isObject(proposal.changes.couple)) &&
                Number.isSafeInteger(proposal.documentVersion) && isEffects(proposal.effects)
          : proposal.type === "card"
            ? typeof proposal.cardId === "string" &&
              (proposal.limitCents === undefined || proposal.limitCents === null || isCents(proposal.limitCents)) &&
                (proposal.usedLimitCents === undefined || proposal.usedLimitCents === null || isCents(proposal.usedLimitCents))
            : proposal.type === "installment"
              ? typeof proposal.name === "string" && typeof proposal.category === "string" &&
                typeof proposal.account === "string" && isScope(proposal.scope) &&
                isInstallments(proposal.installments)
              : false
  );
  return Boolean(typeof record.proposalId === "string" &&
    validProposal &&
    ["pending", "confirmed", "cancelled", "undone"].includes(String(record.proposalStatus)) &&
    (record.auditId === null || typeof record.auditId === "string") &&
    (record.auditActor === null || typeof record.auditActor === "string") &&
    (record.auditCreatedAt === null || typeof record.auditCreatedAt === "string") &&
    isAuditEntry(record.auditBefore) && isAuditEntry(record.auditAfter) &&
    (record.auditChangeSet === null || Array.isArray(record.auditChangeSet)) &&
    (record.undoneAt === null || typeof record.undoneAt === "string"));
}

function isAssistantMessage(value: unknown): value is AssistantMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Record<string, unknown>;
  if (typeof message.id !== "string" ||
      (message.role !== "user" && message.role !== "assistant") ||
      typeof message.content !== "string" ||
      typeof message.createdAt !== "string" ||
      !Array.isArray(message.proposals) || !message.proposals.every(isAssistantProposal)) return false;
  return true;
}

export async function login(username: string, password: string): Promise<void> {
  await request("/api/login", "POST", { username, password });
}

export async function fetchAssistantMessages(): Promise<AssistantMessage[]> {
  const result = await request("/api/assistant/messages");
  if (!result || typeof result !== "object" || !("messages" in result) ||
      !Array.isArray(result.messages) || !result.messages.every(isAssistantMessage)) {
    throw new Error("O servidor retornou um histórico de chat inválido.");
  }
  return result.messages;
}

export async function clearAssistantHistory(): Promise<void> {
  const result = await request("/api/assistant/messages", "DELETE", {});
  if (!result || typeof result !== "object" || !("cleared" in result) || result.cleared !== true) {
    throw new Error("O servidor não confirmou a limpeza do histórico.");
  }
}

export async function sendAssistantMessage(message: string, localDate: string, scope: "personal" | "partner" | "shared", attachmentText?: string, attachmentImages?: { mimeType: string; data: string }[]): Promise<"personal" | "partner" | "shared"> {
  const result = await request("/api/assistant/messages", "POST", {
    message,
    localDate,
    scope,
    ...(attachmentText ? { attachmentText } : {}),
    ...(attachmentImages?.length ? { attachmentImages } : {})
  });
  if (!result || typeof result !== "object" || !("scope" in result) ||
      (result.scope !== "personal" && result.scope !== "partner" && result.scope !== "shared")) {
    throw new Error("O servidor não confirmou a aba usada pelo assistente.");
  }
  return result.scope;
}

export async function editAssistantProposal(id: string, proposal: AssistantActionProposal): Promise<void> {
  await request(`/api/assistant/proposals/${encodeURIComponent(id)}`, "PATCH", { proposal });
}

export async function confirmAssistantProposal(id: string): Promise<void> {
  await request(`/api/assistant/proposals/${encodeURIComponent(id)}/confirm`, "POST", {});
}

export async function cancelAssistantProposal(id: string): Promise<void> {
  await request(`/api/assistant/proposals/${encodeURIComponent(id)}/cancel`, "POST", {});
}

export async function undoAssistantAction(id: string): Promise<void> {
  await request(`/api/assistant/audits/${encodeURIComponent(id)}/undo`, "POST", {});
}

export async function logout(): Promise<void> {
  await request("/api/logout", "POST", {});
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await request("/api/password", "POST", { currentPassword, newPassword });
}

export async function generateFinancialInsights(summary: FinancialInsightsSummary): Promise<string> {
  const result = await request("/api/insights", "POST", summary);
  if (!result || typeof result !== "object" || !("insight" in result) ||
      typeof result.insight !== "string" || !result.insight.trim() || result.insight.length > 2000) {
    throw new Error("Resposta inesperada ao gerar insights.");
  }
  return result.insight;
}

export async function fetchDocument(): Promise<{ data: AppData | null; version: number }> {
  const result = await request("/api/data");
  if (!result || typeof result !== "object" || !("version" in result) || !Number.isSafeInteger(result.version) ||
      typeof result.version !== "number" || result.version < 0 || !("data" in result) ||
      (result.data !== null && !isAppData(result.data))) {
    throw new Error("Os dados recebidos do servidor estão em formato inválido.");
  }
  return { data: result.data === null ? null : normalizeAppData(result.data), version: result.version };
}

export async function saveDocument(data: AppData, version: number): Promise<number> {
  const result = await request("/api/data", "PUT", { data, version });
  if (!result || typeof result !== "object" || !("version" in result) ||
      typeof result.version !== "number" || !Number.isSafeInteger(result.version) || result.version <= version) {
    throw new Error("Resposta inesperada ao salvar. Exporte sua cópia antes de atualizar.");
  }
  return result.version;
}

export async function fetchNotifications(): Promise<FinancialNotification[]> {
  const result = await request("/api/notifications");
  if (!result || typeof result !== "object" || !("notifications" in result) || !Array.isArray(result.notifications)) {
    throw new Error("Não foi possível ler as notificações do servidor.");
  }
  const valid = result.notifications.every((item) => item && typeof item === "object" &&
    "id" in item && typeof item.id === "string" &&
    "alertKey" in item && typeof item.alertKey === "string" &&
    "type" in item && ["due", "weekly", "reserve", "goal"].includes(String(item.type)) &&
    "severity" in item && ["info", "warning", "critical"].includes(String(item.severity)) &&
    "title" in item && typeof item.title === "string" &&
    "body" in item && typeof item.body === "string" &&
    "createdAt" in item && typeof item.createdAt === "string" &&
    "readAt" in item && (typeof item.readAt === "string" || item.readAt === null) &&
    "targetPage" in item && ["entries", "accounts", "goals"].includes(String(item.targetPage)));
  if (!valid) throw new Error("O servidor retornou uma notificação em formato inválido.");
  return result.notifications as FinancialNotification[];
}

export async function markNotificationRead(id: string): Promise<void> {
  await request(`/api/notifications/${encodeURIComponent(id)}`, "PATCH", {});
}

export async function clearNotifications(): Promise<void> {
  await request("/api/notifications", "DELETE");
}

export async function fetchPushPublicKey(): Promise<string> {
  const result = await request("/api/push/public-key");
  if (!result || typeof result !== "object" || !("publicKey" in result) || typeof result.publicKey !== "string") {
    throw new Error("O servidor não retornou uma chave pública de notificações push.");
  }
  return result.publicKey;
}

export async function fetchPushEndpoints(): Promise<string[]> {
  const result = await request("/api/push-subscriptions");
  if (!result || typeof result !== "object" || !("endpoints" in result) ||
      !Array.isArray(result.endpoints) || !result.endpoints.every((endpoint) => typeof endpoint === "string")) {
    throw new Error("Não foi possível consultar a inscrição de notificações push.");
  }
  return result.endpoints;
}

export async function savePushSubscription(subscription: PushSubscriptionJSON): Promise<void> {
  if (!subscription.endpoint || !subscription.keys?.p256dh || !subscription.keys.auth) {
    throw new Error("O navegador não forneceu uma inscrição push completa.");
  }
  await request("/api/push-subscriptions", "PUT", {
    endpoint: subscription.endpoint,
    keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth }
  });
}

export async function removePushSubscription(endpoint: string): Promise<void> {
  await request("/api/push-subscriptions", "DELETE", { endpoint });
}
