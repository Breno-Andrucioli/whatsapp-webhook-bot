// Rotas HTTP. createApp recebe as dependências prontas (facilita os testes).
const express = require('express');
const { createHandler } = require('./handler');
const { safeEqual, isUserId, contactId, hmacSha256, maskPhone } = require('./util');

function createApp({ config, store, sender, fetchImpl, log = console }) {
  const app = express();
  app.disable('x-powered-by');
  const handleWebhook = createHandler({ config, store, sender, fetchImpl, log });
  // Processamentos em andamento (os testes esperam por eles).
  app.locals.pending = new Set();

  app.get('/', (req, res) => res.type('text/plain').send('whatsapp-webhook-bot: ok. Webhook em /webhook'));

  app.get('/health', async (req, res) => {
    try { await store.ping(); res.json({ status: 'ok' }); }
    catch { res.status(503).json({ status: 'erro', motivo: 'banco indisponível' }); }
  });

  // Verificação: a Meta chama uma vez, ao salvar o webhook.
  app.get('/webhook', (req, res) => {
    if (!config.verifyToken) {
      log.error('Webhook: WA_VERIFY_TOKEN não definido — verificação recusada.');
      return res.sendStatus(403);
    }
    if (req.query['hub.mode'] === 'subscribe' && safeEqual(req.query['hub.verify_token'], config.verifyToken)) {
      log.log('✅ Webhook verificado pela Meta.');
      return res.status(200).type('text/plain').send(String(req.query['hub.challenge'] || ''));
    }
    return res.sendStatus(403);
  });

  // Eventos. Confere a assinatura com o corpo CRU, responde 200 na hora e processa em seguida
  // (a Meta reenvia se demorarmos; mensagens repetidas são descartadas pelo id).
  app.post('/webhook', express.json({ limit: '1mb', verify: (req, res, buf) => { req.rawBody = buf; } }), (req, res) => {
    if (!config.appSecret) {
      if (config.production) {
        log.error('Webhook: WA_APP_SECRET não definido — evento recusado.');
        return res.sendStatus(401);
      }
      log.warn('⚠️ Webhook sem WA_APP_SECRET — assinatura NÃO conferida (aceito só fora de produção).');
    } else {
      const expected = hmacSha256(config.appSecret, req.rawBody || Buffer.alloc(0));
      if (!safeEqual(req.get('x-hub-signature-256') || '', expected)) {
        log.error('Webhook: assinatura inválida — evento ignorado.');
        return res.sendStatus(401);
      }
    }
    res.sendStatus(200);
    const p = handleWebhook(req.body).catch(err => log.error(`Webhook: ${err.message}`));
    app.locals.pending.add(p);
    p.finally(() => app.locals.pending.delete(p));
  });

  // ── API própria: Authorization: Bearer <API_KEY> ──
  const api = express.Router();
  api.use(express.json({ limit: '100kb' }));
  api.use((req, res, next) => {
    if (!config.apiKey) return res.status(503).json({ erro: 'API desligada: defina API_KEY' });
    const got = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!safeEqual(got, config.apiKey)) return res.status(401).json({ erro: 'chave inválida' });
    next();
  });

  // Envia texto ({to, text}) ou modelo ({to, template: {name, language, params}}).
  // Quem pediu SAIR não recebe, a menos que force=true (ex.: código de acesso, que a pessoa pediu).
  api.post('/send', async (req, res) => {
    const { to, text, template, force } = req.body || {};
    const id = contactId(to);
    if (!isUserId(id) && (id.length < 8 || id.length > 15)) return res.status(400).json({ erro: 'to: telefone com DDI, só números (ex.: 5511999998888), ou o ID de usuário (ex.: BR.1234…)' });
    if (!text && !(template && template.name)) return res.status(400).json({ erro: 'informe text ou template.name' });
    if (template && template.params !== undefined && !Array.isArray(template.params)) return res.status(400).json({ erro: 'template.params deve ser uma lista' });
    const phone = await store.findKey(id);
    const contact = await store.getContact(phone);
    if (contact && contact.opted_out && force !== true) return res.status(409).json({ erro: 'contato pediu para não receber (SAIR)' });

    const r = text
      ? await sender.sendText(phone, text)
      : await sender.sendTemplate(phone, template.name, template.language || 'pt_BR', template.params || []);
    const kind = text ? 'text' : 'template';
    await store.insertOutbound({ waMessageId: r.id, phone, kind, body: text ? { text } : { template }, status: r.ok ? 'accepted' : 'failed', error: r.error });
    if (!r.ok) {
      log.error(`Envio para ${maskPhone(phone)} recusado — ${r.error}`);
      return res.status(502).json({ ok: false, erro: r.error });
    }
    res.json({ ok: true, id: r.id });
  });

  const listArgs = req => ({
    since: req.query.since && !Number.isNaN(Date.parse(req.query.since)) ? req.query.since : null,
    limit: Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 50))
  });
  api.get('/messages', async (req, res) => res.json(await store.listInbound(listArgs(req))));
  api.get('/sent', async (req, res) => res.json(await store.listOutbound(listArgs(req))));
  api.get('/contacts/:phone', async (req, res) => {
    const c = await store.getContact(await store.findKey(contactId(req.params.phone)));
    return c ? res.json(c) : res.status(404).json({ erro: 'contato não encontrado' });
  });
  api.post('/contacts/:phone/opt-out', async (req, res) => { await store.setOptOut(await store.findKey(contactId(req.params.phone)), true); res.json({ ok: true }); });
  api.post('/contacts/:phone/opt-in', async (req, res) => { await store.setOptOut(await store.findKey(contactId(req.params.phone)), false); res.json({ ok: true }); });

  app.use('/api', api);

  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ erro: 'JSON inválido' });
    log.error(`Erro: ${err.message}`);
    res.status(500).json({ erro: 'erro interno' });
  });

  return app;
}

module.exports = { createApp };
