const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { createApp } = require('../src/app');
const { readConfig } = require('../src/config');
const { createMemoryStore } = require('../src/store/memory');
const { hmacSha256, maskPhone } = require('../src/util');

const SECRET = 'segredo-de-teste';

function fakeSender() {
  const sent = [];
  let n = 0;
  return {
    sent,
    fail: null,
    async sendText(to, text) { if (this.fail) return { ok: false, error: this.fail }; sent.push({ to, text }); return { ok: true, id: `wamid.out${++n}` }; },
    async sendTemplate(to, name, language, params) { if (this.fail) return { ok: false, error: this.fail }; sent.push({ to, name, language, params }); return { ok: true, id: `wamid.out${++n}` }; }
  };
}

async function setup(env = {}, opts = {}) {
  const config = readConfig({ WA_VERIFY_TOKEN: 'tok', WA_APP_SECRET: SECRET, API_KEY: 'chave', AUTO_REPLY_TEXT: 'Olá! Este número só envia avisos.', ...env });
  const clock = { t: new Date('2026-12-14T12:00:00Z') };
  const store = createMemoryStore(() => new Date(clock.t));
  const sender = fakeSender();
  const forwarded = [];
  const fetchImpl = async (url, init) => { forwarded.push({ url, init }); return { ok: true, status: 200 }; };
  const logs = [];
  const log = { log() {}, warn() {}, error: m => logs.push(m) };
  const app = createApp({ config, store, sender, fetchImpl: opts.fetchImpl || fetchImpl, log });
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const done = async () => { await Promise.all([...app.locals.pending]); };
  const close = () => new Promise(r => server.close(r));
  return { config, store, sender, forwarded, logs, app, base, done, close, clock };
}

function msgEvent(id, from, text, extra = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ value: {
      contacts: [{ wa_id: from, profile: { name: 'Maria' } }],
      messages: [{ id, from, timestamp: '1797000000', type: 'text', text: { body: text }, ...extra }]
    } }] }]
  };
}

async function postEvent(base, body, secret = SECRET) {
  const raw = JSON.stringify(body);
  const headers = { 'Content-Type': 'application/json' };
  if (secret) headers['X-Hub-Signature-256'] = hmacSha256(secret, raw);
  return fetch(`${base}/webhook`, { method: 'POST', headers, body: raw });
}

test('verificação: token certo devolve o challenge; errado é 403', async () => {
  const s = await setup();
  try {
    const ok = await fetch(`${s.base}/webhook?hub.mode=subscribe&hub.verify_token=tok&hub.challenge=123`);
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(await ok.text(), '123');
    const ruim = await fetch(`${s.base}/webhook?hub.mode=subscribe&hub.verify_token=outro&hub.challenge=123`);
    assert.strictEqual(ruim.status, 403);
  } finally { await s.close(); }
});

test('assinatura errada ou ausente é recusada e nada é gravado', async () => {
  const s = await setup();
  try {
    assert.strictEqual((await postEvent(s.base, msgEvent('m1', '5517999990001', 'oi'), 'outro-segredo')).status, 401);
    assert.strictEqual((await postEvent(s.base, msgEvent('m1', '5517999990001', 'oi'), null)).status, 401);
    await s.done();
    assert.strictEqual(s.store._data.inbound.length, 0);
    assert.strictEqual(s.sender.sent.length, 0);
  } finally { await s.close(); }
});

test('sem WA_APP_SECRET em produção: recusa', async () => {
  const s = await setup({ WA_APP_SECRET: '', NODE_ENV: 'production' });
  try {
    assert.strictEqual((await postEvent(s.base, msgEvent('m1', '5517999990001', 'oi'), null)).status, 401);
  } finally { await s.close(); }
});

test('mensagem nova: grava, responde uma vez e repassa assinado', async () => {
  const s = await setup({ FORWARD_URL: 'https://exemplo.test/hook', FORWARD_SECRET: 'fw' });
  try {
    assert.strictEqual((await postEvent(s.base, msgEvent('m1', '5517999990001', 'tem tamanho 4?'))).status, 200);
    await s.done();
    assert.strictEqual(s.store._data.inbound.length, 1);
    assert.strictEqual(s.store._data.inbound[0].action, 'auto_reply');
    assert.deepStrictEqual(s.sender.sent, [{ to: '5517999990001', text: 'Olá! Este número só envia avisos.' }]);
    assert.strictEqual(s.forwarded.length, 1);
    const f = s.forwarded[0];
    assert.strictEqual(f.init.headers['X-Signature-256'], hmacSha256('fw', f.init.body));
    assert.strictEqual(JSON.parse(f.init.body).text, 'tem tamanho 4?');
  } finally { await s.close(); }
});

test('reenvio do mesmo evento pela Meta não duplica nem responde de novo', async () => {
  const s = await setup();
  try {
    await postEvent(s.base, msgEvent('m1', '5517999990001', 'oi'));
    await postEvent(s.base, msgEvent('m1', '5517999990001', 'oi'));
    await s.done();
    assert.strictEqual(s.store._data.inbound.length, 1);
    assert.strictEqual(s.sender.sent.length, 1);
  } finally { await s.close(); }
});

test('resposta automática no máximo uma vez a cada 24h por telefone', async () => {
  const s = await setup();
  try {
    await postEvent(s.base, msgEvent('m1', '5517999990001', 'oi'));
    await s.done();
    await postEvent(s.base, msgEvent('m2', '5517999990001', 'alô?'));
    await s.done();
    assert.strictEqual(s.sender.sent.length, 1);
    s.clock.t = new Date(s.clock.t.getTime() + 25 * 3600 * 1000);
    await postEvent(s.base, msgEvent('m3', '5517999990001', 'oi de novo'));
    await s.done();
    assert.strictEqual(s.sender.sent.length, 2);
  } finally { await s.close(); }
});

test('reação e mensagem de sistema não ganham resposta automática', async () => {
  const s = await setup();
  try {
    await postEvent(s.base, msgEvent('m1', '5517999990001', '', { type: 'reaction', text: undefined, reaction: { emoji: '👍' } }));
    await s.done();
    assert.strictEqual(s.sender.sent.length, 0);
    assert.strictEqual(s.store._data.inbound.length, 1);
  } finally { await s.close(); }
});

test('SAIR tira da lista, confirma e bloqueia envio pela API; VOLTAR devolve', async () => {
  const s = await setup();
  try {
    await postEvent(s.base, msgEvent('m1', '5517999990001', 'Sair!'));
    await s.done();
    assert.strictEqual((await s.store.getContact('5517999990001')).opted_out, true);
    assert.match(s.sender.sent[0].text, /não vai mais receber/);
    assert.strictEqual(s.store._data.inbound[0].action, 'opt_out');

    const auth = { Authorization: 'Bearer chave', 'Content-Type': 'application/json' };
    const bloqueado = await fetch(`${s.base}/api/send`, { method: 'POST', headers: auth, body: JSON.stringify({ to: '5517999990001', text: 'promo' }) });
    assert.strictEqual(bloqueado.status, 409);
    const forcado = await fetch(`${s.base}/api/send`, { method: 'POST', headers: auth, body: JSON.stringify({ to: '5517999990001', text: 'seu código: 123456', force: true }) });
    assert.strictEqual(forcado.status, 200);

    await postEvent(s.base, msgEvent('m2', '5517999990001', 'voltar'));
    await s.done();
    assert.strictEqual((await s.store.getContact('5517999990001')).opted_out, false);
  } finally { await s.close(); }
});

test('"vou sair da loja agora" NÃO tira da lista', async () => {
  const s = await setup();
  try {
    await postEvent(s.base, msgEvent('m1', '5517999990001', 'vou sair da loja agora'));
    await s.done();
    assert.strictEqual((await s.store.getContact('5517999990001')).opted_out, false);
  } finally { await s.close(); }
});

test('quem saiu não recebe resposta automática', async () => {
  const s = await setup();
  try {
    await postEvent(s.base, msgEvent('m1', '5517999990001', 'parar'));
    await s.done();
    await postEvent(s.base, msgEvent('m2', '5517999990001', 'oi'));
    await s.done();
    assert.strictEqual(s.sender.sent.length, 1); // só a confirmação do PARAR
  } finally { await s.close(); }
});

test('status: falha é registrada com o motivo; status antigo não rebaixa', async () => {
  const s = await setup();
  try {
    const auth = { Authorization: 'Bearer chave', 'Content-Type': 'application/json' };
    const r = await (await fetch(`${s.base}/api/send`, { method: 'POST', headers: auth,
      body: JSON.stringify({ to: '5517999990001', template: { name: 'aviso', language: 'pt_BR', params: ['Maria', '10,00'] } }) })).json();
    assert.strictEqual(r.ok, true);
    const st = (status, errors) => ({ entry: [{ changes: [{ value: { statuses: [{ id: r.id, status, recipient_id: '5517999990001', errors }] } }] }] });
    await postEvent(s.base, st('read'));
    await s.done();
    await postEvent(s.base, st('delivered'));
    await s.done();
    assert.strictEqual(s.store._data.outbound[0].status, 'read');
    await postEvent(s.base, st('failed', [{ code: 131049, title: 'limite', error_data: { details: 'tente depois' } }]));
    await s.done();
    assert.strictEqual(s.store._data.outbound[0].status, 'failed');
    assert.match(s.store._data.outbound[0].error, /131049.*tente depois/);
    assert.ok(s.logs.some(l => l.includes('NÃO entregue') && l.includes(maskPhone('5517999990001'))));
    assert.ok(!s.logs.some(l => l.includes('5517999990001')), 'telefone completo não pode ir para o log');
  } finally { await s.close(); }
});

test('API: sem chave ou chave errada é recusada; sem API_KEY fica desligada', async () => {
  const s = await setup();
  try {
    assert.strictEqual((await fetch(`${s.base}/api/messages`)).status, 401);
    assert.strictEqual((await fetch(`${s.base}/api/messages`, { headers: { Authorization: 'Bearer errada' } })).status, 401);
    assert.strictEqual((await fetch(`${s.base}/api/messages`, { headers: { Authorization: 'Bearer chave' } })).status, 200);
  } finally { await s.close(); }
  const s2 = await setup({ API_KEY: '' });
  try {
    assert.strictEqual((await fetch(`${s2.base}/api/messages`, { headers: { Authorization: 'Bearer ' } })).status, 503);
  } finally { await s2.close(); }
});

test('API: valida telefone e conteúdo; erro da Meta vira 502', async () => {
  const s = await setup();
  try {
    const auth = { Authorization: 'Bearer chave', 'Content-Type': 'application/json' };
    const post = b => fetch(`${s.base}/api/send`, { method: 'POST', headers: auth, body: JSON.stringify(b) });
    assert.strictEqual((await post({ to: '123', text: 'x' })).status, 400);
    assert.strictEqual((await post({ to: '5517999990001' })).status, 400);
    s.sender.fail = 'código 131030: número não permitido';
    const r = await post({ to: '5517999990001', text: 'x' });
    assert.strictEqual(r.status, 502);
    assert.strictEqual(s.store._data.outbound[0].status, 'failed');
  } finally { await s.close(); }
});

test('STORE_MESSAGE_CONTENT=false: guarda sem nome e sem texto, mas SAIR ainda funciona', async () => {
  const s = await setup({ STORE_MESSAGE_CONTENT: 'false' });
  try {
    await postEvent(s.base, msgEvent('m1', '5517999990001', 'SAIR'));
    await s.done();
    assert.strictEqual(s.store._data.inbound[0].text, null);
    assert.strictEqual(s.store._data.inbound[0].name, null);
    assert.strictEqual((await s.store.getContact('5517999990001')).opted_out, true);
  } finally { await s.close(); }
});

test('repasse fora do ar não impede a resposta nem derruba nada', async () => {
  const s = await setup({ FORWARD_URL: 'https://exemplo.test/hook' }, { fetchImpl: async () => { throw new Error('timeout'); } });
  try {
    await postEvent(s.base, msgEvent('m1', '5517999990001', 'oi'));
    await s.done();
    assert.strictEqual(s.sender.sent.length, 1);
    assert.ok(s.logs.some(l => l.includes('FORWARD_URL falhou')));
  } finally { await s.close(); }
});


// Mensagem de quem usa nome de usuário: sem "from" e sem "wa_id" (formato do exemplo da Meta).
const UID = 'BR.13491208655302741918';
function userEvent(id, text, phone) {
  return { entry: [{ changes: [{ value: {
    contacts: [{ profile: { name: 'Maria', username: '@maria' }, user_id: UID, ...(phone && { wa_id: phone }) }],
    messages: [{ id, from_user_id: UID, timestamp: '1797000000', type: 'text', text: { body: text }, ...(phone && { from: phone }) }]
  } }] }] };
}
const apiSend = (s, body) => fetch(`${s.base}/api/send`, {
  method: 'POST', headers: { Authorization: 'Bearer chave', 'Content-Type': 'application/json' }, body: JSON.stringify(body)
});

test('mensagem sem telefone é gravada, respondida e repassada pelo ID de usuário', async () => {
  const s = await setup({ FORWARD_URL: 'http://destino.test/x' });
  try {
    await postEvent(s.base, userEvent('u1', 'oi')); await s.done();
    assert.strictEqual(s.store._data.inbound.length, 1);
    assert.strictEqual(s.sender.sent[0].to, UID);
    const ev = JSON.parse(s.forwarded[0].init.body);
    assert.strictEqual(ev.phone, null);
    assert.strictEqual(ev.userId, UID);
    assert.strictEqual(ev.name, 'Maria');
  } finally { await s.close(); }
});

test('SAIR sem telefone vale também quando o telefone aparece depois', async () => {
  const s = await setup();
  try {
    await postEvent(s.base, userEvent('u1', 'SAIR')); await s.done();
    assert.strictEqual((await apiSend(s, { to: UID, text: 'x' })).status, 409);
    await postEvent(s.base, userEvent('u2', 'bom dia', '5517999990001')); await s.done();
    assert.strictEqual((await apiSend(s, { to: '5517999990001', text: 'x' })).status, 409);
    assert.strictEqual((await apiSend(s, { to: UID, text: 'x' })).status, 409);
    assert.strictEqual(s.store._data.contacts.size, 1);
    assert.strictEqual(s.sender.sent.length, 1); // só a confirmação do SAIR
  } finally { await s.close(); }
});

test('SAIR sem telefone atinge a ficha do telefone já conhecido', async () => {
  const s = await setup();
  try {
    await postEvent(s.base, userEvent('u1', 'oi', '5517999990001')); await s.done();
    await postEvent(s.base, userEvent('u2', 'SAIR')); await s.done();
    assert.strictEqual((await apiSend(s, { to: '5517999990001', text: 'x' })).status, 409);
    assert.strictEqual(s.sender.sent[1].to, '5517999990001');
  } finally { await s.close(); }
});

test('mensagem sem telefone e sem ID é avisada no log, não some em silêncio', async () => {
  const s = await setup();
  try {
    await postEvent(s.base, { entry: [{ changes: [{ value: { messages: [{ id: 'z', type: 'text', text: { body: 'SAIR' } }] } }] }] });
    await s.done();
    assert.strictEqual(s.logs.length, 1);
  } finally { await s.close(); }
});
