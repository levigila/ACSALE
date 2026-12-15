import { randomUUID } from "node:crypto";

export function createRepository(pool) {
  return {
    async read() {
      const result = await pool.query("SELECT version, data FROM financial_document WHERE id = 1");
      if (result.rowCount === 0) return { version: 0, data: null };
      return { version: result.rows[0].version, data: result.rows[0].data };
    },
    async write(expectedVersion, data) {
      const result = expectedVersion === 0
        ? await pool.query(
          "INSERT INTO financial_document (id, version, data) SELECT 1, 1, $1::jsonb WHERE NOT EXISTS (SELECT 1 FROM financial_document WHERE id = 1) ON CONFLICT (id) DO NOTHING RETURNING version",
          [JSON.stringify(data)]
        )
        : await pool.query(
          "UPDATE financial_document SET data = $2::jsonb, version = version + 1, updated_at = now() WHERE id = 1 AND version = $1::integer RETURNING version",
          [expectedVersion, JSON.stringify(data)]
        );
      return result.rowCount === 1 ? result.rows[0].version : null;
    },
    async readPasswordHash() {
      const result = await pool.query("SELECT password_hash FROM admin_credential WHERE id = 1");
      return result.rowCount === 0 ? null : result.rows[0].password_hash;
    },
    async writePasswordHash(passwordHash) {
      await pool.query(
        "INSERT INTO admin_credential (id, password_hash, updated_at) VALUES (1, $1, now()) ON CONFLICT (id) DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = now()",
        [passwordHash]
      );
    },
    async listNotifications(limit = 100) {
      const result = await pool.query(
        "SELECT id, alert_key AS \"alertKey\", type, severity, title, body, created_at AS \"createdAt\", read_at AS \"readAt\", target_page AS \"targetPage\" FROM financial_notification ORDER BY created_at DESC LIMIT $1",
        [limit]
      );
      return result.rows;
    },
    async markNotificationRead(id) {
      const result = await pool.query(
        "UPDATE financial_notification SET read_at = now() WHERE id = $1 RETURNING id",
        [id]
      );
      return result.rowCount === 1;
    },
    async createDailyAlertRun(runDate, alerts) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const existing = await client.query(
          "SELECT run_date FROM financial_alert_run WHERE run_date = $1",
          [runDate]
        );
        if (existing.rowCount > 0) {
          await client.query("COMMIT");
          return { processed: false, inserted: [] };
        }
        const run = await client.query(
          "INSERT INTO financial_alert_run (run_date, alert_count) VALUES ($1, 0) RETURNING run_date",
          [runDate]
        );
        if (run.rowCount !== 1) throw new Error("Não foi possível registrar a execução diária de alertas.");
        const inserted = [];
        for (const alert of alerts) {
          const result = await client.query(
            "INSERT INTO financial_notification (id, alert_key, type, severity, title, body, target_page) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (alert_key) DO NOTHING RETURNING id, alert_key AS \"alertKey\", type, severity, title, body, created_at AS \"createdAt\", read_at AS \"readAt\", target_page AS \"targetPage\"",
            [randomUUID(), alert.alertKey, alert.type, alert.severity, alert.title, alert.body, alert.targetPage]
          );
          if (result.rowCount === 1) inserted.push(result.rows[0]);
        }
        await client.query(
          "UPDATE financial_alert_run SET alert_count = $2 WHERE run_date = $1",
          [runDate, inserted.length]
        );
        await client.query("COMMIT");
        return { processed: true, inserted };
      } catch (error) {
        await client.query("ROLLBACK");
        if (error?.code === "23505") return { processed: false, inserted: [] };
        throw error;
      } finally {
        client.release();
      }
    },
    async listPushSubscriptions() {
      const result = await pool.query("SELECT endpoint, p256dh, auth FROM push_subscription");
      return result.rows;
    },
    async savePushSubscription(subscription) {
      await pool.query(
        "INSERT INTO push_subscription (endpoint, p256dh, auth) VALUES ($1, $2, $3) ON CONFLICT (endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth",
        [subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth]
      );
    },
    async deletePushSubscription(endpoint) {
      await pool.query("DELETE FROM push_subscription WHERE endpoint = $1", [endpoint]);
    }
  };
}

export async function initializeDatabase(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS financial_document (
      id integer PRIMARY KEY CHECK (id = 1),
      version integer NOT NULL CHECK (version > 0),
      data jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS admin_credential (
      id integer PRIMARY KEY CHECK (id = 1),
      password_hash text NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS financial_notification (
      id text PRIMARY KEY,
      alert_key text NOT NULL UNIQUE,
      type text NOT NULL CHECK (type IN ('due', 'weekly', 'reserve', 'goal')),
      severity text NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
      title text NOT NULL,
      body text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      read_at timestamptz,
      target_page text NOT NULL CHECK (target_page IN ('entries', 'accounts', 'goals'))
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS financial_alert_run (
      run_date date PRIMARY KEY,
      alert_count integer NOT NULL CHECK (alert_count >= 0),
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS push_subscription (
      endpoint text PRIMARY KEY,
      p256dh text NOT NULL,
      auth text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}
