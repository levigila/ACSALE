import { isAppData, normalizeAppData } from "./finance";
import type { AppData, FinancialNotification } from "./finance";

export const serverMode = import.meta.env.VITE_STORAGE_MODE === "server";

async function request(path: string, method = "GET", body?: unknown): Promise<unknown> {
  const response = await fetch(path, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  });
  const result: unknown = await response.json();
  if (!response.ok) {
    const message = result && typeof result === "object" && "error" in result && typeof result.error === "string"
      ? result.error : "Não foi possível acessar o servidor.";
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

export async function login(username: string, password: string): Promise<void> {
  await request("/api/login", "POST", { username, password });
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
