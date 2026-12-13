import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import pg from "pg";
import connectPgSimple from "connect-pg-simple";
import session from "express-session";
import { createApp } from "./app.mjs";
import { createRepository, initializeDatabase } from "./repository.mjs";

const { DATABASE_URL, SESSION_SECRET, ADMIN_USERNAME, ADMIN_PASSWORD_HASH, PUBLIC_ORIGIN, NODE_ENV, PORT } = process.env;
const production = NODE_ENV === "production";
if (!DATABASE_URL || !SESSION_SECRET || SESSION_SECRET.length < 32 || !ADMIN_USERNAME || !ADMIN_PASSWORD_HASH || !PUBLIC_ORIGIN) {
  throw new Error("Configure DATABASE_URL, SESSION_SECRET (32+ caracteres), ADMIN_USERNAME, ADMIN_PASSWORD_HASH e PUBLIC_ORIGIN.");
}
const origin = new URL(PUBLIC_ORIGIN);
if (origin.origin !== PUBLIC_ORIGIN || (production && origin.protocol !== "https:")) {
  throw new Error("PUBLIC_ORIGIN deve ser uma origem exata, HTTPS em produção, sem barra final.");
}
if (!/^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(ADMIN_PASSWORD_HASH)) {
  throw new Error("ADMIN_PASSWORD_HASH deve conter um hash bcrypt válido.");
}

const distPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const indexHtml = await readFile(path.join(distPath, "index.html"), "utf8");
if (!indexHtml.includes('<meta name="acsale-storage-mode" content="server" />')) {
  throw new Error("Frontend incorreto. Execute npm run build:server antes de iniciar.");
}
const pool = new pg.Pool({ connectionString: DATABASE_URL });
await initializeDatabase(pool);
const PgStore = connectPgSimple(session);
const sessionStore = new PgStore({ pool, createTableIfMissing: true, pruneSessionInterval: 900 });
const app = createApp({
  repository: createRepository(pool),
  sessionStore,
  username: ADMIN_USERNAME,
  passwordHash: ADMIN_PASSWORD_HASH,
  sessionSecret: SESSION_SECRET,
  publicOrigin: PUBLIC_ORIGIN,
  production,
  distPath
});
const server = app.listen(Number(PORT || 3000), "0.0.0.0", () => console.log("ACSALE iniciado."));
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(async () => {
      sessionStore.close();
      await pool.end();
      process.exit(0);
    });
  });
}
