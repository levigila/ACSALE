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

describe("authenticated financial storage", () => {
  it("denies unauthenticated access and rejects a different origin", async () => {
    expect((await request(app).get("/api/data")).status).toBe(401);
    expect((await request(app).post("/api/insights").set("Origin", origin).send({})).status).toBe(401);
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
      note: ""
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
    expect(stored.headers["cache-control"]).toContain("no-store");
    expect((await agent.put("/api/data").set("Origin", origin).send({ version: 0, data })).status).toBe(409);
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
