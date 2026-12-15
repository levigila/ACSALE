import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import pg from "pg";
import bcrypt from "bcryptjs";
import connectPgSimple from "connect-pg-simple";
import session from "express-session";
import { createApp } from "./app.mjs";
import { resolveRuntimeConfig } from "./config.mjs";
import { createRepository, initializeDatabase } from "./repository.mjs";

const config = await resolveRuntimeConfig(process.env, bcrypt.hash);

const distPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
const indexHtml = await readFile(path.join(distPath, "index.html"), "utf8");
if (!indexHtml.includes('<meta name="acsale-storage-mode" content="server" />')) {
  throw new Error("Frontend incorreto. Execute npm run build:server antes de iniciar.");
}
const pool = new pg.Pool({ connectionString: config.databaseUrl });
await initializeDatabase(pool);
const PgStore = connectPgSimple(session);
const sessionStore = new PgStore({ pool, createTableIfMissing: true, pruneSessionInterval: 900 });
const app = createApp({
  repository: createRepository(pool),
  sessionStore,
  username: config.username,
  passwordHash: config.passwordHash,
  sessionSecret: config.sessionSecret,
  publicOrigin: config.publicOrigin,
  production: config.production,
  distPath,
  morphApiKey: process.env.MORPH_API_KEY
});
const server = app.listen(config.port, "0.0.0.0", () => console.log("ACSALE iniciado."));
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(async () => {
      sessionStore.close();
      await pool.end();
      process.exit(0);
    });
  });
}
