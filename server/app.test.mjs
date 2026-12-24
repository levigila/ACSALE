import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import session from "express-session";
import request from "supertest";
import bcrypt from "bcryptjs";
import { generateVAPIDKeys } from "web-push";
import { newDb } from "pg-mem";
import { createApp } from "./app.mjs";
import { createRepository, initializeDatabase } from "./repository.mjs";
import { initialData } from "../src/finance";

const origin = "http://localhost:3000";
const password = "test-password-not-real";
let app;
let repository;
let pool;

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  const db = newDb();
  const adapter = db.adapters.createPg();
  pool = new adapter.Pool();
  await initializeDatabase(pool);
  repository = createRepository(pool);
  app = createApp({
    repository,
    sessionStore: new session.MemoryStore(),
    username: "test-user",
    passwordHash: await bcrypt.hash(password, 4),
    sessionSecret: "test-secret-that-is-long-enough-for-session",
    publicOrigin: origin,
    production: false,
    distPath: process.cwd(),
    morphApiKey: "test-morph-key",
    alertsJobSecret: "test-alert-job-secret"
  });
});

async function login(agent) {
  return agent.post("/api/login").set("Origin", origin).send({ username: "test-user", password });
}

function dateOffsetFromRecifeToday(offset) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Recife",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const value = (type) => parts.find((part) => part.type === type)?.value;
  const today = `${value("year")}-${value("month")}-${value("day")}`;
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

describe("authenticated financial storage", () => {
  it("orders a chat turn consistently even when both messages have the same timestamp", async () => {
    await repository.appendAssistantTurn("Pergunta", "Resposta", []);
    await pool.query("UPDATE financial_chat_message SET created_at = $1", ["2026-12-18T12:00:00Z"]);
    const messages = await repository.listAssistantMessages();
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(messages.map((message) => message.content)).toEqual(["Pergunta", "Resposta"]);
    const latest = await repository.listAssistantMessages(1);
    expect(latest[0].content).toBe("Resposta");
  });

  it("denies unauthenticated access and rejects a different origin", async () => {
    expect((await request(app).get("/api/data")).status).toBe(401);
    expect((await request(app).post("/api/insights").set("Origin", origin).send({})).status).toBe(401);
    expect((await request(app).get("/api/assistant/messages")).status).toBe(401);
    expect((await request(app).delete("/api/assistant/messages").set("Origin", origin).send({})).status).toBe(401);
    expect((await request(app).post("/api/password").set("Origin", origin).send({
      currentPassword: password,
      newPassword: "new-secure-password-2026"
    })).status).toBe(401);
    const response = await request(app).post("/api/login").set("Origin", "https://invalid.example").send({ username: "test-user", password });
    expect(response.status).toBe(403);
  });

  it("rejects incorrect credentials and sets an HttpOnly SameSite cookie on login", async () => {
    const agent = request.agent(app);
    expect((await agent.post("/api/login").set("Origin", origin).send({ username: "test-user", password: "wrong" })).status).toBe(401);
    const response = await login(agent);
    expect(response.status).toBe(200);
    expect(response.headers["set-cookie"][0]).toContain("HttpOnly");
    expect(response.headers["set-cookie"][0]).toContain("SameSite=Strict");
  });

  it("saves, retrieves and rejects stale versions without modifying stored data", async () => {
    const agent = request.agent(app);
    await login(agent);
    expect((await agent.get("/api/data")).body).toEqual({ version: 0, data: null });
    const data = structuredClone(initialData);
    data.cards.push({
      id: "test-card",
      name: "Cartão teste",
      institution: "Banco",
      limitCents: 100000,
      usedLimitCents: 25000,
      closingDay: null,
      dueDay: null,
      owner: "Pessoal"
    });

    data.couple = { incomeOne: "1000,00", incomeTwo: "", essentials: "", saving: "", leisure: "" };
    data.entries = ["personal", "partner", "shared"].map((scope, index) => ({
      id: `entry-${scope}`,
      date: "2026-12-15",
      kind: "income",
      amountCents: 10000 * (index + 1),
      category: "Salário",
      description: `Entrada ${scope}`,
      account: "A confirmar",
      status: "settled",
      confidence: "confirmed",
      scope,
      note: "",
      ...(index === 0 ? { paymentDate: "2026-12-14" } : {})
    }));
    const first = await agent.put("/api/data").set("Origin", origin).send({ version: 0, data });
    expect(first.body).toEqual({ version: 1 });
    const second = await agent.put("/api/data").set("Origin", origin).send({ version: 1, data: { ...data, categories: ["Nova"] } });
    expect(second.body).toEqual({ version: 2 });
    const conflict = await agent.put("/api/data").set("Origin", origin).send({ version: 1, data });
    expect(conflict.status).toBe(409);
    const stored = await agent.get("/api/data");
    expect(stored.body.version).toBe(2);
    expect(stored.body.data.categories).toEqual(["Nova"]);
    expect(stored.body.data.cards[0].usedLimitCents).toBe(25000);
    expect(stored.body.data.couple.incomeOne).toBe("1000,00");
    expect(stored.body.data.entries.map((entry) => entry.scope)).toEqual(["personal", "partner", "shared"]);
    expect(stored.body.data.entries[0].paymentDate).toBe("2026-12-14");
    expect(stored.headers["cache-control"]).toContain("no-store");
    expect((await agent.put("/api/data").set("Origin", origin).send({ version: 0, data })).status).toBe(409);
  });

  it("persists the couple distribution without creating financial movements", async () => {
    const agent = request.agent(app);
    await login(agent);
    const data = structuredClone(initialData);
    data.couple = {
      incomeOne: "1000,00", incomeTwo: "500,00", essentials: "510,00", saving: "495,00", leisure: "110,00",
      distribution: {
        method: "custom", essentialBase: "400,00",
        percentages: { reserve: 20, investments: 15, goals: 10, leisure: 10, variable: 10, individual: 35 },
        applied: {
          essentialCents: 40000,
          amounts: { reserve: 22000, investments: 16500, goals: 11000, leisure: 11000, variable: 11000, individual: 38500 }
        }
      }
    };
    const saved = await agent.put("/api/data").set("Origin", origin).send({ version: 0, data });
    expect(saved.status).toBe(200);
    const stored = (await agent.get("/api/data")).body.data;
    expect(stored.couple).toEqual(data.couple);
    expect(stored.entries).toEqual([]);
    expect(stored.transfers).toEqual([]);
    expect(stored.goals).toEqual(data.goals);
  });

  it("recalculates due notifications when a movement's due date changes", async () => {
    const agent = request.agent(app);
    await login(agent);
    const data = structuredClone(initialData);
    data.entries = [{
      id: "edited-due",
      date: dateOffsetFromRecifeToday(3),
      kind: "expense",
      amountCents: 12500,
      category: data.categories[0],
      description: "Conta editada",
      account: "A confirmar",
      status: "planned",
      confidence: "confirmed",
      scope: "personal",
      note: ""
    }];

    const firstSave = await agent.put("/api/data").set("Origin", origin).send({ version: 0, data });
    expect(firstSave.status).toBe(200);
    let notifications = (await agent.get("/api/notifications")).body.notifications;
    expect(notifications.map((item) => item.alertKey)).toContain("due:edited-due:3");

    data.entries[0].date = dateOffsetFromRecifeToday(1);
    const secondSave = await agent.put("/api/data").set("Origin", origin).send({ version: 1, data });
    expect(secondSave.status).toBe(200);
    notifications = (await agent.get("/api/notifications")).body.notifications;
    expect(notifications.map((item) => item.alertKey)).not.toContain("due:edited-due:3");
    expect(notifications.find((item) => item.alertKey === "due:edited-due:1").body).toContain(data.entries[0].date);
  });

  it("restricts changed benefit-account activity without invalidating historical entries", async () => {
    const agent = request.agent(app);
    await login(agent);
    const data = structuredClone(initialData);
    data.categories = [...new Set([...data.categories, "Alimentação", "Outros"])];
    data.accounts = [
      {
        id: "alelo", scope: "personal", name: "Alelo", institution: "Alelo",
        type: "Conta de benefício", openingBalanceCents: 50000, balanceDate: "2026-12-10",
        owner: "Pessoal", isMealBenefit: true, isEmergencyReserve: false,
        notificationsEnabled: true, reminderDays: [7, 3, 1, 0]
      },
      {
        id: "checking", scope: "personal", name: "Conta", institution: "Banco",
        type: "Conta corrente", openingBalanceCents: 50000, balanceDate: "2026-12-10",
        owner: "Pessoal", isEmergencyReserve: false, notificationsEnabled: true,
        reminderDays: [7, 3, 1, 0]
      }
    ];
    data.entries = [{
      id: "historic-alelo",
      date: "2026-12-10",
      kind: "expense",
      amountCents: 1000,
      category: "Outros",
      description: "Compra antiga",
      account: "Alelo",
      status: "settled",
      confidence: "confirmed",
      scope: "personal",
      note: ""
    }];
    data.transfers = [];

    const firstSave = await agent.put("/api/data").set("Origin", origin).send({ version: 0, data });
    expect(firstSave.status).toBe(200);

    data.entries[0].description = "Edição de compra antiga";
    const invalidEntry = await agent.put("/api/data").set("Origin", origin).send({ version: 1, data });
    expect(invalidEntry.status).toBe(400);

    data.entries[0].category = "Alimentação";
    const validEntry = await agent.put("/api/data").set("Origin", origin).send({ version: 1, data });
    expect(validEntry.status).toBe(200);

    data.transfers = [{
      id: "alelo-transfer",
      date: "2026-12-15",
      amountCents: 1000,
      fromAccount: "Alelo",
      toAccount: "Conta",
      status: "settled",
      scope: "personal",
      description: "Transferência indevida"
    }];
    const invalidTransfer = await agent.put("/api/data").set("Origin", origin).send({ version: 2, data });
    expect(invalidTransfer.status).toBe(400);
  });

  it("clears chat history and pending proposals without changing financial data", async () => {
    const data = structuredClone(initialData);
    data.entries.push({
      id: "preserved-entry",
      date: "2026-12-15",
      kind: "income",
      amountCents: 50000,
      category: "Salário",
      description: "Entrada preservada",
      account: "A confirmar",
      status: "settled",
      confidence: "confirmed",
      scope: "personal",
      note: ""
    });
    expect(await repository.write(0, data)).toBe(1);
    const [proposalId] = await repository.appendAssistantTurn(
      "Registrar uma saída",
      "Preparei uma proposta.",
      [{ type: "entry", kind: "expense", amountCents: 1000 }]
    );
    const agent = request.agent(app);
    await login(agent);

    const cleared = await agent.delete("/api/assistant/messages").set("Origin", origin).send({});
    expect(cleared.status).toBe(200);
    expect(cleared.body).toEqual({ cleared: true });
    expect((await agent.get("/api/assistant/messages")).body.messages).toEqual([]);
    expect(await repository.getAssistantProposal(proposalId)).toBeNull();
    expect((await repository.read()).data.entries).toEqual(data.entries);
  });

  it("generates insights from validated aggregate data without sending transaction details", async () => {
    const fetchMock = vi.fn(async (_url, _options) => new Response(JSON.stringify({
      choices: [{ message: { content: "Seu fluxo realizado foi equilibrado; avalie o aporte necessário para a meta." } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const agent = request.agent(app);
    await login(agent);
    const summary = {
      period: "2026-12",
      settledIncomeCents: 150000,
      settledExpenseCents: 90000,
      plannedIncomeCents: 0,
      plannedExpenseCents: 12000,
      goals: [{
        targetCents: 500000,
        currentCents: 100000,
        monthlyContributionCents: 20000,
        monthsRemaining: 12,
        requiredMonthlyCents: 33334
      }]
    };

    const response = await agent.post("/api/insights").set("Origin", origin).send(summary);
    expect(response.status).toBe(200);
    expect(response.body.insight).toContain("fluxo realizado");
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.morphllm.com/v1/chat/completions");
    expect(options.headers.Authorization).toMatch(/^Bearer /);
    const prompt = JSON.parse(options.body);
    expect(prompt.model).toBe("morph-dsv41flash-1214");
    expect(prompt.reasoning_effort).toBe("none");
    expect(prompt.messages[1].content).toContain('"settledIncomeCents":150000');
    expect(prompt.messages[1].content).not.toContain("description");
    expect(prompt.messages[1].content).not.toContain("account");
  });

  it("extracts insight text when the model returns content blocks", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: [{ type: "text", text: "Primeira observação." }, { type: "text", text: "Acompanhe a meta." }] } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const response = await agent.post("/api/insights").set("Origin", origin).send({
      period: "2026-12",
      settledIncomeCents: 0,
      settledExpenseCents: 0,
      plannedIncomeCents: 0,
      plannedExpenseCents: 0,
      goals: []
    });
    expect(response.status).toBe(200);
    expect(response.body.insight).toBe("Primeira observação.\nAcompanhe a meta.");
  });

  it("persists chat, requires explicit confirmation, audits the entry, and supports undo", async () => {
    const data = structuredClone(initialData);
    data.accounts.push({
      id: "checking",
      name: "Conta principal",
      institution: "Banco",
      type: "Corrente",
      openingBalanceCents: null,
      balanceDate: "",
      owner: "Pessoal"
    });
    expect(await repository.write(0, data)).toBe(1);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a proposta para registrar o pagamento.",
        proposal: {
          kind: "expense",
          amountCents: 55968,
          category: "Educação",
          description: "Pós-graduação",
          account: "Conta principal",
          date: "2026-12-15",
          status: "settled",
          scope: "personal"
        }
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const agent = request.agent(app);
    await login(agent);

    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Paguei R$ 559,68 da pós na Conta principal hoje",
      localDate: "2026-12-15"
    });
    expect(sent.status).toBe(200);
    expect(sent.body.proposalIds).toHaveLength(1);
    expect((await repository.read()).data.entries).toHaveLength(0);
    const history = await agent.get("/api/assistant/messages");
    expect(history.status).toBe(200);
    expect(history.body.messages).toHaveLength(2);
    expect(history.body.messages[1].proposals[0].proposalStatus).toBe("pending");

    const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.confirmed).toBe(true);
    const stored = await repository.read();
    expect(stored.version).toBe(2);
    expect(stored.data.entries).toHaveLength(1);
    expect(stored.data.entries[0]).toMatchObject({
      kind: "expense",
      amountCents: 55968,
      category: "Educação",
      account: "Conta principal",
      date: "2026-12-15",
      status: "settled",
      confidence: "confirmed"
    });

    const undone = await agent.post(`/api/assistant/audits/${confirmed.body.auditId}/undo`).set("Origin", origin).send({});
    expect(undone.status).toBe(200);
    expect((await repository.read()).data.entries).toHaveLength(0);
    const updatedHistory = (await agent.get("/api/assistant/messages")).body.messages;
    expect(updatedHistory[1].proposals[0].proposalStatus).toBe("undone");
    expect(updatedHistory[1].proposals[0].auditActor).toBe("test-user");
    expect(updatedHistory[1].proposals[0].auditAfter.amountCents).toBe(55968);
    expect(updatedHistory[1].proposals[0].undoneAt).toBeTruthy();
  });

    it("previews, confirms and undoes a movement edit while refreshing due alerts", async () => {
      const data = structuredClone(initialData);
      const oldDate = dateOffsetFromRecifeToday(3);
      const newDate = dateOffsetFromRecifeToday(1);
      data.entries = [{
        id: "edit-entry", date: oldDate, kind: "expense", amountCents: 12500,
        category: data.categories[0], description: "Conta editada", account: "A confirmar",
        status: "planned", confidence: "confirmed", scope: "personal", note: ""
      }];
      const agent = request.agent(app);
      await login(agent);
      expect((await agent.put("/api/data").set("Origin", origin).send({ version: 0, data })).status).toBe(200);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Preparei a edição.",
          proposals: [{ type: "entry_update", entryId: "edit-entry", changes: { date: newDate } }]
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } })));
      const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
        message: `Altere o vencimento de Conta editada para ${newDate}.`,
        localDate: dateOffsetFromRecifeToday(0), scope: "personal"
      });
      expect(sent.status).toBe(200);
      expect(sent.body.proposalIds).toHaveLength(1);
      const history = (await agent.get("/api/assistant/messages")).body.messages;
      expect(history[1].proposals[0].proposal).toMatchObject({
        before: { date: oldDate, description: "Conta editada" },
        changes: { date: newDate }, documentVersion: 1
      });
      expect((await repository.read()).data.entries[0].date).toBe(oldDate);
      const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
      expect(confirmed.status).toBe(200);
      expect((await repository.read()).data.entries[0].date).toBe(newDate);
      let keys = (await agent.get("/api/notifications")).body.notifications.map((item) => item.alertKey);
      expect(keys).toContain("due:edit-entry:1");
      expect(keys).not.toContain("due:edit-entry:3");
      const undone = await agent.post(`/api/assistant/audits/${confirmed.body.auditId}/undo`).set("Origin", origin).send({});
      expect(undone.status).toBe(200);
      expect((await repository.read()).data.entries[0].date).toBe(oldDate);
      keys = (await agent.get("/api/notifications")).body.notifications.map((item) => item.alertKey);
      expect(keys).toContain("due:edit-entry:3");
      expect(keys).not.toContain("due:edit-entry:1");
    });

    it("rejects a stale movement edit without changing the document", async () => {
      const data = structuredClone(initialData);
      data.entries = [{
        id: "stale-entry", date: "", kind: "expense", amountCents: 12500,
        category: data.categories[0], description: "Compra antiga", account: "A confirmar",
        status: "planned", confidence: "pending", scope: "personal", note: ""
      }];
        await repository.write(0, data);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Preparei a edição.",
          proposals: [{ type: "entry_update", entryId: "stale-entry", changes: { amountCents: 20000 } }]
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } })));
      const agent = request.agent(app);
      await login(agent);
      const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
        message: "Altere o valor de Compra antiga para R$ 200,00.",
        localDate: dateOffsetFromRecifeToday(0), scope: "personal"
      });
      expect(sent.body.proposalIds).toHaveLength(1);
      data.entries[0].note = "Alterado em outra sessão";
      await repository.write(1, data);
      const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
      expect(confirmed.status).toBe(409);
      expect((await repository.read()).data.entries[0]).toMatchObject({ amountCents: 12500, note: "Alterado em outra sessão" });
    });

    it("does not propose editing movements from another scope", async () => {
      const data = structuredClone(initialData);
      data.entries = [{
        id: "private-entry", date: "", kind: "expense", amountCents: 12500,
        category: data.categories[0], description: "Compra privada", account: "A confirmar",
        status: "planned", confidence: "pending", scope: "partner", note: ""
      }];
      await repository.write(0, data);
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Preparei a edição.",
          proposals: [{ type: "entry_update", entryId: "private-entry", changes: { amountCents: 20000 } }]
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } })));
      const agent = request.agent(app);
      await login(agent);
      const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
        message: "Altere o valor de Compra privada para R$ 200,00.",
        localDate: dateOffsetFromRecifeToday(0), scope: "personal"
      });
      expect(sent.body.proposalIds).toEqual([]);
      expect((await repository.read()).data.entries[0].amountCents).toBe(12500);
    });

  it("refuses a chat edit for an entry with a goal allocation", async () => {
    const data = structuredClone(initialData);
    data.entries = [{
      id: "allocated-entry", date: "", kind: "income", amountCents: 12500,
      category: data.categories[0], description: "Entrada destinada", account: "A confirmar",
      status: "settled", confidence: "confirmed", scope: "personal", note: "",
      goalAllocations: [{ destinationType: "goal", destinationId: "wedding", amountCents: 12500 }]
    }];
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a edição.",
        proposals: [{ type: "entry_update", entryId: "allocated-entry", changes: { amountCents: 20000 } }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Altere o valor de Entrada destinada para R$ 200,00.",
      localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    expect(sent.body.proposalIds).toEqual([]);
    expect((await agent.get("/api/assistant/messages")).body.messages[1].content).toContain("metas");
    expect((await repository.read()).data.entries[0].amountCents).toBe(12500);
  });

  it("does not mark a future payment as settled through a chat edit", async () => {
    const data = structuredClone(initialData);
    data.entries = [{
      id: "future-payment", date: "", kind: "expense", amountCents: 12500,
      category: data.categories[0], description: "Conta futura", account: "A confirmar",
      status: "settled", confidence: "confirmed", scope: "personal", note: ""
    }];
    await repository.write(0, data);
    const future = dateOffsetFromRecifeToday(2);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a edição.",
        proposals: [{ type: "entry_update", entryId: "future-payment", changes: { paymentDate: future } }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: `Altere o pagamento de Conta futura para ${future}.`,
      localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    expect(sent.body.proposalIds).toEqual([]);
    expect((await agent.get("/api/assistant/messages")).body.messages[1].content).toContain("pendente");
  });

  it("confirms and undoes an allocated-income edit with an explicit replacement split", async () => {
    const data = structuredClone(initialData);
    data.goals.push({ id: "trip", scope: "personal", name: "Viagem", targetCents: 50000, currentCents: 10000, targetDate: "", monthlyContributionCents: 0, priority: "normal" });
    data.entries = [{
      id: "allocated-income", date: "", kind: "income", amountCents: 10000,
      category: "Salário", description: "Entrada destinada", account: "A confirmar",
      status: "settled", confidence: "confirmed", scope: "personal", note: "",
      goalAllocations: [{ destinationType: "goal", destinationId: "trip", amountCents: 10000 }]
    }];
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a edição.", proposals: [{
          type: "entry_update", entryId: "allocated-income", changes: {
            amountCents: 15000, goalAllocations: [{ destinationType: "goal", destinationId: "trip", amountCents: 15000 }]
          }
        }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Altere a Entrada destinada para R$ 150,00 e destine R$ 150,00 para Viagem.",
      localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    expect(sent.body.proposalIds).toHaveLength(1);
    const proposal = (await agent.get("/api/assistant/messages")).body.messages[1].proposals[0].proposal;
    expect(proposal.effects.join(" ")).toContain("Viagem");
    const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
    expect(confirmed.status).toBe(200);
    expect((await repository.read()).data.goals.find((item) => item.id === "trip").currentCents).toBe(15000);
    expect((await agent.post(`/api/assistant/audits/${confirmed.body.auditId}/undo`).set("Origin", origin).send({})).status).toBe(200);
    const restored = (await repository.read()).data;
    expect(restored.entries).toEqual(data.entries);
    expect(restored.goals).toEqual(data.goals);
  });

  it("updates one installment and synchronizes its plan on confirmation and undo", async () => {
    const data = structuredClone(initialData);
    const base = { date: "", kind: "expense", amountCents: 10000, category: "Moradia", account: "Banco teste", status: "planned", confidence: "pending", scope: "personal", note: "", installmentPlanId: "plan" };
    data.accounts = [{ id: "bank", scope: "personal", name: "Banco teste", institution: "", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" }];
    data.entries = [{ ...base, id: "one", description: "Primeira parcela" }, { ...base, id: "two", description: "Segunda parcela" }];
    data.installmentPlans = [{ id: "plan", name: "Compra", category: "Moradia", account: "Banco teste", scope: "personal", totalCents: 20000, entryIds: ["one", "two"] }];
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a edição.", proposals: [{ type: "entry_update", entryId: "one", changes: { amountCents: 12000, category: "Educação" } }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Altere a Primeira parcela para R$ 120,00 e categoria Educação.",
      localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    expect(sent.body.proposalIds).toHaveLength(1);
    const effects = (await agent.get("/api/assistant/messages")).body.messages[1].proposals[0].proposal.effects.join(" ");
    expect(effects).toContain("Segunda parcela");
    const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
    expect(confirmed.status).toBe(200);
    const stored = (await repository.read()).data;
    expect(stored.entries[1].category).toBe("Educação");
    expect(stored.installmentPlans[0]).toMatchObject({ totalCents: 22000, category: "Educação" });
    expect((await agent.post(`/api/assistant/audits/${confirmed.body.auditId}/undo`).set("Origin", origin).send({})).status).toBe(200);
    expect((await repository.read()).data.entries).toEqual(data.entries);
    expect((await repository.read()).data.installmentPlans).toEqual(data.installmentPlans);
  });

  it("retains movement context when an edit request is clarified", async () => {
    const data = structuredClone(initialData);
    data.entries = [{ id: "clarify-entry", date: "", kind: "expense", amountCents: 10000, category: "Moradia", description: "Conta teste", account: "A confirmar", status: "planned", confidence: "pending", scope: "personal", note: "" }];
    await repository.write(0, data);
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ reply: "Qual é a descrição da movimentação?", proposals: [] }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockImplementationOnce(async () => new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Preparei a edição.", proposals: [{ type: "entry_update", entryId: "clarify-entry", changes: { amountCents: 12000 } }]
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const agent = request.agent(app);
    await login(agent);
    const first = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Altere a movimentação para R$ 120,00.", localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    expect(first.body.proposalIds).toEqual([]);
    const second = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Conta teste", localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    expect(second.body.proposalIds).toHaveLength(1);
    const requestBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    const context = JSON.parse(requestBody.messages.at(-1).content[0].text).financialContext;
    expect(context.recentEntries.map((entry) => entry.id)).toContain("clarify-entry");
  });

  it("rejects deletion if the data changes after the preview", async () => {
    const data = structuredClone(initialData);
    data.entries = [{ id: "entry-delete", date: "", kind: "expense", amountCents: 10000, category: "Moradia", description: "Conta antiga", account: "A confirmar", status: "planned", confidence: "pending", scope: "personal", note: "" }];
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a exclusão.", proposals: [{ type: "delete", targetType: "entries", targetId: "entry-delete" }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Exclua Conta antiga.", localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    expect(sent.body.proposalIds).toHaveLength(1);
    data.entries[0].amountCents = 20000;
    await repository.write(1, data);
    expect((await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({})).status).toBe(409);
    expect((await repository.read()).data.entries[0].amountCents).toBe(20000);
  });

  it("previews account deletion with installment effects, then confirms and undoes it", async () => {
    const data = structuredClone(initialData);
    data.accounts = [{ id: "bank", scope: "personal", name: "Banco teste", institution: "", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" }];
    data.entries = [{
      id: "installment-entry", date: dateOffsetFromRecifeToday(3), kind: "expense", amountCents: 10000,
      category: "Moradia", description: "Compra parcelada", account: "Banco teste",
      status: "planned", confidence: "pending", scope: "personal", note: "", installmentPlanId: "plan"
    }];
    data.installmentPlans = [{ id: "plan", name: "Compra", category: "Moradia", account: "Banco teste", scope: "personal", totalCents: 10000, entryIds: ["installment-entry"] }];
    const agent = request.agent(app);
    await login(agent);
    expect((await agent.put("/api/data").set("Origin", origin).send({ version: 0, data })).status).toBe(200);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a exclusão.", proposals: [{ type: "delete", targetType: "accounts", targetId: "bank" }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Exclua a conta Banco teste.", localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    expect(sent.body.proposalIds).toHaveLength(1);
    const proposal = (await agent.get("/api/assistant/messages")).body.messages[1].proposals[0].proposal;
    expect(proposal.effects.join(" ")).toContain("A confirmar");
    expect((await repository.read()).data.accounts[0].name).toBe("Banco teste");
    const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
    expect(confirmed.status).toBe(200);
    let stored = (await repository.read()).data;
    expect(stored.entries[0].account).toBe("A confirmar");
    expect(stored.installmentPlans[0].account).toBe("A confirmar");
    expect(stored.accounts[0].name).toBe("A confirmar");
    expect((await agent.post(`/api/assistant/audits/${confirmed.body.auditId}/undo`).set("Origin", origin).send({})).status).toBe(200);
    stored = (await repository.read()).data;
    expect(stored.accounts).toEqual(data.accounts);
    expect(stored.entries).toEqual(data.entries);
    expect(stored.installmentPlans).toEqual(data.installmentPlans);
  });

  it("refuses to undo when a new movement uses the temporary account", async () => {
    const data = structuredClone(initialData);
    data.accounts = [{ id: "bank", scope: "personal", name: "Banco teste", institution: "", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" }];
    data.entries = [{ id: "installment-entry", date: "", kind: "expense", amountCents: 10000, category: "Moradia", description: "Parcela", account: "Banco teste", status: "planned", confidence: "pending", scope: "personal", note: "", installmentPlanId: "plan" }];
    data.installmentPlans = [{ id: "plan", name: "Compra", category: "Moradia", account: "Banco teste", scope: "personal", totalCents: 10000, entryIds: ["installment-entry"] }];
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a exclusão.", proposals: [{ type: "delete", targetType: "accounts", targetId: "bank" }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Exclua Banco teste.", localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
    expect(confirmed.status).toBe(200);
    const current = await repository.read();
    current.data.entries.push({ id: "new-entry", date: "", kind: "expense", amountCents: 200, category: "Moradia", description: "Novo", account: "A confirmar", status: "planned", confidence: "pending", scope: "personal", note: "" });
    await repository.write(current.version, current.data);
    const undo = await agent.post(`/api/assistant/audits/${confirmed.body.auditId}/undo`).set("Origin", origin).send({});
    expect(undo.status).toBe(409);
    expect((await repository.read()).data.accounts[0].name).toBe("A confirmar");
  });

  it("deletes a global category and restores category styles and references on undo", async () => {
    const data = structuredClone(initialData);
    data.categoryStyles = { Moradia: { icon: "🏠", color: "#123456" } };
    data.entries = [{
      id: "category-entry", date: "", kind: "expense", amountCents: 10000,
      category: "Moradia", description: "Conta", account: "A confirmar",
      status: "planned", confidence: "pending", scope: "partner", note: ""
    }];
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a exclusão.", proposals: [{ type: "delete", targetType: "categories", targetId: "Moradia" }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Exclua a categoria Moradia.", localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    expect(sent.body.proposalIds).toHaveLength(1);
    const proposal = (await agent.get("/api/assistant/messages")).body.messages[1].proposals[0].proposal;
    expect(proposal.effects.join(" ")).toContain("Outros");
    const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
    expect(confirmed.status).toBe(200);
    expect((await repository.read()).data.entries[0].category).toBe("Outros");
    expect((await agent.post(`/api/assistant/audits/${confirmed.body.auditId}/undo`).set("Origin", origin).send({})).status).toBe(200);
    const restored = (await repository.read()).data;
    expect(restored.categories).toEqual(data.categories);
    expect(restored.categoryStyles).toEqual(data.categoryStyles);
    expect(restored.entries).toEqual(data.entries);
  });

  it.each([
    ["entries", "income", "Entrada teste"],
    ["accounts", "bank", "Banco teste"],
    ["cards", "card", "Cartão teste"],
    ["goals", "trip", "Viagem teste"],
    ["transfers", "transfer", "Transferência teste"],
    ["recurringBills", "bill", "Luz teste"],
    ["categories", "Moradia", "Moradia"],
    ["installmentPlans", "plan", "Compra teste"]
  ])("confirms and undoes deletion of %s", async (targetType, targetId, name) => {
    const data = structuredClone(initialData);
    data.goals.push({ id: "trip", scope: "personal", name: "Viagem teste", targetCents: 50000, currentCents: 10000, targetDate: "", monthlyContributionCents: 0, priority: "normal" });
    data.accounts = [
      { id: "bank", scope: "personal", name: "Banco teste", institution: "", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" },
      { id: "reserve", scope: "personal", name: "Reserva teste", institution: "", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" }
    ];
    data.cards = [{ id: "card", scope: "personal", name: "Cartão teste", institution: "", limitCents: 10000, closingDay: null, dueDay: null, owner: "Pessoal" }];
    data.recurringBills = [{ id: "bill", scope: "personal", name: "Luz teste", amountCents: 10000, category: "Moradia", account: "Banco teste", dueDay: 15, endDate: "", essential: true, automaticDebit: false, notificationsEnabled: true, reminderDays: [1] }];
    const base = { date: "", amountCents: 10000, category: "Moradia", account: "Banco teste", status: "settled", confidence: "confirmed", scope: "personal", note: "" };
    data.entries = [
      { ...base, id: "income", kind: "income", description: "Entrada teste", goalAllocations: [{ destinationType: "goal", destinationId: "trip", amountCents: 10000 }] },
      { ...base, id: "bill-entry", kind: "expense", description: "Conta luz", recurringBillId: "bill" },
      { ...base, id: "installment", kind: "expense", description: "Parcela teste", installmentPlanId: "plan" }
    ];
    data.installmentPlans = [{ id: "plan", name: "Compra teste", category: "Moradia", account: "Banco teste", scope: "personal", totalCents: 10000, entryIds: ["installment"] }];
    data.transfers = [{ id: "transfer", date: "2026-12-15", amountCents: 1000, fromAccount: "Banco teste", toAccount: "Reserva teste", status: "settled", scope: "personal", description: "Transferência teste" }];
    await repository.write(0, data);
    const original = (await repository.read()).data;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a exclusão.", proposals: [{ type: "delete", targetType, targetId }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: `Exclua ${name}.`, localDate: dateOffsetFromRecifeToday(0), scope: "personal"
    });
    expect(sent.body.proposalIds).toHaveLength(1);
    const proposal = (await agent.get("/api/assistant/messages")).body.messages[1].proposals[0].proposal;
    expect(proposal.effects.length).toBeGreaterThan(0);
    expect((await repository.read()).data).toEqual(original);
    const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
    expect(confirmed.status).toBe(200);
    expect((await agent.post(`/api/assistant/audits/${confirmed.body.auditId}/undo`).set("Origin", origin).send({})).status).toBe(200);
    expect((await repository.read()).data).toEqual(original);
  });

  it("creates and confirms an entry with no due date and an explicit payment date", async () => {
    const data = structuredClone(initialData);
    data.accounts.push({
      id: "checking", name: "Conta principal", institution: "Banco", type: "Corrente",
      openingBalanceCents: 0, balanceDate: "2026-12-14", owner: "Pessoal"
    });
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Preparei a proposta.",
        proposals: [{
          type: "entry", kind: "income", amountCents: 10000, category: "Salário",
          description: "Salário", account: "Conta principal", date: "",
          paymentDate: "2026-12-15", status: "settled", scope: "personal"
        }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Recebi R$ 100,00 de salário na Conta principal hoje, sem vencimento.",
      localDate: "2026-12-15", scope: "personal"
    });
    expect(sent.status).toBe(200);
    expect(sent.body.proposalIds).toHaveLength(1);
    const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
    expect(confirmed.status).toBe(200);
    expect((await repository.read()).data.entries[0]).toMatchObject({
      date: "", paymentDate: "2026-12-15", amountCents: 10000, status: "settled"
    });
  });

  it.each(["pending", "confirmed", "cancelled", "undone"])("sends the actual %s proposal status to the assistant", async (status) => {
    const data = structuredClone(initialData);
    data.accounts.push({ id: "bank", name: "Conta teste", institution: "", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" });
    await repository.write(0, data);
    const proposal = { type: "entry", kind: "expense", amountCents: 2000, category: "Alimentação", description: "Hambúrguer", account: "Conta teste", date: "", status: "settled", scope: "personal" };
    const [id] = await repository.appendAssistantTurn("Registre o hambúrguer.", "Confira a proposta.", [proposal]);
    const agent = request.agent(app);
    await login(agent);
    if (status === "cancelled") {
      expect((await agent.post(`/api/assistant/proposals/${id}/cancel`).set("Origin", origin).send({})).status).toBe(200);
    } else if (status === "confirmed" || status === "undone") {
      const confirmed = await agent.post(`/api/assistant/proposals/${id}/confirm`).set("Origin", origin).send({});
      expect(confirmed.status).toBe(200);
      if (status === "undone") expect((await agent.post(`/api/assistant/audits/${confirmed.body.auditId}/undo`).set("Origin", origin).send({})).status).toBe(200);
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ reply: "Vou verificar.", proposals: [] }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Qual é a situação da proposta?", localDate: "2026-12-18", scope: "personal"
    });
    expect(sent.status).toBe(200);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    const payload = JSON.parse(body.messages.at(-1).content[0].text);
    expect(payload.recentProposalStates).toEqual([{ messageId: expect.any(String), status, proposal }]);
  });

  it("does not create another proposal or ask to register when thanked", async () => {
    const data = structuredClone(initialData);
    await repository.write(0, data);
    const proposal = { type: "entry", kind: "expense", amountCents: 2000, category: "Alimentação", description: "Hambúrguer", account: "99Pay", date: "", status: "settled", scope: "personal" };
    await repository.appendAssistantTurn("Registre o hambúrguer.", "Confira a proposta.", [proposal]);
    await repository.appendAssistantTurn("adicione na categoria alimentação", "Diga se deseja registrar esse lançamento.", []);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ reply: "Preparei uma proposta.", proposals: [proposal] }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const result = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "obrigado viu", localDate: "2026-12-18", scope: "personal"
    });
    expect(result.body.proposalIds).toEqual([]);
    expect((await agent.get("/api/assistant/messages")).body.messages.at(-1).content).toBe("Por nada!");
  });

  it("does not recreate an identical confirmed proposal without a new-record request", async () => {
    const data = structuredClone(initialData);
    data.accounts.push({ id: "bank", name: "99Pay", institution: "", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" });
    await repository.write(0, data);
    const proposal = { type: "entry", kind: "expense", amountCents: 2000, category: "Alimentação", description: "Hambúrguer", account: "99Pay", date: "", status: "settled", scope: "personal" };
    const [id] = await repository.appendAssistantTurn("Registre o hambúrguer.", "Confira a proposta.", [proposal]);
    const agent = request.agent(app);
    await login(agent);
    expect((await agent.post(`/api/assistant/proposals/${id}/confirm`).set("Origin", origin).send({})).status).toBe(200);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ reply: "Preparei a proposta.", proposals: [proposal] }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "adicione na categoria alimentação", localDate: "2026-12-18", scope: "personal"
    });
    expect(sent.body.proposalIds).toEqual([]);
    expect((await agent.get("/api/assistant/messages")).body.messages.at(-1).content).toContain("já foi confirmada");
    expect((await repository.read()).data.entries).toHaveLength(1);
    const newRequest = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Registre outro hambúrguer de R$ 20,00 na 99Pay, categoria alimentação.",
      localDate: "2026-12-18", scope: "personal"
    });
    expect(newRequest.body.proposalIds).toHaveLength(1);
    expect((await repository.read()).data.entries).toHaveLength(1);
  });

  it("uses details from the active clarification exchange to prepare a transaction proposal", async () => {
    const data = structuredClone(initialData);
    data.accounts.push({
      id: "card-99",
      name: "99Pay",
      institution: "99",
      type: "Conta digital",
      openingBalanceCents: null,
      balanceDate: "",
      owner: "Pessoal"
    });
    await repository.write(0, data);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Para registrar, qual conta você usou e qual categoria devo selecionar?"
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Preparei a despesa para sua confirmação.",
          proposal: {
            kind: "expense",
            amountCents: 2000,
            category: "Alimentação",
            description: "Açaí",
            account: "99Pay",
            date: "2026-12-16",
            status: "settled",
            scope: "personal"
          }
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const agent = request.agent(app);
    await login(agent);

    const initialRequest = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Registrar uma saída: comprei açaí por R$ 20,00 hoje",
      localDate: "2026-12-16",
      scope: "personal"
    });
    expect(initialRequest.status).toBe(200);
    expect(initialRequest.body.proposalIds).toEqual([]);
    expect((await agent.get("/api/assistant/messages")).body.messages.at(-1).content).toContain("Categorias disponíveis:");

    const clarification = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "99 alimentos",
      localDate: "2026-12-16",
      scope: "personal"
    });
    expect(clarification.status).toBe(200);
    expect(clarification.body.proposalIds).toHaveLength(1);
    expect((await repository.read()).data.entries).toHaveLength(0);
    const history = (await agent.get("/api/assistant/messages")).body.messages;
    expect(history[3].proposals[0].proposal).toMatchObject({
      amountCents: 2000,
      category: "Alimentação",
      account: "99Pay"
    });
  });

  it("lists available categories when the assistant asks the user to choose one", async () => {
    const data = structuredClone(initialData);
    data.categories = ["Alimentação", "Saúde", "Outros"];
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ reply: "Qual categoria devo usar?", proposals: [] }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Registre a compra de R$ 20,00.", localDate: "2026-12-18", scope: "personal"
    });
    expect(sent.body.proposalIds).toEqual([]);
    expect((await agent.get("/api/assistant/messages")).body.messages.at(-1).content)
      .toContain("Categorias disponíveis: Alimentação, Saúde, Outros.");
  });

  it("creates a separate shared goal from a multi-turn request and confirms it", async () => {
    const data = structuredClone(initialData);
    data.goals = [{
      id: "wedding",
      scope: "shared",
      name: "Casamento",
      targetCents: 3500000,
      currentCents: 367936,
      targetDate: "2028-01-31",
      monthlyContributionCents: 0,
      priority: "high"
    }];
    await repository.write(0, data);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Faltam R$ 66.320,64; para janeiro de 2029, o aporte estimado é R$ 2.652,83 por mês. Quer que eu ajuste a meta atual?"
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Aguarde a validação.",
          proposals: [{
            type: "goal_create",
            name: "Casamento (2° Opção)"
          }]
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Vou criar Casamento (2° Opção) com alvo de R$ 70.000, prazo janeiro de 2029 e aporte mensal de R$ 2.652,83. Confirme se está correto."
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Aguarde a validação.",
          proposals: [{
            type: "goal_create",
            name: "Casamento (2° Opção)"
          }]
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Aguarde a validação.",
          proposals: [{
            type: "goal_create",
            name: "Casamento (2° Opção)"
          }]
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({
          reply: "Confira a nova meta antes de confirmar.",
          proposals: [{
            type: "goal_create",
            name: "Casamento (2° Opção)",
            scope: "shared",
            targetCents: 7000000,
            targetDate: "2029-01-31",
            monthlyContributionCents: 265283
          }]
        }) } }]
      }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const agent = request.agent(app);
    await login(agent);

    const send = (message) => agent.post("/api/assistant/messages").set("Origin", origin).send({
      message,
      localDate: "2026-12-21",
      scope: "shared"
    });
    expect((await send("Para um casamento de 70mil, quanto tenho que juntar mensalmente para ter esse valor até Jan de 2029")).body.proposalIds).toEqual([]);
    const invalidCreation = await send("Não quero que ajuste, quero que crie outra meta juntos Casamento (2° Opção)");
    expect(invalidCreation.body.proposalIds).toEqual([]);
    expect((await agent.get("/api/assistant/messages")).body.messages.at(-1).content).toContain("formato inválido");
    expect((await send("quero que crie outra meta juntos Casamento (2° Opção)")).body.proposalIds).toEqual([]);
    expect((await send("Ok")).body.proposalIds).toEqual([]);
    expect((await send("Confirmo")).body.proposalIds).toEqual([]);
    const proposed = await send("Sim");
    expect(proposed.status).toBe(200);
    expect(proposed.body.proposalIds).toHaveLength(1);
    const history = (await agent.get("/api/assistant/messages")).body.messages;
    expect(history.at(-1).proposals[0].proposal).toMatchObject({
      type: "goal_create",
      name: "Casamento (2° Opção)",
      scope: "shared",
      targetCents: 7000000,
      targetDate: "2029-01-31",
      monthlyContributionCents: 265283
    });
    expect((await repository.read()).data.goals).toHaveLength(1);

    const confirmed = await agent.post(`/api/assistant/proposals/${proposed.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
    expect(confirmed.status).toBe(200);
    const stored = await repository.read();
    expect(stored.data.goals).toHaveLength(2);
    expect(stored.data.goals[1]).toMatchObject({
      scope: "shared",
      name: "Casamento (2° Opção)",
      targetCents: 7000000,
      currentCents: 0,
      targetDate: "2029-01-31",
      monthlyContributionCents: 265283,
      priority: "normal"
    });
  });

  it("uses the explicitly requested shared tab through clarification and confirms both goal changes", async () => {
    const data = structuredClone(initialData);
    data.goals = [
      { id: "wedding", scope: "shared", name: "Casamento", targetCents: 3500000, currentCents: 367936, targetDate: "2028-01-31", monthlyContributionCents: 0, priority: "high" },
      { id: "private-goal", scope: "personal", name: "Meta pessoal", targetCents: 10000, currentCents: 0, targetDate: "", monthlyContributionCents: 0, priority: "normal" }
    ];
    await repository.write(0, data);
    const response = (reply, proposals = []) => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ reply, proposals }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response("Qual nome, valor-alvo, prazo e contribuição mensal?"))
      .mockResolvedValueOnce(response("Qual contribuição mensal você quer?"))
      .mockResolvedValueOnce(response("Confira as duas propostas.", [
        { type: "goal_create", name: "Casamento (2° Opção)", scope: "shared", targetCents: 3500000, targetDate: "2029-01-31", monthlyContributionCents: 50000 },
        { type: "goal", goalId: "wedding", targetCents: 2000000 }
      ]));
    vi.stubGlobal("fetch", fetchMock);
    const agent = request.agent(app);
    await login(agent);
    const send = (message, scope) => agent.post("/api/assistant/messages").set("Origin", origin).send({
      message, localDate: "2026-12-22", scope
    });

    await send("Oi, gostaria de criar uma nova meta", "personal");
    const clarified = await send("quero a meta na aba juntos, chamado: Casamento (2° Opção). para Jan de 2029. com o valor de 35 mil e ajuste a primeira opção do casamento que ja existe na aba para 20 mil", "personal");
    expect(clarified.body).toMatchObject({ scope: "shared", proposalIds: [] });
    const providerRequest = JSON.parse(fetchMock.mock.calls[1][1].body);
    const context = JSON.parse(providerRequest.messages.at(-1).content[0].text);
    expect(context.financialScope).toBe("shared");
    expect(context.financialContext.goals.map((goal) => goal.name)).toEqual(["Casamento"]);
    expect((await agent.get("/api/assistant/messages")).body.messages.at(-1).content).toContain("aba Juntos");

    const proposed = await send("Quero 500 de contribuição mensal", "shared");
    expect(proposed.status).toBe(200);
    expect(proposed.body.proposalIds).toHaveLength(2);
    expect((await repository.read()).data.goals).toHaveLength(2);
    for (const id of proposed.body.proposalIds) {
      expect((await agent.post(`/api/assistant/proposals/${id}/confirm`).set("Origin", origin).send({})).status).toBe(200);
    }
    const goals = (await repository.read()).data.goals;
    expect(goals.find((goal) => goal.id === "wedding").targetCents).toBe(2000000);
    expect(goals.find((goal) => goal.name === "Casamento (2° Opção)")).toMatchObject({
      scope: "shared", targetCents: 3500000, monthlyContributionCents: 50000, currentCents: 0
    });
    expect(goals.find((goal) => goal.id === "private-goal").targetCents).toBe(10000);
  });

  it("keeps the original request after the previous scope errors", async () => {
    await repository.write(0, structuredClone(initialData));
    await repository.appendAssistantTurn("Oi, gostaria de criar uma nova meta", "Qual nome, valor-alvo, prazo e contribuição mensal?", []);
    await repository.appendAssistantTurn("quero a meta na aba juntos, chamado: Casamento (2° Opção). para Jan de 2029. com o valor de 35 mil", "Qual contribuição mensal você quer?", []);
    await repository.appendAssistantTurn("Quero 500 de contribuição mensal", "A proposta não corresponde à aba financeira selecionada.", []);
    await repository.appendAssistantTurn("É na aba juntos", "Peça explicitamente para criar uma nova meta.", []);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Confira a proposta.", proposals: [{
          type: "goal_create", name: "Casamento (2° Opção)", scope: "shared",
          targetCents: 3500000, targetDate: "2029-01-31", monthlyContributionCents: 50000
        }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const proposed = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "É na aba juntos", localDate: "2026-12-22", scope: "personal"
    });
    expect(proposed.body.scope).toBe("shared");
    expect(proposed.body.proposalIds).toHaveLength(1);
    expect((await repository.read()).data.goals.some((goal) => goal.name === "Casamento (2° Opção)")).toBe(false);
  });

  it.each([
    "Crie uma meta na aba Juntos e outra na aba Minhas.",
    "Não quero criar uma meta na aba Juntos."
  ])("asks for clarification when the requested tab is ambiguous: %s", async (message) => {
    await repository.write(0, structuredClone(initialData));
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const agent = request.agent(app);
    await login(agent);
    const result = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message, localDate: "2026-12-22", scope: "personal"
    });
    expect(result.body).toMatchObject({ scope: "personal", proposalIds: [] });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await agent.get("/api/assistant/messages")).body.messages.at(-1).content).toContain("uma única aba");
  });

  it("does not create a duplicate of a legacy shared goal without an explicit scope", async () => {
    const data = structuredClone(initialData);
    data.goals[0] = { ...data.goals[0], name: "Casamento" };
    delete data.goals[0].scope;
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Confira a proposta.", proposals: [{
          type: "goal_create", name: "Casamento", scope: "shared",
          targetCents: 3500000, targetDate: "", monthlyContributionCents: 0
        }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const result = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Crie uma nova meta Casamento de 35 mil na aba Juntos.", localDate: "2026-12-22", scope: "personal"
    });
    expect(result.body.proposalIds).toEqual([]);
    expect((await agent.get("/api/assistant/messages")).body.messages.at(-1).content).toContain("Já existe uma meta");
  });

  it.each(["alimentos", "refeição", "Alimentação"])("accepts 99 and the category expression %s", async (categoryText) => {
    const data = structuredClone(initialData);
    data.accounts.push({ id: "bank", name: "99Pay", institution: "99", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" });
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Confira a proposta.", proposals: [{
          type: "entry", kind: "expense", amountCents: 2000, category: "Alimentação",
          description: "Compra", account: "99Pay", date: "", status: "settled", scope: "personal"
        }]
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: `Registre uma saída de R$ 20,00 na 99, categoria ${categoryText}.`,
      localDate: "2026-12-18", scope: "personal"
    });
    expect(sent.body.proposalIds).toHaveLength(1);
    expect((await repository.read()).data.entries).toHaveLength(0);
    const confirmed = await agent.post(`/api/assistant/proposals/${sent.body.proposalIds[0]}/confirm`).set("Origin", origin).send({});
    expect(confirmed.status).toBe(200);
    expect((await repository.read()).data.entries[0]).toMatchObject({ account: "99Pay", category: "Alimentação" });
  });

  it("normalizes the model's aliases to the registered names before confirmation", async () => {
    const data = structuredClone(initialData);
    data.accounts.push({ id: "bank", name: "99Pay", institution: "99", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" });
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ reply: "Confira a proposta.", proposals: [{
        type: "entry", kind: "expense", amountCents: 2000, category: "alimentos",
        description: "Compra", account: "99", date: "", status: "settled", scope: "personal"
      }] }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Registre R$ 20,00 na 99 para alimentos.", localDate: "2026-12-18", scope: "personal"
    });
    expect(sent.body.proposalIds).toHaveLength(1);
    const proposal = (await agent.get("/api/assistant/messages")).body.messages.at(-1).proposals[0].proposal;
    expect(proposal).toMatchObject({ account: "99Pay", category: "Alimentação" });
  });

  it("infers Alimentação from a hamburger when no other category is named", async () => {
    const data = structuredClone(initialData);
    data.accounts.push({ id: "bank", name: "99Pay", institution: "99", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" });
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ reply: "Confira a proposta.", proposals: [{
        type: "entry", kind: "expense", amountCents: 2000, category: "Alimentação",
        description: "Hambúrguer", account: "99Pay", date: "", status: "settled", scope: "personal"
      }] }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Comprei um hambúrguer por R$ 20,00 na 99.", localDate: "2026-12-18", scope: "personal"
    });
    expect(sent.body.proposalIds).toHaveLength(1);
  });

  it.each([
    ["ambiguous account", ["99Pay", "99Bank"], ["Alimentação", "Outros"], "Registre R$ 20,00 na 99 em alimentação.", "conta"],
    ["amount mistaken for account", ["99Pay"], ["Alimentação", "Outros"], "Comprei comida por R$ 99,00.", "conta"],
    ["explicit different category", ["99Pay"], ["Alimentação", "Alimentos", "Outros"], "Registre R$ 20,00 na 99 na categoria alimentos.", "Categorias disponíveis"]
  ])("asks for clarification instead of guessing: %s", async (_case, accounts, categories, message, expected) => {
    const data = structuredClone(initialData);
    data.categories = categories;
    data.accounts = accounts.map((name, index) => ({ id: `bank-${index}`, name, institution: "", type: "Conta", openingBalanceCents: 0, balanceDate: "", owner: "Pessoal" }));
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ reply: "Confira a proposta.", proposals: [{
        type: "entry", kind: "expense", amountCents: message.includes("99,00") ? 9900 : 2000,
        category: "Alimentação", description: "Compra", account: "99Pay", date: "", status: "settled", scope: "personal"
      }] }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const sent = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message, localDate: "2026-12-18", scope: "personal"
    });
    expect(sent.body.proposalIds).toEqual([]);
    expect((await agent.get("/api/assistant/messages")).body.messages.at(-1).content).toContain(expected);
    expect((await repository.read()).data.entries).toEqual([]);
  });

  it("does not create proposals when the model changes the user's amount", async () => {
    const data = structuredClone(initialData);
    data.accounts.push({
      id: "checking",
      name: "Conta principal",
      institution: "Banco",
      type: "Corrente",
      openingBalanceCents: null,
      balanceDate: "",
      owner: "Pessoal"
    });
    await repository.write(0, data);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Confirme o lançamento.",
        proposal: {
          kind: "expense",
          amountCents: 55967,
          category: "Educação",
          description: "Pós-graduação",
          account: "Conta principal",
          date: "2026-12-15",
          status: "settled",
          scope: "personal"
        }
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const response = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Paguei R$ 559,68 da pós na Conta principal hoje",
      localDate: "2026-12-15"
    });
    expect(response.status).toBe(200);
    expect(response.body.proposalIds).toEqual([]);
    expect((await repository.read()).data.entries).toHaveLength(0);
    expect((await agent.get("/api/assistant/messages")).body.messages[1].content).toContain("exatamente");
  });

  it("sends attached images to the multimodal assistant without exposing them in stored text", async () => {
    const data = structuredClone(initialData);
    data.accounts.push({
      id: "checking", name: "Conta principal", institution: "Banco", type: "checking",
      openingBalanceCents: null, balanceDate: "", owner: "Pessoal"
    });
    await repository.write(0, data);
    const fetchMock = vi.fn(async (_url, _options) => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        reply: "Identifiquei uma transação. Revise e confirme antes de salvar.",
        proposal: {
          kind: "expense", amountCents: 5000, category: "Educação", description: "Compra identificada no extrato",
          account: "Conta principal", date: "2026-12-15", status: "settled", scope: "personal"
        }
      }) } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const agent = request.agent(app);
    await login(agent);
    const response = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Registre a transação do meu extrato.",
      localDate: "2026-12-15",
      attachmentImages: [{ mimeType: "image/png", data: "aGVsbG8=" }]
    });
    expect(response.status).toBe(200);
    expect(response.body.proposalIds).toHaveLength(1);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.model).toBe("morph-dsv41flash-1214");
    expect(payload.reasoning_effort).toBe("none");
    expect(payload.messages.at(-1).content).toContainEqual({
      type: "image_url",
      image_url: { url: "data:image/png;base64,aGVsbG8=" }
    });
    const history = (await agent.get("/api/assistant/messages")).body.messages;
    expect(history[0].content).not.toContain("aGVsbG8=");
    expect(history[1].content).toContain("Revise e confirme");
    expect((await repository.read()).data.entries).toHaveLength(0);
  });

  it("accepts assistant images larger than the previous request limit", async () => {
    await repository.write(0, structuredClone(initialData));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "Imagem recebida. Confirme os dados antes de registrar." } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);

    const response = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Leia este cupom.",
      localDate: "2026-12-15",
      attachmentImages: [{ mimeType: "image/jpeg", data: "A".repeat(4_400_000) }]
    });

    expect(response.status).toBe(200);
    expect(response.body.proposalIds).toEqual([]);
    expect((await agent.get("/api/assistant/messages")).body.messages[0].content).toContain("Imagem anexada");
  });

  it("returns plain-text clarification from the model without failing or creating proposals", async () => {
    await repository.write(0, structuredClone(initialData));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: "Para registrar a compra e os pagamentos, preciso confirmar a conta usada e os valores da pós e do seguro." } }]
    }), { status: 200, headers: { "Content-Type": "application/json" } })));
    const agent = request.agent(app);
    await login(agent);
    const response = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "Eu usei 2500 reais para comprar um xbox series s, 1500 do casamento e 1000 da reserva financeira. Vou vender por 2800 e ter 300 de lucro. Está anunciado na OLX. Até lá usei parte do dinheiro da reserva restante e do casamento para pagar a pós e o seguro hoje. Não vou pagar Acsa esse mês.",
      localDate: "2026-12-16"
    });
    expect(response.status).toBe(200);
    expect(response.body.proposalIds).toEqual([]);
    const history = (await agent.get("/api/assistant/messages")).body.messages;
    expect(history[1].content).toContain("preciso confirmar");
    expect(history[1].proposals).toEqual([]);
    expect((await repository.read()).data.entries).toHaveLength(0);
  });

  it("cancels a pending proposal without writing an entry", async () => {
    const data = structuredClone(initialData);
    const proposalIds = await repository.appendAssistantTurn(
      "Paguei 100 hoje",
      "Confira a proposta.",
      [{
        type: "entry",
        kind: "expense",
        amountCents: 10000,
        category: "Alimentação",
        description: "Mercado",
        account: "A confirmar",
        date: "2026-12-15",
        status: "settled",
        scope: "personal"
      }]
    );
    expect(await repository.write(0, data)).toBe(1);
    const agent = request.agent(app);
    await login(agent);
    const cancelled = await agent.post(`/api/assistant/proposals/${proposalIds[0]}/cancel`).set("Origin", origin).send({});
    expect(cancelled.status).toBe(200);
    expect((await repository.read()).data.entries).toHaveLength(0);
    expect((await agent.get("/api/assistant/messages")).body.messages[1].proposals[0].proposalStatus).toBe("cancelled");
  });

  it("confirms and undoes multiple transfer, goal, card and installment proposals independently", async () => {
    const data = structuredClone(initialData);
    data.accounts = [
      { id: "cash", name: "Conta principal", institution: "Banco", type: "checking", openingBalanceCents: 50000, balanceDate: "2026-12-14", owner: "Pessoal" },
      { id: "savings", name: "Cofrinho", institution: "Banco", type: "savings", openingBalanceCents: 0, balanceDate: "2026-12-14", owner: "Pessoal" }
    ];
    data.cards.push({
      id: "card-1", name: "Cartão principal", institution: "Banco", limitCents: 100000,
      usedLimitCents: 10000, closingDay: 15, dueDay: 25, owner: "Pessoal"
    });
    expect(await repository.write(0, data)).toBe(1);
    const proposals = [
      {
        type: "transfer", amountCents: 2500, fromAccount: "Conta principal", toAccount: "Cofrinho",
        date: "2026-12-15", status: "settled", scope: "personal", description: "Aporte"
      },
      { type: "goal", goalId: "wedding", currentCents: 5000 },
      { type: "card", cardId: "card-1", usedLimitCents: 30000 },
      {
        type: "installment", name: "Curso", category: "Educação", account: "Cartão principal", scope: "personal",
        installments: [
          { amountCents: 12000, date: "2026-12-15", status: "settled" },
          { amountCents: 12000, date: "2027-01-15", status: "planned" }
        ]
      }
    ];
    const proposalIds = await repository.appendAssistantTurn("Confirme as propostas", "Quatro ações preparadas.", proposals);
    expect(proposalIds).toHaveLength(4);
    const agent = request.agent(app);
    await login(agent);
    const audits = [];
    for (const id of proposalIds) {
      const response = await agent.post(`/api/assistant/proposals/${id}/confirm`).set("Origin", origin).send({});
      expect(response.status).toBe(200);
      audits.push(response.body.auditId);
    }

    let updated = (await repository.read()).data;
    expect(updated.transfers).toHaveLength(1);
    expect(updated.entries).toHaveLength(2);
    expect(updated.installmentPlans).toHaveLength(1);
    expect(updated.goals.find((goal) => goal.id === "wedding").currentCents).toBe(5000);
    expect(updated.cards[0].usedLimitCents).toBe(30000);

    for (const id of [...audits].reverse()) {
      const response = await agent.post(`/api/assistant/audits/${id}/undo`).set("Origin", origin).send({});
      expect(response.status).toBe(200);
    }
    updated = (await repository.read()).data;
    expect(updated.transfers).toEqual([]);
    expect(updated.entries).toEqual([]);
    expect(updated.installmentPlans).toEqual([]);
    expect(updated.goals.find((goal) => goal.id === "wedding").currentCents).toBe(0);
    expect(updated.cards[0].usedLimitCents).toBe(10000);
  });

  it("rejects malformed summaries and reports when the Morph secret is not configured", async () => {
    const agent = request.agent(app);
    await login(agent);
    expect((await agent.post("/api/insights").set("Origin", origin).send({ period: "bad" })).status).toBe(400);

    const disabledApp = createApp({
      repository,
      sessionStore: new session.MemoryStore(),
      username: "test-user",
      passwordHash: await bcrypt.hash(password, 4),
      sessionSecret: "test-secret-that-is-long-enough-for-session",
      publicOrigin: origin,
      production: false,
      distPath: process.cwd(),
      morphApiKey: ""
    });
    const disabledAgent = request.agent(disabledApp);
    await login(disabledAgent);
    const response = await disabledAgent.post("/api/insights").set("Origin", origin).send({
      period: "2026-12",
      settledIncomeCents: 0,
      settledExpenseCents: 0,
      plannedIncomeCents: 0,
      plannedExpenseCents: 0,
      goals: []
    });
    expect(response.status).toBe(503);
    expect(response.body.error).toContain("MORPH_API_KEY");
  });

  it("changes the admin password only after authentication and persists the new hash", async () => {
    const agent = request.agent(app);
    await login(agent);
    const url = "/api/password";
    const headers = { Origin: origin };
    const wrongPassword = await agent.post(url).set(headers).send({
      currentPassword: "wrong-password",
      newPassword: "new-secure-password-2026"
    });
    expect(wrongPassword.status).toBe(401);

    const changed = await agent.post(url).set(headers).send({
      currentPassword: password,
      newPassword: "new-secure-password-2026"
    });
    expect(changed.status).toBe(200);
    expect((await agent.get("/api/data")).status).toBe(200);
    expect(await bcrypt.compare("new-secure-password-2026", await repository.readPasswordHash())).toBe(true);

    const oldLogin = await request(app).post("/api/login").set(headers).send({ username: "test-user", password });
    const newLogin = await request(app).post("/api/login").set(headers).send({ username: "test-user", password: "new-secure-password-2026" });
    expect(oldLogin.status).toBe(401);
    expect(newLogin.status).toBe(200);
  });

  it("rejects password changes with an invalid password length", async () => {
    const agent = request.agent(app);
    await login(agent);
    const response = await agent.post("/api/password").set("Origin", origin).send({
      currentPassword: password,
      newPassword: "too-short"
    });
    expect(response.status).toBe(400);
    expect(await repository.readPasswordHash()).toBeNull();
  });

  it("validates imports and terminates the session", async () => {
    const agent = request.agent(app);
    await login(agent);
    const invalid = await agent.put("/api/data").set("Origin", origin).send({ version: 0, data: { entries: [] } });
    expect(invalid.status).toBe(400);
    expect((await repository.read()).data).toBeNull();
    expect((await agent.post("/api/logout").set("Origin", origin).send({})).status).toBe(200);
    expect((await agent.get("/api/data")).status).toBe(401);
  });

  it("protects the daily job and processes each local date only once", async () => {
    const url = "/jobs/alertas-diarios";
    expect((await request(app).post(url).send({})).status).toBe(401);
    expect((await request(app).post(url).set("Authorization", "Bearer wrong").send({})).status).toBe(401);

    const first = await request(app).post(url).set("Authorization", "Bearer test-alert-job-secret").send({});
    expect(first.status).toBe(200);
    expect(first.body.processed).toBe(true);
    expect(first.body.alertsCreated).toBe(0);

    const repeated = await request(app).post(url).set("Authorization", "Bearer test-alert-job-secret").send({});
    expect(repeated.status).toBe(200);
    expect(repeated.body.processed).toBe(false);
  });

  it("serves authenticated notifications and marks them as read", async () => {
    const created = await repository.createDailyAlertRun("2026-12-15", [{
      alertKey: "test:alert",
      type: "due",
      severity: "warning",
      title: "Conta próxima",
      body: "Vence amanhã.",
      targetPage: "entries"
    }]);
    const agent = request.agent(app);
    expect((await agent.get("/api/notifications")).status).toBe(401);
    await login(agent);

    const listed = await agent.get("/api/notifications");
    expect(listed.status).toBe(200);
    expect(listed.body.notifications).toHaveLength(1);
    expect(listed.body.notifications[0].alertKey).toBe("test:alert");

    const updated = await agent.patch(`/api/notifications/${created.inserted[0].id}`).set("Origin", origin).send({});
    expect(updated.status).toBe(200);
    expect((await agent.get("/api/notifications")).body.notifications[0].readAt).toBeTruthy();
    expect((await request(app).delete("/api/notifications").set("Origin", origin).send({})).status).toBe(401);
    const cleared = await agent.delete("/api/notifications").set("Origin", origin).send({});
    expect(cleared.status).toBe(200);
    expect(cleared.body).toEqual({ cleared: true });
    expect((await agent.get("/api/notifications")).body.notifications).toEqual([]);
  });

  it("rejects income allocations that do not exactly match the entry total", async () => {
    const agent = request.agent(app);
    await login(agent);
    const data = structuredClone(initialData);
    data.entries = [{
      id: "income-allocation",
      date: "2026-12-15",
      kind: "income",
      amountCents: 10000,
      category: "Renda extra",
      description: "Venda",
      account: "A confirmar",
      status: "planned",
      confidence: "confirmed",
      scope: "personal",
      note: "",
      goalAllocations: [{ destinationType: "goal", destinationId: "wedding", amountCents: 9999 }]
    }];
    const response = await agent.put("/api/data").set("Origin", origin).send({ version: 0, data });
    expect(response.status).toBe(400);
    expect((await repository.read()).data).toBeNull();
  });

  it("validates and stores push subscriptions only when VAPID is configured", async () => {
    const keys = generateVAPIDKeys();
    const pushApp = createApp({
      repository,
      sessionStore: new session.MemoryStore(),
      username: "test-user",
      passwordHash: await bcrypt.hash(password, 4),
      sessionSecret: "test-secret-that-is-long-enough-for-session",
      publicOrigin: origin,
      production: false,
      distPath: process.cwd(),
      alertsJobSecret: "test-alert-job-secret",
      vapidPublicKey: keys.publicKey,
      vapidPrivateKey: keys.privateKey,
      vapidSubject: "mailto:test@example.com"
    });
    const agent = request.agent(pushApp);
    await login(agent);
    expect((await agent.get("/api/push/public-key")).body.publicKey).toBe(keys.publicKey);
    const saved = await agent.put("/api/push-subscriptions").set("Origin", origin).send({
      endpoint: "https://push.example.net/subscription/1",
      keys: { p256dh: "abcdefghijklmnopqrstuvwx1234567890", auth: "abcdefghijklmnop123456" }
    });
    expect(saved.status).toBe(201);
    expect((await agent.get("/api/push-subscriptions")).body.endpoints).toEqual(["https://push.example.net/subscription/1"]);
  });
});
