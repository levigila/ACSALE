import express from "express";
import session from "express-session";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import bcrypt from "bcryptjs";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { sendNotification, setVapidDetails } from "web-push";
import { createDailyAlerts } from "./alerts.mjs";
import { financialInsightsSchema, pushSubscriptionRemovalSchema, pushSubscriptionSchema, updateSchema } from "./schema.mjs";

export function createApp({
  repository,
  sessionStore,
  username,
  passwordHash,
  sessionSecret,
  publicOrigin,
  production,
  distPath,
  morphApiKey = process.env.MORPH_API_KEY,
  alertsJobSecret = process.env.ALERTS_JOB_SECRET,
  vapidPublicKey = process.env.VAPID_PUBLIC_KEY,
  vapidPrivateKey = process.env.VAPID_PRIVATE_KEY,
  vapidSubject = process.env.VAPID_SUBJECT
}) {
  const app = express();
  app.disable("x-powered-by");
  if (production) app.set("trust proxy", 1);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"]
      }
    }
  }));
  app.use("/api", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use(express.json({ limit: "2mb", strict: true }));
  app.use(session({
    name: production ? "__Host-acsale.sid" : "acsale.sid",
    secret: sessionSecret,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, secure: production, sameSite: "strict", maxAge: 8 * 60 * 60 * 1000, path: "/" }
  }));

  app.get("/health", (_req, res) => res.status(200).send("ok"));

  app.use("/api", (req, res, next) => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) {
      if (req.get("origin") !== publicOrigin || !req.is("application/json")) {
        return res.status(403).json({ error: "Origem ou tipo de requisição inválido." });
      }
    }
    next();
  });

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Muitas tentativas. Tente novamente mais tarde." }
  });
  const insightsLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 6,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Limite de geração de insights atingido. Tente novamente mais tarde." }
  });
  const alertJobLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Limite de execução do job atingido." }
  });
  const pushConfigured = Boolean(vapidPublicKey && vapidPrivateKey && vapidSubject);
  if (pushConfigured) setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

  app.post("/jobs/alertas-diarios", alertJobLimiter, async (req, res, next) => {
    if (!alertsJobSecret) return res.status(503).json({ error: "O segredo do job de alertas não está configurado no servidor." });
    const supplied = Buffer.from(req.get("authorization") ?? "");
    const expected = Buffer.from(`Bearer ${alertsJobSecret}`);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return res.status(401).json({ error: "Segredo do job inválido ou ausente." });
    }
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Recife",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).formatToParts(new Date());
      const datePart = (type) => parts.find((part) => part.type === type)?.value;
      const runDate = `${datePart("year")}-${datePart("month")}-${datePart("day")}`;
      const document = await repository.read();
      const alerts = document.data ? createDailyAlerts(document.data, runDate) : [];
      const run = await repository.createDailyAlertRun(runDate, alerts);
      let pushSent = 0;
      if (run.processed && run.inserted.length && pushConfigured) {
        const subscriptions = await repository.listPushSubscriptions();
        for (const subscription of subscriptions) {
          let expired = false;
          for (const alert of run.inserted) {
            try {
              await sendNotification(subscription, JSON.stringify({
                title: alert.title,
                body: "Abra o ACSALE para ver os detalhes do alerta.",
                url: `/?notificationPage=${alert.targetPage}`
              }));
              pushSent += 1;
            } catch (error) {
              if (error && (error.statusCode === 404 || error.statusCode === 410)) {
                await repository.deletePushSubscription(subscription.endpoint);
                expired = true;
                break;
              }
              const statusCode = error && Number.isInteger(error.statusCode) ? error.statusCode : "desconhecido";
              console.error("Falha ao enviar notificação push. Código HTTP:", statusCode);
            }
          }
          if (expired) continue;
        }
      }
      res.json({
        date: runDate,
        processed: run.processed,
        alertsCreated: run.inserted.length,
        pushSent
      });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/login", loginLimiter, async (req, res, next) => {
    try {
      const { username: suppliedUser, password } = req.body ?? {};
      if (typeof suppliedUser !== "string" || typeof password !== "string" || suppliedUser.length > 128 || Buffer.byteLength(password, "utf8") > 72) {
        return res.status(400).json({ error: "Credenciais inválidas." });
      }
      const configuredHash = await repository.readPasswordHash() ?? passwordHash;
      const passwordMatches = await bcrypt.compare(password, configuredHash);
      const expected = Buffer.from(username);
      const supplied = Buffer.from(suppliedUser);
      const usernameMatches = expected.length === supplied.length && timingSafeEqual(expected, supplied);
      if (!passwordMatches || !usernameMatches) return res.status(401).json({ error: "Usuário ou senha inválidos." });
      req.session.regenerate((error) => {
        if (error) return next(error);
        req.session.authenticated = true;
        req.session.save((saveError) => saveError ? next(saveError) : res.json({ authenticated: true }));
      });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/session", (req, res) => res.json({ authenticated: req.session.authenticated === true }));
  app.use("/api", (req, res, next) => {
    if (req.session.authenticated !== true) return res.status(401).json({ error: "Entre na sua conta para continuar." });
    next();
  });
  app.post("/api/password", loginLimiter, async (req, res, next) => {
    try {
      const { currentPassword, newPassword } = req.body ?? {};
      if (typeof currentPassword !== "string" || typeof newPassword !== "string" ||
          Buffer.byteLength(currentPassword, "utf8") > 72 || Buffer.byteLength(newPassword, "utf8") < 16 ||
          Buffer.byteLength(newPassword, "utf8") > 72) {
        return res.status(400).json({ error: "A nova senha deve ter entre 16 e 72 bytes UTF-8." });
      }
      const configuredHash = await repository.readPasswordHash() ?? passwordHash;
      if (!await bcrypt.compare(currentPassword, configuredHash)) {
        return res.status(401).json({ error: "A senha atual está incorreta." });
      }
      await repository.writePasswordHash(await bcrypt.hash(newPassword, 12));
      req.session.regenerate((error) => {
        if (error) return next(error);
        req.session.authenticated = true;
        req.session.save((saveError) => saveError ? next(saveError) : res.json({ changed: true }));
      });
    } catch (error) {
      next(error);
    }
  });
  app.post("/api/logout", (req, res, next) => {
    req.session.destroy((error) => {
      if (error) return next(error);
      res.clearCookie(production ? "__Host-acsale.sid" : "acsale.sid", { path: "/", httpOnly: true, secure: production, sameSite: "strict" });
      res.json({ authenticated: false });
    });
  });
  app.get("/api/data", async (_req, res, next) => {
    try {
      res.json(await repository.read());
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/notifications", async (_req, res, next) => {
    try {
      res.json({ notifications: await repository.listNotifications() });
    } catch (error) {
      next(error);
    }
  });
  app.patch("/api/notifications/:id", async (req, res, next) => {
    if (!req.params.id || req.params.id.length > 128) return res.status(400).json({ error: "Identificador de notificação inválido." });
    try {
      const updated = await repository.markNotificationRead(req.params.id);
      if (!updated) return res.status(404).json({ error: "Notificação não encontrada." });
      res.json({ read: true });
    } catch (error) {
      next(error);
    }
  });
  app.get("/api/push/public-key", (_req, res) => {
    if (!pushConfigured) return res.status(503).json({ error: "Notificações push não estão configuradas no servidor." });
    res.json({ publicKey: vapidPublicKey });
  });
  app.get("/api/push-subscriptions", async (_req, res, next) => {
    try {
      const subscriptions = await repository.listPushSubscriptions();
      res.json({ endpoints: subscriptions.map((item) => item.endpoint) });
    } catch (error) {
      next(error);
    }
  });
  app.put("/api/push-subscriptions", async (req, res, next) => {
    if (!pushConfigured) return res.status(503).json({ error: "Notificações push não estão configuradas no servidor." });
    const parsed = pushSubscriptionSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Inscrição push inválida." });
    try {
      await repository.savePushSubscription(parsed.data);
      res.status(201).json({ subscribed: true });
    } catch (error) {
      next(error);
    }
  });
  app.delete("/api/push-subscriptions", async (req, res, next) => {
    const parsed = pushSubscriptionRemovalSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Inscrição push inválida." });
    try {
      await repository.deletePushSubscription(parsed.data.endpoint);
      res.json({ subscribed: false });
    } catch (error) {
      next(error);
    }
  });
  app.post("/api/insights", insightsLimiter, async (req, res) => {
    if (!morphApiKey) return res.status(503).json({ error: "Insights com IA indisponíveis. Configure MORPH_API_KEY nos segredos do servidor." });
    const parsed = financialInsightsSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Resumo financeiro inválido." });

    let response;
    try {
      response = await fetch("https://api.morphllm.com/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${morphApiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "morph-glm53flash",
          temperature: 0.2,
          max_tokens: 450,
          reasoning_effort: "none",
          messages: [
            {
              role: "system",
              content: "Você gera insights financeiros em português do Brasil, de forma breve e cuidadosa. Use somente os números recebidos. Apresente no máximo três observações práticas sobre fluxo de caixa e metas; se não houver dados suficientes, diga isso claramente. Não invente receitas, despesas, rendimentos ou fatos; não recomende produtos financeiros e não trate projeções como garantias. Isto é informação, não aconselhamento financeiro."
            },
            { role: "user", content: JSON.stringify(parsed.data) }
          ]
        }),
        signal: AbortSignal.timeout(20000)
      });
    } catch (error) {
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        return res.status(504).json({ error: "A geração de insights excedeu o tempo limite. Tente novamente." });
      }
      return res.status(502).json({ error: "Não foi possível conectar ao serviço de insights. Tente novamente." });
    }

    if (!response.ok) return res.status(502).json({ error: "O serviço de insights não concluiu a solicitação. Tente novamente mais tarde." });
    let result;
    try {
      result = await response.json();
    } catch {
      return res.status(502).json({ error: "O serviço de insights retornou uma resposta inválida." });
    }
    const content = result?.choices?.[0]?.message?.content;
    const insight = typeof content === "string"
      ? content.trim()
      : Array.isArray(content)
        ? content.flatMap((part) => part && typeof part === "object" && "text" in part && typeof part.text === "string" ? [part.text] : []).join("\n").trim()
        : "";
    if (!insight) {
      return res.status(502).json({ error: "O serviço de insights não retornou uma análise válida." });
    }
    res.json({ insight: insight.slice(0, 2000) });
  });
  app.put("/api/data", async (req, res, next) => {
    const parsed = updateSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Dados inválidos. Revise o arquivo ou os valores informados." });
    try {
      const version = await repository.write(parsed.data.version, parsed.data.data);
      if (version === null) return res.status(409).json({ error: "Os dados foram alterados em outra sessão. Exporte sua cópia antes de recarregar." });
      res.json({ version });
    } catch (error) {
      next(error);
    }
  });
  app.use("/api", (_req, res) => res.status(404).json({ error: "Recurso não encontrado." }));
  app.use(express.static(distPath, { index: false, maxAge: 0 }));
  app.get("/{*path}", (_req, res) => res.sendFile(path.join(distPath, "index.html")));
  app.use((error, _req, res, _next) => {
    console.error("Erro no servidor:", error instanceof Error ? error.message : "erro desconhecido");
    if (error?.type === "entity.too.large") return res.status(413).json({ error: "Arquivo maior que o limite permitido." });
    if (error instanceof SyntaxError && error.status === 400) return res.status(400).json({ error: "JSON inválido." });
    res.status(500).json({ error: "Não foi possível concluir a operação. Tente novamente." });
  });
  return app;
}
