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

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  const db = newDb();
  const adapter = db.adapters.createPg();
  const pool = new adapter.Pool();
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
    expect(prompt.model).toBe("morph-glm53flash");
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

    const clarification = await agent.post("/api/assistant/messages").set("Origin", origin).send({
      message: "99 alimentação",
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
