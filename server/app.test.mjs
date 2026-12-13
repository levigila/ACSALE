import { beforeEach, describe, expect, it } from "vitest";
import session from "express-session";
import request from "supertest";
import bcrypt from "bcryptjs";
import { newDb } from "pg-mem";
import { createApp } from "./app.mjs";
import { createRepository, initializeDatabase } from "./repository.mjs";
import { initialData } from "../src/finance";

const origin = "http://localhost:3000";
const password = "test-password-not-real";
let app;
let repository;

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
    distPath: process.cwd()
  });
});

async function login(agent) {
  return agent.post("/api/login").set("Origin", origin).send({ username: "test-user", password });
}

describe("authenticated financial storage", () => {
  it("denies unauthenticated access and rejects a different origin", async () => {
    expect((await request(app).get("/api/data")).status).toBe(401);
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
    const first = await agent.put("/api/data").set("Origin", origin).send({ version: 0, data });
    expect(first.body).toEqual({ version: 1 });
    const second = await agent.put("/api/data").set("Origin", origin).send({ version: 1, data: { ...data, categories: ["Nova"] } });
    expect(second.body).toEqual({ version: 2 });
    const conflict = await agent.put("/api/data").set("Origin", origin).send({ version: 1, data });
    expect(conflict.status).toBe(409);
    const stored = await agent.get("/api/data");
    expect(stored.body.version).toBe(2);
    expect(stored.body.data.categories).toEqual(["Nova"]);
    expect(stored.headers["cache-control"]).toContain("no-store");
    expect((await agent.put("/api/data").set("Origin", origin).send({ version: 0, data })).status).toBe(409);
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
});
