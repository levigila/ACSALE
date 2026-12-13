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
}
