import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  calculateAccountBalance,
  calculateGoalSuggestion,
  calculateMonth,
  calculateThreeMonthReserveTarget,
  formatMoney,
  getCategoryStyle,
  getEntryActivityDate,
  isFoodCategory,
  isMealBenefitAccount,
  getWeddingProgress,
  initialData,
  isAppData,
  loadAppData,
  normalizeAppData,
  parseMoneyToCents,
  resolveFinancialScope,
  saveAppData,
  STORAGE_KEY
} from "./finance";
import { categoryIcons } from "./finance";
import type { Account, AppData, Card, CategoryStyle, DataConfidence, Entry, EntryStatus, FinancialGoal, FinancialNotification, FinancialScope, GoalAllocation, RecurringBill } from "./finance";
import { changePassword, clearNotifications, fetchDocument, fetchNotifications, fetchPushEndpoints, fetchPushPublicKey, generateFinancialInsights, login, logout, markNotificationRead, removePushSubscription, saveDocument, savePushSubscription, serverMode, ServerError } from "./serverStorage";
import { AssistantPage } from "./assistant";
import { CoupleDistributionPanel } from "./CoupleDistributionPanel";

type Page = "overview" | "entries" | "accounts" | "cards" | "goals" | "projection" | "couple" | "categories" | "assistant";

const navigation: { id: Page; label: string; icon: string; group: string }[] = [
  { id: "overview", label: "Visão geral", icon: "◫", group: "VISÃO GERAL" },
  { id: "entries", label: "Movimentações", icon: "⇄", group: "MINHAS FINANÇAS" },
  { id: "accounts", label: "Contas bancárias / Despesas", icon: "▣", group: "MINHAS FINANÇAS" },
  { id: "cards", label: "Cartões", icon: "▤", group: "MINHAS FINANÇAS" },
  { id: "goals", label: "Metas financeiras", icon: "◎", group: "PLANEJAMENTO" },
  { id: "projection", label: "Projeções", icon: "⌁", group: "PLANEJAMENTO" },
  { id: "couple", label: "Planejamento do casal", icon: "♡", group: "VIDA A DOIS" },
  { id: "categories", label: "Categorias", icon: "☷", group: "SISTEMA" },
  { id: "assistant", label: "Assistente financeiro", icon: "✦", group: "ASSISTENTE" }
];

const confidenceLabels: Record<DataConfidence, string> = {
  confirmed: "Confirmado",
  estimated: "Estimado",
  pending: "Pendente",
  historical: "Histórico",
  simulated: "Simulado"
};

const scopeLabels: Record<FinancialScope, string> = {
  personal: "Minhas",
  partner: "Acsa",
  shared: "Juntos"
};

function scopeMatches(record: { scope?: FinancialScope; owner?: string }, scope: FinancialScope) {
  const resolvedScope = resolveFinancialScope(record);
  return resolvedScope === scope || (scope === "shared" && resolvedScope === null);
}

function ScopeTabs({ scope, onChange, entries }: {
  scope: FinancialScope;
  onChange: (scope: FinancialScope) => void;
  entries: Entry[];
}) {
  return <div className="scope-tabs" role="tablist" aria-label="Responsável pelas informações financeiras">
    {(["personal", "partner", "shared"] as const).map((item) => {
      const count = entries.filter((entry) => entry.scope === item).length;
      return <button key={item} className={`scope-tab ${scope === item ? "active" : ""}`} role="tab"
        aria-selected={scope === item} onClick={() => onChange(item)}>
        {scopeLabels[item]}<span>{count}</span>
      </button>;
    })}
  </div>;
}

function localDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function localMonthString(date = new Date()) {
  return localDateString(date).slice(0, 7);
}

function applyGoalAllocationDelta(goals: FinancialGoal[], previous?: Entry, next?: Entry): FinancialGoal[] {
  const settledAllocation = (entry: Entry | undefined, goalId: string) => {
    if (!entry || entry.kind !== "income" || entry.status !== "settled") return 0;
    return (entry.goalAllocations ?? [])
      .filter((allocation) => allocation.destinationType === "goal" && allocation.destinationId === goalId)
      .reduce((sum, allocation) => sum + allocation.amountCents, 0);
  };
  return goals.map((goal) => ({
    ...goal,
    currentCents: Math.max(0, goal.currentCents + settledAllocation(next, goal.id) - settledAllocation(previous, goal.id))
  }));
}

function downloadRecoveryCopy(): string {
  const raw = window.localStorage.getItem(STORAGE_KEY);
  if (raw === null) return "Não havia dados locais para copiar.";
  const blob = new Blob([raw], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `acsale-dados-locais-${localDateString()}.txt`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return "Uma cópia dos dados locais foi baixada.";
}

function downloadData(data: AppData) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `acsale-dados-${localDateString()}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const emptyEntry = (scope: FinancialScope = "personal"): Entry => ({
  id: crypto.randomUUID(),
  date: localDateString(),
  kind: "expense",
  amountCents: 0,
  category: "Outros",
  description: "",
  account: "A confirmar",
  status: "planned",
  confidence: "confirmed",
  scope,
  note: ""
});

function monthLabel(value: string) {
  const [year, month] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(new Date(year, month - 1, 1));
}

function shortDate(value: string) {
  if (!value) return "Sem data";
  const [year, month, day] = value.split("-").map(Number);
  return new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short" }).format(new Date(year, month - 1, day));
}

function decodePushKey(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const decoded = window.atob(padded);
  const result = new Uint8Array(decoded.length);
  for (let index = 0; index < decoded.length; index += 1) result[index] = decoded.charCodeAt(index);
  return result;
}

function App() {
  const [data, setData] = useState<AppData | null>(null);
  const [storageError, setStorageError] = useState("");
  const [page, setPage] = useState<Page>(() => {
    const target = new URLSearchParams(window.location.search).get("notificationPage");
    return target === "entries" || target === "accounts" || target === "goals" ? target : "overview";
  });
  const [month, setMonth] = useState(localMonthString);
  const [activeScope, setActiveScope] = useState<FinancialScope>("personal");
  const [entryModal, setEntryModal] = useState<Entry | null>(null);
  const [accountModal, setAccountModal] = useState<Account | null | undefined>(undefined);
  const [cardModal, setCardModal] = useState<Card | null | undefined>(undefined);
  const [passwordModal, setPasswordModal] = useState(false);
  const [search, setSearch] = useState("");
  const [mobileMenu, setMobileMenu] = useState(false);
  const [toast, setToast] = useState("");
  const [needsLogin, setNeedsLogin] = useState(false);
  const [notifications, setNotifications] = useState<FinancialNotification[]>([]);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [notificationError, setNotificationError] = useState("");
  const [notificationClearBusy, setNotificationClearBusy] = useState(false);
  const [highlightTarget, setHighlightTarget] = useState<string | null>(null);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [notificationRefresh, setNotificationRefresh] = useState(0);
  const [version, setVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveRetry, setSaveRetry] = useState(0);
  const [reloadCounter, setReloadCounter] = useState(0);
  const dataRef = useRef<AppData | null>(null);
  const versionRef = useRef(0);
  const savingRef = useRef(false);
  dataRef.current = data;
  versionRef.current = version;

  useEffect(() => {
    if (!highlightTarget) return;
    const scrollTimer = window.setTimeout(() => {
      const target = document.getElementById(highlightTarget);
      target?.classList.add("notification-highlight");
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 100);
    const clearTimer = window.setTimeout(() => {
      document.getElementById(highlightTarget)?.classList.remove("notification-highlight");
      setHighlightTarget(null);
    }, 4600);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
      document.getElementById(highlightTarget)?.classList.remove("notification-highlight");
    };
  }, [highlightTarget, page]);

  const refreshNotifications = useCallback(async () => {
    try {
      setNotifications(await fetchNotifications());
      setNotificationError("");
    } catch (error) {
      setNotificationError(error instanceof Error ? error.message : "Não foi possível carregar as notificações.");
    }
  }, []);

  const persistServerData = useCallback(async () => {
    if (savingRef.current || !dataRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      let snapshot = dataRef.current;
      let nextVersion = versionRef.current;
      while (snapshot) {
        nextVersion = await saveDocument(snapshot, nextVersion);
        versionRef.current = nextVersion;
        setVersion(nextVersion);
        if (dataRef.current === snapshot) {
          setDirty(false);
          setStorageError("");
          setToast("Dados salvos no servidor.");
          await refreshNotifications();
          break;
        }
        snapshot = dataRef.current;
      }
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Não foi possível salvar. Suas alterações permanecem nesta tela.");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [refreshNotifications]);

  useEffect(() => {
    if (serverMode) {
      let active = true;
      fetchDocument().then((document) => {
        if (!active) return;
        const loadedData = document.data
          ? {
              ...structuredClone(initialData),
              ...document.data,
              cards: document.data.cards.map((card) => ({ usedLimitCents: null, ...card })),
              couple: { ...initialData.couple!, ...document.data.couple }
            }
          : structuredClone(initialData);
        dataRef.current = loadedData;
        versionRef.current = document.version;
        setData(loadedData);
        setVersion(document.version);
        setNeedsLogin(false);
        setStorageError("");
      }).catch((error: unknown) => {
        if (!active) return;
        if (error instanceof ServerError && error.status === 401) setNeedsLogin(true);
        else setStorageError(error instanceof Error ? error.message : "Não foi possível carregar os dados do servidor.");
      });
      return () => { active = false; };
    }
    try {
      const loadedData = loadAppData(window.localStorage);
      dataRef.current = loadedData;
      setData(loadedData);
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Não foi possível carregar os dados locais.");
    }
  }, [reloadCounter]);

  useEffect(() => {
    if (!data || serverMode) return;
    try {
      saveAppData(window.localStorage, data);
      setStorageError("");
    } catch (error) {
      setStorageError(error instanceof Error ? `Falha ao salvar no navegador: ${error.message}` : "Falha ao salvar os dados no navegador.");
    }
  }, [data]);

  useEffect(() => {
    if (!serverMode || !dirty || !data) return;
    const timer = window.setTimeout(() => void persistServerData(), 500);
    return () => window.clearTimeout(timer);
  }, [data, dirty, persistServerData, saveRetry]);

  useEffect(() => {
    if (!serverMode || !dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, serverMode]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const hasData = data !== null;
  useEffect(() => {
    if (!serverMode || !hasData || needsLogin) return;
    let active = true;
    const initializeNotifications = async () => {
      await refreshNotifications();
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
      try {
        const registration = await navigator.serviceWorker.register("/service-worker.js");
        const subscription = await registration.pushManager.getSubscription();
        if (!subscription) {
          if (active) setPushSubscribed(false);
          return;
        }
        const endpoints = await fetchPushEndpoints();
        if (active) setPushSubscribed(endpoints.includes(subscription.endpoint));
      } catch (error) {
        if (active) setNotificationError(error instanceof Error ? error.message : "Não foi possível preparar notificações neste navegador.");
      }
    };
    void initializeNotifications();
    return () => { active = false; };
  }, [hasData, needsLogin, notificationRefresh, refreshNotifications]);

  const enablePush = async () => {
    setPushBusy(true);
    setNotificationError("");
    try {
      if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
        throw new Error("Este navegador não oferece suporte a notificações push.");
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Permissão para notificações não concedida.");
      const publicKey = await fetchPushPublicKey();
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription() ?? await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodePushKey(publicKey)
      });
      await savePushSubscription(subscription.toJSON());
      setPushSubscribed(true);
    } catch (error) {
      setNotificationError(error instanceof Error ? error.message : "Não foi possível ativar notificações push.");
    } finally {
      setPushBusy(false);
    }
  };

  const disablePush = async () => {
    setPushBusy(true);
    setNotificationError("");
    try {
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await removePushSubscription(subscription.endpoint);
        if (!await subscription.unsubscribe()) throw new Error("O navegador não conseguiu cancelar a inscrição push.");
      }
      setPushSubscribed(false);
    } catch (error) {
      setNotificationError(error instanceof Error ? error.message : "Não foi possível desativar notificações push.");
    } finally {
      setPushBusy(false);
    }
  };

  const openNotification = async (notification: FinancialNotification) => {
    let destinationPage = notification.targetPage;
    let target = notification.targetPage === "entries"
      ? "notification-target-movements"
      : notification.targetPage === "goals"
        ? `notification-target-goal-${data?.goals.find((goal) => goal.id === "wedding")?.id ?? "wedding"}`
        : "notification-target-accounts";
    if (notification.type === "reserve") {
      const accountId = notification.alertKey.split(":")[1];
      const account = data?.accounts.find((item) => item.id === accountId);
      if (account) setActiveScope(resolveFinancialScope(account) ?? "personal");
      target = "notification-target-reserve";
    } else if (notification.type === "goal") {
      const goalId = notification.alertKey.split(":")[1];
      const goal = data?.goals.find((item) => item.id === goalId);
      if (goal) setActiveScope(resolveFinancialScope(goal) ?? "shared");
      target = goal
        ? `notification-target-goal-${goal.id}`
        : `notification-target-goal-${data?.goals.find((goal) => goal.id === "wedding")?.id ?? "wedding"}`;
    } else if (notification.type === "weekly") {
      target = "notification-target-movements";
      const scope = notification.alertKey.split(":")[1];
      if (scope === "personal" || scope === "partner" || scope === "shared") setActiveScope(scope);
    } else if (notification.type === "due") {
      const [, entryId] = notification.alertKey.split(":");
      const entry = data?.entries.find((item) => item.id === entryId);
      if (notification.alertKey.startsWith("autodebit-shortfall:")) {
        const linkedBill = entry?.recurringBillId
          ? data?.recurringBills.find((item) => item.id === entry.recurringBillId)
          : undefined;
        const billId = notification.alertKey.slice("autodebit-shortfall:".length).split(":")[0];
        const bill = linkedBill ?? data?.recurringBills.find((item) => item.id === billId);
        if (entry) setActiveScope(entry.scope);
        else if (bill) setActiveScope(bill.scope ?? "personal");
        destinationPage = "accounts";
        target = bill ? `notification-target-bill-${bill.id}` : "notification-target-accounts";
      } else if (entry) {
        const activityDate = getEntryActivityDate(entry);
        if (activityDate) setMonth(activityDate.slice(0, 7));
        setActiveScope(entry.scope);
        setSearch("");
        target = `notification-target-entry-${entry.id}`;
      } else {
        const billId = entryId.split(":")[0];
        const bill = data?.recurringBills.find((item) => item.id === billId);
        if (bill) {
          setActiveScope(bill.scope ?? "personal");
          destinationPage = "accounts";
          target = `notification-target-bill-${bill.id}`;
        }
      }
    }
    setPage(destinationPage);
    setHighlightTarget(null);
    window.requestAnimationFrame(() => setHighlightTarget(target));
    setNotificationOpen(false);
    if (notification.readAt) return;
    try {
      await markNotificationRead(notification.id);
      setNotifications((current) => current.map((item) => item.id === notification.id ? { ...item, readAt: new Date().toISOString() } : item));
    } catch (error) {
      setNotificationError(error instanceof Error ? error.message : "Não foi possível marcar a notificação como lida.");
    }
  };

  const clearAllNotifications = async () => {
    if (!notifications.length || notificationClearBusy) return;
    if (!window.confirm("Limpar todas as notificações? Esta ação não pode ser desfeita.")) return;
    setNotificationClearBusy(true);
    setNotificationError("");
    try {
      await clearNotifications();
      setNotifications([]);
    } catch (error) {
      setNotificationError(error instanceof Error ? error.message : "Não foi possível limpar as notificações.");
    } finally {
      setNotificationClearBusy(false);
    }
  };

  const refreshDocument = async () => {
    const result = await fetchDocument();
    if (!result.data) throw new Error("O servidor não retornou os dados financeiros.");
    dataRef.current = result.data;
    versionRef.current = result.version;
    setData(result.data);
    setVersion(result.version);
    setDirty(false);
    setStorageError("");
  };

  const pageInfo = navigation.find((item) => item.id === page)!;
  const monthEntries = useMemo(() => {
    if (!data) return [];
    return data.entries
      .filter((entry) => getEntryActivityDate(entry).startsWith(month))
      .filter((entry) => !search || `${entry.description} ${entry.category} ${entry.account} ${entry.note}`.toLowerCase().includes(search.toLowerCase()))
      .sort((a, b) => getEntryActivityDate(a).localeCompare(getEntryActivityDate(b)));
  }, [data, month, search]);

  if (!data) {
    if (serverMode && needsLogin) return <LoginPage onLogin={() => { setNeedsLogin(false); setStorageError(""); setReloadCounter((value) => value + 1); }} />;
    return (
      <div className="load-screen">
        <div className="brand-mark">A</div>
        <strong>ACSALE</strong>
        <p>{storageError || "Preparando suas finanças..."}</p>
        {storageError && serverMode && <button className="button button-primary" onClick={() => { setStorageError(""); setReloadCounter((value) => value + 1); }}>Tentar novamente</button>}
        {storageError && !serverMode && <button className="button button-primary" onClick={() => {
          try {
            const backupMessage = downloadRecoveryCopy();
            if (!window.confirm(`${backupMessage} Os dados locais atuais serão substituídos pelos dados iniciais do ACSALE. Continuar?`)) return;
            setData(loadAppData({ getItem: () => null }));
            setStorageError("");
          } catch (error) {
            setStorageError(error instanceof Error ? `Não foi possível criar a cópia local: ${error.message}` : "Não foi possível criar a cópia local.");
          }
        }}>Baixar cópia e reiniciar</button>}
      </div>
    );
  }

  const updateData = (updater: (current: AppData) => AppData) => {
    setData((current) => {
      if (!current) return current;
      const updated = updater(current);
      dataRef.current = updated;
      return updated;
    });
    if (serverMode) setDirty(true);
  };

  const importFile = async (file: File) => {
    try {
      if (version !== 0 || dirty) throw new Error("A importação inicial exige um banco vazio e sem alterações locais pendentes. Exporte seus dados antes de prosseguir.");
      if (file.size > 2 * 1024 * 1024) throw new Error("O arquivo excede o limite de 2 MB.");
      const parsed: unknown = JSON.parse(await file.text());
      if (!isAppData(parsed)) throw new Error("Arquivo incompatível com o formato de dados do ACSALE.");
      if (!window.confirm("Importar esta cópia? Os dados serão salvos automaticamente no servidor.")) return;
      updateData(() => normalizeAppData(parsed));
      setStorageError("");
      setToast("Cópia carregada. Salvando automaticamente...");
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Não foi possível importar o arquivo.");
    }
  };

  const endSession = async () => {
    if (dirty && !window.confirm("Há alterações não salvas. Saindo agora, elas serão perdidas. Deseja continuar?")) return;
    try {
      await logout();
      dataRef.current = null;
      setData(null);
      setDirty(false);
      setNeedsLogin(true);
      setStorageError("");
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Não foi possível encerrar a sessão.");
    }
  };

  const saveEntry = (entry: Entry) => {
    updateData((current) => {
      const previous = current.entries.find((item) => item.id === entry.id);
      return {
        ...current,
        goals: applyGoalAllocationDelta(current.goals, previous, entry),
        entries: previous
          ? current.entries.map((item) => item.id === entry.id ? entry : item)
          : [entry, ...current.entries]
      };
    });
    setMonth(getEntryActivityDate(entry).slice(0, 7));
    setEntryModal(null);
    setToast(serverMode ? "Movimentação atualizada. Salvando no servidor..." : "Movimentação salva.");
  };

  const deleteEntry = (entry: Entry) => {
    if (!window.confirm(`Excluir "${entry.description}"? Esta ação não pode ser desfeita.`)) return;
    updateData((current) => ({
      ...current,
      goals: applyGoalAllocationDelta(current.goals, entry, undefined),
      entries: current.entries.filter((item) => item.id !== entry.id)
    }));
    setToast(serverMode ? "Movimentação excluída e salva." : "Movimentação excluída.");
  };

  const toggleEntryStatus = (entry: Entry) => {
    updateData((current) => {
      const changed = entry.status === "planned"
        ? { ...entry, status: "settled" as const, paymentDate: localDateString() }
        : { ...entry, status: "planned" as const };
      return {
        ...current,
        goals: applyGoalAllocationDelta(current.goals, entry, changed),
        entries: current.entries.map((item) => item.id === entry.id ? changed : item)
      };
    });
    setToast(serverMode ? "Status alterado e salvo." : entry.status === "planned" ? "Movimentação marcada como realizada." : "Movimentação voltou para prevista.");
  };

  const saveAccount = (account: Account) => {
    updateData((current) => ({
      ...current,
      accounts: [
        ...current.accounts.filter((item) => item.id !== account.id).map((item) =>
          account.isEmergencyReserve && resolveFinancialScope(item) === account.scope ? { ...item, isEmergencyReserve: false } : item
        ),
        account
      ]
    }));
    setAccountModal(undefined);
    setToast(serverMode ? "Conta salva automaticamente." : "Conta salva.");
  };

  const saveRecurringBill = (bill: RecurringBill) => {
    updateData((current) => ({
      ...current,
      recurringBills: current.recurringBills.some((item) => item.id === bill.id)
        ? current.recurringBills.map((item) => item.id === bill.id ? bill : item)
        : [...current.recurringBills, bill]
    }));
    setToast(serverMode ? "Conta recorrente salva automaticamente." : "Conta recorrente salva.");
  };

  const deleteRecurringBill = (bill: RecurringBill) => {
    if (!window.confirm(`Remover "${bill.name}" das despesas recorrentes? Lançamentos existentes serão preservados sem o vínculo.`)) return;
    updateData((current) => ({
      ...current,
      recurringBills: current.recurringBills.filter((item) => item.id !== bill.id),
      entries: current.entries.map((entry) => entry.recurringBillId === bill.id ? { ...entry, recurringBillId: undefined } : entry)
    }));
    setToast(serverMode ? "Despesa recorrente removida e salva." : "Despesa recorrente removida.");
  };

  const saveCard = (card: Card) => {
    updateData((current) => ({
      ...current,
      cards: current.cards.some((item) => item.id === card.id)
        ? current.cards.map((item) => item.id === card.id ? card : item)
        : [...current.cards, card]
    }));
    setCardModal(undefined);
    setToast(serverMode ? "Cartão salvo automaticamente." : "Cartão salvo.");
  };

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileMenu ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark">A</div>
          <div><strong>ACSALE</strong><small>FINANÇAS EM EQUILÍBRIO</small></div>
          <button className="mobile-close icon-button" onClick={() => setMobileMenu(false)} aria-label="Fechar menu">×</button>
        </div>
        <div className="workspace-switch"><span className="workspace-avatar">L</span><span><b>Finanças pessoais</b><small>Espaço individual</small></span><span className="chevron">⌄</span></div>
        <nav className="side-nav">
          {["VISÃO GERAL", "MINHAS FINANÇAS", "PLANEJAMENTO", "VIDA A DOIS", "SISTEMA", "ASSISTENTE"].map((group) => (
            <section className="nav-group" key={group}>
              <p>{group}</p>
              {navigation.filter((item) => item.group === group).map((item) => (
                <button key={item.id} className={`nav-item ${page === item.id ? "nav-active" : ""}`} onClick={() => { setPage(item.id); setMobileMenu(false); }}>
                  <span className="nav-icon">{item.icon}</span><span>{item.label}</span>
                </button>
              ))}
            </section>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="privacy-chip"><span>●</span><span>{serverMode ? "Sessão no servidor" : "Dados neste navegador"}</span></div>
          <div className="profile-button"><span className="profile-avatar">A</span><span><b>Perfil pessoal</b><small>{serverMode ? "Acesso autenticado" : "Modo local"}</small></span><span className="more">AC</span></div>
          {serverMode && <button className="profile-action" onClick={() => setPasswordModal(true)}>Trocar senha</button>}
        </div>
      </aside>

      {mobileMenu && <button className="mobile-scrim" onClick={() => setMobileMenu(false)} aria-label="Fechar navegação" />}
      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left"><button className="mobile-menu icon-button" onClick={() => setMobileMenu(true)} aria-label="Abrir menu">☰</button><span className="breadcrumb">ACSALE <span>/</span> {pageInfo.label}</span></div>
          <div className="topbar-actions"><div className="save-status"><span>●</span> {serverMode ? (saving ? "Salvando..." : dirty ? "Salvando alterações..." : version ? "Salvo no servidor" : "Banco vazio") : "Salvo localmente"}</div>{serverMode && <button className={`notification-bell ${notificationOpen ? "active" : ""}`} onClick={() => setNotificationOpen((open) => !open)} aria-label={`Notificações${notifications.filter((item) => !item.readAt).length ? `: ${notifications.filter((item) => !item.readAt).length} não lidas` : ""}`} aria-expanded={notificationOpen}>🔔{notifications.some((item) => !item.readAt) && <i />}</button>}<span className="top-avatar">A</span></div>
        </header>
        {notificationOpen && <NotificationCenter notifications={notifications} error={notificationError} pushSubscribed={pushSubscribed} pushBusy={pushBusy} clearBusy={notificationClearBusy} onClear={() => void clearAllNotifications()} onClose={() => setNotificationOpen(false)} onOpen={openNotification} onRefresh={() => setNotificationRefresh((value) => value + 1)} onEnablePush={() => void enablePush()} onDisablePush={() => void disablePush()} />}
        {storageError && <div className="storage-warning" role="alert"><strong>Problema de persistência</strong><span>{storageError}</span></div>}
        <div className="storage-toolbar">
          <button className="button button-outline button-small" onClick={() => downloadData(data)}>Exportar cópia</button>
          {serverMode && version === 0 && <label className="button button-outline button-small file-button">Importar cópia<input type="file" accept=".json,application/json" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void importFile(file); }} /></label>}
          {serverMode && dirty && storageError && <button className="button button-outline button-small" disabled={saving} onClick={() => setSaveRetry((value) => value + 1)}>{saving ? "Salvando..." : "Tentar salvar novamente"}</button>}
          {serverMode && <button className="button button-ghost button-small" onClick={() => void endSession()}>Sair</button>}
          {serverMode && dirty && !storageError && <span className="unsaved-label">Salvamento automático em andamento</span>}
        </div>
        <div className="page-content">
          <div className="page-heading">
            <div><p className="eyebrow">{pageInfo.group}</p><h1>{pageInfo.label}</h1><p className="page-subtitle">{pageSubtitle(page)}</p></div>
            {page !== "assistant" && <div className="heading-actions">
              <label className="month-picker"><span>Período</span><input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></label>
              <button className="button button-primary" onClick={() => setEntryModal(emptyEntry(activeScope))}><span className="plus">+</span> Nova movimentação</button>
            </div>}
          </div>
          <ScopeTabs scope={activeScope} onChange={setActiveScope} entries={data.entries} />
          {page === "overview" && <Dashboard data={data} scope={activeScope} month={month} onNavigate={setPage} onAdd={() => setEntryModal(emptyEntry(activeScope))} />}
          {page === "entries" && <EntriesPage entries={monthEntries.filter((entry) => entry.scope === activeScope)} month={month} search={search} categoryStyles={data.categoryStyles} scope={activeScope} onSearch={setSearch} onEdit={setEntryModal} onDelete={deleteEntry} onToggle={toggleEntryStatus} onAdd={() => setEntryModal(emptyEntry(activeScope))} />}
          {page === "accounts" && <AccountsPage data={data} scope={activeScope} onAdd={() => setAccountModal(null)} onEdit={setAccountModal} onSaveRecurringBill={saveRecurringBill} onDeleteRecurringBill={deleteRecurringBill} onTargetChange={(reserveTargetCents) => updateData((current) => ({ ...current, reserveTargetCents }))} onDelete={(account) => {
            if (!window.confirm(`Excluir a conta "${account.name}"?`)) return;
            updateData((current) => ({ ...current, accounts: current.accounts.filter((item) => item.id !== account.id) }));
          }} />}
          {page === "cards" && <CardsPage cards={data.cards} entries={data.entries} scope={activeScope} onAdd={() => setCardModal(null)} onEdit={setCardModal} onDelete={(card) => {
            if (!window.confirm(`Excluir o cartão "${card.name}"?`)) return;
            updateData((current) => ({ ...current, cards: current.cards.filter((item) => item.id !== card.id) }));
          }} />}
          {page === "goals" && <GoalsPage key={activeScope} data={data} scope={activeScope} month={month} onSave={(goals, confirmed) => updateData((current) => ({
            ...current,
            goals: [
              ...current.goals.filter((goal) => !scopeMatches(goal, activeScope) && !goals.some((updated) => updated.id === goal.id)),
              ...goals.map((goal) => ({ ...goal, scope: resolveFinancialScope(goal) ?? activeScope }))
            ],
            weddingAmountConfirmed: goals.some((goal) => goal.id === "wedding") ? confirmed : current.weddingAmountConfirmed
          }))} />}
          {page === "projection" && <ProjectionPage entries={data.entries.filter((entry) => entry.scope === activeScope)} month={month} />}
          {page === "couple" && <CouplePlanner data={data} month={month} plan={{ ...initialData.couple!, ...data.couple }} onChange={(couple) => updateData((current) => ({ ...current, couple }))} />}
          {page === "categories" && <CategoriesPage categories={data.categories} categoryStyles={data.categoryStyles} onSave={(categories, categoryStyles, rename) => updateData((current) => ({
            ...current,
            categories,
            categoryStyles,
            ...(rename ? {
              entries: current.entries.map((entry) => entry.category === rename.from ? { ...entry, category: rename.to } : entry),
              recurringBills: current.recurringBills.map((bill) => bill.category === rename.from ? { ...bill, category: rename.to } : bill)
            } : {})
          }))} />}
          {page === "assistant" && <AssistantPage enabled={serverMode} writesReady={!dirty && !saving} scope={activeScope} categories={data.categories} accounts={[...data.accounts.filter((account) => scopeMatches(account, activeScope)).map((account) => account.name), ...data.cards.filter((card) => scopeMatches(card, activeScope)).map((card) => card.name)]} transferAccounts={data.accounts.filter((account) => scopeMatches(account, activeScope)).map((account) => account.name)} goals={data.goals} cards={data.cards} onScopeChange={setActiveScope} onDocumentChanged={refreshDocument} />}
        </div>
      </main>
      {entryModal && <EntryDialog entry={entryModal} categories={data.categories} recurringBills={data.recurringBills} goals={data.goals} accounts={[...data.accounts.map((account) => ({ name: account.name, isMealBenefit: isMealBenefitAccount(account) })), ...data.cards.map((card) => ({ name: card.name, isMealBenefit: false })), { name: "A confirmar", isMealBenefit: false }]} onClose={() => setEntryModal(null)} onSave={saveEntry} />}
      {accountModal !== undefined && <AccountDialog account={accountModal} defaultScope={activeScope} onClose={() => setAccountModal(undefined)} onSave={saveAccount} />}
      {cardModal !== undefined && <CardDialog card={cardModal} defaultScope={activeScope} onClose={() => setCardModal(undefined)} onSave={saveCard} />}
      {passwordModal && <PasswordDialog onClose={() => setPasswordModal(false)} onSave={async (currentPassword, newPassword) => {
        await changePassword(currentPassword, newPassword);
        setPasswordModal(false);
        setToast("Senha alterada com sucesso.");
      }} />}
      {toast && <div className="toast" role="status"><span>✓</span>{toast}</div>}
      {saving && <div className="saving-overlay" role="status">Salvando no servidor...</div>}
    </div>
  );
}

function pageSubtitle(page: Page) {
  const subtitles: Record<Page, string> = {
    overview: "Uma visão clara do seu dinheiro, compromissos e próximos passos.",
    entries: "Acompanhe o que entrou, saiu e ainda está previsto.",
    accounts: "Cadastre suas contas sem presumir saldos ou dados bancários.",
    cards: "Organize cartões e confira os compromissos informados.",
    goals: "Defina objetivos, acompanhe o progresso e ajuste seus aportes.",
    projection: "Explore cenários futuros sem confundir estimativas com valores realizados.",
    couple: "Simule o orçamento familiar e a divisão dos três potes.",
    categories: "Organize os grupos usados nas suas movimentações.",
    assistant: "Converse sobre seu histórico e confirme propostas antes de salvar."
  };
  return subtitles[page];
}

function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await login(username, password);
      setPassword("");
      onLogin();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível entrar.");
    } finally {
      setBusy(false);
    }
  };
  return <div className="load-screen"><div className="brand-mark">A</div><strong>ACSALE</strong>
    <form className="panel login-form" onSubmit={(event) => void submit(event)}>
      <h1>Entrar</h1><p>Acesse seu espaço financeiro.</p>
      <label className="field"><span>Usuário</span><input autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} required /></label>
      <label className="field"><span>Senha</span><input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button className="button button-primary" disabled={busy}>{busy ? "Entrando..." : "Entrar"}</button>
    </form>
  </div>;
}

function PasswordDialog({ onClose, onSave }: { onClose: () => void; onSave: (currentPassword: string, newPassword: string) => Promise<void> }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const newPasswordLength = new TextEncoder().encode(newPassword).length;
    if (newPasswordLength < 16 || newPasswordLength > 72) {
      setError("A nova senha deve ter entre 16 e 72 bytes UTF-8.");
      return;
    }
    if (newPassword !== confirmation) {
      setError("A confirmação não corresponde à nova senha.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onSave(currentPassword, newPassword);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Não foi possível alterar a senha.");
    } finally {
      setBusy(false);
    }
  };
  return <Modal title="Trocar senha" onClose={onClose}><form className="dialog-form" onSubmit={(event) => void submit(event)}>
    <p className="field-hint">Digite uma senha normal escolhida por você, não um hash. Ela precisa ter de 16 a 72 bytes; informe também sua senha atual para confirmar a troca.</p>
    <label className="field"><span>Senha atual</span><input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></label>
    <label className="field"><span>Nova senha</span><input type="password" autoComplete="new-password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /></label>
    <label className="field"><span>Confirme a nova senha</span><input type="password" autoComplete="new-password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} required /></label>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancelar</button><button className="button button-primary" disabled={busy}>{busy ? "Alterando..." : "Alterar senha"}</button></div>
  </form></Modal>;
}

function NotificationCenter({ notifications, error, pushSubscribed, pushBusy, clearBusy, onClear, onClose, onOpen, onRefresh, onEnablePush, onDisablePush }: {
  notifications: FinancialNotification[];
  error: string;
  pushSubscribed: boolean;
  pushBusy: boolean;
  clearBusy: boolean;
  onClear: () => void;
  onClose: () => void;
  onOpen: (notification: FinancialNotification) => void;
  onRefresh: () => void;
  onEnablePush: () => void;
  onDisablePush: () => void;
}) {
  const unread = notifications.filter((notification) => !notification.readAt).length;
  return <section className="notification-center" aria-label="Central de notificações">
    <div className="notification-center-heading"><div><h3>Notificações</h3><span>{unread} não lida(s)</span></div><div>{notifications.length > 0 && <button className="notification-clear-button" disabled={clearBusy} onClick={onClear}>{clearBusy ? "Limpando..." : "Limpar"}</button>}<button className="icon-button" onClick={onRefresh} aria-label="Atualizar notificações">↻</button><button className="icon-button" onClick={onClose} aria-label="Fechar notificações">×</button></div></div>
    <div className="notification-list">
      {notifications.length ? notifications.map((notification) => <button className={`notification-item ${notification.readAt ? "read" : "unread"} ${notification.severity}`} key={notification.id} onClick={() => onOpen(notification)}>
        <span className="notification-item-heading"><b>{notification.title}</b><time>{new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(notification.createdAt))}</time></span>
        <span>{notification.body}</span>
      </button>) : <div className="notification-empty"><b>Nenhum alerta registrado</b><span>Os alertas são avaliados diariamente às 7h30 (horário de Recife).</span></div>}
    </div>
    <div className="notification-push">
      <div><b>Push neste dispositivo</b><span>O push não mostra valores na tela bloqueada.</span></div>
      <button className="button button-outline button-small" disabled={pushBusy} onClick={pushSubscribed ? onDisablePush : onEnablePush}>{pushBusy ? "Aguarde..." : pushSubscribed ? "Desativar" : "Ativar"}</button>
    </div>
    {error && <p className="notification-error" role="alert">{error}</p>}
  </section>;
}

function Dashboard({ data, scope, month, onNavigate, onAdd }: { data: AppData; scope: FinancialScope; month: string; onNavigate: (page: Page) => void; onAdd: () => void }) {
  const entries = data.entries.filter((entry) => entry.scope === scope);
  const accounts = data.accounts.filter((account) => scopeMatches(account, scope));
  const goals = data.goals.filter((goal) => scopeMatches(goal, scope));
  const transfers = (data.transfers ?? []).filter((transfer) => transfer.scope === scope);
  const totals = calculateMonth(entries, month);
  const unrestrictedAccounts = accounts.filter((account) => !isMealBenefitAccount(account));
  const restrictedAccounts = accounts.filter(isMealBenefitAccount);
  const knownBalances = unrestrictedAccounts
    .map((account) => calculateAccountBalance(account, entries, transfers))
    .filter((balance): balance is number => balance !== null);
  const availableBalance = knownBalances.length ? knownBalances.reduce((sum, balance) => sum + balance, 0) : null;
  const knownRestrictedBalances = restrictedAccounts
    .map((account) => calculateAccountBalance(account, entries, transfers))
    .filter((balance): balance is number => balance !== null);
  const restrictedBalance = knownRestrictedBalances.length
    ? knownRestrictedBalances.reduce((sum, balance) => sum + balance, 0)
    : null;
  const balanceDetail = unrestrictedAccounts.length
    ? `${knownBalances.length} de ${unrestrictedAccounts.length} conta(s) de uso livre com saldo informado`
    : restrictedAccounts.length
      ? "Sem contas de uso livre"
    : "Cadastre uma conta e informe seu saldo-base";
  const restrictedBalanceDetail = restrictedAccounts.length
    ? `Benefícios restritos a Alimentação: ${restrictedBalance === null ? "saldo a informar" : formatMoney(restrictedBalance)}`
    : "";
  const goal = goals.find((item) => item.id === "wedding");
  const wedding = goal ? getWeddingProgress(goal, data.weddingAmountConfirmed) : null;
  const upcoming = entries.filter((entry) => getEntryActivityDate(entry).startsWith(month) && entry.status === "planned").sort((a, b) => getEntryActivityDate(a).localeCompare(getEntryActivityDate(b))).slice(0, 5);
  const monthlyBars = previousMonths(month, 6).map((key) => ({ month: key, ...calculateMonth(entries, key) }));
  const maxBar = Math.max(1, ...monthlyBars.flatMap((item) => [item.settledIncome + item.plannedIncome, item.settledExpense + item.plannedExpense]));

  return (
    <div className="dashboard-grid">
      <section className="welcome-card">
        <div className="welcome-copy"><div className="welcome-tag"><span>✦</span> RESUMO: {scopeLabels[scope].toLocaleUpperCase("pt-BR")}</div><h2>Organize hoje.<br /><em>Planeje com confiança.</em></h2><p>Valores previstos e saldos conhecidos ficam separados para você tomar decisões com clareza.</p><button className="button button-light" onClick={onAdd}>Registrar movimentação <span>→</span></button></div>
        <div className="welcome-art" aria-hidden="true"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="art-card"><span>Saldo informado</span><b>{availableBalance === null ? "A informar" : formatMoney(availableBalance)}</b><small><i /> {serverMode ? "armazenamento no servidor" : "armazenado neste navegador"}</small></div><div className="art-dot dot-one" /><div className="art-dot dot-two" /></div>
      </section>

      <section className="metric-grid">
        <MetricCard title="Receitas realizadas" value={formatMoney(totals.settledIncome)} detail={`${formatMoney(totals.plannedIncome)} previstas`} icon="↙" tone="green" />
        <MetricCard title="Despesas realizadas" value={formatMoney(totals.settledExpense)} detail={`${formatMoney(totals.plannedExpense)} previstas`} icon="↗" tone="coral" />
        <MetricCard title="Resultado realizado" value={formatMoney(totals.actualNet)} detail={`Projeção do mês ${formatMoney(totals.projectedNet)}`} icon="◈" tone={totals.actualNet >= 0 ? "blue" : "coral"} />
        <MetricCard title="Saldo disponível" value={availableBalance === null ? "A informar" : formatMoney(availableBalance)} detail={[balanceDetail, restrictedBalanceDetail].filter(Boolean).join(" · ")} icon="▣" tone="purple" />
      </section>

      <section className="panel chart-panel">
        <div className="panel-heading"><div><h3>Receitas x despesas</h3><p>Previsto e realizado nos últimos meses</p></div><button className="text-button" onClick={() => onNavigate("projection")}>Ver projeção <span>→</span></button></div>
        <div className="bar-legend"><span><i className="legend-income" /> Receitas</span><span><i className="legend-expense" /> Despesas</span><small>Valores em reais</small></div>
        <div className="chart-area">
          <div className="chart-y-labels"><span>100%</span><span>75%</span><span>50%</span><span>25%</span><span>0</span></div>
          <div className="chart-bars">
            {monthlyBars.map((item) => {
              const incoming = item.settledIncome + item.plannedIncome;
              const outgoing = item.settledExpense + item.plannedExpense;
              return <div className="bar-group" key={item.month}>
                <div className="bar-pair"><div className={`chart-bar income-bar ${item.plannedIncome ? "bar-estimated" : ""}`} style={{ height: `${Math.max(incoming ? 4 : 0, (incoming / maxBar) * 100)}%` }} title={`Receitas ${formatMoney(incoming)}`} /><div className={`chart-bar expense-bar ${item.plannedExpense ? "bar-estimated" : ""}`} style={{ height: `${Math.max(outgoing ? 4 : 0, (outgoing / maxBar) * 100)}%` }} title={`Despesas ${formatMoney(outgoing)}`} /></div>
                <span>{new Intl.DateTimeFormat("pt-BR", { month: "short" }).format(new Date(Number(item.month.slice(0, 4)), Number(item.month.slice(5, 7)) - 1, 1)).replace(".", "")}</span>
              </div>;
            })}
          </div>
        </div>
        <div className="chart-footnote"><span><i className="small-dot green-dot" /> Realizado</span><span><i className="small-dot amber-dot" /> Previsto</span><span className="muted">Valores de exemplo não são utilizados.</span></div>
      </section>

      {goal && wedding ? <section className="panel goal-panel">
        <div className="panel-heading"><div><h3>Meta prioritária</h3><p>Seu próximo grande momento</p></div><span className="goal-icon">♡</span></div>
        <div className="goal-name">{goal.name}</div>
        <div className="goal-total"><strong>{formatMoney(goal.targetCents)}</strong><span>meta mínima</span></div>
        <div className="progress-track"><div style={{ width: `${wedding.percent}%` }} /></div>
        <div className="goal-progress"><span>{data.weddingAmountConfirmed ? `${wedding.percent.toFixed(0)}% concluído` : "Saldo atual não confirmado"}</span><span>{data.weddingAmountConfirmed ? `${formatMoney(wedding.remainingCents)} restantes` : `Aporte desejado: ${formatMoney(goal.monthlyContributionCents)}/mês`}</span></div>
        <div className="goal-footer"><span><i>◷</i> {goal.targetDate || "Prazo não informado"}</span><button className="text-button" onClick={() => onNavigate("goals")}>Ver meta <span>→</span></button></div>
      </section> : <section className="panel goal-panel"><div className="panel-heading"><div><h3>Metas de {scopeLabels[scope]}</h3><p>Sem meta prioritária atribuída a esta aba.</p></div><span className="goal-icon">♡</span></div><button className="text-button" onClick={() => onNavigate("goals")}>Adicionar ou consultar metas →</button></section>}

      <section className="panel commitments-panel">
        <div className="panel-heading"><div><h3>Próximos compromissos</h3><p>{monthLabel(month)}</p></div><button className="text-button" onClick={() => onNavigate("entries")}>Ver todos <span>→</span></button></div>
        {upcoming.length ? <div className="commitment-list">{upcoming.map((entry) => <div className="commitment-row" key={entry.id}><span className={`commitment-icon ${entry.kind === "income" ? "incoming" : ""}`}>{entry.kind === "income" ? "↓" : "↑"}</span><div className="commitment-copy"><b>{entry.description}</b><span>{entry.paymentDate ? `Pagamento previsto ${shortDate(entry.paymentDate)} · vence ${shortDate(entry.date)}` : shortDate(entry.date)} · {confidenceLabels[entry.confidence]}</span></div><strong className={entry.kind === "income" ? "positive" : ""}>{entry.kind === "income" ? "+" : "−"}{formatMoney(entry.amountCents)}</strong></div>)}</div> : <EmptyState title="Sem compromissos previstos" detail="Adicione seus recebimentos e pagamentos para acompanhar o mês." />}
        <div className="commitment-total"><span>Total previsto no período</span><b>{formatMoney(totals.plannedExpense)}</b></div>
      </section>

      <section className="panel balance-panel">
        <div className="panel-heading"><div><h3>Visão de patrimônio</h3><p>Somente valores que você informar</p></div><span className="balance-icon">◒</span></div>
        <div className={`balance-unknown ${availableBalance !== null ? "balance-known" : ""}`}><span>{availableBalance === null ? "—" : formatMoney(availableBalance)}</span><b>{availableBalance === null ? accounts.length ? "Saldo de uso livre a informar" : "Nenhuma conta cadastrada" : "Saldo de uso livre informado"}</b><small>{balanceDetail}</small>{restrictedBalanceDetail && <small>{restrictedBalanceDetail}</small>}</div>
        <button className="button button-outline full-button" onClick={() => onNavigate("accounts")}>{accounts.length ? "Gerenciar contas" : "Cadastrar contas"}</button>
      </section>
    </div>
  );
}

function MetricCard({ title, value, detail, icon, tone }: { title: string; value: string; detail: string; icon: string; tone: string }) {
  return <article className="metric-card"><div className={`metric-icon ${tone}`}>{icon}</div><span className="metric-title">{title}</span><strong>{value}</strong><small>{detail}</small></article>;
}

function previousMonths(month: string, count: number) {
  const [year, monthNumber] = month.split("-").map(Number);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(year, monthNumber - count + index, 1);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
  });
}

function EntriesPage({ entries, month, search, categoryStyles, onSearch, scope, onEdit, onDelete, onToggle, onAdd }: {
  entries: Entry[]; month: string; search: string; categoryStyles: Record<string, CategoryStyle>; onSearch: (value: string) => void;
  scope: FinancialScope;
  onEdit: (entry: Entry) => void; onDelete: (entry: Entry) => void; onToggle: (entry: Entry) => void; onAdd: () => void;
}) {
  const [sortOrder, setSortOrder] = useState<"date-desc" | "date-asc" | "amount-desc" | "amount-asc">("date-desc");
  const [statusFilter, setStatusFilter] = useState<"all" | EntryStatus>("all");
  const scopedEntries = entries;
  const total = calculateMonth(scopedEntries, month);
  const filteredEntries = scopedEntries.filter((entry) => statusFilter === "all" || entry.status === statusFilter);
  const incomes = filteredEntries.filter((entry) => entry.kind === "income");
  const expenses = filteredEntries.filter((entry) => entry.kind === "expense");
  const sortEntries = (items: Entry[]) => [...items].sort((a, b) => {
    if (sortOrder === "amount-desc") return b.amountCents - a.amountCents || getEntryActivityDate(b).localeCompare(getEntryActivityDate(a));
    if (sortOrder === "amount-asc") return a.amountCents - b.amountCents || getEntryActivityDate(b).localeCompare(getEntryActivityDate(a));
    return sortOrder === "date-desc" ? getEntryActivityDate(b).localeCompare(getEntryActivityDate(a)) : getEntryActivityDate(a).localeCompare(getEntryActivityDate(b));
  });
  const renderEntryList = (items: Entry[], emptyTitle: string) => items.length ? <div className="movement-list">{sortEntries(items).map((entry) => (
    <article id={`notification-target-entry-${entry.id}`} className="movement-row" key={entry.id}>
      <div className="movement-row-heading">
        <strong className={`movement-amount ${entry.kind === "income" ? "positive" : "negative"}`}>{entry.kind === "expense" ? "−" : "+"}{formatMoney(entry.amountCents)}</strong>
        <div className="movement-dates">
          <span><b>Vencimento</b> <time dateTime={entry.date}>{shortDate(entry.date)}</time></span>
          <span><b>{entry.status === "settled" ? entry.kind === "income" ? "Recebido" : "Pago" : entry.kind === "income" ? "Recebimento previsto" : "Pagamento previsto"}</b> <time dateTime={entry.paymentDate || (entry.status === "settled" ? entry.date : undefined)}>{entry.paymentDate || entry.status === "settled" ? shortDate(entry.paymentDate || entry.date) : "—"}</time></span>
        </div>
      </div>
      <div className="movement-row-title"><span className={`entry-type ${entry.kind}`}>{entry.kind === "income" ? "↓" : "↑"}</span><b>{entry.description}</b></div>
      <div className="movement-row-details"><span className="movement-category" style={{ color: getCategoryStyle(entry.category, categoryStyles).color }}><span aria-hidden="true">{getCategoryStyle(entry.category, categoryStyles).icon}</span>{entry.category}</span><span>{entry.account}</span></div>
      {entry.note && <p className="movement-note"><b>Observação:</b> {entry.note}</p>}
      <div className="movement-row-footer"><span className={`confidence-pill ${entry.confidence}`}>{confidenceLabels[entry.confidence]}</span><button className={`status-pill ${entry.status}`} onClick={() => onToggle(entry)} title="Clique para alternar o status">{entry.status === "settled" ? entry.kind === "income" ? "Recebido" : "Pago" : "Previsto"}</button><div className="row-actions"><button title="Editar" aria-label={`Editar ${entry.description}`} onClick={() => onEdit(entry)}>✎</button><button title="Excluir" aria-label={`Excluir ${entry.description}`} onClick={() => onDelete(entry)}>×</button></div></div>
    </article>
  ))}</div> : <EmptyState title={emptyTitle} detail="Não há lançamentos deste tipo no período selecionado." action={<button className="button button-primary" onClick={onAdd}>Adicionar lançamento</button>} />;
  return <div className="content-stack">
    <div className="summary-strip"><span>{monthLabel(month)}</span><b>{filteredEntries.length} lançamentos de {scopeLabels[scope]}{statusFilter !== "all" ? ` · ${statusFilter === "settled" ? "realizados" : "previstos"}` : ""}</b><span className="summary-spacer" /><span>Previsto <b className="negative">{formatMoney(total.plannedExpense)}</b></span><span>Realizado <b>{formatMoney(total.settledIncome - total.settledExpense)}</b></span></div>
    <section id="notification-target-movements" className="panel table-panel">
      <div className="table-toolbar"><div><h3>Entradas e saídas</h3><p>Valores realizados incluem apenas itens marcados como recebidos ou pagos.</p></div><div className="toolbar-actions"><label className="search-field"><span>⌕</span><input placeholder="Buscar lançamento..." value={search} onChange={(event) => onSearch(event.target.value)} /></label><label className="select-field">Status<select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}><option value="all">Todos</option><option value="planned">Previstos / pendentes</option><option value="settled">Pagos / recebidos</option></select></label><label className="select-field">Ordenar<select value={sortOrder} onChange={(event) => setSortOrder(event.target.value as typeof sortOrder)}><option value="date-desc">Data: recente</option><option value="date-asc">Data: antiga</option><option value="amount-desc">Valor: maior</option><option value="amount-asc">Valor: menor</option></select></label><button className="button button-primary button-small" onClick={onAdd}>+ Adicionar</button></div></div>
      <div>
        {filteredEntries.length ? <div className="movement-columns"><section className="movement-column income-column"><h4>Entradas <span>{incomes.length}</span></h4>{renderEntryList(incomes, "Nenhuma entrada")}</section><section className="movement-column expense-column"><h4>Saídas <span>{expenses.length}</span></h4>{renderEntryList(expenses, "Nenhuma saída")}</section></div> : <EmptyState title={scopedEntries.length ? "Nenhuma movimentação neste status" : `Nenhuma movimentação de ${scopeLabels[scope]}`} detail={scopedEntries.length ? "Altere o filtro de status para ver outros lançamentos." : "Adicione um lançamento nesta aba para começar a organizar as movimentações."} action={scopedEntries.length ? undefined : <button className="button button-primary" onClick={onAdd}>Nova movimentação</button>} />}
      </div>
    </section>
    <div className="inline-notice"><span>ⓘ</span> Esta área exibe as movimentações de {scopeLabels[scope]}. Os registros “Juntos” ficam separados dos individuais.</div>
  </div>;
}

function AccountsPage({ data, scope, onAdd, onEdit, onDelete, onSaveRecurringBill, onDeleteRecurringBill, onTargetChange }: {
  data: AppData;
  scope: FinancialScope;
  onAdd: () => void;
  onEdit: (account: Account) => void;
  onDelete: (account: Account) => void;
  onSaveRecurringBill: (bill: RecurringBill) => void;
  onDeleteRecurringBill: (bill: RecurringBill) => void;
  onTargetChange: (targetCents: number) => void;
}) {
  const accounts = data.accounts.filter((account) => scopeMatches(account, scope));
  const entries = data.entries.filter((entry) => entry.scope === scope);
  const transfers = (data.transfers ?? []).filter((transfer) => transfer.scope === scope);
  const recurringBills = data.recurringBills.filter((bill) => bill.scope
    ? scopeMatches(bill, scope)
    : scope === "personal");
  const [targetValue, setTargetValue] = useState((data.reserveTargetCents / 100).toFixed(2).replace(".", ","));
  useEffect(() => setTargetValue((data.reserveTargetCents / 100).toFixed(2).replace(".", ",")), [data.reserveTargetCents]);
  const saveTarget = () => {
    const cents = parseMoneyToCents(targetValue);
    if (cents !== null && cents >= 0) onTargetChange(cents);
    else setTargetValue((data.reserveTargetCents / 100).toFixed(2).replace(".", ","));
  };
  const reserve = accounts.find((account) => account.isEmergencyReserve);
  const longTermReserveTarget = calculateThreeMonthReserveTarget(recurringBills);
  return <div className="content-stack">
    <div className="intro-banner"><span className="intro-icon">▣</span><div><b>Saldo real, com base nos seus registros</b><p>Contas sem saldo-base permanecem como “a informar”. A reserva usa uma conta existente selecionada por você, sem duplicar o saldo.</p></div></div>
    <section id="notification-target-accounts" className="panel">
      <div className="panel-heading section-heading"><div><h3>Contas de {scopeLabels[scope]}</h3><p>{accounts.length} conta(s) cadastrada(s)</p></div><button className="button button-primary button-small" onClick={onAdd}>+ Nova conta</button></div>
      {accounts.length ? <div className="entity-grid">{accounts.map((account) => {
        const balance = calculateAccountBalance(account, entries, transfers);
        return <article className="entity-card" key={account.id}><div className="entity-top"><span className="entity-icon">▣</span><button className="row-menu" onClick={() => onEdit(account)}>✎</button></div><b>{account.name}</b><span className="entity-subtitle">{account.institution || "Instituição não informada"} · {account.type}</span>{isMealBenefitAccount(account) && <span className="status-pill planned">Restrito a alimentação</span>}{account.isEmergencyReserve && <span className="status-pill settled">Reserva de emergência</span>}<strong className="entity-balance">{formatMoney(balance)}</strong><span className="entity-foot">Saldo-base {account.balanceDate ? `em ${shortDate(account.balanceDate)}` : "não informado"}</span><button className="delete-link" onClick={() => onDelete(account)}>Remover conta</button></article>;
      })}</div> : <EmptyState title="Nenhuma conta cadastrada" detail="Cadastre uma conta e informe o saldo-base apenas quando tiver esse dado confirmado." action={<button className="button button-primary" onClick={onAdd}>Cadastrar primeira conta</button>} />}
    </section>
    <section id="notification-target-reserve" className="panel">
      <div className="panel-heading section-heading"><div><h3>Reserva de emergência — {scopeLabels[scope]}</h3><p>{reserve ? `Conta vinculada: ${reserve.name}` : "Selecione uma conta existente ao editar seu cadastro."}</p></div>
        <label className="field compact-field"><span>Alvo inicial</span><div className="money-input"><span>R$</span><input value={targetValue} inputMode="decimal" onChange={(event) => setTargetValue(event.target.value)} onBlur={saveTarget} aria-label="Alvo inicial da reserva" /></div></label>
      </div>
      {reserve ? <div className="inline-notice"><span>ⓘ</span> Saldo calculado: <b>{formatMoney(calculateAccountBalance(reserve, entries, transfers))}</b>. Atenção abaixo de {formatMoney(data.reserveTargetCents)}; crítico abaixo de R$ 1.000,00. Meta de longo prazo (3 meses de despesas essenciais): <b>{formatMoney(longTermReserveTarget)}</b>{longTermReserveTarget === null ? " — informe os valores essenciais para calcular." : " — informativa, sem alertas até ser alcançável."}</div> : <div className="inline-notice"><span>ⓘ</span> Nenhuma conta de {scopeLabels[scope]} foi marcada como reserva de emergência. Nenhum saldo foi presumido.</div>}
    </section>
    <RecurringBillsPanel bills={recurringBills} categories={data.categories} accounts={accounts} scope={scope} onSave={onSaveRecurringBill} onDelete={onDeleteRecurringBill} />
  </div>;
}

function RecurringBillsPanel({ bills, categories, accounts, scope, onSave, onDelete }: {
  bills: RecurringBill[];
  categories: string[];
  accounts: Account[];
  scope: FinancialScope;
  onSave: (bill: RecurringBill) => void;
  onDelete: (bill: RecurringBill) => void;
}) {
  const [modal, setModal] = useState<RecurringBill | null | undefined>(undefined);
  return <>
    <section id="notification-target-bills" className="panel">
      <div className="panel-heading section-heading"><div><h3>Despesas recorrentes — {scopeLabels[scope]}</h3><p>Valores, contas e vencimentos não informados continuam em branco.</p></div><button className="button button-primary button-small" onClick={() => setModal(null)}>+ Nova despesa</button></div>
      {bills.length ? <div className="entity-grid">{bills.map((bill) => <article id={`notification-target-bill-${bill.id}`} className="entity-card" key={bill.id}>
        <div className="entity-top"><span className="entity-icon">↻</span><button className="row-menu" onClick={() => setModal(bill)}>✎</button></div>
        <b>{bill.name}</b><span className="entity-subtitle">{bill.essential ? "Essencial" : "Não essencial"}{bill.automaticDebit ? " · Débito automático" : ""}</span>
        <strong className="entity-balance">{formatMoney(bill.amountCents)}</strong>
        <span className="entity-foot">{bill.dueDay ? `Vence dia ${bill.dueDay}` : "Vencimento a confirmar"}{bill.endDate ? ` · até ${shortDate(bill.endDate)}` : ""}</span>
        <span className="entity-foot">{bill.notificationsEnabled ? `Alertas: ${bill.reminderDays.map((day) => day === 0 ? "no dia" : `${day}d`).join(", ") || "somente resumo"}` : "Alertas desativados"}</span>
        <button className="delete-link" onClick={() => onDelete(bill)}>Remover despesa recorrente</button>
      </article>)}</div> : <EmptyState title="Nenhuma despesa recorrente" detail="Cadastre compromissos fixos para acompanhar vencimentos e despesas essenciais." action={<button className="button button-primary" onClick={() => setModal(null)}>Cadastrar despesa</button>} />}
    </section>
    {modal !== undefined && <RecurringBillDialog bill={modal} categories={categories} accounts={accounts} defaultScope={scope} onClose={() => setModal(undefined)} onSave={(bill) => { onSave(bill); setModal(undefined); }} />}
  </>;
}

function CardsPage({ cards, entries, scope, onAdd, onEdit, onDelete }: { cards: Card[]; entries: Entry[]; scope: FinancialScope; onAdd: () => void; onEdit: (card: Card) => void; onDelete: (card: Card) => void }) {
  cards = cards.filter((card) => scopeMatches(card, scope));
  entries = entries.filter((entry) => entry.scope === scope);
  return <div className="content-stack">
    <div className="inline-notice"><span>ⓘ</span> Limites, fechamento e vencimento não foram presumidos. Este módulo registra cartões e compromissos; compras parceladas e o ciclo de faturas ainda não estão configurados.</div>
    <section className="panel"><div className="panel-heading section-heading"><div><h3>Cartões de {scopeLabels[scope]}</h3><p>Faturas registradas não devem duplicar compras individuais.</p></div><button className="button button-primary button-small" onClick={onAdd}>+ Novo cartão</button></div>
      {cards.length ? <div className="entity-grid">{cards.map((card) => {
        const bills = entries.filter((entry) => entry.account === card.name && entry.kind === "expense" && entry.status === "planned");
        const usedLimit = card.usedLimitCents ?? null;
        const utilization = card.limitCents && usedLimit !== null ? Math.min((usedLimit / card.limitCents) * 100, 100) : null;
        return <article className="entity-card card-entity" key={card.id}><div className="entity-top"><span className="entity-icon card-icon">▤</span><button className="row-menu" onClick={() => onEdit(card)}>✎</button></div><b>{card.name}</b><span className="entity-subtitle">{card.institution || "Instituição não informada"}</span><div className="card-limit"><span>Limite configurado</span><strong>{formatMoney(card.limitCents)}</strong></div><div className="card-limit"><span>Limite utilizado</span><strong>{formatMoney(usedLimit)}</strong></div>{utilization !== null && <div className="card-usage"><div className="progress-track"><div style={{ width: `${utilization}%` }} /></div><small>{utilization.toFixed(0)}% do limite · disponível {formatMoney((card.limitCents ?? 0) - (usedLimit ?? 0))}</small></div>}<div className="card-limit"><span>Vencimento</span><strong>{card.dueDay ? `Dia ${card.dueDay}` : "A informar"}</strong></div><span className="entity-foot">{bills.length} compromisso(s) previsto(s) associados</span><button className="delete-link" onClick={() => onDelete(card)}>Remover cartão</button></article>;
      })}</div> : <EmptyState title="Nenhum cartão cadastrado" detail="Adicione cartões sem limite ou datas inventadas. Associe faturas após conferir os valores." action={<button className="button button-primary" onClick={onAdd}>Cadastrar cartão</button>} />}
    </section>
  </div>;
}

function GoalsPage({ data, scope, month, onSave }: { data: AppData; scope: FinancialScope; month: string; onSave: (goals: FinancialGoal[], confirmed: boolean) => void }) {
  const scopedGoals = data.goals.filter((goal) => scopeMatches(goal, scope));
  const [goals, setGoals] = useState(scopedGoals);
  const [weddingConfirmed, setWeddingConfirmed] = useState(data.weddingAmountConfirmed);
  const initialWedding = scopedGoals.find((goal) => goal.id === "wedding");
  const [weddingScope, setWeddingScope] = useState(initialWedding ? resolveFinancialScope(initialWedding) ?? scope : scope);
  const [weddingAmount, setWeddingAmount] = useState(((initialWedding?.currentCents ?? 0) / 100).toFixed(2).replace(".", ","));
  const [targetAmount, setTargetAmount] = useState(((initialWedding?.targetCents ?? 0) / 100).toFixed(2).replace(".", ","));
  const [contributionAmount, setContributionAmount] = useState(((initialWedding?.monthlyContributionCents ?? 0) / 100).toFixed(2).replace(".", ","));
  const [showNewGoal, setShowNewGoal] = useState(false);
  const [newGoalName, setNewGoalName] = useState("");
  const [newGoalTarget, setNewGoalTarget] = useState("");
  const [newGoalCurrent, setNewGoalCurrent] = useState("");
  const [newGoalContribution, setNewGoalContribution] = useState("");
  const [newGoalDate, setNewGoalDate] = useState("");
  const [editingGoal, setEditingGoal] = useState<FinancialGoal | null>(null);
  const [insight, setInsight] = useState("");
  const [insightError, setInsightError] = useState("");
  const [generatingInsight, setGeneratingInsight] = useState(false);
  const [error, setError] = useState("");
  const wedding = goals.find((goal) => goal.id === "wedding") ?? {
    id: "wedding",
    scope,
    name: "Meta do casamento",
    targetCents: 0,
    currentCents: 0,
    targetDate: "",
    monthlyContributionCents: 0,
    priority: "high" as const
  };
  const hasWedding = goals.some((goal) => goal.id === "wedding");
  const progress = getWeddingProgress(wedding, weddingConfirmed);
  const weddingBalanceCents = parseMoneyToCents(weddingAmount);
  const weddingBalanceKnown = weddingConfirmed && weddingBalanceCents !== null;
  const weddingSuggestion = calculateGoalSuggestion({
    targetCents: parseMoneyToCents(targetAmount) ?? 0,
    currentCents: weddingBalanceKnown ? weddingBalanceCents ?? 0 : 0,
    targetDate: wedding.targetDate,
    monthlyContributionCents: parseMoneyToCents(contributionAmount) ?? 0
  });
  const newGoalSuggestion = calculateGoalSuggestion({
    targetCents: parseMoneyToCents(newGoalTarget) ?? 0,
    currentCents: parseMoneyToCents(newGoalCurrent) ?? 0,
    targetDate: newGoalDate,
    monthlyContributionCents: parseMoneyToCents(newGoalContribution) ?? 0
  });
  const generateInsight = async () => {
    setGeneratingInsight(true);
    setInsightError("");
    setInsight("");
    const totals = calculateMonth(data.entries.filter((entry) => entry.scope === scope), month);
    try {
      const result = await generateFinancialInsights({
        period: month,
        settledIncomeCents: totals.settledIncome,
        settledExpenseCents: totals.settledExpense,
        plannedIncomeCents: totals.plannedIncome,
        plannedExpenseCents: totals.plannedExpense,
        goals: goals.map((goal) => {
          const balanceKnown = goal.id !== "wedding" || weddingBalanceKnown;
          const targetCents = goal.id === "wedding" ? parseMoneyToCents(targetAmount) ?? goal.targetCents : goal.targetCents;
          const monthlyContributionCents = goal.id === "wedding"
            ? parseMoneyToCents(contributionAmount) ?? goal.monthlyContributionCents
            : goal.monthlyContributionCents;
          const currentCents = goal.id === "wedding" && weddingBalanceKnown
            ? weddingBalanceCents ?? 0
            : goal.currentCents;
          const suggestion = calculateGoalSuggestion({
            ...goal,
            targetCents,
            currentCents: balanceKnown ? currentCents : 0,
            monthlyContributionCents
          });
          return {
            targetCents,
            currentCents: balanceKnown ? currentCents : null,
            monthlyContributionCents,
            monthsRemaining: suggestion.monthsRemaining,
            requiredMonthlyCents: balanceKnown ? suggestion.requiredMonthlyCents : null
          };
        })
      });
      setInsight(result);
    } catch (reason) {
      setInsightError(reason instanceof Error ? reason.message : "Não foi possível gerar os insights.");
    } finally {
      setGeneratingInsight(false);
    }
  };

  const updateWedding = (patch: Partial<FinancialGoal>) => setGoals((current) => current.map((goal) => goal.id === "wedding" ? { ...goal, ...patch } : goal));
  const save = () => {
    const parsedAmount = parseMoneyToCents(weddingAmount);
    const targetCents = parseMoneyToCents(targetAmount);
    const monthlyContributionCents = parseMoneyToCents(contributionAmount);
    if (parsedAmount === null || parsedAmount < 0 || targetCents === null || targetCents < 0 || monthlyContributionCents === null || monthlyContributionCents < 0 || !wedding.name.trim()) {
      setError("Informe nome e valores válidos, iguais ou maiores que zero.");
      return;
    }
    const patch = { scope: weddingScope, currentCents: parsedAmount, targetCents, monthlyContributionCents };
    updateWedding(patch);
    onSave(goals.map((goal) => goal.id === "wedding" ? { ...goal, ...patch } : goal), weddingConfirmed);
    setError("");
  };
  const addGoal = (event: FormEvent) => {
    event.preventDefault();
    const targetCents = parseMoneyToCents(newGoalTarget);
    const currentCents = newGoalCurrent.trim() ? parseMoneyToCents(newGoalCurrent) : 0;
    const monthlyContributionCents = newGoalContribution.trim() ? parseMoneyToCents(newGoalContribution) : 0;
    if (!newGoalName.trim() || targetCents === null || targetCents <= 0 ||
        currentCents === null || currentCents < 0 ||
        monthlyContributionCents === null || monthlyContributionCents < 0) {
      setError("Informe um nome e uma meta válida maior que zero.");
      return;
    }
    const goal: FinancialGoal = {
      id: crypto.randomUUID(),
      name: newGoalName.trim(),
      targetCents,
      currentCents,
      targetDate: newGoalDate,
      monthlyContributionCents,
      priority: "normal",
      scope
    };
    const updatedGoals = [...goals, goal];
    setGoals(updatedGoals);
    onSave(updatedGoals, weddingConfirmed);
    setNewGoalName("");
    setNewGoalTarget("");
    setNewGoalCurrent("");
    setNewGoalContribution("");
    setNewGoalDate("");
    setShowNewGoal(false);
    setError("");
  };
  const removeGoal = (id: string) => {
    const updatedGoals = goals.filter((goal) => goal.id !== id);
    setGoals(updatedGoals);
    onSave(updatedGoals, weddingConfirmed);
  };
  return <div className="content-stack">
    {hasWedding && <section id={`notification-target-goal-${wedding.id}`} className="goal-feature panel">
      <div className="goal-feature-head"><div className="goal-medal">♡</div><div><span className="priority-label">PRIORIDADE MÁXIMA</span><h2>{wedding.name}</h2><p>Projeções não são dinheiro disponível.</p></div></div>
      <div className="goal-feature-stats">
        <div><span>Meta</span><strong>{formatMoney(wedding.targetCents)}</strong></div>
        <div><span>Acumulado confirmado</span><strong>{weddingConfirmed ? formatMoney(wedding.currentCents) : "Não informado"}</strong></div>
        <div><span>Falta para a meta</span><strong>{weddingConfirmed ? formatMoney(progress.remainingCents) : "A confirmar"}</strong></div>
        <div><span>Aporte mensal desejado</span><strong>{formatMoney(wedding.monthlyContributionCents)}</strong></div>
      </div>
      <div className="progress-track goal-large-progress"><div style={{ width: `${weddingConfirmed ? progress.percent : 0}%` }} /></div>
      <div className="goal-progress"><span>{weddingConfirmed ? `${progress.percent.toFixed(1)}% concluído` : "Saldo atual não confirmado"}</span><span>{wedding.targetDate ? `${progress.monthsRemaining} meses restantes` : "Prazo não informado"}</span></div>
      <div className="goal-edit-grid">
        <label className="field"><span>Nome da meta</span><input value={wedding.name} onChange={(event) => updateWedding({ name: event.target.value })} /></label>
        <label className="field"><span>Responsável</span><select value={weddingScope} onChange={(event) => { const nextScope = event.target.value as FinancialScope; setWeddingScope(nextScope); updateWedding({ scope: nextScope }); }}>{(["personal", "partner", "shared"] as const).map((item) => <option key={item} value={item}>{scopeLabels[item]}</option>)}</select></label>
        <label className="field"><span>Valor da meta</span><input value={targetAmount} onChange={(event) => setTargetAmount(event.target.value)} inputMode="decimal" /></label>
        <label className="field"><span>Prazo</span><input type="date" value={wedding.targetDate} onChange={(event) => updateWedding({ targetDate: event.target.value })} /></label>
        <label className="field"><span>Aporte mensal desejado</span><input value={contributionAmount} onChange={(event) => setContributionAmount(event.target.value)} inputMode="decimal" /></label>
        <label className="field"><span>Saldo confirmado para esta meta</span><input value={weddingAmount} onChange={(event) => setWeddingAmount(event.target.value)} inputMode="decimal" placeholder="Informe após conferir" /><small>Valor desconhecido permanece fora do cálculo.</small></label>
        <label className="check-field"><input type="checkbox" checked={weddingConfirmed} onChange={(event) => setWeddingConfirmed(event.target.checked)} /><span>Confirmo que este saldo foi conciliado</span></label>
        <button className="button button-primary" onClick={save}>Salvar meta</button>
      </div>
      <div className="goal-suggestion" aria-live="polite">
        <div><b>Sugestão de aporte</b><p>{!weddingBalanceKnown
          ? "Confirme o saldo acumulado desta meta para calcular um aporte mensal preciso."
          : weddingSuggestion.targetReached
          ? "Meta alcançada."
          : weddingSuggestion.requiredMonthlyCents !== null
            ? `Para atingir o objetivo no prazo, reserve ${formatMoney(weddingSuggestion.requiredMonthlyCents)} por mês, sem considerar rendimentos. ${weddingSuggestion.projectedMonths !== null ? `Com o aporte informado, a estimativa é de ${weddingSuggestion.projectedMonths} ${weddingSuggestion.projectedMonths === 1 ? "mês" : "meses"}.` : "Informe um aporte mensal para estimar o tempo."} ${weddingSuggestion.onTrack ? "O aporte está no ritmo necessário." : "O aporte está abaixo do necessário."}`
            : weddingSuggestion.projectedMonths !== null
              ? `Com o aporte informado, a meta leva aproximadamente ${weddingSuggestion.projectedMonths} ${weddingSuggestion.projectedMonths === 1 ? "mês" : "meses"}, sem considerar rendimentos. Informe um prazo para calcular o valor mensal recomendado.`
              : "Informe um valor-alvo, confirme o saldo acumulado e defina um prazo futuro para calcular o aporte mensal recomendado."}</p></div>
        {weddingBalanceKnown && weddingSuggestion.requiredMonthlyCents !== null && weddingSuggestion.requiredMonthlyCents > 0 &&
          <button type="button" className="button button-outline button-small" onClick={() => setContributionAmount((weddingSuggestion.requiredMonthlyCents! / 100).toFixed(2).replace(".", ","))}>Usar sugestão</button>}
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>}
    <section className="panel ai-insights">
      <div className="panel-heading section-heading"><div><h3>Insights financeiros com IA</h3><p>Análise complementar do fluxo de caixa de {monthLabel(month)} e das metas.</p></div><button className="button button-primary button-small" disabled={!serverMode || generatingInsight} onClick={() => void generateInsight()}>{generatingInsight ? "Analisando..." : insight ? "Gerar novamente" : "Gerar insights"}</button></div>
      <p className="field-hint">Ao solicitar, somente totais mensais e valores/prazos das metas (sem descrições, nomes de contas ou nomes das metas) são enviados à Morph. A análise pode conter erros e não é aconselhamento financeiro.</p>
      {!serverMode && <p className="field-hint">A geração de IA requer a versão conectada ao servidor e a configuração de MORPH_API_KEY.</p>}
      {insight && <p className="ai-insight-result" role="status">{insight}</p>}
      {insightError && <p className="form-error" role="alert">{insightError}</p>}
    </section>
    <section className="panel additional-goals">
      <div className="panel-heading section-heading"><div><h3>Metas de {scopeLabels[scope]}</h3><p>Acompanhe objetivos e progresso sem misturar as outras abas.</p></div><button className="button button-primary button-small" onClick={() => setShowNewGoal((visible) => !visible)}>{showNewGoal ? "Cancelar" : "+ Nova meta"}</button></div>
      {showNewGoal && <form className="new-goal-form" onSubmit={addGoal}>
        <label className="field"><span>Nome da meta</span><input value={newGoalName} onChange={(event) => setNewGoalName(event.target.value)} placeholder="Ex.: Reserva de emergência" required /></label>
        <label className="field"><span>Valor-alvo</span><input value={newGoalTarget} onChange={(event) => setNewGoalTarget(event.target.value)} inputMode="decimal" placeholder="R$ 0,00" required /></label>
        <label className="field"><span>Já acumulado</span><input value={newGoalCurrent} onChange={(event) => setNewGoalCurrent(event.target.value)} inputMode="decimal" placeholder="R$ 0,00" /></label>
        <label className="field"><span>Aporte mensal</span><input value={newGoalContribution} onChange={(event) => setNewGoalContribution(event.target.value)} inputMode="decimal" placeholder="Opcional" /></label>
        <label className="field"><span>Prazo</span><input type="date" value={newGoalDate} onChange={(event) => setNewGoalDate(event.target.value)} /></label>
        <div className="goal-suggestion new-goal-suggestion">
          <div><b>Sugestão de aporte</b><p>{newGoalSuggestion.targetReached
            ? "Meta alcançada."
            : newGoalSuggestion.requiredMonthlyCents !== null
              ? `Reserve ${formatMoney(newGoalSuggestion.requiredMonthlyCents)} por mês para alcançar no prazo, sem considerar rendimentos.`
              : newGoalSuggestion.projectedMonths !== null
                ? `Com esse aporte, levará aproximadamente ${newGoalSuggestion.projectedMonths} ${newGoalSuggestion.projectedMonths === 1 ? "mês" : "meses"}. Informe um prazo para ver a sugestão mensal.`
                : "Informe um valor-alvo e prazo futuro para calcular o aporte mensal."}</p></div>
          {newGoalSuggestion.requiredMonthlyCents !== null && newGoalSuggestion.requiredMonthlyCents > 0 &&
            <button type="button" className="button button-outline button-small" onClick={() => setNewGoalContribution((newGoalSuggestion.requiredMonthlyCents! / 100).toFixed(2).replace(".", ","))}>Usar sugestão</button>}
        </div>
        <button className="button button-primary">Adicionar meta</button>
      </form>}
      {scope === "shared" && goals.some((goal) => !resolveFinancialScope(goal)) && <div className="inline-notice"><span>ⓘ</span> Algumas metas antigas ainda não têm responsável definido. Edite cada uma para atribuí-la a Minhas, Acsa ou Juntos.</div>}
      {goals.filter((goal) => goal.id !== "wedding").length ? <div className="other-goal-list">{goals.filter((goal) => goal.id !== "wedding").map((goal) => {
        const percent = goal.targetCents ? Math.min((goal.currentCents / goal.targetCents) * 100, 100) : 0;
        const suggestion = calculateGoalSuggestion(goal);
        const applySuggestion = () => {
          if (suggestion.requiredMonthlyCents === null) return;
          const updatedGoals = goals.map((item) => item.id === goal.id ? { ...item, monthlyContributionCents: suggestion.requiredMonthlyCents! } : item);
          setGoals(updatedGoals);
          onSave(updatedGoals, weddingConfirmed);
        };
        return <article id={`notification-target-goal-${goal.id}`} className="other-goal-card" key={goal.id}><div><b>{goal.name}</b><div className="other-goal-actions"><button className="text-button" onClick={() => setEditingGoal(goal)}>Editar</button><button className="delete-link" onClick={() => removeGoal(goal.id)}>Remover</button></div></div>{!resolveFinancialScope(goal) && <small className="field-hint">Responsável não definido — revise ao editar.</small>}<p>{formatMoney(goal.currentCents)} de {formatMoney(goal.targetCents)}</p><div className="progress-track"><div style={{ width: `${percent}%` }} /></div><small>{percent.toFixed(0)}% · aporte de {formatMoney(goal.monthlyContributionCents)}/mês{goal.targetDate ? ` · prazo ${shortDate(goal.targetDate)}` : ""}</small><div className="other-goal-suggestion">{suggestion.requiredMonthlyCents !== null
          ? <><span>Sugestão: {formatMoney(suggestion.requiredMonthlyCents)}/mês{suggestion.projectedMonths !== null ? ` · aporte atual: cerca de ${suggestion.projectedMonths} ${suggestion.projectedMonths === 1 ? "mês" : "meses"}` : ""}{suggestion.onTrack ? " · no ritmo" : ""}</span>{suggestion.requiredMonthlyCents > 0 && <button className="text-button" onClick={applySuggestion}>Usar sugestão</button>}</>
          : suggestion.projectedMonths !== null
            ? <span>Com este aporte: cerca de {suggestion.projectedMonths} {suggestion.projectedMonths === 1 ? "mês" : "meses"}, sem rendimentos.</span>
            : <span>Informe um prazo para calcular o aporte mensal sugerido.</span>}</div></article>;
      })}</div> : !showNewGoal && <EmptyState title="Nenhuma outra meta" detail="Adicione uma meta para acompanhar objetivos financeiros diferentes." />}
      {editingGoal && <GoalEditDialog goal={editingGoal} onClose={() => setEditingGoal(null)} onSave={(updatedGoal) => {
        const updatedGoals = goals.map((goal) => goal.id === updatedGoal.id ? updatedGoal : goal);
        setGoals(updatedGoals);
        onSave(updatedGoals, weddingConfirmed);
        setEditingGoal(null);
        setError("");
      }} />}
    </section>
  </div>;
}

function GoalEditDialog({ goal, onClose, onSave }: {
  goal: FinancialGoal;
  onClose: () => void;
  onSave: (goal: FinancialGoal) => void;
}) {
  const [scope, setScope] = useState(resolveFinancialScope(goal) ?? "shared");
  const [name, setName] = useState(goal.name);
  const [target, setTarget] = useState((goal.targetCents / 100).toFixed(2).replace(".", ","));
  const [current, setCurrent] = useState((goal.currentCents / 100).toFixed(2).replace(".", ","));
  const [contribution, setContribution] = useState((goal.monthlyContributionCents / 100).toFixed(2).replace(".", ","));
  const [targetDate, setTargetDate] = useState(goal.targetDate);
  const [error, setError] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const targetCents = parseMoneyToCents(target);
    const currentCents = parseMoneyToCents(current);
    const monthlyContributionCents = parseMoneyToCents(contribution);
    if (!name.trim() || targetCents === null || targetCents <= 0 ||
        currentCents === null || currentCents < 0 ||
        monthlyContributionCents === null || monthlyContributionCents < 0) {
      setError("Informe um nome e valores válidos. O valor-alvo deve ser maior que zero.");
      return;
    }
    onSave({ ...goal, scope, name: name.trim(), targetCents, currentCents, monthlyContributionCents, targetDate });
  };
  return <Modal title={`Editar meta: ${goal.name}`} onClose={onClose}>
    <form className="dialog-form" onSubmit={submit}>
      <label className="field"><span>Nome da meta</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} required /></label>
      <label className="field"><span>Responsável</span><select value={scope} onChange={(event) => setScope(event.target.value as FinancialScope)}>{(["personal", "partner", "shared"] as const).map((item) => <option key={item} value={item}>{scopeLabels[item]}</option>)}</select></label>
      <div className="form-two">
        <label className="field"><span>Valor-alvo</span><div className="money-input"><span>R$</span><input value={target} onChange={(event) => setTarget(event.target.value)} inputMode="decimal" required /></div></label>
        <label className="field"><span>Já acumulado</span><div className="money-input"><span>R$</span><input value={current} onChange={(event) => setCurrent(event.target.value)} inputMode="decimal" required /></div></label>
      </div>
      <div className="form-two">
        <label className="field"><span>Aporte mensal planejado</span><div className="money-input"><span>R$</span><input value={contribution} onChange={(event) => setContribution(event.target.value)} inputMode="decimal" required /></div></label>
        <label className="field"><span>Prazo</span><input type="date" value={targetDate} onChange={(event) => setTargetDate(event.target.value)} /></label>
      </div>
      <p className="field-hint">A alteração atualiza esta meta e suas projeções. Não altera saldo de conta nem movimenta dinheiro.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancelar</button><button className="button button-primary">Salvar alterações</button></div>
    </form>
  </Modal>;
}

function ProjectionPage({ entries, month }: { entries: Entry[]; month: string }) {
  const [months, setMonths] = useState(6);
  const projection = Array.from({ length: months }, (_, index) => {
    const date = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 + index, 1);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    return { key, ...calculateMonth(entries, key) };
  });
  const plannedIncome = projection.reduce((sum, item) => sum + item.plannedIncome, 0);
  const plannedExpense = projection.reduce((sum, item) => sum + item.plannedExpense, 0);
  const hasForecast = plannedIncome > 0 || plannedExpense > 0;
  const scenarios = [
    { title: "Cenário conservador", symbol: "↗", className: "", result: Math.round(plannedIncome * 0.9 - plannedExpense * 1.1), description: "Receitas previstas 10% menores e despesas previstas 10% maiores.", label: "Premissas conservadoras" },
    { title: "Cenário base", symbol: "◈", className: "base-symbol", result: plannedIncome - plannedExpense, description: "Resultado calculado apenas com os lançamentos previstos neste horizonte.", label: "Estimativa cadastrada" },
    { title: "Cenário otimista", symbol: "✦", className: "optimistic-symbol", result: Math.round(plannedIncome * 1.1 - plannedExpense * 0.9), description: "Receitas previstas 10% maiores e despesas previstas 10% menores.", label: "Premissas otimistas" }
  ];
  return <div className="content-stack">
    <div className="inline-notice"><span>ⓘ</span> Projeção estimada com lançamentos cadastrados. Não inclui recorrências futuras, juros ou rentabilidade presumida; os cenários aplicam variações hipotéticas às previsões do período.</div>
    <section className="panel"><div className="panel-heading section-heading"><div><h3>Fluxo de caixa previsto</h3><p>Somente lançamentos futuros cadastrados, sem extrapolar valores automaticamente.</p></div><label className="select-field">Horizonte<select value={months} onChange={(event) => setMonths(Number(event.target.value))}><option value={3}>3 meses</option><option value={6}>6 meses</option><option value={12}>12 meses</option><option value={24}>24 meses</option><option value={36}>36 meses</option></select></label></div>
      <div className="projection-list">{projection.map((item) => <div className="projection-row" key={item.key}><div className="projection-month"><span className="projection-dot" /><b>{monthLabel(item.key)}</b></div><span>Entradas previstas <b className="positive">{formatMoney(item.plannedIncome)}</b></span><span>Saídas previstas <b className="negative">{formatMoney(item.plannedExpense)}</b></span><span>Resultado previsto <b className={item.projectedNet >= 0 ? "positive" : "negative"}>{formatMoney(item.projectedNet)}</b></span><span className="projection-state">{item.plannedIncome || item.plannedExpense ? "Com dados" : "Sem dados"}</span></div>)}</div>
    </section>
    <section className="scenario-grid">{scenarios.map((scenario) => <article className="scenario-card" key={scenario.title}><span className={`scenario-symbol ${scenario.className}`}>{scenario.symbol}</span><h3>{scenario.title}</h3><p>{scenario.description}</p><strong className={`scenario-result ${scenario.result >= 0 ? "positive" : "negative"}`}>{formatMoney(scenario.result)}</strong><span className="scenario-badge">{hasForecast ? scenario.label : "Sem previsões cadastradas"}</span></article>)}</section>
  </div>;
}

function CouplePlanner({ data, month, plan, onChange }: { data: AppData; month: string; plan: NonNullable<AppData["couple"]>; onChange: (plan: NonNullable<AppData["couple"]>) => void }) {
  const { incomeOne, incomeTwo, essentials, saving, leisure } = plan;
  const update = (key: "incomeOne" | "incomeTwo" | "essentials" | "saving" | "leisure", value: string) => onChange({ ...plan, [key]: value });
  const parse = (value: string) => parseMoneyToCents(value) ?? 0;
  const invalid = [incomeOne, incomeTwo, essentials, saving, leisure].some((value) => {
    if (!value.trim()) return false;
    const parsed = parseMoneyToCents(value);
    return parsed === null || !Number.isSafeInteger(parsed) || parsed < 0 || parsed > 1_000_000_000_000;
  });
  const canSummarize = !invalid && Boolean(incomeOne.trim() && incomeTwo.trim());
  const totalIncome = parse(incomeOne) + parse(incomeTwo);
  const distributable = totalIncome - parse(essentials) - parse(saving) - parse(leisure);
  const shareOne = Math.max(0, Math.ceil(distributable / 2));
  const shareTwo = Math.max(0, Math.floor(distributable / 2));
  const hasDeficit = distributable < 0;
  return <div className="content-stack">
    <div className="intro-banner couple-banner"><span className="intro-icon">♡</span><div><b>Planejamento do casal — simulação conjunta</b><p>Este planejamento é compartilhado pelas três abas. Rendas e custos seguem em branco até serem informados; nada será transferido nem contabilizado como movimentação real.</p></div></div>
    <div className="couple-layout">
      <section className="panel couple-inputs"><div className="panel-heading"><div><h3>Distribuição dos três potes</h3><p>Unificação orçamentária com quantias individuais iguais.</p></div></div>
        <div className="simulator-fields">
          <label className="field"><span>Renda mensal — participante 1</span><input value={incomeOne} onChange={(event) => update("incomeOne", event.target.value)} inputMode="decimal" placeholder="Não informado" /></label>
          <label className="field"><span>Renda mensal — participante 2</span><input value={incomeTwo} onChange={(event) => update("incomeTwo", event.target.value)} inputMode="decimal" placeholder="Não informado" /></label>
          <label className="field"><span>Despesas compartilhadas</span><input value={essentials} onChange={(event) => update("essentials", event.target.value)} inputMode="decimal" placeholder="R$ 0,00" /></label>
          <label className="field"><span>Metas e investimentos</span><input value={saving} onChange={(event) => update("saving", event.target.value)} inputMode="decimal" placeholder="R$ 0,00" /></label>
          <label className="field"><span>Lazer compartilhado</span><input value={leisure} onChange={(event) => update("leisure", event.target.value)} inputMode="decimal" placeholder="R$ 0,00" /></label>
        </div>
        <div className="formula-note">Alterações são salvas automaticamente. Saldo distribuível = renda informada − despesas − metas − lazer.</div>
      </section>
      <section className="panel couple-results"><div className="panel-heading"><div><h3>Resumo simulado</h3><p>Valores salvos como planejamento, sem transferências reais.</p></div><span className="simulation-tag">SIMULAÇÃO</span></div>
        <div className="pot-row"><span><i className="pot-dot shared-pot" />Pote compartilhado</span><b>{formatMoney(canSummarize ? Math.max(0, parse(essentials) + parse(saving) + parse(leisure)) : null)}</b></div>
        <div className="pot-row"><span><i className="pot-dot levi-pot" />Individual — participante 1</span><b>{formatMoney(canSummarize ? shareOne : null)}</b></div>
        <div className="pot-row"><span><i className="pot-dot acsa-pot" />Individual — participante 2</span><b>{formatMoney(canSummarize ? shareTwo : null)}</b></div>
        <div className={`distributable ${canSummarize && hasDeficit ? "deficit" : ""}`}><span>{canSummarize && hasDeficit ? "Déficit do cenário" : "Valor não alocado"}</span><strong>{formatMoney(canSummarize ? (hasDeficit ? Math.abs(distributable) : 0) : null)}</strong></div>
        {canSummarize && hasDeficit && <p className="deficit-message">As despesas e reservas configuradas superam a renda informada. As mesadas foram limitadas a zero.</p>}
        {invalid && <p className="deficit-message">Revise os valores: use quantias válidas e não negativas.</p>}
        {!invalid && !canSummarize && <p className="empty-income">Informe as duas rendas para calcular os potes. Nenhuma renda foi presumida.</p>}
        {canSummarize && (!essentials.trim() || !saving.trim() || !leisure.trim()) && <p className="empty-income">Campos compartilhados em branco não foram informados e não entram neste resumo.</p>}
      </section>
    </div>
    <CoupleDistributionPanel data={data} month={month} plan={plan} onChange={onChange} />
    <section className="panel couple-rules"><h3>Regras deste planejamento</h3><div className="rule-list"><span>✓ <b>Três potes</b> — compartilhado e dois individuais</span><span>✓ <b>Divisão igual</b> — padrão editável no futuro</span><span>✓ <b>Sem transferência real</b> — é uma simulação</span><span>✓ <b>Privacidade</b> — gastos individuais não são detalhados aqui</span></div></section>
  </div>;
}

function CategoriesPage({ categories, categoryStyles, onSave }: {
  categories: string[];
  categoryStyles: Record<string, CategoryStyle>;
  onSave: (
    categories: string[],
    styles: Record<string, CategoryStyle>,
    rename?: { from: string; to: string }
  ) => void;
}) {
  const [newCategory, setNewCategory] = useState("");
  const [error, setError] = useState("");
  const [editingCategory, setEditingCategory] = useState<string | null>(null);
  const add = (event: FormEvent) => {
    event.preventDefault();
    const name = newCategory.trim();
    if (!name) { setError("Informe o nome da categoria."); return; }
    if (categories.some((category) => category.toLowerCase() === name.toLowerCase())) { setError("Essa categoria já existe."); return; }
    onSave([...categories, name], { ...categoryStyles, [name]: getCategoryStyle(name, categoryStyles) });
    setNewCategory("");
    setError("");
  };
  return <div className="content-stack"><div className="inline-notice"><span>ⓘ</span> O catálogo de categorias é compartilhado entre Minhas, Acsa e Juntos; alterações aparecem em todas as abas.</div><section className="panel"><div className="panel-heading"><div><h3>Categorias de movimentação</h3><p>As categorias em uso podem ser removidas; históricos existentes preservam seus nomes.</p></div></div>
    <form className="add-category-form" onSubmit={add}><input value={newCategory} onChange={(event) => { setNewCategory(event.target.value); setError(""); }} placeholder="Nome da categoria" required /><button className="button button-primary button-small">Adicionar categoria</button></form>
    {error && <p className="form-error">{error}</p>}
    <div className="category-list">{categories.map((category) => {
      const style = getCategoryStyle(category, categoryStyles);
      return <div className="category-row" key={category}>
        <span className="category-icon" style={{ color: style.color, backgroundColor: `${style.color}18` }} aria-hidden="true">{style.icon}</span>
        <b>{category}</b>
        <span className="category-default">{["Salário", "Outros", "Moradia"].includes(category) ? "Padrão" : "Personalizada"}</span>
        <button className="category-edit-button" type="button" title={`Editar ${category}`} aria-label={`Editar ${category}`} onClick={() => setEditingCategory(category)}>✎</button>
        <button className="category-delete-button" type="button" title={`Remover ${category}`} aria-label={`Remover ${category}`} onClick={() => {
          if (!window.confirm(`Remover a categoria "${category}"? Movimentações existentes manterão o texto.`)) return;
          const nextStyles = { ...categoryStyles };
          delete nextStyles[category];
          onSave(categories.filter((item) => item !== category), nextStyles);
        }}>×</button>
      </div>;
    })}</div>
  </section>
  {editingCategory && <CategoryEditDialog category={editingCategory} style={getCategoryStyle(editingCategory, categoryStyles)} categories={categories} onClose={() => setEditingCategory(null)} onSave={(name, nextStyle) => {
    const renamed = name !== editingCategory;
    const nextStyles = { ...categoryStyles };
    delete nextStyles[editingCategory];
    nextStyles[name] = nextStyle;
    onSave(renamed ? categories.map((item) => item === editingCategory ? name : item) : categories, nextStyles, renamed ? { from: editingCategory, to: name } : undefined);
    setEditingCategory(null);
    setError("");
  }} />}
  </div>;
}

function CategoryEditDialog({ category, style, categories, onClose, onSave }: {
  category: string;
  style: CategoryStyle;
  categories: string[];
  onClose: () => void;
  onSave: (name: string, style: CategoryStyle) => void;
}) {
  const [name, setName] = useState(category);
  const [icon, setIcon] = useState(style.icon);
  const [color, setColor] = useState(style.color);
  const [error, setError] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const normalizedName = name.trim();
    if (!normalizedName) { setError("Informe o nome da categoria."); return; }
    if (categories.some((item) => item !== category && item.toLowerCase() === normalizedName.toLowerCase())) {
      setError("Já existe uma categoria com esse nome.");
      return;
    }
    onSave(normalizedName, { icon, color });
  };
  return <Modal title={`Editar categoria: ${category}`} onClose={onClose}>
    <form className="dialog-form" onSubmit={submit}>
      <label className="field"><span>Nome da categoria</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required /></label>
      <label className="field"><span>Ícone</span><select className="category-icon-select" value={icon} onChange={(event) => setIcon(event.target.value)}>{categoryIcons.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
      <label className="field"><span>Cor da categoria</span><div className="category-color-picker"><input type="color" value={color} onChange={(event) => setColor(event.target.value)} /><span style={{ color }}>{color.toUpperCase()}</span></div></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancelar</button><button className="button button-primary">Salvar categoria</button></div>
    </form>
  </Modal>;
}

function EntryDialog({ entry, categories, accounts, recurringBills, goals, onClose, onSave }: {
  entry: Entry;
  categories: string[];
  accounts: { name: string; isMealBenefit: boolean }[];
  recurringBills: RecurringBill[];
  goals: FinancialGoal[];
  onClose: () => void;
  onSave: (entry: Entry) => void;
}) {
  const [draft, setDraft] = useState<Entry>(() => ({
    ...entry,
    ...(entry.status === "settled" ? { paymentDate: entry.paymentDate || entry.date } : {})
  }));
  const [amount, setAmount] = useState((entry.amountCents / 100).toFixed(2).replace(".", ","));
  const [allocationAmounts, setAllocationAmounts] = useState<Record<number, string>>(
    Object.fromEntries((entry.goalAllocations ?? []).map((allocation, index) => [index, (allocation.amountCents / 100).toFixed(2).replace(".", ",")]))
  );
  const [error, setError] = useState("");
  const update = <K extends keyof Entry>(key: K, value: Entry[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const selectedAccount = accounts.find((account) => account.name === draft.account);
  const restrictedExpense = draft.kind === "expense" && selectedAccount?.isMealBenefit === true;
  const availableCategories = restrictedExpense ? categories.filter(isFoodCategory) : categories;
  const allocations = draft.goalAllocations ?? [];
  const changeKind = (kind: Entry["kind"]) => setDraft((current) => ({
    ...current,
    kind,
    ...(kind === "expense" ? { goalAllocations: undefined } : { recurringBillId: undefined })
  }));
  const updateAllocation = (index: number, patch: Partial<GoalAllocation>) => setDraft((current) => ({
    ...current,
    goalAllocations: (current.goalAllocations ?? []).map((allocation, itemIndex) => itemIndex === index ? { ...allocation, ...patch } : allocation)
  }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const cents = parseMoneyToCents(amount);
    if (cents === null || cents <= 0) { setError("Informe um valor válido maior que zero."); return; }
    if (!draft.description.trim()) { setError("Informe uma descrição."); return; }
    if (restrictedExpense && !isFoodCategory(draft.category)) {
      setError("Esta conta de benefício só pode ser usada para despesas de Alimentação.");
      return;
    }
    if (draft.kind === "income" && allocations.length) {
      if (allocations.some((_allocation, index) => {
        const parsed = parseMoneyToCents(allocationAmounts[index] ?? "");
        return parsed === null || parsed <= 0 || parsed !== allocations[index].amountCents;
      })) {
        setError("Confira os valores destinados às metas.");
        return;
      }
      const allocated = allocations.reduce((sum, allocation) => sum + allocation.amountCents, 0);
      if (allocations.some((allocation) => allocation.amountCents <= 0) || allocated !== cents) {
        setError("A soma destinada às metas precisa ser igual ao valor total da entrada.");
        return;
      }
      if (new Set(allocations.map((allocation) => allocation.destinationId)).size !== allocations.length) {
        setError("Cada meta pode aparecer apenas uma vez na divisão da entrada.");
        return;
      }
    }
    onSave({ ...draft, description: draft.description.trim(), amountCents: cents });
  };
  return <Modal title={entry.description ? "Editar movimentação" : "Nova movimentação"} onClose={onClose}>
    <form className="dialog-form" onSubmit={submit}>
      <div className="segmented-control"><button type="button" className={draft.kind === "expense" ? "selected expense-selected" : ""} onClick={() => changeKind("expense")}>Despesa</button><button type="button" className={draft.kind === "income" ? "selected income-selected" : ""} onClick={() => changeKind("income")}>Receita</button></div>
      <label className="field"><span>Descrição</span><input autoFocus value={draft.description} onChange={(event) => update("description", event.target.value)} placeholder="Ex.: supermercado" required /></label>
      <div className="form-two"><label className="field"><span>Valor</span><div className="money-input"><span>R$</span><input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder="0,00" required /></div></label><label className="field"><span>Data de vencimento <small>Opcional</small></span><input type="date" value={draft.date} onChange={(event) => update("date", event.target.value)} /></label></div>
      <label className="field"><span>{draft.status === "settled" ? "Data de pagamento/recebimento" : "Data prevista de pagamento/recebimento"} <small>{draft.status === "settled" ? "Data efetiva usada nos saldos e totais realizados." : "Opcional. A data mantém o lançamento pendente e define o mês previsto; os alertas continuam usando o vencimento."}</small></span><input type="date" value={draft.paymentDate ?? (draft.status === "settled" ? draft.date : "")} onChange={(event) => update("paymentDate", event.target.value || undefined)} /></label>
      <div className="form-two"><label className="field"><span>Categoria</span><select value={restrictedExpense && !isFoodCategory(draft.category) ? "" : draft.category} onChange={(event) => update("category", event.target.value)}>{availableCategories.length ? availableCategories.map((category) => <option key={category}>{category}</option>) : <option value="">Cadastre a categoria Alimentação</option>}</select>{restrictedExpense && <small className="field-hint">O saldo deste benefício fica separado e só pode ser usado em Alimentação.</small>}</label><label className="field"><span>Conta ou cartão</span><select value={draft.account} onChange={(event) => {
        const account = accounts.find((item) => item.name === event.target.value);
        update("account", event.target.value);
        if (draft.kind === "expense" && account?.isMealBenefit && !isFoodCategory(draft.category)) {
          update("category", categories.find(isFoodCategory) ?? "");
        }
      }}>{accounts.map((account) => <option key={account.name}>{account.name}</option>)}</select></label></div>
      {draft.kind === "expense" && recurringBills.length > 0 && <label className="field"><span>Despesa recorrente <small>Opcional</small></span><select value={draft.recurringBillId ?? ""} onChange={(event) => update("recurringBillId", event.target.value || undefined)}><option value="">Não vinculada</option>{recurringBills.map((bill) => <option key={bill.id} value={bill.id}>{bill.name}</option>)}</select></label>}
      {draft.kind === "income" && <div className="allocation-box">
        <div className="allocation-heading"><div><b>Destinar entrada às metas</b><small>Opcional; se usar, a soma deve fechar exatamente o valor da entrada.</small></div><button type="button" className="button button-outline button-small" disabled={allocations.length >= goals.length} onClick={() => {
          const used = new Set(allocations.map((allocation) => allocation.destinationId));
          const goal = goals.find((item) => !used.has(item.id));
          if (!goal) return;
          setAllocationAmounts((current) => ({ ...current, [allocations.length]: "0,00" }));
          update("goalAllocations", [...allocations, { destinationType: "goal", destinationId: goal.id, amountCents: 0 }]);
        }}>+ Dividir</button></div>
        {allocations.map((allocation, index) => <div className="allocation-row" key={`${index}-${allocation.destinationId}`}>
          <select aria-label="Meta de destino" value={allocation.destinationId} onChange={(event) => updateAllocation(index, { destinationId: event.target.value })}>{goals.map((goal) => <option key={goal.id} value={goal.id}>{goal.name}</option>)}</select>
          <div className="money-input"><span>R$</span><input aria-label="Valor destinado à meta" inputMode="decimal" value={allocationAmounts[index] ?? ""} onChange={(event) => {
            const value = event.target.value;
            setAllocationAmounts((current) => ({ ...current, [index]: value }));
            const cents = parseMoneyToCents(value);
            if (cents !== null) updateAllocation(index, { amountCents: cents });
          }} /></div>
          <button type="button" className="icon-button" aria-label="Remover destino" onClick={() => {
            const remaining = allocations.filter((_, itemIndex) => itemIndex !== index);
            update("goalAllocations", remaining);
            setAllocationAmounts(Object.fromEntries(remaining.map((item, itemIndex) => [itemIndex, (item.amountCents / 100).toFixed(2).replace(".", ",")])));
          }}>×</button>
        </div>)}
      </div>}
      <div className="form-two"><label className="field"><span>Status</span><select value={draft.status} onChange={(event) => {
        const status = event.target.value as EntryStatus;
        setDraft((current) => ({
          ...current,
          status,
          ...(status === "settled" && current.status !== "settled" ? { paymentDate: localDateString() } : {})
        }));
      }}><option value="planned">Previsto</option><option value="settled">{draft.kind === "income" ? "Recebido" : "Pago"}</option></select></label><label className="field"><span>Confiabilidade</span><select value={draft.confidence} onChange={(event) => update("confidence", event.target.value as DataConfidence)}>{Object.entries(confidenceLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label></div>
      <label className="field"><span>Responsável</span><select value={draft.scope} onChange={(event) => update("scope", event.target.value as FinancialScope)}>{(["personal", "partner", "shared"] as const).map((scope) => <option key={scope} value={scope}>{scopeLabels[scope]}</option>)}</select></label>
      <label className="field"><span>Observação <small>Opcional</small></span><textarea rows={2} value={draft.note} onChange={(event) => update("note", event.target.value)} placeholder="Detalhes ou referência para este lançamento" /></label>
      {error && <p className="form-error">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancelar</button><button className="button button-primary">Salvar movimentação</button></div>
    </form>
  </Modal>;
}

function RecurringBillDialog({ bill, categories, accounts, defaultScope, onClose, onSave }: {
  bill: RecurringBill | null;
  categories: string[];
  accounts: Account[];
  defaultScope: FinancialScope;
  onClose: () => void;
  onSave: (bill: RecurringBill) => void;
}) {
  const [scope, setScope] = useState(bill?.scope ?? defaultScope);
  const [name, setName] = useState(bill?.name ?? "");
  const [amount, setAmount] = useState(bill?.amountCents == null ? "" : (bill.amountCents / 100).toFixed(2).replace(".", ","));
  const [category, setCategory] = useState(bill?.category ?? categories[0] ?? "Outros");
  const [account, setAccount] = useState(bill?.account ?? "");
  const [dueDay, setDueDay] = useState(bill?.dueDay?.toString() ?? "");
  const [endDate, setEndDate] = useState(bill?.endDate ?? "");
  const [essential, setEssential] = useState(bill?.essential ?? false);
  const [automaticDebit, setAutomaticDebit] = useState(bill?.automaticDebit ?? false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(bill?.notificationsEnabled ?? true);
  const [reminderDays, setReminderDays] = useState<number[]>(bill?.reminderDays ?? [7, 3, 1, 0]);
  const [error, setError] = useState("");
  const restrictedAccount = isMealBenefitAccount(accounts.find((item) => item.name === account && scopeMatches(item, scope)));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const amountCents = amount.trim() ? parseMoneyToCents(amount) : null;
    if (amount.trim() && (amountCents === null || amountCents <= 0)) { setError("Informe um valor válido ou deixe em branco."); return; }
    const day = dueDay.trim() ? Number(dueDay) : null;
    if (day !== null && (!Number.isInteger(day) || day < 1 || day > 31)) { setError("O dia de vencimento deve estar entre 1 e 31."); return; }
    if (restrictedAccount && !isFoodCategory(category)) { setError("Esta conta de benefício só pode ser usada para despesas de Alimentação."); return; }
    onSave({
      id: bill?.id ?? crypto.randomUUID(),
      scope,
      name: name.trim(),
      amountCents,
      category,
      account: account.trim(),
      dueDay: day,
      endDate,
      essential,
      automaticDebit,
      notificationsEnabled,
      reminderDays: [7, 3, 1, 0].filter((item) => reminderDays.includes(item))
    });
  };
  const toggleReminder = (day: number) => setReminderDays((current) => current.includes(day) ? current.filter((item) => item !== day) : [...current, day]);
  return <Modal title={bill ? "Editar despesa recorrente" : "Nova despesa recorrente"} onClose={onClose}>
    <form className="dialog-form" onSubmit={submit}>
      <label className="field"><span>Nome</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: internet" required /></label>
      <label className="field"><span>Responsável</span><select value={scope} onChange={(event) => setScope(event.target.value as FinancialScope)}>{(["personal", "partner", "shared"] as const).map((item) => <option key={item} value={item}>{scopeLabels[item]}</option>)}</select></label>
      <div className="form-two"><label className="field"><span>Valor mensal <small>Opcional</small></span><div className="money-input"><span>R$</span><input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder="A confirmar" /></div></label><label className="field"><span>Vencimento <small>Dia do mês</small></span><input type="number" min="1" max="31" value={dueDay} onChange={(event) => setDueDay(event.target.value)} placeholder="A confirmar" /></label></div>
      <div className="form-two"><label className="field"><span>Categoria</span><select value={category} onChange={(event) => setCategory(event.target.value)}>{categories.map((item) => <option key={item}>{item}</option>)}</select>{restrictedAccount && <small className="field-hint">O benefício só pode pagar despesas de Alimentação.</small>}</label><label className="field"><span>Conta de pagamento</span><input value={account} onChange={(event) => setAccount(event.target.value)} placeholder="A confirmar" /></label></div>
      <label className="field"><span>Último vencimento <small>Opcional, se houver fim</small></span><input type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></label>
      <label className="check-field"><input type="checkbox" checked={essential} onChange={(event) => setEssential(event.target.checked)} /><span>Despesa essencial no cálculo da reserva de longo prazo</span></label>
      <label className="check-field"><input type="checkbox" checked={automaticDebit} onChange={(event) => setAutomaticDebit(event.target.checked)} /><span>Débito automático (só alertar individualmente se houver saldo insuficiente previsto)</span></label>
      <label className="check-field"><input type="checkbox" checked={notificationsEnabled} onChange={(event) => setNotificationsEnabled(event.target.checked)} /><span>Ativar notificações desta despesa</span></label>
      {notificationsEnabled && <fieldset className="reminder-options"><legend>Lembretes</legend>{[[7, "7 dias antes"], [3, "3 dias antes"], [1, "1 dia antes"], [0, "No dia"]].map(([day, label]) => <label className="check-field" key={day}><input type="checkbox" checked={reminderDays.includes(Number(day))} onChange={() => toggleReminder(Number(day))} /><span>{label}</span></label>)}</fieldset>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancelar</button><button className="button button-primary">Salvar despesa</button></div>
    </form>
  </Modal>;
}

function AccountDialog({ account, defaultScope, onClose, onSave }: { account: Account | null; defaultScope: FinancialScope; onClose: () => void; onSave: (account: Account) => void }) {
  const [scope, setScope] = useState(account ? resolveFinancialScope(account) ?? defaultScope : defaultScope);
  const [name, setName] = useState(account?.name ?? "");
  const [institution, setInstitution] = useState(account?.institution ?? "");
  const [type, setType] = useState(account?.type ?? "Conta corrente");
  const [isMealBenefit, setIsMealBenefit] = useState(account?.isMealBenefit ?? account?.type === "Conta de benefício");
  const [balance, setBalance] = useState(account?.openingBalanceCents == null ? "" : (account.openingBalanceCents / 100).toFixed(2).replace(".", ","));
  const [balanceDate, setBalanceDate] = useState(account?.balanceDate ?? "");
  const [isEmergencyReserve, setIsEmergencyReserve] = useState(account?.isEmergencyReserve ?? false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(account?.notificationsEnabled ?? true);
  const [reminderDays, setReminderDays] = useState(account?.reminderDays ?? [7, 3, 1, 0]);
  const [error, setError] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const balanceCents = balance.trim() ? parseMoneyToCents(balance) : null;
    if (balanceCents === null && balance.trim()) { setError("Informe um saldo-base válido ou deixe o campo vazio."); return; }
    if (isEmergencyReserve && balanceCents === null) { setError("Informe o saldo-base confirmado da conta de reserva."); return; }
    if (isEmergencyReserve && type === "Conta de benefício" && isMealBenefit) { setError("Uma conta restrita a Alimentação não pode ser a reserva de emergência."); return; }
    if (balanceCents !== null && !balanceDate) { setError("Informe a data-base deste saldo."); return; }
    onSave({
      id: account?.id ?? crypto.randomUUID(),
      scope,
      name: name.trim(),
      institution: institution.trim(),
      type,
      openingBalanceCents: balanceCents,
      balanceDate,
      owner: scopeLabels[scope],
      isMealBenefit: type === "Conta de benefício" && isMealBenefit,
      isEmergencyReserve,
      notificationsEnabled,
      reminderDays: [7, 3, 1, 0].filter((day) => reminderDays.includes(day))
    });
  };
  const toggleReminder = (day: number) => setReminderDays((current) => current.includes(day) ? current.filter((item) => item !== day) : [...current, day]);
  return <Modal title={account ? "Editar conta" : "Cadastrar conta"} onClose={onClose}><form className="dialog-form" onSubmit={submit}>
    <label className="field"><span>Nome da conta</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Conta principal" required /></label>
    <label className="field"><span>Responsável</span><select value={scope} onChange={(event) => setScope(event.target.value as FinancialScope)}>{(["personal", "partner", "shared"] as const).map((item) => <option key={item} value={item}>{scopeLabels[item]}</option>)}</select></label>
    <div className="form-two"><label className="field"><span>Instituição</span><input value={institution} onChange={(event) => setInstitution(event.target.value)} placeholder="Opcional" /></label><label className="field"><span>Tipo</span><select value={type} onChange={(event) => {
      setType(event.target.value);
      setIsMealBenefit(event.target.value === "Conta de benefício");
      if (event.target.value !== "Conta de benefício") setIsEmergencyReserve(false);
    }}>{["Conta corrente", "Conta poupança", "Conta digital", "Carteira", "Dinheiro em espécie", "Conta de investimento", "Conta de benefício"].map((item) => <option key={item}>{item}</option>)}</select></label></div>
    {type === "Conta de benefício" && <label className="check-field"><input type="checkbox" checked={isMealBenefit} onChange={(event) => setIsMealBenefit(event.target.checked)} /><span>Benefício restrito a despesas de Alimentação</span></label>}
    {type === "Conta de benefício" && <p className="field-hint">O saldo deste benefício não será somado ao saldo disponível de uso livre. Transferências para outras contas ficam bloqueadas.</p>}
    <div className="form-two"><label className="field"><span>Saldo-base <small>Opcional</small></span><div className="money-input"><span>R$</span><input value={balance} onChange={(event) => setBalance(event.target.value)} inputMode="decimal" placeholder="Não informado" /></div></label><label className="field"><span>Data-base <small>Opcional</small></span><input type="date" value={balanceDate} onChange={(event) => setBalanceDate(event.target.value)} /></label></div>
    <label className="check-field"><input type="checkbox" checked={isEmergencyReserve} onChange={(event) => {
      const checked = event.target.checked;
      setIsEmergencyReserve(checked);
      if (checked && !balance.trim() && account?.openingBalanceCents == null) {
        setBalance("280,81");
        setBalanceDate("2026-12-15");
      }
    }} /><span>Esta conta corresponde à reserva de emergência</span></label>
    <p className="field-hint">Ao marcar a reserva, os dados informados por você (R$ 280,81 em 15/12/2026) são sugeridos como saldo-base; revise ou substitua antes de salvar. Movimentações previstas não entram no saldo calculado.</p>
    <label className="check-field"><input type="checkbox" checked={notificationsEnabled} onChange={(event) => setNotificationsEnabled(event.target.checked)} /><span>Ativar notificações de vencimentos desta conta</span></label>
    {notificationsEnabled && <fieldset className="reminder-options"><legend>Lembretes individuais</legend>{[[7, "7 dias antes (resumo)"], [3, "3 dias antes"], [1, "1 dia antes"], [0, "No dia"]].map(([day, label]) => <label className="check-field" key={day}><input type="checkbox" checked={reminderDays.includes(Number(day))} onChange={() => toggleReminder(Number(day))} /><span>{label}</span></label>)}</fieldset>}
    {error && <p className="form-error">{error}</p>}
    <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancelar</button><button className="button button-primary">Salvar conta</button></div>
  </form></Modal>;
}

function CardDialog({ card, defaultScope, onClose, onSave }: { card: Card | null; defaultScope: FinancialScope; onClose: () => void; onSave: (card: Card) => void }) {
  const [scope, setScope] = useState(card ? resolveFinancialScope(card) ?? defaultScope : defaultScope);
  const [name, setName] = useState(card?.name ?? "");
  const [institution, setInstitution] = useState(card?.institution ?? "");
  const [limit, setLimit] = useState(card?.limitCents == null ? "" : (card.limitCents / 100).toFixed(2).replace(".", ","));
  const [usedLimit, setUsedLimit] = useState(card?.usedLimitCents == null ? "" : (card.usedLimitCents / 100).toFixed(2).replace(".", ","));
  const [closingDay, setClosingDay] = useState(card?.closingDay?.toString() ?? "");
  const [dueDay, setDueDay] = useState(card?.dueDay?.toString() ?? "");
  const [error, setError] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const cents = limit.trim() ? parseMoneyToCents(limit) : null;
    if (cents === null && limit.trim()) { setError("Informe um limite válido ou deixe o campo vazio."); return; }
    if (cents !== null && cents < 0) { setError("O limite não pode ser negativo."); return; }
    const usedCents = usedLimit.trim() ? parseMoneyToCents(usedLimit) : null;
    if (usedCents === null && usedLimit.trim()) { setError("Informe um limite utilizado válido ou deixe o campo vazio."); return; }
    if (usedCents !== null && usedCents < 0) { setError("O limite utilizado não pode ser negativo."); return; }
    const closing = closingDay ? Number(closingDay) : null;
    const due = dueDay ? Number(dueDay) : null;
    if ((closing !== null && (!Number.isInteger(closing) || closing < 1 || closing > 31)) || (due !== null && (!Number.isInteger(due) || due < 1 || due > 31))) {
      setError("Os dias de fechamento e vencimento devem estar entre 1 e 31.");
      return;
    }
    onSave({ id: card?.id ?? crypto.randomUUID(), scope, name: name.trim(), institution: institution.trim(), limitCents: cents, usedLimitCents: usedCents, closingDay: closing, dueDay: due, owner: scopeLabels[scope] });
  };
  return <Modal title={card ? "Editar cartão" : "Cadastrar cartão"} onClose={onClose}><form className="dialog-form" onSubmit={submit}>
    <label className="field"><span>Nome do cartão</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Nubank" required /></label>
    <label className="field"><span>Responsável</span><select value={scope} onChange={(event) => setScope(event.target.value as FinancialScope)}>{(["personal", "partner", "shared"] as const).map((item) => <option key={item} value={item}>{scopeLabels[item]}</option>)}</select></label>
    <label className="field"><span>Instituição</span><input value={institution} onChange={(event) => setInstitution(event.target.value)} placeholder="Opcional" /></label>
    <div className="form-two"><label className="field"><span>Limite total <small>Opcional</small></span><div className="money-input"><span>R$</span><input value={limit} onChange={(event) => setLimit(event.target.value)} inputMode="decimal" placeholder="Não informado" /></div></label><label className="field"><span>Limite utilizado <small>Opcional</small></span><div className="money-input"><span>R$</span><input value={usedLimit} onChange={(event) => setUsedLimit(event.target.value)} inputMode="decimal" placeholder="Não informado" /></div></label></div>
    <label className="field"><span>Dia de fechamento</span><input type="number" min="1" max="31" value={closingDay} onChange={(event) => setClosingDay(event.target.value)} placeholder="Opcional" /></label>
    <label className="field"><span>Dia de vencimento</span><input type="number" min="1" max="31" value={dueDay} onChange={(event) => setDueDay(event.target.value)} placeholder="Opcional" /></label>
    <p className="field-hint">Configure somente os dados confirmados no aplicativo ou contrato do cartão.</p>
    {error && <p className="form-error">{error}</p>}
    <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancelar</button><button className="button button-primary">Salvar cartão</button></div>
  </form></Modal>;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><h2 id="modal-title">{title}</h2><button className="icon-button" onClick={onClose} aria-label="Fechar">×</button></div>{children}</section></div>;
}

function EmptyState({ title, detail, action }: { title: string; detail: string; action?: React.ReactNode }) {
  return <div className="empty-state"><span className="empty-icon">◌</span><b>{title}</b><p>{detail}</p>{action}</div>;
}

export default App;
