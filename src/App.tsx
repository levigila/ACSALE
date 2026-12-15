import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  calculateAccountBalance,
  calculateGoalSuggestion,
  calculateMonth,
  formatMoney,
  getWeddingProgress,
  initialData,
  isAppData,
  loadAppData,
  parseMoneyToCents,
  saveAppData,
  STORAGE_KEY
} from "./finance";
import type { Account, AppData, Card, DataConfidence, Entry, EntryStatus, FinancialGoal, FinancialScope } from "./finance";
import { changePassword, fetchDocument, generateFinancialInsights, login, logout, saveDocument, serverMode, ServerError } from "./serverStorage";

type Page = "overview" | "entries" | "accounts" | "cards" | "goals" | "projection" | "couple" | "categories";

const navigation: { id: Page; label: string; icon: string; group: string }[] = [
  { id: "overview", label: "Visão geral", icon: "◫", group: "VISÃO GERAL" },
  { id: "entries", label: "Movimentações", icon: "⇄", group: "MINHAS FINANÇAS" },
  { id: "accounts", label: "Contas bancárias", icon: "▣", group: "MINHAS FINANÇAS" },
  { id: "cards", label: "Cartões", icon: "▤", group: "MINHAS FINANÇAS" },
  { id: "goals", label: "Metas financeiras", icon: "◎", group: "PLANEJAMENTO" },
  { id: "projection", label: "Projeções", icon: "⌁", group: "PLANEJAMENTO" },
  { id: "couple", label: "Planejamento do casal", icon: "♡", group: "VIDA A DOIS" },
  { id: "categories", label: "Categorias", icon: "☷", group: "SISTEMA" }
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

function localDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function localMonthString(date = new Date()) {
  return localDateString(date).slice(0, 7);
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

function App() {
  const [data, setData] = useState<AppData | null>(null);
  const [storageError, setStorageError] = useState("");
  const [page, setPage] = useState<Page>("overview");
  const [month, setMonth] = useState(localMonthString);
  const [entryScope, setEntryScope] = useState<FinancialScope>("personal");
  const [entryModal, setEntryModal] = useState<Entry | null>(null);
  const [accountModal, setAccountModal] = useState<Account | null | undefined>(undefined);
  const [cardModal, setCardModal] = useState<Card | null | undefined>(undefined);
  const [passwordModal, setPasswordModal] = useState(false);
  const [search, setSearch] = useState("");
  const [mobileMenu, setMobileMenu] = useState(false);
  const [toast, setToast] = useState("");
  const [needsLogin, setNeedsLogin] = useState(false);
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
  }, []);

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

  const pageInfo = navigation.find((item) => item.id === page)!;
  const monthEntries = useMemo(() => {
    if (!data) return [];
    return data.entries
      .filter((entry) => entry.date.startsWith(month))
      .filter((entry) => !search || `${entry.description} ${entry.category} ${entry.account} ${entry.note}`.toLowerCase().includes(search.toLowerCase()))
      .sort((a, b) => a.date.localeCompare(b.date));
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
      updateData(() => parsed);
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
    updateData((current) => ({
      ...current,
      entries: current.entries.some((item) => item.id === entry.id)
        ? current.entries.map((item) => item.id === entry.id ? entry : item)
        : [entry, ...current.entries]
    }));
    setEntryModal(null);
    setToast(serverMode ? "Movimentação salva automaticamente." : "Movimentação salva.");
  };

  const deleteEntry = (entry: Entry) => {
    if (!window.confirm(`Excluir "${entry.description}"? Esta ação não pode ser desfeita.`)) return;
    updateData((current) => ({ ...current, entries: current.entries.filter((item) => item.id !== entry.id) }));
    setToast(serverMode ? "Movimentação excluída e salva." : "Movimentação excluída.");
  };

  const toggleEntryStatus = (entry: Entry) => {
    updateData((current) => ({
      ...current,
      entries: current.entries.map((item) => item.id === entry.id
        ? { ...item, status: item.status === "planned" ? "settled" : "planned" }
        : item)
    }));
    setToast(serverMode ? "Status alterado e salvo." : entry.status === "planned" ? "Movimentação marcada como realizada." : "Movimentação voltou para prevista.");
  };

  const saveAccount = (account: Account) => {
    updateData((current) => ({
      ...current,
      accounts: current.accounts.some((item) => item.id === account.id)
        ? current.accounts.map((item) => item.id === account.id ? account : item)
        : [...current.accounts, account]
    }));
    setAccountModal(undefined);
    setToast(serverMode ? "Conta salva automaticamente." : "Conta salva.");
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
          {["VISÃO GERAL", "MINHAS FINANÇAS", "PLANEJAMENTO", "VIDA A DOIS", "SISTEMA"].map((group) => (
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
          <div className="topbar-actions"><div className="save-status"><span>●</span> {serverMode ? (saving ? "Salvando..." : dirty ? "Salvando alterações..." : version ? "Salvo no servidor" : "Banco vazio") : "Salvo localmente"}</div><span className="top-avatar">A</span></div>
        </header>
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
            <div className="heading-actions">
              <label className="month-picker"><span>Período</span><input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></label>
              <button className="button button-primary" onClick={() => setEntryModal(emptyEntry(page === "entries" ? entryScope : "personal"))}><span className="plus">+</span> Nova movimentação</button>
            </div>
          </div>
          {page === "overview" && <Dashboard data={data} month={month} onNavigate={setPage} onAdd={() => setEntryModal(emptyEntry())} />}
          {page === "entries" && <EntriesPage entries={monthEntries} month={month} search={search} onSearch={setSearch} scope={entryScope} onScopeChange={setEntryScope} onEdit={setEntryModal} onDelete={deleteEntry} onToggle={toggleEntryStatus} onAdd={() => setEntryModal(emptyEntry(entryScope))} />}
          {page === "accounts" && <AccountsPage data={data} onAdd={() => setAccountModal(null)} onEdit={setAccountModal} onDelete={(account) => {
            if (!window.confirm(`Excluir a conta "${account.name}"?`)) return;
            updateData((current) => ({ ...current, accounts: current.accounts.filter((item) => item.id !== account.id) }));
          }} />}
          {page === "cards" && <CardsPage cards={data.cards} entries={data.entries} onAdd={() => setCardModal(null)} onEdit={setCardModal} onDelete={(card) => {
            if (!window.confirm(`Excluir o cartão "${card.name}"?`)) return;
            updateData((current) => ({ ...current, cards: current.cards.filter((item) => item.id !== card.id) }));
          }} />}
          {page === "goals" && <GoalsPage data={data} month={month} onSave={(goals, confirmed) => updateData((current) => ({ ...current, goals, weddingAmountConfirmed: confirmed }))} />}
          {page === "projection" && <ProjectionPage entries={data.entries} month={month} />}
          {page === "couple" && <CouplePlanner plan={{ ...initialData.couple!, ...data.couple }} onChange={(couple) => updateData((current) => ({ ...current, couple }))} />}
          {page === "categories" && <CategoriesPage categories={data.categories} onSave={(categories) => updateData((current) => ({ ...current, categories }))} />}
        </div>
      </main>
      {entryModal && <EntryDialog entry={entryModal} categories={data.categories} accounts={[...data.accounts.map((account) => account.name), ...data.cards.map((card) => card.name), "A confirmar"]} onClose={() => setEntryModal(null)} onSave={saveEntry} />}
      {accountModal !== undefined && <AccountDialog account={accountModal} onClose={() => setAccountModal(undefined)} onSave={saveAccount} />}
      {cardModal !== undefined && <CardDialog card={cardModal} onClose={() => setCardModal(undefined)} onSave={saveCard} />}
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
    categories: "Organize os grupos usados nas suas movimentações."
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

function Dashboard({ data, month, onNavigate, onAdd }: { data: AppData; month: string; onNavigate: (page: Page) => void; onAdd: () => void }) {
  const totals = calculateMonth(data.entries, month);
  const knownBalances = data.accounts
    .map((account) => calculateAccountBalance(account, data.entries))
    .filter((balance): balance is number => balance !== null);
  const availableBalance = knownBalances.length ? knownBalances.reduce((sum, balance) => sum + balance, 0) : null;
  const balanceDetail = data.accounts.length
    ? `${knownBalances.length} de ${data.accounts.length} conta(s) com saldo informado`
    : "Cadastre uma conta e informe seu saldo-base";
  const goal = data.goals.find((item) => item.id === "wedding")!;
  const wedding = getWeddingProgress(goal, data.weddingAmountConfirmed);
  const upcoming = data.entries.filter((entry) => entry.date.startsWith(month) && entry.status === "planned").sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5);
  const monthlyBars = previousMonths(month, 6).map((key) => ({ month: key, ...calculateMonth(data.entries, key) }));
  const maxBar = Math.max(1, ...monthlyBars.flatMap((item) => [item.settledIncome + item.plannedIncome, item.settledExpense + item.plannedExpense]));

  return (
    <div className="dashboard-grid">
      <section className="welcome-card">
        <div className="welcome-copy"><div className="welcome-tag"><span>✦</span> SEU RESUMO FINANCEIRO</div><h2>Organize hoje.<br /><em>Planeje com confiança.</em></h2><p>Valores previstos e saldos conhecidos ficam separados para você tomar decisões com clareza.</p><button className="button button-light" onClick={onAdd}>Registrar movimentação <span>→</span></button></div>
        <div className="welcome-art" aria-hidden="true"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="art-card"><span>Saldo informado</span><b>{availableBalance === null ? "A informar" : formatMoney(availableBalance)}</b><small><i /> {serverMode ? "armazenamento no servidor" : "armazenado neste navegador"}</small></div><div className="art-dot dot-one" /><div className="art-dot dot-two" /></div>
      </section>

      <section className="metric-grid">
        <MetricCard title="Receitas realizadas" value={formatMoney(totals.settledIncome)} detail={`${formatMoney(totals.plannedIncome)} previstas`} icon="↙" tone="green" />
        <MetricCard title="Despesas realizadas" value={formatMoney(totals.settledExpense)} detail={`${formatMoney(totals.plannedExpense)} previstas`} icon="↗" tone="coral" />
        <MetricCard title="Resultado realizado" value={formatMoney(totals.actualNet)} detail={`Projeção do mês ${formatMoney(totals.projectedNet)}`} icon="◈" tone={totals.actualNet >= 0 ? "blue" : "coral"} />
        <MetricCard title="Saldo disponível" value={availableBalance === null ? "A informar" : formatMoney(availableBalance)} detail={balanceDetail} icon="▣" tone="purple" />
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

      <section className="panel goal-panel">
        <div className="panel-heading"><div><h3>Meta prioritária</h3><p>Seu próximo grande momento</p></div><span className="goal-icon">♡</span></div>
        <div className="goal-name">{goal.name}</div>
        <div className="goal-total"><strong>{formatMoney(goal.targetCents)}</strong><span>meta mínima</span></div>
        <div className="progress-track"><div style={{ width: `${wedding.percent}%` }} /></div>
        <div className="goal-progress"><span>{data.weddingAmountConfirmed ? `${wedding.percent.toFixed(0)}% concluído` : "Saldo atual não confirmado"}</span><span>{data.weddingAmountConfirmed ? `${formatMoney(wedding.remainingCents)} restantes` : `Aporte desejado: ${formatMoney(goal.monthlyContributionCents)}/mês`}</span></div>
        <div className="goal-footer"><span><i>◷</i> {goal.targetDate || "Prazo não informado"}</span><button className="text-button" onClick={() => onNavigate("goals")}>Ver meta <span>→</span></button></div>
      </section>

      <section className="panel commitments-panel">
        <div className="panel-heading"><div><h3>Próximos compromissos</h3><p>{monthLabel(month)}</p></div><button className="text-button" onClick={() => onNavigate("entries")}>Ver todos <span>→</span></button></div>
        {upcoming.length ? <div className="commitment-list">{upcoming.map((entry) => <div className="commitment-row" key={entry.id}><span className={`commitment-icon ${entry.kind === "income" ? "incoming" : ""}`}>{entry.kind === "income" ? "↓" : "↑"}</span><div className="commitment-copy"><b>{entry.description}</b><span>{shortDate(entry.date)} · {confidenceLabels[entry.confidence]}</span></div><strong className={entry.kind === "income" ? "positive" : ""}>{entry.kind === "income" ? "+" : "−"}{formatMoney(entry.amountCents)}</strong></div>)}</div> : <EmptyState title="Sem compromissos previstos" detail="Adicione seus recebimentos e pagamentos para acompanhar o mês." />}
        <div className="commitment-total"><span>Total previsto no período</span><b>{formatMoney(totals.plannedExpense)}</b></div>
      </section>

      <section className="panel balance-panel">
        <div className="panel-heading"><div><h3>Visão de patrimônio</h3><p>Somente valores que você informar</p></div><span className="balance-icon">◒</span></div>
        <div className={`balance-unknown ${availableBalance !== null ? "balance-known" : ""}`}><span>{availableBalance === null ? "—" : formatMoney(availableBalance)}</span><b>{availableBalance === null ? data.accounts.length ? "Saldo-base não informado" : "Nenhuma conta cadastrada" : "Saldo total informado"}</b><small>{balanceDetail}</small></div>
        <button className="button button-outline full-button" onClick={() => onNavigate("accounts")}>{data.accounts.length ? "Gerenciar contas" : "Cadastrar contas"}</button>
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

function EntriesPage({ entries, month, search, onSearch, scope, onScopeChange, onEdit, onDelete, onToggle, onAdd }: {
  entries: Entry[]; month: string; search: string; onSearch: (value: string) => void;
  scope: FinancialScope; onScopeChange: (scope: FinancialScope) => void;
  onEdit: (entry: Entry) => void; onDelete: (entry: Entry) => void; onToggle: (entry: Entry) => void; onAdd: () => void;
}) {
  const [sortOrder, setSortOrder] = useState<"date-desc" | "date-asc" | "amount-desc" | "amount-asc">("date-desc");
  const scopedEntries = entries.filter((entry) => entry.scope === scope);
  const total = calculateMonth(scopedEntries, month);
  const incomes = scopedEntries.filter((entry) => entry.kind === "income");
  const expenses = scopedEntries.filter((entry) => entry.kind === "expense");
  const sortEntries = (items: Entry[]) => [...items].sort((a, b) => {
    if (sortOrder === "amount-desc") return b.amountCents - a.amountCents || b.date.localeCompare(a.date);
    if (sortOrder === "amount-asc") return a.amountCents - b.amountCents || b.date.localeCompare(a.date);
    return sortOrder === "date-desc" ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date);
  });
  const renderEntryList = (items: Entry[], emptyTitle: string) => items.length ? <div className="movement-list">{sortEntries(items).map((entry) => (
    <article className="movement-row" key={entry.id}>
      <div className="movement-row-heading">
        <strong className={`movement-amount ${entry.kind === "income" ? "positive" : "negative"}`}>{entry.kind === "expense" ? "−" : "+"}{formatMoney(entry.amountCents)}</strong>
        <time dateTime={entry.date}>{shortDate(entry.date)}</time>
      </div>
      <div className="movement-row-title"><span className={`entry-type ${entry.kind}`}>{entry.kind === "income" ? "↓" : "↑"}</span><b>{entry.description}</b></div>
      <div className="movement-row-details"><span>{entry.category}</span><span>{entry.account}</span></div>
      {entry.note && <p className="movement-note"><b>Observação:</b> {entry.note}</p>}
      <div className="movement-row-footer"><span className={`confidence-pill ${entry.confidence}`}>{confidenceLabels[entry.confidence]}</span><button className={`status-pill ${entry.status}`} onClick={() => onToggle(entry)} title="Clique para alternar o status">{entry.status === "settled" ? entry.kind === "income" ? "Recebido" : "Pago" : "Previsto"}</button><div className="row-actions"><button title="Editar" aria-label={`Editar ${entry.description}`} onClick={() => onEdit(entry)}>✎</button><button title="Excluir" aria-label={`Excluir ${entry.description}`} onClick={() => onDelete(entry)}>×</button></div></div>
    </article>
  ))}</div> : <EmptyState title={emptyTitle} detail="Não há lançamentos deste tipo no período selecionado." action={<button className="button button-primary" onClick={onAdd}>Adicionar lançamento</button>} />;
  return <div className="content-stack">
    <div className="summary-strip"><span>{monthLabel(month)}</span><b>{scopedEntries.length} lançamentos de {scopeLabels[scope]}</b><span className="summary-spacer" /><span>Previsto <b className="negative">{formatMoney(total.plannedExpense)}</b></span><span>Realizado <b>{formatMoney(total.settledIncome - total.settledExpense)}</b></span></div>
    <section className="panel table-panel">
      <div className="movement-tabs" role="tablist" aria-label="Responsável pelas movimentações">
        {(["personal", "partner", "shared"] as const).map((tabScope) => {
          const count = entries.filter((entry) => entry.scope === tabScope).length;
          return <button key={tabScope} id={`movement-tab-${tabScope}`} className={`movement-tab ${scope === tabScope ? "active" : ""}`} role="tab" aria-selected={scope === tabScope} aria-controls="movement-tab-panel" onClick={() => onScopeChange(tabScope)}>
            <span>{scopeLabels[tabScope]}</span><span className="movement-tab-count">{count}</span>
          </button>;
        })}
      </div>
      <div className="table-toolbar"><div><h3>Entradas e saídas</h3><p>Valores realizados incluem apenas itens marcados como recebidos ou pagos.</p></div><div className="toolbar-actions"><label className="search-field"><span>⌕</span><input placeholder="Buscar lançamento..." value={search} onChange={(event) => onSearch(event.target.value)} /></label><label className="select-field">Ordenar<select value={sortOrder} onChange={(event) => setSortOrder(event.target.value as typeof sortOrder)}><option value="date-desc">Data: recente</option><option value="date-asc">Data: antiga</option><option value="amount-desc">Valor: maior</option><option value="amount-asc">Valor: menor</option></select></label><button className="button button-primary button-small" onClick={onAdd}>+ Adicionar</button></div></div>
      <div id="movement-tab-panel" role="tabpanel" aria-labelledby={`movement-tab-${scope}`}>
        {scopedEntries.length ? <div className="movement-columns"><section className="movement-column income-column"><h4>Entradas <span>{incomes.length}</span></h4>{renderEntryList(incomes, "Nenhuma entrada")}</section><section className="movement-column expense-column"><h4>Saídas <span>{expenses.length}</span></h4>{renderEntryList(expenses, "Nenhuma saída")}</section></div> : <EmptyState title={`Nenhuma movimentação de ${scopeLabels[scope]}`} detail="Adicione um lançamento nesta aba para começar a organizar as movimentações." action={<button className="button button-primary" onClick={onAdd}>Nova movimentação</button>} />}
      </div>
    </section>
    <div className="inline-notice"><span>ⓘ</span> Cada aba separa lançamentos por responsável; “Juntos” reúne movimentações compartilhadas. Por enquanto, as três abas usam o mesmo acesso à conta.</div>
  </div>;
}

function AccountsPage({ data, onAdd, onEdit, onDelete }: { data: AppData; onAdd: () => void; onEdit: (account: Account) => void; onDelete: (account: Account) => void }) {
  return <div className="content-stack">
    <div className="intro-banner"><span className="intro-icon">▣</span><div><b>Saldo real, com base nos seus registros</b><p>Contas sem saldo-base permanecem como “a informar”. Transferências não devem ser cadastradas como receita ou despesa.</p></div></div>
    <section className="panel">
      <div className="panel-heading section-heading"><div><h3>Suas contas</h3><p>{data.accounts.length} conta(s) cadastrada(s)</p></div><button className="button button-primary button-small" onClick={onAdd}>+ Nova conta</button></div>
      {data.accounts.length ? <div className="entity-grid">{data.accounts.map((account) => {
        const balance = calculateAccountBalance(account, data.entries);
        return <article className="entity-card" key={account.id}><div className="entity-top"><span className="entity-icon">▣</span><button className="row-menu" onClick={() => onEdit(account)}>✎</button></div><b>{account.name}</b><span className="entity-subtitle">{account.institution || "Instituição não informada"} · {account.type}</span><strong className="entity-balance">{formatMoney(balance)}</strong><span className="entity-foot">Saldo-base {account.balanceDate ? `em ${shortDate(account.balanceDate)}` : "não informado"}</span><button className="delete-link" onClick={() => onDelete(account)}>Remover conta</button></article>;
      })}</div> : <EmptyState title="Nenhuma conta cadastrada" detail="Cadastre uma conta e informe o saldo-base apenas quando tiver esse dado confirmado." action={<button className="button button-primary" onClick={onAdd}>Cadastrar primeira conta</button>} />}
    </section>
  </div>;
}

function CardsPage({ cards, entries, onAdd, onEdit, onDelete }: { cards: Card[]; entries: Entry[]; onAdd: () => void; onEdit: (card: Card) => void; onDelete: (card: Card) => void }) {
  return <div className="content-stack">
    <div className="inline-notice"><span>ⓘ</span> Limites, fechamento e vencimento não foram presumidos. Este módulo registra cartões e compromissos; compras parceladas e o ciclo de faturas ainda não estão configurados.</div>
    <section className="panel"><div className="panel-heading section-heading"><div><h3>Cartões cadastrados</h3><p>Faturas registradas não devem duplicar compras individuais.</p></div><button className="button button-primary button-small" onClick={onAdd}>+ Novo cartão</button></div>
      {cards.length ? <div className="entity-grid">{cards.map((card) => {
        const bills = entries.filter((entry) => entry.account === card.name && entry.kind === "expense" && entry.status === "planned");
        const usedLimit = card.usedLimitCents ?? null;
        const utilization = card.limitCents && usedLimit !== null ? Math.min((usedLimit / card.limitCents) * 100, 100) : null;
        return <article className="entity-card card-entity" key={card.id}><div className="entity-top"><span className="entity-icon card-icon">▤</span><button className="row-menu" onClick={() => onEdit(card)}>✎</button></div><b>{card.name}</b><span className="entity-subtitle">{card.institution || "Instituição não informada"}</span><div className="card-limit"><span>Limite configurado</span><strong>{formatMoney(card.limitCents)}</strong></div><div className="card-limit"><span>Limite utilizado</span><strong>{formatMoney(usedLimit)}</strong></div>{utilization !== null && <div className="card-usage"><div className="progress-track"><div style={{ width: `${utilization}%` }} /></div><small>{utilization.toFixed(0)}% do limite · disponível {formatMoney((card.limitCents ?? 0) - (usedLimit ?? 0))}</small></div>}<div className="card-limit"><span>Vencimento</span><strong>{card.dueDay ? `Dia ${card.dueDay}` : "A informar"}</strong></div><span className="entity-foot">{bills.length} compromisso(s) previsto(s) associados</span><button className="delete-link" onClick={() => onDelete(card)}>Remover cartão</button></article>;
      })}</div> : <EmptyState title="Nenhum cartão cadastrado" detail="Adicione cartões sem limite ou datas inventadas. Associe faturas após conferir os valores." action={<button className="button button-primary" onClick={onAdd}>Cadastrar cartão</button>} />}
    </section>
  </div>;
}

function GoalsPage({ data, month, onSave }: { data: AppData; month: string; onSave: (goals: FinancialGoal[], confirmed: boolean) => void }) {
  const [goals, setGoals] = useState(data.goals);
  const [weddingConfirmed, setWeddingConfirmed] = useState(data.weddingAmountConfirmed);
  const [weddingAmount, setWeddingAmount] = useState(((data.goals.find((goal) => goal.id === "wedding")?.currentCents ?? 0) / 100).toFixed(2).replace(".", ","));
  const [targetAmount, setTargetAmount] = useState(((data.goals.find((goal) => goal.id === "wedding")?.targetCents ?? 0) / 100).toFixed(2).replace(".", ","));
  const [contributionAmount, setContributionAmount] = useState(((data.goals.find((goal) => goal.id === "wedding")?.monthlyContributionCents ?? 0) / 100).toFixed(2).replace(".", ","));
  const [showNewGoal, setShowNewGoal] = useState(false);
  const [newGoalName, setNewGoalName] = useState("");
  const [newGoalTarget, setNewGoalTarget] = useState("");
  const [newGoalCurrent, setNewGoalCurrent] = useState("");
  const [newGoalContribution, setNewGoalContribution] = useState("");
  const [newGoalDate, setNewGoalDate] = useState("");
  const [insight, setInsight] = useState("");
  const [insightError, setInsightError] = useState("");
  const [generatingInsight, setGeneratingInsight] = useState(false);
  const [error, setError] = useState("");
  const wedding = goals.find((goal) => goal.id === "wedding")!;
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
    const totals = calculateMonth(data.entries, month);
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
    const patch = { currentCents: parsedAmount, targetCents, monthlyContributionCents };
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
      priority: "normal"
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
    <section className="goal-feature panel">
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
    </section>
    <section className="panel ai-insights">
      <div className="panel-heading section-heading"><div><h3>Insights financeiros com IA</h3><p>Análise complementar do fluxo de caixa de {monthLabel(month)} e das metas.</p></div><button className="button button-primary button-small" disabled={!serverMode || generatingInsight} onClick={() => void generateInsight()}>{generatingInsight ? "Analisando..." : insight ? "Gerar novamente" : "Gerar insights"}</button></div>
      <p className="field-hint">Ao solicitar, somente totais mensais e valores/prazos das metas (sem descrições, nomes de contas ou nomes das metas) são enviados à Morph. A análise pode conter erros e não é aconselhamento financeiro.</p>
      {!serverMode && <p className="field-hint">A geração de IA requer a versão conectada ao servidor e a configuração de MORPH_API_KEY.</p>}
      {insight && <p className="ai-insight-result" role="status">{insight}</p>}
      {insightError && <p className="form-error" role="alert">{insightError}</p>}
    </section>
    <section className="panel additional-goals">
      <div className="panel-heading section-heading"><div><h3>Outras metas</h3><p>Acompanhe objetivos além da meta prioritária.</p></div><button className="button button-primary button-small" onClick={() => setShowNewGoal((visible) => !visible)}>{showNewGoal ? "Cancelar" : "+ Nova meta"}</button></div>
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
      {goals.filter((goal) => goal.id !== "wedding").length ? <div className="other-goal-list">{goals.filter((goal) => goal.id !== "wedding").map((goal) => {
        const percent = goal.targetCents ? Math.min((goal.currentCents / goal.targetCents) * 100, 100) : 0;
        const suggestion = calculateGoalSuggestion(goal);
        const applySuggestion = () => {
          if (suggestion.requiredMonthlyCents === null) return;
          const updatedGoals = goals.map((item) => item.id === goal.id ? { ...item, monthlyContributionCents: suggestion.requiredMonthlyCents! } : item);
          setGoals(updatedGoals);
          onSave(updatedGoals, weddingConfirmed);
        };
        return <article className="other-goal-card" key={goal.id}><div><b>{goal.name}</b><button className="delete-link" onClick={() => removeGoal(goal.id)}>Remover</button></div><p>{formatMoney(goal.currentCents)} de {formatMoney(goal.targetCents)}</p><div className="progress-track"><div style={{ width: `${percent}%` }} /></div><small>{percent.toFixed(0)}% · aporte de {formatMoney(goal.monthlyContributionCents)}/mês{goal.targetDate ? ` · prazo ${shortDate(goal.targetDate)}` : ""}</small><div className="other-goal-suggestion">{suggestion.requiredMonthlyCents !== null
          ? <><span>Sugestão: {formatMoney(suggestion.requiredMonthlyCents)}/mês{suggestion.projectedMonths !== null ? ` · aporte atual: cerca de ${suggestion.projectedMonths} ${suggestion.projectedMonths === 1 ? "mês" : "meses"}` : ""}{suggestion.onTrack ? " · no ritmo" : ""}</span>{suggestion.requiredMonthlyCents > 0 && <button className="text-button" onClick={applySuggestion}>Usar sugestão</button>}</>
          : suggestion.projectedMonths !== null
            ? <span>Com este aporte: cerca de {suggestion.projectedMonths} {suggestion.projectedMonths === 1 ? "mês" : "meses"}, sem rendimentos.</span>
            : <span>Informe um prazo para calcular o aporte mensal sugerido.</span>}</div></article>;
      })}</div> : !showNewGoal && <EmptyState title="Nenhuma outra meta" detail="Adicione uma meta para acompanhar objetivos financeiros diferentes." />}
    </section>
  </div>;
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

function CouplePlanner({ plan, onChange }: { plan: NonNullable<AppData["couple"]>; onChange: (plan: NonNullable<AppData["couple"]>) => void }) {
  const { incomeOne, incomeTwo, essentials, saving, leisure } = plan;
  const update = (key: keyof typeof plan, value: string) => onChange({ ...plan, [key]: value });
  const parse = (value: string) => parseMoneyToCents(value) ?? 0;
  const totalIncome = parse(incomeOne) + parse(incomeTwo);
  const distributable = totalIncome - parse(essentials) - parse(saving) - parse(leisure);
  const share = Math.max(0, Math.floor(distributable / 2));
  const hasDeficit = distributable < 0;
  return <div className="content-stack">
    <div className="intro-banner couple-banner"><span className="intro-icon">♡</span><div><b>Planejamento do casal — simulação</b><p>Rendas e custos familiares seguem em branco até serem informados. Nada será transferido nem contabilizado como movimentação real.</p></div></div>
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
        <div className="pot-row"><span><i className="pot-dot shared-pot" />Pote compartilhado</span><b>{formatMoney(Math.max(0, parse(essentials) + parse(saving) + parse(leisure)))}</b></div>
        <div className="pot-row"><span><i className="pot-dot levi-pot" />Individual — participante 1</span><b>{formatMoney(share)}</b></div>
        <div className="pot-row"><span><i className="pot-dot acsa-pot" />Individual — participante 2</span><b>{formatMoney(share)}</b></div>
        <div className={`distributable ${hasDeficit ? "deficit" : ""}`}><span>{hasDeficit ? "Déficit do cenário" : "Valor não alocado"}</span><strong>{formatMoney(hasDeficit ? Math.abs(distributable) : distributable % 2)}</strong></div>
        {hasDeficit && <p className="deficit-message">As despesas e reservas configuradas superam a renda informada. As mesadas foram limitadas a zero.</p>}
        {!incomeOne && !incomeTwo && <p className="empty-income">Informe rendas para calcular os potes. Nenhuma renda foi presumida.</p>}
      </section>
    </div>
    <section className="panel couple-rules"><h3>Regras deste planejamento</h3><div className="rule-list"><span>✓ <b>Três potes</b> — compartilhado e dois individuais</span><span>✓ <b>Divisão igual</b> — padrão editável no futuro</span><span>✓ <b>Sem transferência real</b> — é uma simulação</span><span>✓ <b>Privacidade</b> — gastos individuais não são detalhados aqui</span></div></section>
  </div>;
}

function CategoriesPage({ categories, onSave }: { categories: string[]; onSave: (categories: string[]) => void }) {
  const [newCategory, setNewCategory] = useState("");
  const [error, setError] = useState("");
  const add = (event: FormEvent) => {
    event.preventDefault();
    const name = newCategory.trim();
    if (!name) { setError("Informe o nome da categoria."); return; }
    if (categories.some((category) => category.toLowerCase() === name.toLowerCase())) { setError("Essa categoria já existe."); return; }
    onSave([...categories, name]);
    setNewCategory("");
    setError("");
  };
  return <div className="content-stack"><section className="panel"><div className="panel-heading"><div><h3>Categorias de movimentação</h3><p>As categorias em uso podem ser removidas; históricos existentes preservam seus nomes.</p></div></div>
    <form className="add-category-form" onSubmit={add}><input value={newCategory} onChange={(event) => { setNewCategory(event.target.value); setError(""); }} placeholder="Nome da categoria" required /><button className="button button-primary button-small">Adicionar categoria</button></form>
    {error && <p className="form-error">{error}</p>}
    <div className="category-list">{categories.map((category) => <div className="category-row" key={category}><span className="category-color" /><b>{category}</b><span className="category-default">{["Salário", "Outros", "Moradia"].includes(category) ? "Padrão" : "Personalizada"}</span><button className="row-actions" title={`Remover ${category}`} onClick={() => {
      if (!window.confirm(`Remover a categoria "${category}"? Movimentações existentes manterão o texto.`)) return;
      onSave(categories.filter((item) => item !== category));
    }}>×</button></div>)}</div>
  </section></div>;
}

function EntryDialog({ entry, categories, accounts, onClose, onSave }: { entry: Entry; categories: string[]; accounts: string[]; onClose: () => void; onSave: (entry: Entry) => void }) {
  const [draft, setDraft] = useState<Entry>(entry);
  const [amount, setAmount] = useState((entry.amountCents / 100).toFixed(2).replace(".", ","));
  const [error, setError] = useState("");
  const update = <K extends keyof Entry>(key: K, value: Entry[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const cents = parseMoneyToCents(amount);
    if (cents === null || cents <= 0) { setError("Informe um valor válido maior que zero."); return; }
    if (!draft.description.trim()) { setError("Informe uma descrição."); return; }
    onSave({ ...draft, description: draft.description.trim(), amountCents: cents });
  };
  return <Modal title={entry.description ? "Editar movimentação" : "Nova movimentação"} onClose={onClose}>
    <form className="dialog-form" onSubmit={submit}>
      <div className="segmented-control"><button type="button" className={draft.kind === "expense" ? "selected expense-selected" : ""} onClick={() => update("kind", "expense")}>Despesa</button><button type="button" className={draft.kind === "income" ? "selected income-selected" : ""} onClick={() => update("kind", "income")}>Receita</button></div>
      <label className="field"><span>Descrição</span><input autoFocus value={draft.description} onChange={(event) => update("description", event.target.value)} placeholder="Ex.: supermercado" required /></label>
      <div className="form-two"><label className="field"><span>Valor</span><div className="money-input"><span>R$</span><input value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder="0,00" required /></div></label><label className="field"><span>Data</span><input type="date" value={draft.date} onChange={(event) => update("date", event.target.value)} required /></label></div>
      <div className="form-two"><label className="field"><span>Categoria</span><select value={draft.category} onChange={(event) => update("category", event.target.value)}>{categories.map((category) => <option key={category}>{category}</option>)}</select></label><label className="field"><span>Conta ou cartão</span><select value={draft.account} onChange={(event) => update("account", event.target.value)}>{accounts.map((account) => <option key={account}>{account}</option>)}</select></label></div>
      <div className="form-two"><label className="field"><span>Status</span><select value={draft.status} onChange={(event) => update("status", event.target.value as EntryStatus)}><option value="planned">Previsto</option><option value="settled">{draft.kind === "income" ? "Recebido" : "Pago"}</option></select></label><label className="field"><span>Confiabilidade</span><select value={draft.confidence} onChange={(event) => update("confidence", event.target.value as DataConfidence)}>{Object.entries(confidenceLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label></div>
      <label className="field"><span>Responsável</span><select value={draft.scope} onChange={(event) => update("scope", event.target.value as FinancialScope)}>{(["personal", "partner", "shared"] as const).map((scope) => <option key={scope} value={scope}>{scopeLabels[scope]}</option>)}</select></label>
      <label className="field"><span>Observação <small>Opcional</small></span><textarea rows={2} value={draft.note} onChange={(event) => update("note", event.target.value)} placeholder="Detalhes ou referência para este lançamento" /></label>
      {error && <p className="form-error">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancelar</button><button className="button button-primary">Salvar movimentação</button></div>
    </form>
  </Modal>;
}

function AccountDialog({ account, onClose, onSave }: { account: Account | null; onClose: () => void; onSave: (account: Account) => void }) {
  const [name, setName] = useState(account?.name ?? "");
  const [institution, setInstitution] = useState(account?.institution ?? "");
  const [type, setType] = useState(account?.type ?? "Conta corrente");
  const [balance, setBalance] = useState(account?.openingBalanceCents == null ? "" : (account.openingBalanceCents / 100).toFixed(2).replace(".", ","));
  const [balanceDate, setBalanceDate] = useState(account?.balanceDate ?? "");
  const [error, setError] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const balanceCents = balance.trim() ? parseMoneyToCents(balance) : null;
    if (balanceCents === null && balance.trim()) { setError("Informe um saldo-base válido ou deixe o campo vazio."); return; }
    if (balanceCents !== null && !balanceDate) { setError("Informe a data-base deste saldo."); return; }
    onSave({ id: account?.id ?? crypto.randomUUID(), name: name.trim(), institution: institution.trim(), type, openingBalanceCents: balanceCents, balanceDate, owner: "Pessoal" });
  };
  return <Modal title={account ? "Editar conta" : "Cadastrar conta"} onClose={onClose}><form className="dialog-form" onSubmit={submit}>
    <label className="field"><span>Nome da conta</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Conta principal" required /></label>
    <div className="form-two"><label className="field"><span>Instituição</span><input value={institution} onChange={(event) => setInstitution(event.target.value)} placeholder="Opcional" /></label><label className="field"><span>Tipo</span><select value={type} onChange={(event) => setType(event.target.value)}>{["Conta corrente", "Conta poupança", "Conta digital", "Carteira", "Dinheiro em espécie", "Conta de investimento", "Conta de benefício"].map((item) => <option key={item}>{item}</option>)}</select></label></div>
    <div className="form-two"><label className="field"><span>Saldo-base <small>Opcional</small></span><div className="money-input"><span>R$</span><input value={balance} onChange={(event) => setBalance(event.target.value)} inputMode="decimal" placeholder="Não informado" /></div></label><label className="field"><span>Data-base <small>Opcional</small></span><input type="date" value={balanceDate} onChange={(event) => setBalanceDate(event.target.value)} /></label></div>
    <p className="field-hint">O saldo-base não será inferido. Informe também a data-base; movimentações previstas não entram no saldo calculado.</p>
    {error && <p className="form-error">{error}</p>}
    <div className="dialog-actions"><button type="button" className="button button-ghost" onClick={onClose}>Cancelar</button><button className="button button-primary">Salvar conta</button></div>
  </form></Modal>;
}

function CardDialog({ card, onClose, onSave }: { card: Card | null; onClose: () => void; onSave: (card: Card) => void }) {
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
    onSave({ id: card?.id ?? crypto.randomUUID(), name: name.trim(), institution: institution.trim(), limitCents: cents, usedLimitCents: usedCents, closingDay: closing, dueDay: due, owner: "Pessoal" });
  };
  return <Modal title={card ? "Editar cartão" : "Cadastrar cartão"} onClose={onClose}><form className="dialog-form" onSubmit={submit}>
    <label className="field"><span>Nome do cartão</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Nubank" required /></label>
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
