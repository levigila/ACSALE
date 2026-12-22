import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { documentSchema } from "./schema.mjs";
import { createDailyAlerts } from "./alerts.mjs";
import { accountReferences, prepareLinkedAction } from "./assistantActions.mjs";

async function refreshEntryAlerts(client, changedEntryIds, alerts, today) {
  const changedIds = new Set(changedEntryIds);
  if (!changedIds.size) return;
  const existing = await client.query(
    "SELECT id, alert_key AS \"alertKey\" FROM financial_notification WHERE type = 'due'"
  );
  const isForChangedEntry = (alertKey) => [...changedIds].some((id) =>
    alertKey.startsWith(`due:${id}:`) ||
    alertKey.startsWith(`overdue:${id}:`) ||
    alertKey === `autodebit-shortfall:${id}`
  );
  const desiredDueAlerts = alerts.filter((alert) =>
    alert.type === "due" && isForChangedEntry(alert.alertKey)
  );
  const desiredKeys = new Set(desiredDueAlerts.map((alert) => alert.alertKey));
  for (const notification of existing.rows) {
    if (isForChangedEntry(notification.alertKey) && !desiredKeys.has(notification.alertKey)) {
      await client.query("DELETE FROM financial_notification WHERE id = $1", [notification.id]);
    }
  }
  for (const alert of desiredDueAlerts) {
    await client.query(
      `INSERT INTO financial_notification
        (id, alert_key, type, severity, title, body, target_page)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (alert_key) DO UPDATE SET
        severity = EXCLUDED.severity, title = EXCLUDED.title, body = EXCLUDED.body,
        target_page = EXCLUDED.target_page, created_at = now(), read_at = NULL`,
      [randomUUID(), alert.alertKey, alert.type, alert.severity, alert.title, alert.body, alert.targetPage]
    );
  }
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  const weeklyKey = `weekly:${date.toISOString().slice(0, 10)}`;
  const weeklyAlert = alerts.find((alert) => alert.alertKey === weeklyKey);
  if (weeklyAlert) {
    await client.query(
      `INSERT INTO financial_notification
        (id, alert_key, type, severity, title, body, target_page)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (alert_key) DO UPDATE SET
        severity = EXCLUDED.severity, title = EXCLUDED.title, body = EXCLUDED.body,
        target_page = EXCLUDED.target_page, created_at = now(), read_at = NULL`,
      [randomUUID(), weeklyAlert.alertKey, weeklyAlert.type, weeklyAlert.severity,
        weeklyAlert.title, weeklyAlert.body, weeklyAlert.targetPage]
    );
  } else {
    await client.query("DELETE FROM financial_notification WHERE alert_key = $1", [weeklyKey]);
  }
}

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
    async writeAndRefreshEntryAlerts(expectedVersion, data, changedEntryIds, alerts, today) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = expectedVersion === 0
          ? await client.query(
            "INSERT INTO financial_document (id, version, data) SELECT 1, 1, $1::jsonb WHERE NOT EXISTS (SELECT 1 FROM financial_document WHERE id = 1) ON CONFLICT (id) DO NOTHING RETURNING version",
            [JSON.stringify(data)]
          )
          : await client.query(
            "UPDATE financial_document SET data = $2::jsonb, version = version + 1, updated_at = now() WHERE id = 1 AND version = $1::integer RETURNING version",
            [expectedVersion, JSON.stringify(data)]
          );
        if (result.rowCount !== 1) {
          await client.query("COMMIT");
          return null;
        }

        await refreshEntryAlerts(client, changedEntryIds, alerts, today);

        await client.query("COMMIT");
        return result.rows[0].version;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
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
    async clearNotifications() {
      await pool.query("DELETE FROM financial_notification");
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
    },
    async listAssistantMessages(limit = 60) {
      const result = await pool.query(
        `SELECT m.id, m.role, m.content, m.created_at AS "createdAt"
        FROM (
          SELECT * FROM financial_chat_message ORDER BY created_at DESC, role ASC, id DESC LIMIT $1
        ) m
        ORDER BY m.created_at ASC, m.role DESC, m.id ASC`,
        [limit]
      );
      if (!result.rows.length) return [];
      const ids = result.rows.map((message) => message.id);
      const links = await pool.query(
        `SELECT mp.message_id AS "messageId", p.id AS "proposalId", p.payload AS proposal,
          p.status AS "proposalStatus", p.audit_id AS "auditId",
          a.actor AS "auditActor", a.created_at AS "auditCreatedAt",
          a.before_entry AS "auditBefore", a.after_entry AS "auditAfter",
          a.change_set AS "auditChangeSet", a.undone_at AS "undoneAt"
        FROM financial_chat_message_proposal mp
        JOIN financial_chat_proposal p ON p.id = mp.proposal_id
        LEFT JOIN financial_chat_audit a ON a.id = p.audit_id
        WHERE mp.message_id = ANY($1::text[])
        ORDER BY mp.position`,
        [ids]
      );
      const byMessage = new Map();
      for (const link of links.rows) {
        byMessage.set(link.messageId, [...(byMessage.get(link.messageId) ?? []), link]);
      }
      return result.rows.map((message) => ({
        ...message,
        proposals: (byMessage.get(message.id) ?? []).map((link) => ({
          ...link,
          proposal: link.proposal && typeof link.proposal === "object" && !("type" in link.proposal)
            ? { type: "entry", ...link.proposal }
            : link.proposal
        }))
      }));
    },
    async clearAssistantHistory() {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("DELETE FROM financial_chat_message_proposal");
        await client.query("DELETE FROM financial_chat_message");
        await client.query("DELETE FROM financial_chat_proposal WHERE audit_id IS NULL");
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async appendAssistantTurn(userContent, assistantContent, proposals) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const proposalIds = [];
        for (const proposal of proposals) {
          const proposalId = randomUUID();
          proposalIds.push(proposalId);
          await client.query(
            "INSERT INTO financial_chat_proposal (id, payload, status) VALUES ($1, $2::jsonb, 'pending')",
            [proposalId, JSON.stringify(proposal)]
          );
        }
        await client.query(
          "INSERT INTO financial_chat_message (id, role, content) VALUES ($1, 'user', $2)",
          [randomUUID(), userContent]
        );
        const assistantMessageId = randomUUID();
        await client.query(
          "INSERT INTO financial_chat_message (id, role, content, proposal_id) VALUES ($1, 'assistant', $2, $3)",
          [assistantMessageId, assistantContent, proposalIds[0] ?? null]
        );
        for (const [position, proposalId] of proposalIds.entries()) {
          await client.query(
            "INSERT INTO financial_chat_message_proposal (message_id, proposal_id, position) VALUES ($1, $2, $3)",
            [assistantMessageId, proposalId, position]
          );
        }
        await client.query("COMMIT");
        return proposalIds;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async getAssistantProposal(id) {
      const result = await pool.query(
        "SELECT id, payload, status, audit_id AS \"auditId\" FROM financial_chat_proposal WHERE id = $1",
        [id]
      );
      return result.rowCount === 1 ? result.rows[0] : null;
    },
    async updateAssistantProposal(id, payload) {
      const result = await pool.query(
        "UPDATE financial_chat_proposal SET payload = $2::jsonb, updated_at = now() WHERE id = $1 AND status = 'pending' RETURNING id",
        [id, JSON.stringify(payload)]
      );
      return result.rowCount === 1;
    },
    async cancelAssistantProposal(id) {
      const result = await pool.query(
        "UPDATE financial_chat_proposal SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'pending' RETURNING id",
        [id]
      );
      return result.rowCount === 1;
    },
    async confirmAssistantProposal(id, expectedVersion, actor, today, expectedPayload) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const proposalResult = await client.query(
          "SELECT payload, status FROM financial_chat_proposal WHERE id = $1 FOR UPDATE",
          [id]
        );
        if (proposalResult.rowCount !== 1) {
          await client.query("ROLLBACK");
          return { status: "not_found" };
        }
        if (proposalResult.rows[0].status !== "pending") {
          await client.query("ROLLBACK");
          return { status: "not_pending" };
        }
        if (!isDeepStrictEqual(proposalResult.rows[0].payload, expectedPayload)) {
          await client.query("ROLLBACK");
          return { status: "conflict" };
        }
        const documentResult = await client.query(
          "SELECT version, data FROM financial_document WHERE id = 1 FOR UPDATE"
        );
        if (documentResult.rowCount !== 1 || documentResult.rows[0].version !== expectedVersion) {
          await client.query("ROLLBACK");
          return { status: "conflict" };
        }
        const proposal = proposalResult.rows[0].payload;
        const { document, changeSet } = applyAssistantProposal(documentResult.rows[0].data, proposal);
        const parsedDocument = documentSchema.safeParse(document);
        if (!parsedDocument.success) {
          await client.query("ROLLBACK");
          return { status: "invalid_data" };
        }
        const version = expectedVersion + 1;
        await client.query(
          "UPDATE financial_document SET data = $1::jsonb, version = $2, updated_at = now() WHERE id = 1",
          [JSON.stringify(parsedDocument.data), version]
        );
        const entryIds = changeSet.filter((change) => change.collection === "entries").map((change) => change.id);
        if (entryIds.length) await refreshEntryAlerts(client, entryIds, createDailyAlerts(parsedDocument.data, today), today);
        const auditId = randomUUID();
        const primaryChange = changeSet[0];
        await client.query(
          "INSERT INTO financial_chat_audit (id, proposal_id, entry_id, actor, action, before_entry, after_entry, change_set) VALUES ($1, $2, $3, $4, 'add', $5::jsonb, $6::jsonb, $7::jsonb)",
          [auditId, id, primaryChange.id, actor, JSON.stringify(primaryChange.before), JSON.stringify(primaryChange.after), JSON.stringify(changeSet)]
        );
        await client.query(
          "UPDATE financial_chat_proposal SET status = 'confirmed', audit_id = $2, updated_at = now() WHERE id = $1",
          [id, auditId]
        );
        await client.query("COMMIT");
        return { status: "confirmed", version, auditId };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    async undoAssistantAction(auditId, expectedVersion, actor, today) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const auditResult = await client.query(
          "SELECT id, proposal_id, entry_id, after_entry, change_set, undone_at FROM financial_chat_audit WHERE id = $1 AND action = 'add' FOR UPDATE",
          [auditId]
        );
        if (auditResult.rowCount !== 1 || auditResult.rows[0].undone_at) {
          await client.query("ROLLBACK");
          return { status: "not_found" };
        }
        const documentResult = await client.query(
          "SELECT version, data FROM financial_document WHERE id = 1 FOR UPDATE"
        );
        if (documentResult.rowCount !== 1 || documentResult.rows[0].version !== expectedVersion) {
          await client.query("ROLLBACK");
          return { status: "conflict" };
        }
        const audit = auditResult.rows[0];
        const document = documentResult.rows[0].data;
        const changeSet = audit.change_set ?? [{ collection: "entries", id: audit.entry_id, before: null, after: audit.after_entry }];
        const undoResult = reverseAssistantChanges(document, changeSet);
        if (!undoResult) {
          await client.query("ROLLBACK");
          return { status: "changed" };
        }
        const parsedDocument = documentSchema.safeParse(undoResult.document);
        if (!parsedDocument.success) {
          await client.query("ROLLBACK");
          return { status: "changed" };
        }
        const version = expectedVersion + 1;
        await client.query(
          "UPDATE financial_document SET data = $1::jsonb, version = $2, updated_at = now() WHERE id = 1",
          [JSON.stringify(parsedDocument.data), version]
        );
        const entryIds = changeSet.filter((change) => change.collection === "entries").map((change) => change.id);
        if (entryIds.length) await refreshEntryAlerts(client, entryIds, createDailyAlerts(parsedDocument.data, today), today);
        await client.query(
          "UPDATE financial_chat_audit SET undone_at = now() WHERE id = $1",
          [auditId]
        );
        await client.query(
          "UPDATE financial_chat_proposal SET status = 'undone', updated_at = now() WHERE id = $1",
          [audit.proposal_id]
        );
        await client.query(
          "INSERT INTO financial_chat_audit (id, proposal_id, entry_id, actor, action, before_entry, after_entry, change_set) VALUES ($1, $2, $3, $4, 'undo', $5::jsonb, NULL, $6::jsonb)",
          [randomUUID(), audit.proposal_id, audit.entry_id, actor, JSON.stringify(audit.after_entry), JSON.stringify(changeSet)]
        );
        await client.query("COMMIT");
        return { status: "undone", version };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    }
  };
}

function applyAssistantProposal(source, proposal) {
  if (["entry_update", "delete", "record_create", "record_update", "category_create", "category_update", "settings_update"].includes(proposal.type)) {
    return prepareLinkedAction(source, proposal);
  }
  const document = structuredClone(source);
  const changeSet = [];
  const recordChange = (collection, before, after) => {
    const id = after?.id ?? before?.id;
    changeSet.push({ collection, id, before: before ?? null, after: after ?? null });
    const items = [...(document[collection] ?? [])];
    const index = items.findIndex((item) => item.id === id);
    if (after === null) {
      if (index >= 0) items.splice(index, 1);
    } else if (index >= 0) {
      items[index] = after;
    } else {
      items.push(after);
    }
    document[collection] = items;
  };

  if (proposal.type === "entry") {
    const { type: _type, ...entryProposal } = proposal;
    const entry = {
      id: randomUUID(),
      ...entryProposal,
      confidence: entryProposal.status === "settled" ? "confirmed" : "pending",
      note: ""
    };
    recordChange("entries", null, entry);
  } else if (proposal.type === "transfer") {
    const { type: _type, ...transferProposal } = proposal;
    const transfer = { id: randomUUID(), ...transferProposal };
    recordChange("transfers", null, transfer);
  } else if (proposal.type === "goal") {
    const index = document.goals.findIndex((goal) => goal.id === proposal.goalId);
    if (index < 0) throw new Error("Meta não encontrada.");
    const before = document.goals[index];
    const { type: _type, goalId: _goalId, ...updates } = proposal;
    recordChange("goals", before, { ...before, ...updates });
  } else if (proposal.type === "goal_create") {
    const goal = {
      id: randomUUID(),
      scope: proposal.scope,
      name: proposal.name,
      targetCents: proposal.targetCents,
      currentCents: 0,
      targetDate: proposal.targetDate,
      monthlyContributionCents: proposal.monthlyContributionCents,
      priority: "normal"
    };
    recordChange("goals", null, goal);
  } else if (proposal.type === "card") {
    const index = document.cards.findIndex((card) => card.id === proposal.cardId);
    if (index < 0) throw new Error("Cartão não encontrado.");
    const before = document.cards[index];
    const { type: _type, cardId: _cardId, ...updates } = proposal;
    recordChange("cards", before, { ...before, ...updates });
  } else if (proposal.type === "installment") {
    const planId = randomUUID();
    const entries = proposal.installments.map((installment, index) => ({
      id: randomUUID(),
      date: installment.date,
      kind: "expense",
      amountCents: installment.amountCents,
      category: proposal.category,
      description: `${proposal.name} (${index + 1}/${proposal.installments.length})`,
      account: proposal.account,
      status: installment.status,
      confidence: installment.status === "settled" ? "confirmed" : "pending",
      scope: proposal.scope,
      note: "",
      installmentPlanId: planId
    }));
    const plan = {
      id: planId,
      name: proposal.name,
      category: proposal.category,
      account: proposal.account,
      scope: proposal.scope,
      totalCents: entries.reduce((sum, entry) => sum + entry.amountCents, 0),
      entryIds: entries.map((entry) => entry.id)
    };
    recordChange("installmentPlans", null, plan);
    for (const entry of entries) recordChange("entries", null, entry);
  } else {
    throw new Error("Tipo de proposta não suportado.");
  }
  return { document, changeSet };
}

function reverseAssistantChanges(source, changeSet) {
  const document = structuredClone(source);
  for (const change of [...changeSet].reverse()) {
    if (change.property) {
      if (!isDeepStrictEqual(document[change.collection] ?? null, change.after)) return null;
      if (change.before === null) delete document[change.collection];
      else document[change.collection] = change.before;
      continue;
    }
    const items = [...(document[change.collection] ?? [])];
    const current = items.find((item) => item.id === change.id);
    if (change.after === null ? current !== undefined : !current || !isDeepStrictEqual(current, change.after)) return null;
    if (change.referencesBefore && !isDeepStrictEqual(accountReferences(document, change.after.name), change.referencesBefore)) return null;
    if (change.after === null && ["accounts", "cards"].includes(change.collection) &&
        [...document.accounts, ...document.cards].some((item) => item.name === change.before.name)) return null;
    const index = items.findIndex((item) => item.id === change.id);
    if (change.before === null) {
      if (index >= 0) items.splice(index, 1);
    } else if (index >= 0) {
      items[index] = change.before;
    } else {
      if (Number.isSafeInteger(change.index) && change.index >= 0) items.splice(Math.min(change.index, items.length), 0, change.before);
      else items.push(change.before);
    }
    document[change.collection] = items;
  }
  return { document };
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
  await pool.query(`
    CREATE TABLE IF NOT EXISTS financial_chat_message (
      id text PRIMARY KEY,
      role text NOT NULL CHECK (role IN ('user', 'assistant')),
      content text NOT NULL,
      proposal_id text,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS financial_chat_message_proposal (
      message_id text NOT NULL,
      proposal_id text NOT NULL,
      position integer NOT NULL,
      PRIMARY KEY (message_id, proposal_id)
    )
  `);
  await pool.query(`
    INSERT INTO financial_chat_message_proposal (message_id, proposal_id, position)
    SELECT id, proposal_id, 0 FROM financial_chat_message WHERE proposal_id IS NOT NULL
    ON CONFLICT (message_id, proposal_id) DO NOTHING
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS financial_chat_proposal (
      id text PRIMARY KEY,
      payload jsonb NOT NULL,
      status text NOT NULL CHECK (status IN ('pending', 'confirmed', 'cancelled', 'undone')),
      audit_id text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS financial_chat_audit (
      id text PRIMARY KEY,
      proposal_id text NOT NULL,
      entry_id text NOT NULL,
      actor text NOT NULL,
      action text NOT NULL CHECK (action IN ('add', 'undo')),
      before_entry jsonb,
      after_entry jsonb,
      change_set jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      undone_at timestamptz
    )
  `);
  await pool.query("ALTER TABLE financial_chat_audit ADD COLUMN IF NOT EXISTS actor text NOT NULL DEFAULT 'admin'");
  await pool.query("ALTER TABLE financial_chat_audit ADD COLUMN IF NOT EXISTS change_set jsonb");
}
