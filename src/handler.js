// Processa um evento do webhook da Meta: mensagens recebidas e status de entrega.
const { keywordAction } = require('./keywords');
const { onlyDigits, isUserId, maskPhone, hmacSha256 } = require('./util');

// Tipos que não merecem resposta automática (reação, aviso do sistema, etc.).
const NO_REPLY_TYPES = new Set(['reaction', 'system', 'unsupported', 'ephemeral', 'request_welcome']);

function messageText(m) {
  return (m.text && m.text.body)
    || (m.button && m.button.text)
    || (m.interactive && m.interactive.button_reply && m.interactive.button_reply.title)
    || (m.interactive && m.interactive.list_reply && m.interactive.list_reply.title)
    || (m.image && m.image.caption) || (m.video && m.video.caption) || (m.document && m.document.caption)
    || `[${m.type || 'mensagem'}]`;
}

function createHandler({ config, store, sender, fetchImpl = globalThis.fetch, log = console }) {
  // Envia e registra. Erro de envio vira registro "failed", nunca exceção.
  async function reply(phone, text, kind) {
    const r = await sender.sendText(phone, text);
    await store.insertOutbound({ waMessageId: r.id, phone, kind, body: { text }, status: r.ok ? 'accepted' : 'failed', error: r.error });
    if (!r.ok) log.error(`WhatsApp: resposta (${kind}) não enviada para ${maskPhone(phone)} — ${r.error}`);
    return r;
  }

  async function forward(event) {
    if (!config.forwardUrl) return;
    const body = JSON.stringify(event);
    const headers = { 'Content-Type': 'application/json' };
    if (config.forwardSecret) headers['X-Signature-256'] = hmacSha256(config.forwardSecret, body);
    try {
      const res = await fetchImpl(config.forwardUrl, { method: 'POST', headers, body, signal: AbortSignal.timeout(5000) });
      if (!res.ok) log.error(`Repasse para FORWARD_URL respondeu ${res.status}`);
    } catch (err) {
      log.error(`Repasse para FORWARD_URL falhou — ${err.message}`);
    }
  }

  async function handleMessage(m, contacts) {
    // Quem usa nome de usuário no WhatsApp pode chegar sem telefone, só com from_user_id.
    const userId = isUserId(m.from_user_id) ? m.from_user_id : null;
    const from = onlyDigits(m.from);
    if (!from && !userId) { log.error('WhatsApp: mensagem sem telefone e sem ID de usuário — ignorada.'); return; }
    // Telefone se for conhecido (mesmo que não tenha vindo agora); senão, o ID de usuário.
    const phone = await store.identify(from || null, userId);
    const profile = contacts.find(c => (from && c.wa_id === m.from) || (userId && c.user_id === userId)) || contacts[0] || {};
    const name = (profile.profile && profile.profile.name) || null;
    const text = messageText(m);
    const receivedAt = m.timestamp ? new Date(parseInt(m.timestamp, 10) * 1000) : new Date();
    const type = m.type || 'text';

    const saved = await store.insertInbound({
      waMessageId: m.id || null, phone, type, receivedAt,
      name: config.storeContent ? name : null,
      text: config.storeContent ? String(text).slice(0, 4000) : null
    });
    // Reenvio da Meta: já tratado antes. Não responde de novo nem muda preferência.
    if (!saved.isNew) return;
    log.log(`💬 WhatsApp: mensagem de ${maskPhone(phone)} (${type})`);

    let action = keywordAction(text, config);
    if (action) {
      await store.setOptOut(phone, action === 'opt_out');
      const confirm = action === 'opt_out' ? config.optOutReply : config.optInReply;
      if (confirm) await reply(phone, confirm, action);
    } else if (config.autoReplyText && !NO_REPLY_TYPES.has(type)
               && await store.claimAutoReply(phone, config.autoReplyIntervalHours)) {
      action = 'auto_reply';
      await reply(phone, config.autoReplyText, 'auto_reply');
    }
    if (action) await store.setAction(saved.id, action);

    await forward({
      event: 'message', waMessageId: m.id || null, phone: isUserId(phone) ? null : phone, userId, name, type, text,
      receivedAt: receivedAt.toISOString(), action: action || null
    });
  }

  async function handleStatus(s) {
    const phone = onlyDigits(s.recipient_id) || null;
    const userId = isUserId(s.recipient_user_id) ? s.recipient_user_id : null;
    const errors = (s.errors || []).map(e =>
      `código ${e.code}: ${e.title || e.message || '?'}` + (e.error_data && e.error_data.details ? ` (${e.error_data.details})` : '')
    ).join('; ');
    await store.recordStatus({ waMessageId: s.id, status: s.status, error: errors || null });
    if (s.status === 'failed') {
      log.error(`❌ WhatsApp: mensagem NÃO entregue para ${maskPhone(phone || userId)} — ${errors || 'sem detalhe'}`);
    }
    await forward({ event: 'status', waMessageId: s.id, phone, userId, status: s.status, error: errors || null });
  }

  // Um erro numa mensagem não impede as outras do mesmo evento.
  return async function handleWebhook(body) {
    for (const entry of (body && body.entry) || []) {
      for (const change of entry.changes || []) {
        const v = change.value || {};
        for (const m of v.messages || []) {
          try { await handleMessage(m, v.contacts || []); }
          catch (err) { log.error(`WhatsApp: erro ao tratar mensagem — ${err.message}`); }
        }
        for (const s of v.statuses || []) {
          try { await handleStatus(s); }
          catch (err) { log.error(`WhatsApp: erro ao tratar status — ${err.message}`); }
        }
      }
    }
  };
}

module.exports = { createHandler, messageText };
