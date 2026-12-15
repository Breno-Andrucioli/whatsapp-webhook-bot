// Armazenamento em PostgreSQL. As tabelas são criadas na partida (CREATE IF NOT EXISTS), sem passo manual.
const { Pool } = require('pg');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS wa_contacts (
  phone              TEXT PRIMARY KEY,
  name               TEXT,
  opted_out          BOOLEAN NOT NULL DEFAULT FALSE,
  opted_changed_at   TIMESTAMPTZ,
  last_auto_reply_at TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS wa_inbound (
  id            BIGSERIAL PRIMARY KEY,
  wa_message_id TEXT UNIQUE,
  phone         TEXT NOT NULL,
  name          TEXT,
  type          TEXT,
  text          TEXT,
  action        TEXT,
  received_at   TIMESTAMPTZ NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS wa_inbound_created ON wa_inbound (created_at);
CREATE TABLE IF NOT EXISTS wa_outbound (
  id            BIGSERIAL PRIMARY KEY,
  wa_message_id TEXT UNIQUE,
  phone         TEXT NOT NULL,
  kind          TEXT NOT NULL,
  body          JSONB,
  status        TEXT NOT NULL,
  error         TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status_at     TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS wa_outbound_created ON wa_outbound (created_at);
`;

// Status da Meta chegam fora de ordem: "delivered" depois de "read" não pode rebaixar.
const rank = expr => `(CASE ${expr} WHEN 'accepted' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 WHEN 'failed' THEN 4 ELSE 0 END)`;

function createPostgresStore(databaseUrl) {
  const ssl = /localhost|127\.0\.0\.1|\.railway\.internal/.test(databaseUrl) ? false : { rejectUnauthorized: false };
  const pool = new Pool({ connectionString: databaseUrl, ssl, max: 5 });

  return {
    async init() { await pool.query(SCHEMA); },
    async ping() { await pool.query('SELECT 1'); },
    async close() { await pool.end(); },

    // Grava a mensagem uma vez só (a Meta reenvia eventos). isNew=false para reenvio.
    async insertInbound({ waMessageId, phone, name, type, text, receivedAt }) {
      await pool.query(
        `INSERT INTO wa_contacts (phone, name) VALUES ($1, $2)
         ON CONFLICT (phone) DO UPDATE SET name = COALESCE(EXCLUDED.name, wa_contacts.name), updated_at = NOW()`,
        [phone, name]);
      const r = await pool.query(
        `INSERT INTO wa_inbound (wa_message_id, phone, name, type, text, received_at)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (wa_message_id) DO NOTHING RETURNING id`,
        [waMessageId, phone, name, type, text, receivedAt]);
      return { id: r.rows[0] ? Number(r.rows[0].id) : null, isNew: r.rowCount === 1 };
    },

    async setAction(id, action) {
      await pool.query(`UPDATE wa_inbound SET action = $2 WHERE id = $1`, [id, action]);
    },

    async setOptOut(phone, optedOut) {
      await pool.query(
        `INSERT INTO wa_contacts (phone, opted_out, opted_changed_at) VALUES ($1, $2, NOW())
         ON CONFLICT (phone) DO UPDATE SET opted_out = $2, opted_changed_at = NOW(), updated_at = NOW()`,
        [phone, optedOut]);
    },

    async getContact(phone) {
      const r = await pool.query(`SELECT phone, name, opted_out, opted_changed_at, last_auto_reply_at, created_at FROM wa_contacts WHERE phone = $1`, [phone]);
      return r.rows[0] || null;
    },

    // Reserva a resposta automática de forma atômica: duas mensagens juntas da mesma pessoa
    // não passam as duas. true = pode responder agora.
    async claimAutoReply(phone, intervalHours) {
      const r = await pool.query(
        `UPDATE wa_contacts SET last_auto_reply_at = NOW(), updated_at = NOW()
          WHERE phone = $1 AND opted_out = FALSE
            AND (last_auto_reply_at IS NULL OR last_auto_reply_at < NOW() - make_interval(hours => $2::int))
          RETURNING phone`,
        [phone, Math.ceil(intervalHours)]);
      return r.rowCount === 1;
    },

    async insertOutbound({ waMessageId, phone, kind, body, status, error }) {
      await pool.query(
        `INSERT INTO wa_outbound (wa_message_id, phone, kind, body, status, error) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (wa_message_id) DO NOTHING`,
        [waMessageId || null, phone, kind, body ? JSON.stringify(body) : null, status, error || null]);
    },

    // Atualiza o status de um envio nosso. Envios que não saíram por aqui são ignorados.
    async recordStatus({ waMessageId, status, error }) {
      const r = await pool.query(
        `UPDATE wa_outbound SET status = $2, error = COALESCE($3, error), status_at = NOW()
          WHERE wa_message_id = $1 AND ${rank('$2::text')} >= ${rank('status')}`,
        [waMessageId, status, error || null]);
      return r.rowCount === 1;
    },

    async listInbound({ since, limit }) {
      const r = await pool.query(
        `SELECT id, wa_message_id, phone, name, type, text, action, received_at FROM wa_inbound
          WHERE ($1::timestamptz IS NULL OR received_at > $1) ORDER BY received_at DESC, id DESC LIMIT $2`,
        [since || null, limit]);
      return r.rows;
    },

    async listOutbound({ since, limit }) {
      const r = await pool.query(
        `SELECT id, wa_message_id, phone, kind, status, error, created_at, status_at FROM wa_outbound
          WHERE ($1::timestamptz IS NULL OR created_at > $1) ORDER BY created_at DESC, id DESC LIMIT $2`,
        [since || null, limit]);
      return r.rows;
    }
  };
}

module.exports = { createPostgresStore };
