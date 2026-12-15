// Armazenamento em memória: usado nos testes e para rodar sem banco (some ao reiniciar).
// Mesmo comportamento do Postgres.
const RANK = { accepted: 0, sent: 1, delivered: 2, read: 3, failed: 4 };

function createMemoryStore(now = () => new Date()) {
  const contacts = new Map();
  const inbound = [];
  const outbound = [];
  let seq = 0;

  const contact = phone => {
    if (!contacts.has(phone)) {
      contacts.set(phone, { phone, user_id: null, name: null, opted_out: false, opted_changed_at: null, last_auto_reply_at: null, created_at: now() });
    }
    return contacts.get(phone);
  };

  return {
    _data: { contacts, inbound, outbound },
    async init() {},
    async ping() {},
    async close() {},

    async findKey(id) {
      const c = [...contacts.values()].reverse().find(x => x.user_id === id && x.phone !== id);
      return c ? c.phone : id;
    },

    async identify(phone, userId) {
      if (!phone) return this.findKey(userId);
      if (!userId) return phone;
      const c = contact(phone);
      c.user_id = userId;
      const old = contacts.get(userId);
      if (old) {
        contacts.delete(userId);
        if (old.opted_changed_at && (!c.opted_changed_at || old.opted_changed_at > c.opted_changed_at)) {
          c.opted_out = old.opted_out;
          c.opted_changed_at = old.opted_changed_at;
        }
        if (old.last_auto_reply_at > c.last_auto_reply_at) c.last_auto_reply_at = old.last_auto_reply_at;
        for (const m of [...inbound, ...outbound]) if (m.phone === userId) m.phone = phone;
      }
      return phone;
    },

    async insertInbound({ waMessageId, phone, name, type, text, receivedAt }) {
      const c = contact(phone);
      if (name) c.name = name;
      if (waMessageId && inbound.some(m => m.wa_message_id === waMessageId)) return { id: null, isNew: false };
      const row = { id: ++seq, wa_message_id: waMessageId, phone, name, type, text, action: null, received_at: receivedAt };
      inbound.push(row);
      return { id: row.id, isNew: true };
    },

    async setAction(id, action) {
      const m = inbound.find(x => x.id === id);
      if (m) m.action = action;
    },

    async setOptOut(phone, optedOut) {
      const c = contact(phone);
      c.opted_out = optedOut;
      c.opted_changed_at = now();
    },

    async getContact(phone) { return contacts.has(phone) ? { ...contacts.get(phone) } : null; },

    async claimAutoReply(phone, intervalHours) {
      const c = contact(phone);
      if (c.opted_out) return false;
      const limit = now().getTime() - Math.ceil(intervalHours) * 3600 * 1000;
      if (c.last_auto_reply_at && c.last_auto_reply_at.getTime() >= limit) return false;
      c.last_auto_reply_at = now();
      return true;
    },

    async insertOutbound({ waMessageId, phone, kind, body, status, error }) {
      if (waMessageId && outbound.some(o => o.wa_message_id === waMessageId)) return;
      outbound.push({ id: ++seq, wa_message_id: waMessageId || null, phone, kind, body, status, error: error || null, created_at: now(), status_at: null });
    },

    async recordStatus({ waMessageId, status, error }) {
      const o = outbound.find(x => x.wa_message_id === waMessageId);
      if (!o || (RANK[status] ?? 0) < (RANK[o.status] ?? 0)) return false;
      o.status = status;
      if (error) o.error = error;
      o.status_at = now();
      return true;
    },

    async listInbound({ since, limit }) {
      return inbound.filter(m => !since || m.received_at > new Date(since))
        .sort((a, b) => b.received_at - a.received_at || b.id - a.id).slice(0, limit);
    },

    async listOutbound({ since, limit }) {
      return outbound.filter(o => !since || o.created_at > new Date(since))
        .sort((a, b) => b.created_at - a.created_at || b.id - a.id).slice(0, limit);
    }
  };
}

module.exports = { createMemoryStore };
