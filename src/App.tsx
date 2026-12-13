import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  calculateAccountBalance,
  calculateMonth,
  detectReconciliationIssues,
  formatMoney,
  getWeddingProgress,
  initialData,
  isAppData,
  loadAppData,
  parseMoneyToCents,
  saveAppData,
  STORAGE_KEY
} from "./finance";
import type { Account, AppData, Card, DataConfidence, Entry, EntryStatus, FinancialGoal } from "./finance";
import { fetchDocument, login, logout, saveDocument, serverMode, ServerError } from "./serverStorage";

type Page = "overview" | "entries" | "accounts" | "cards" | "goals" | "projection" | "couple" | "reconciliation" | "categories";

const navigation: { id: Page; label: string; icon: string; group: string }[] = [
  { id: "overview", label: "Visão geral", icon: "◫", group: "VISÃO GERAL" },
  { id: "entries", label: "Movimentações", icon: "⇄", group: "MINHAS FINANÇAS" },
  { id: "accounts", label: "Contas bancárias", icon: "▣", group: "MINHAS FINANÇAS" },
  { id: "cards", label: "Cartões", icon: "▤", group: "MINHAS FINANÇAS" },
  { id: "goals", label: "Metas financeiras", icon: "◎", group: "PLANEJAMENTO" },
  { id: "projection", label: "Projeções", icon: "⌁", group: "PLANEJAMENTO" },
  { id: "couple", label: "Planejamento do casal", icon: "♡", group: "VIDA A DOIS" },
  { id: "reconciliation", label: "Conciliação", icon: "✓", group: "SISTEMA" },
  { id: "categories", label: "Categorias", icon: "☷", group: "SISTEMA" }
];

const confidenceLabels: Record<DataConfidence, string> = {
  confirmed: "Confirmado",
  estimated: "Estimado",
  pending: "Pendente",
  historical: "Histórico",
  simulated: "Simulado"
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

const emptyEntry = (): Entry => ({
  id: crypto.randomUUID(),
  date: localDateString(),
  kind: "expense",
  amountCents: 0,
  category: "Outros",
  description: "",
  account: "A confirmar",
  status: "planned",
  confidence: "confirmed",
  scope: "personal",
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
  const [entryModal, setEntryModal] = useState<Entry | null>(null);
  const [accountModal, setAccountModal] = useState<Account | null | undefined>(undefined);
  const [cardModal, setCardModal] = useState<Card | null | undefined>(undefined);
  const [search, setSearch] = useState("");
  const [mobileMenu, setMobileMenu] = useState(false);
  const [toast, setToast] = useState("");
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [version, setVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reloadCounter, setReloadCounter] = useState(0);

  useEffect(() => {
    if (serverMode) {
      let active = true;
      fetchDocument().then((document) => {
        if (!active) return;
        setData(document.data ?? structuredClone(initialData));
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
      setData(loadAppData(window.localStorage));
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
    if (!serverMode || !dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const pageInfo = navigation.find((item) => item.id === page)!;
  const alerts = detectReconciliationIssues(data?.entries ?? []);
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
    setData((current) => current ? updater(current) : current);
    if (serverMode) setDirty(true);
  };

  const persistServerData = async () => {
    setSaving(true);
    try {
      const newVersion = await saveDocument(data, version);
      setVersion(newVersion);
      setDirty(false);
      setStorageError("");
      setToast("Dados salvos no servidor.");
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Não foi possível salvar. Suas alterações permanecem nesta tela.");
    } finally {
      setSaving(false);
    }
  };

  const importFile = async (file: File) => {
    try {
      if (version !== 0 || dirty) throw new Error("A importação inicial exige um banco vazio e sem alterações locais pendentes. Exporte seus dados antes de prosseguir.");
      if (file.size > 2 * 1024 * 1024) throw new Error("O arquivo excede o limite de 2 MB.");
      const parsed: unknown = JSON.parse(await file.text());
      if (!isAppData(parsed)) throw new Error("Arquivo incompatível com o formato de dados do ACSALE.");
      if (!window.confirm("Importar esta cópia? Os dados serão exibidos para revisão; clique em Salvar no servidor para concluir.")) return;
      setData(parsed);
      setDirty(true);
      setStorageError("");
      setToast("Cópia carregada. Revise e salve no servidor.");
    } catch (error) {
      setStorageError(error instanceof Error ? error.message : "Não foi possível importar o arquivo.");
    }
  };

  const endSession = async () => {
    if (dirty && !window.confirm("Há alterações não salvas. Saindo agora, elas serão perdidas. Deseja continuar?")) return;
    try {
      await logout();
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
    setToast(serverMode ? "Movimentação alterada. Salve no servidor." : "Movimentação salva.");
  };

  const deleteEntry = (entry: Entry) => {
    if (!window.confirm(`Excluir "${entry.description}"? Esta ação não pode ser desfeita.`)) return;
    updateData((current) => ({ ...current, entries: current.entries.filter((item) => item.id !== entry.id) }));
    setToast(serverMode ? "Movimentação excluída. Salve no servidor." : "Movimentação excluída.");
  };

  const toggleEntryStatus = (entry: Entry) => {
    updateData((current) => ({
      ...current,
      entries: current.entries.map((item) => item.id === entry.id
        ? { ...item, status: item.status === "planned" ? "settled" : "planned" }
        : item)
    }));
    setToast(serverMode ? "Status alterado. Salve no servidor." : entry.status === "planned" ? "Movimentação marcada como realizada." : "Movimentação voltou para prevista.");
  };

  const saveAccount = (account: Account) => {
    updateData((current) => ({
      ...current,
      accounts: current.accounts.some((item) => item.id === account.id)
        ? current.accounts.map((item) => item.id === account.id ? account : item)
        : [...current.accounts, account]
    }));
    setAccountModal(undefined);
    setToast(serverMode ? "Conta alterada. Salve no servidor." : "Conta salva.");
  };

  const saveCard = (card: Card) => {
    updateData((current) => ({
      ...current,
      cards: current.cards.some((item) => item.id === card.id)
        ? current.cards.map((item) => item.id === card.id ? card : item)
        : [...current.cards, card]
    }));
    setCardModal(undefined);
    setToast(serverMode ? "Cartão alterado. Salve no servidor." : "Cartão salvo.");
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
                  {item.id === "reconciliation" && detectReconciliationIssues(data.entries).length > 0 && <span className="nav-badge">{detectReconciliationIssues(data.entries).length}</span>}
                </button>
              ))}
            </section>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="privacy-chip"><span>●</span><span>{serverMode ? "Sessão no servidor" : "Dados neste navegador"}</span></div>
          <div className="profile-button"><span className="profile-avatar">A</span><span><b>Perfil pessoal</b><small>{serverMode ? "Acesso autenticado" : "Modo local"}</small></span><span className="more">AC</span></div>
        </div>
      </aside>

      {mobileMenu && <button className="mobile-scrim" onClick={() => setMobileMenu(false)} aria-label="Fechar navegação" />}
      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left"><button className="mobile-menu icon-button" onClick={() => setMobileMenu(true)} aria-label="Abrir menu">☰</button><span className="breadcrumb">ACSALE <span>/</span> {pageInfo.label}</span></div>
          <div className="topbar-actions"><div className="save-status"><span>●</span> {serverMode ? dirty ? "Alterações não salvas" : version ? "Salvo no servidor" : "Banco vazio" : "Salvo localmente"}</div><div className="notification-wrap"><button className="icon-button notification-button" title="Central de alertas" aria-label="Abrir central de alertas" aria-expanded={notificationsOpen} onClick={() => setNotificationsOpen((open) => !open)}>♧{alerts.length > 0 && <i />}</button>{notificationsOpen && <div className="notification-popover"><div className="notification-heading"><b>Central de alertas</b><button onClick={() => setNotificationsOpen(false)} aria-label="Fechar alertas">×</button></div>{alerts.length ? alerts.map((alert) => <button className="notification-item" key={alert.id} onClick={() => { setPage("reconciliation"); setNotificationsOpen(false); }}><span className={alert.severity === "warning" ? "notification-warning" : "notification-info"}>{alert.severity === "warning" ? "!" : "i"}</span><span><b>{alert.title}</b><small>{alert.detail}</small></span></button>) : <p className="notification-empty">Nenhum alerta no momento.</p>}</div>}</div><span className="top-avatar">A</span></div>
        </header>
        {storageError && <div className="storage-warning" role="alert"><strong>Problema de persistência</strong><span>{storageError}</span></div>}
        <div className="storage-toolbar">
          <button className="button button-outline button-small" onClick={() => downloadData(data)}>Exportar cópia</button>
          {serverMode && version === 0 && <label className="button button-outline button-small file-button">Importar cópia<input type="file" accept=".json,application/json" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void importFile(file); }} /></label>}
          {serverMode && <button className="button button-primary button-small" disabled={!dirty || saving} onClick={() => void persistServerData()}>{saving ? "Salvando..." : "Salvar no servidor"}</button>}
          {serverMode && <button className="button button-ghost button-small" onClick={() => void endSession()}>Sair</button>}
          {serverMode && dirty && <span className="unsaved-label">Alterações não salvas no servidor</span>}
        </div>
        <div className="page-content">
          <div className="page-heading">
            <div><p className="eyebrow">{pageInfo.group}</p><h1>{pageInfo.label}</h1><p className="page-subtitle">{pageSubtitle(page)}</p></div>
            <div className="heading-actions">
              <label className="month-picker"><span>Período</span><input type="month" value={month} onChange={(event) => setMonth(event.target.value)} /></label>
              <button className="button button-primary" onClick={() => setEntryModal(emptyEntry())}><span className="plus">+</span> Nova movimentação</button>
            </div>
          </div>
          {page === "overview" && <Dashboard data={data} month={month} onNavigate={setPage} onAdd={() => setEntryModal(emptyEntry())} />}
          {page === "entries" && <EntriesPage entries={monthEntries} month={month} search={search} onSearch={setSearch} onEdit={setEntryModal} onDelete={deleteEntry} onToggle={toggleEntryStatus} onAdd={() => setEntryModal(emptyEntry())} />}
          {page === "accounts" && <AccountsPage data={data} onAdd={() => setAccountModal(null)} onEdit={setAccountModal} onDelete={(account) => {
            if (!window.confirm(`Excluir a conta "${account.name}"?`)) return;
            updateData((current) => ({ ...current, accounts: current.accounts.filter((item) => item.id !== account.id) }));
          }} />}
          {page === "cards" && <CardsPage cards={data.cards} entries={data.entries} onAdd={() => setCardModal(null)} onEdit={setCardModal} onDelete={(card) => {
            if (!window.confirm(`Excluir o cartão "${card.name}"?`)) return;
            updateData((current) => ({ ...current, cards: current.cards.filter((item) => item.id !== card.id) }));
          }} />}
          {page === "goals" && <GoalsPage data={data} onSave={(goals, confirmed) => updateData((current) => ({ ...current, goals, weddingAmountConfirmed: confirmed }))} />}
          {page === "projection" && <ProjectionPage entries={data.entries} month={month} />}
          {page === "couple" && <CouplePlanner />}
          {page === "reconciliation" && <ReconciliationPage entries={data.entries} onNavigate={setPage} />}
          {page === "categories" && <CategoriesPage categories={data.categories} onSave={(categories) => updateData((current) => ({ ...current, categories }))} />}
        </div>
      </main>
      {entryModal && <EntryDialog entry={entryModal} categories={data.categories} accounts={[...data.accounts.map((account) => account.name), ...data.cards.map((card) => card.name), "A confirmar"]} onClose={() => setEntryModal(null)} onSave={saveEntry} />}
      {accountModal !== undefined && <AccountDialog account={accountModal} onClose={() => setAccountModal(undefined)} onSave={saveAccount} />}
      {cardModal !== undefined && <CardDialog card={cardModal} onClose={() => setCardModal(undefined)} onSave={saveCard} />}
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
    reconciliation: "Revise pendências e divergências antes de consolidar os números.",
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

function Dashboard({ data, month, onNavigate, onAdd }: { data: AppData; month: string; onNavigate: (page: Page) => void; onAdd: () => void }) {
  const totals = calculateMonth(data.entries, month);
  const goal = data.goals.find((item) => item.id === "wedding")!;
  const wedding = getWeddingProgress(goal, data.weddingAmountConfirmed);
  const upcoming = data.entries.filter((entry) => entry.date.startsWith(month) && entry.status === "planned").sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5);
  const issues = detectReconciliationIssues(data.entries);
  const monthlyBars = previousMonths(month, 6).map((key) => ({ month: key, ...calculateMonth(data.entries, key) }));
  const maxBar = Math.max(1, ...monthlyBars.flatMap((item) => [item.settledIncome + item.plannedIncome, item.settledExpense + item.plannedExpense]));

  return (
    <div className="dashboard-grid">
      <section className="welcome-card">
        <div className="welcome-copy"><div className="welcome-tag"><span>✦</span> SEU RESUMO FINANCEIRO</div><h2>Organize hoje.<br /><em>Planeje com confiança.</em></h2><p>Valores previstos e saldos conhecidos ficam separados para você tomar decisões com clareza.</p><button className="button button-light" onClick={onAdd}>Registrar movimentação <span>→</span></button></div>
        <div className="welcome-art" aria-hidden="true"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="art-card"><span>Saldo conciliado</span><b>{data.accounts.length && data.accounts.every((item) => calculateAccountBalance(item, data.entries) !== null) ? formatMoney(data.accounts.reduce((sum, account) => sum + (calculateAccountBalance(account, data.entries) ?? 0), 0)) : "A informar"}</b><small><i /> {serverMode ? "armazenamento no servidor" : "armazenado neste navegador"}</small></div><div className="art-dot dot-one" /><div className="art-dot dot-two" /></div>
      </section>

      <section className="metric-grid">
        <MetricCard title="Receitas realizadas" value={formatMoney(totals.settledIncome)} detail={`${formatMoney(totals.plannedIncome)} previstas`} icon="↙" tone="green" />
        <MetricCard title="Despesas realizadas" value={formatMoney(totals.settledExpense)} detail={`${formatMoney(totals.plannedExpense)} previstas`} icon="↗" tone="coral" />
        <MetricCard title="Resultado realizado" value={formatMoney(totals.actualNet)} detail={`Projeção do mês ${formatMoney(totals.projectedNet)}`} icon="◈" tone={totals.actualNet >= 0 ? "blue" : "coral"} />
        <MetricCard title="Saldo disponível" value="A conciliar" detail="Cadastre uma conta e saldo-base" icon="▣" tone="purple" />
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
        <div className="balance-unknown"><span>—</span><b>Saldo-base não cadastrado</b><small>Não presumimos seus saldos atuais.</small></div>
        <button className="button button-outline full-button" onClick={() => onNavigate("accounts")}>Cadastrar contas</button>
      </section>

      {issues.length > 0 && <button className="reconciliation-callout" onClick={() => onNavigate("reconciliation")}><span className="callout-icon">!</span><span><b>{issues.length} ponto(s) para conciliar</b><small>Revise referências e lançamentos antes de confiar nos totais.</small></span><span className="callout-arrow">→</span></button>}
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

function EntriesPage({ entries, month, search, onSearch, onEdit, onDelete, onToggle, onAdd }: {
  entries: Entry[]; month: string; search: string; onSearch: (value: string) => void;
  onEdit: (entry: Entry) => void; onDelete: (entry: Entry) => void; onToggle: (entry: Entry) => void; onAdd: () => void;
}) {
  const total = calculateMonth(entries, month);
  return <div className="content-stack">
    <div className="summary-strip"><span>{monthLabel(month)}</span><b>{entries.length} lançamentos</b><span className="summary-spacer" /><span>Previsto <b className="negative">{formatMoney(total.plannedExpense)}</b></span><span>Realizado <b>{formatMoney(total.settledIncome - total.settledExpense)}</b></span></div>
    <section className="panel table-panel">
      <div className="table-toolbar"><div><h3>Lançamentos</h3><p>Valores planejados não alteram o saldo realizado.</p></div><div className="toolbar-actions"><label className="search-field"><span>⌕</span><input placeholder="Buscar lançamento..." value={search} onChange={(event) => onSearch(event.target.value)} /></label><button className="button button-primary button-small" onClick={onAdd}>+ Adicionar</button></div></div>
      {entries.length ? <div className="table-scroll"><table><thead><tr><th>LANÇAMENTO</th><th>DATA</th><th>CONTA / CARTÃO</th><th>CONFIANÇA</th><th>STATUS</th><th className="align-right">VALOR</th><th /></tr></thead><tbody>
        {entries.map((entry) => <tr key={entry.id}><td><div className="entry-cell"><span className={`entry-type ${entry.kind}`}>{entry.kind === "income" ? "↓" : "↑"}</span><span><b>{entry.description}</b><small>{entry.category}{entry.note ? ` · ${entry.note}` : ""}</small></span></div></td><td>{shortDate(entry.date)}</td><td>{entry.account}</td><td><span className={`confidence-pill ${entry.confidence}`}>{confidenceLabels[entry.confidence]}</span></td><td><button className={`status-pill ${entry.status}`} onClick={() => onToggle(entry)} title="Clique para alternar o status">{entry.status === "settled" ? entry.kind === "income" ? "Recebido" : "Pago" : "Previsto"}</button></td><td className={`align-right amount ${entry.kind === "income" ? "positive" : ""}`}>{entry.kind === "expense" ? "−" : "+"}{formatMoney(entry.amountCents)}</td><td><div className="row-actions"><button title="Editar" onClick={() => onEdit(entry)}>✎</button><button title="Excluir" onClick={() => onDelete(entry)}>×</button></div></td></tr>)}
      </tbody></table></div> : <EmptyState title="Nenhum lançamento encontrado" detail="Experimente outro período ou registre uma movimentação." action={<button className="button button-primary" onClick={onAdd}>Nova movimentação</button>} />}
    </section>
    <div className="inline-notice"><span>ⓘ</span> Confira os dados pendentes antes de consolidar os valores.</div>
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
    <div className="inline-notice"><span>ⓘ</span> Limites, fechamento e vencimento não foram presumidos. Este módulo registra cartões e compromissos; compras parceladas e conciliação de faturas ainda precisam ser configuradas.</div>
    <section className="panel"><div className="panel-heading section-heading"><div><h3>Cartões cadastrados</h3><p>Faturas registradas não devem duplicar compras individuais.</p></div><button className="button button-primary button-small" onClick={onAdd}>+ Novo cartão</button></div>
      {cards.length ? <div className="entity-grid">{cards.map((card) => {
        const bills = entries.filter((entry) => entry.account === card.name && entry.kind === "expense" && entry.status === "planned");
        return <article className="entity-card card-entity" key={card.id}><div className="entity-top"><span className="entity-icon card-icon">▤</span><button className="row-menu" onClick={() => onEdit(card)}>✎</button></div><b>{card.name}</b><span className="entity-subtitle">{card.institution || "Instituição não informada"}</span><div className="card-limit"><span>Limite configurado</span><strong>{formatMoney(card.limitCents)}</strong></div><div className="card-limit"><span>Vencimento</span><strong>{card.dueDay ? `Dia ${card.dueDay}` : "A informar"}</strong></div><span className="entity-foot">{bills.length} compromisso(s) previsto(s) associados</span><button className="delete-link" onClick={() => onDelete(card)}>Remover cartão</button></article>;
      })}</div> : <EmptyState title="Nenhum cartão cadastrado" detail="Adicione cartões sem limite ou datas inventadas. Associe faturas após conferir os valores." action={<button className="button button-primary" onClick={onAdd}>Cadastrar cartão</button>} />}
    </section>
  </div>;
}

function GoalsPage({ data, onSave }: { data: AppData; onSave: (goals: FinancialGoal[], confirmed: boolean) => void }) {
  const [goals, setGoals] = useState(data.goals);
  const [weddingConfirmed, setWeddingConfirmed] = useState(data.weddingAmountConfirmed);
  const [weddingAmount, setWeddingAmount] = useState(((data.goals.find((goal) => goal.id === "wedding")?.currentCents ?? 0) / 100).toFixed(2).replace(".", ","));
  const [targetAmount, setTargetAmount] = useState(((data.goals.find((goal) => goal.id === "wedding")?.targetCents ?? 0) / 100).toFixed(2).replace(".", ","));
  const [contributionAmount, setContributionAmount] = useState(((data.goals.find((goal) => goal.id === "wedding")?.monthlyContributionCents ?? 0) / 100).toFixed(2).replace(".", ","));
  const [error, setError] = useState("");
  const wedding = goals.find((goal) => goal.id === "wedding")!;
  const progress = getWeddingProgress(wedding, weddingConfirmed);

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
  return <div className="content-stack">
    <section className="goal-feature panel">
      <div className="goal-feature-head"><div className="goal-medal">♡</div><div><span className="priority-label">PRIORIDADE MÁXIMA</span><h2>{wedding.name}</h2><p>Projeções não são dinheiro disponível.</p></div></div>
      <div className="goal-feature-stats">
        <div><span>Meta</span><strong>{formatMoney(wedding.targetCents)}</strong></div>
        <div><span>Acumulado confirmado</span><strong>{weddingConfirmed ? formatMoney(wedding.currentCents) : "Não informado"}</strong></div>
        <div><span>Falta para a meta</span><strong>{weddingConfirmed ? formatMoney(progress.remainingCents) : "A conciliar"}</strong></div>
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
      {error && <p className="form-error" role="alert">{error}</p>}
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
  return <div className="content-stack">
    <div className="inline-notice"><span>ⓘ</span> Projeção estimada com lançamentos cadastrados. Não inclui recorrências futuras, juros ou rentabilidade presumida.</div>
    <section className="panel"><div className="panel-heading section-heading"><div><h3>Fluxo de caixa previsto</h3><p>Somente lançamentos futuros cadastrados, sem extrapolar valores automaticamente.</p></div><label className="select-field">Horizonte<select value={months} onChange={(event) => setMonths(Number(event.target.value))}><option value={3}>3 meses</option><option value={6}>6 meses</option><option value={12}>12 meses</option><option value={24}>24 meses</option><option value={36}>36 meses</option></select></label></div>
      <div className="projection-list">{projection.map((item) => <div className="projection-row" key={item.key}><div className="projection-month"><span className="projection-dot" /><b>{monthLabel(item.key)}</b></div><span>Entradas previstas <b className="positive">{formatMoney(item.plannedIncome)}</b></span><span>Saídas previstas <b className="negative">{formatMoney(item.plannedExpense)}</b></span><span>Resultado previsto <b className={item.projectedNet >= 0 ? "positive" : "negative"}>{formatMoney(item.projectedNet)}</b></span><span className="projection-state">{item.plannedIncome || item.plannedExpense ? "Com dados" : "Sem dados"}</span></div>)}</div>
    </section>
    <section className="scenario-grid"><article className="scenario-card"><span className="scenario-symbol">↗</span><h3>Cenário conservador</h3><p>Cadastre suas premissas antes de interpretar este cenário. Valores não confirmados não são garantidos.</p><span className="scenario-badge">Aguardando premissas</span></article><article className="scenario-card"><span className="scenario-symbol base-symbol">◈</span><h3>Cenário base</h3><p>Utiliza apenas valores previstos que você cadastrou no período selecionado.</p><span className="scenario-badge">Estimativa</span></article><article className="scenario-card"><span className="scenario-symbol optimistic-symbol">✦</span><h3>Cenário otimista</h3><p>Configure receitas e despesas hipotéticas sem alterar os seus lançamentos reais.</p><span className="scenario-badge">Simulação</span></article></section>
  </div>;
}

function CouplePlanner() {
  const [incomeOne, setIncomeOne] = useState("");
  const [incomeTwo, setIncomeTwo] = useState("");
  const [essentials, setEssentials] = useState("");
  const [saving, setSaving] = useState("");
  const [leisure, setLeisure] = useState("");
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
          <label className="field"><span>Renda mensal — participante 1</span><input value={incomeOne} onChange={(event) => setIncomeOne(event.target.value)} inputMode="decimal" placeholder="Não informado" /></label>
          <label className="field"><span>Renda mensal — participante 2</span><input value={incomeTwo} onChange={(event) => setIncomeTwo(event.target.value)} inputMode="decimal" placeholder="Não informado" /></label>
          <label className="field"><span>Despesas compartilhadas</span><input value={essentials} onChange={(event) => setEssentials(event.target.value)} inputMode="decimal" placeholder="R$ 0,00" /></label>
          <label className="field"><span>Metas e investimentos</span><input value={saving} onChange={(event) => setSaving(event.target.value)} inputMode="decimal" placeholder="R$ 0,00" /></label>
          <label className="field"><span>Lazer compartilhado</span><input value={leisure} onChange={(event) => setLeisure(event.target.value)} inputMode="decimal" placeholder="R$ 0,00" /></label>
        </div>
        <div className="formula-note">Saldo distribuível = renda informada − despesas − metas − lazer.</div>
      </section>
      <section className="panel couple-results"><div className="panel-heading"><div><h3>Resumo simulado</h3><p>Valores não persistidos nem transferidos.</p></div><span className="simulation-tag">SIMULAÇÃO</span></div>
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

function ReconciliationPage({ entries, onNavigate }: { entries: Entry[]; onNavigate: (page: Page) => void }) {
  const issues = detectReconciliationIssues(entries);
  const pending = entries.filter((entry) => entry.confidence === "pending");
  return <div className="content-stack">
    <div className="reconciliation-summary"><div className="recon-symbol">✓</div><div><h2>Conciliação antes da consolidação</h2><p>Revise dados em aberto. “Pendente” é confiança do dado, independente de estar pago ou não.</p></div><strong>{issues.length} alertas</strong></div>
    <div className="reconciliation-list">{issues.length ? issues.map((issue) => <article className={`recon-issue ${issue.severity}`} key={issue.id}><span className="issue-mark">{issue.severity === "warning" ? "!" : "i"}</span><div><b>{issue.title}</b><p>{issue.detail}</p></div><button className="text-button" onClick={() => onNavigate("entries")}>Revisar <span>→</span></button></article>) : <EmptyState title="Nenhuma divergência detectada" detail="Isso não substitui a conferência de extratos e comprovantes." />}
    </div>
    <section className="panel"><div className="panel-heading"><div><h3>Itens pendentes de confirmação</h3><p>{pending.length} item(ns) precisam de revisão</p></div><button className="button button-outline button-small" onClick={() => onNavigate("entries")}>Abrir lançamentos</button></div>
      {pending.length ? <div className="pending-list">{pending.map((entry) => <div className="pending-row" key={entry.id}><span className="pending-dot" /><span><b>{entry.description}</b><small>{shortDate(entry.date)} · {entry.note}</small></span><strong>{formatMoney(entry.amountCents)}</strong></div>)}</div> : <EmptyState title="Sem itens pendentes" detail="Novos dados incertos aparecerão aqui." />}
    </section>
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
      <label className="field"><span>Observação <small>Opcional</small></span><textarea rows={2} value={draft.note} onChange={(event) => update("note", event.target.value)} placeholder="Detalhes ou referência para conciliação" /></label>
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
    if (balanceCents !== null && !balanceDate) { setError("Informe a data-base para conciliar este saldo."); return; }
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
  const [closingDay, setClosingDay] = useState(card?.closingDay?.toString() ?? "");
  const [dueDay, setDueDay] = useState(card?.dueDay?.toString() ?? "");
  const [error, setError] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const cents = limit.trim() ? parseMoneyToCents(limit) : null;
    if (cents === null && limit.trim()) { setError("Informe um limite válido ou deixe o campo vazio."); return; }
    if (cents !== null && cents < 0) { setError("O limite não pode ser negativo."); return; }
    const closing = closingDay ? Number(closingDay) : null;
    const due = dueDay ? Number(dueDay) : null;
    if ((closing !== null && (!Number.isInteger(closing) || closing < 1 || closing > 31)) || (due !== null && (!Number.isInteger(due) || due < 1 || due > 31))) {
      setError("Os dias de fechamento e vencimento devem estar entre 1 e 31.");
      return;
    }
    onSave({ id: card?.id ?? crypto.randomUUID(), name: name.trim(), institution: institution.trim(), limitCents: cents, closingDay: closing, dueDay: due, owner: "Pessoal" });
  };
  return <Modal title={card ? "Editar cartão" : "Cadastrar cartão"} onClose={onClose}><form className="dialog-form" onSubmit={submit}>
    <label className="field"><span>Nome do cartão</span><input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="Ex.: Nubank" required /></label>
    <label className="field"><span>Instituição</span><input value={institution} onChange={(event) => setInstitution(event.target.value)} placeholder="Opcional" /></label>
    <div className="form-two"><label className="field"><span>Limite <small>Opcional</small></span><div className="money-input"><span>R$</span><input value={limit} onChange={(event) => setLimit(event.target.value)} inputMode="decimal" placeholder="Não informado" /></div></label><label className="field"><span>Dia de fechamento</span><input type="number" min="1" max="31" value={closingDay} onChange={(event) => setClosingDay(event.target.value)} placeholder="Opcional" /></label></div>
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
