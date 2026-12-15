const test = require('node:test');
const assert = require('node:assert');
const { keywordAction } = require('../src/keywords');
const { readConfig } = require('../src/config');
const { normalizeText, maskPhone } = require('../src/util');
const { createSender } = require('../src/whatsapp');

test('normaliza acento, pontuação e emoji', () => {
  assert.strictEqual(normalizeText('  Não   quero receber!! 🙏 '), 'NAO QUERO RECEBER');
});

test('palavras-chave: mensagem inteira, sem diferenciar acento/caixa', () => {
  const c = readConfig({});
  assert.strictEqual(keywordAction('sair', c), 'opt_out');
  assert.strictEqual(keywordAction('Não quero receber.', c), 'opt_out');
  assert.strictEqual(keywordAction('VOLTAR', c), 'opt_in');
  assert.strictEqual(keywordAction('quero sair dessa loja', c), null);
  assert.strictEqual(keywordAction('', c), null);
});

test('palavras-chave configuráveis', () => {
  const c = readConfig({ OPT_OUT_KEYWORDS: 'chega, basta', OPT_IN_KEYWORDS: 'quero' });
  assert.strictEqual(keywordAction('Chega', c), 'opt_out');
  assert.strictEqual(keywordAction('sair', c), null);
  assert.strictEqual(keywordAction('quero', c), 'opt_in');
});

test('intervalo da resposta automática tem mínimo de 1h', () => {
  assert.strictEqual(readConfig({ AUTO_REPLY_INTERVAL_HOURS: '0' }).autoReplyIntervalHours, 1);
  assert.strictEqual(readConfig({ AUTO_REPLY_INTERVAL_HOURS: 'abc' }).autoReplyIntervalHours, 24);
  assert.strictEqual(readConfig({ AUTO_REPLY_INTERVAL_HOURS: '6' }).autoReplyIntervalHours, 6);
});

test('máscara do telefone', () => {
  assert.strictEqual(maskPhone('5517999990001'), '5517*******01');
});

test('sender monta o pedido da Graph API e traduz o erro da Meta', async () => {
  const calls = [];
  const okFetch = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ messages: [{ id: 'wamid.X' }] }) }; };
  const s = createSender({ token: 'T', phoneNumberId: '123', graphVersion: 'v23.0' }, okFetch);
  const r = await s.sendTemplate('5517999990001', 'aviso', 'pt_BR', ['Maria', 10]);
  assert.deepStrictEqual(r, { ok: true, id: 'wamid.X' });
  assert.strictEqual(calls[0].url, 'https://graph.facebook.com/v23.0/123/messages');
  assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer T');
  const body = JSON.parse(calls[0].init.body);
  assert.deepStrictEqual(body.template.components[0].parameters, [{ type: 'text', text: 'Maria' }, { type: 'text', text: '10' }]);

  const errFetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { code: 131030, message: 'Recipient not in allowed list', error_data: { details: 'adicione o número' } } }) });
  const e = await createSender({ token: 'T', phoneNumberId: '123', graphVersion: 'v23.0' }, errFetch).sendText('1', 'x');
  assert.strictEqual(e.ok, false);
  assert.match(e.error, /131030.*adicione o número/);

  const sem = await createSender({ token: '', phoneNumberId: '' }).sendText('1', 'x');
  assert.strictEqual(sem.ok, false);
});

test('envio: telefone vai em "to"; ID de usuário vai em "recipient"', async () => {
  const { createSender } = require('../src/whatsapp');
  const bodies = [];
  const s = createSender({ token: 't', phoneNumberId: '1', graphVersion: 'v23.0' },
    async (u, i) => { bodies.push(JSON.parse(i.body)); return { ok: true, json: async () => ({ messages: [{ id: 'x' }] }) }; });
  await s.sendText('5517999990001', 'oi');
  await s.sendText('BR.1349', 'oi');
  assert.strictEqual(bodies[0].to, '5517999990001');
  assert.ok(!('recipient' in bodies[0]));
  assert.strictEqual(bodies[1].recipient, 'BR.1349');
  assert.ok(!('to' in bodies[1]));
});

test('máscara do ID de usuário não mostra o ID inteiro', () => {
  assert.strictEqual(require('../src/util').maskPhone('BR.13491208'), 'BR.***08');
});
