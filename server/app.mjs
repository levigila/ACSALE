import express from "express";
import session from "express-session";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import bcrypt from "bcryptjs";
import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import { updateSchema } from "./schema.mjs";

export function createApp({ repository, sessionStore, username, passwordHash, sessionSecret, publicOrigin, production, distPath }) {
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
