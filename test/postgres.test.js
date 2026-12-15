// Testa o armazenamento PostgreSQL de verdade. Só roda com TEST_DATABASE_URL apontando para um
// banco DESCARTÁVEL (as tabelas wa_* são apagadas no começo).
const test = require('node:test');
const assert = require('node:assert');
const { createPostgresStore } = require('../src/store/postgres');

const url = process.env.TEST_DATABASE_URL;

test('PostgreSQL: mesmo comportamento do armazenamento em memória', { skip: !url && 'defina TEST_DATABASE_URL' }, async () => {
  const { Client } = require('pg');
  const admin = new Client({ connectionString: url });
  await admin.connect();
  await admin.query('DROP TABLE IF EXISTS wa_inbound, wa_outbound, wa_contacts');
  await admin.end();

  const s = createPostgresStore(url);
  try {
    await s.init();
    await s.init(); // partida repetida não quebra

    const a = await s.insertInbound({ waMessageId: 'm1', phone: '5517999990001', name: 'Maria', type: 'text', text: 'oi', receivedAt: new Date() });
    const b = await s.insertInbound({ waMessageId: 'm1', phone: '5517999990001', name: 'Maria', type: 'text', text: 'oi', receivedAt: new Date() });
    assert.strictEqual(a.isNew, true);
    assert.strictEqual(b.isNew, false);

    // Duas reservas simultâneas da resposta automática: só uma passa.
    const claims = await Promise.all([s.claimAutoReply('5517999990001', 24), s.claimAutoReply('5517999990001', 24)]);
    assert.deepStrictEqual(claims.sort(), [false, true]);

    await s.setAction(a.id, 'auto_reply');
    await s.setOptOut('5517999990001', true);
    assert.strictEqual((await s.getContact('5517999990001')).opted_out, true);
    assert.strictEqual(await s.claimAutoReply('5517999990001', 1), false);

    await s.insertOutbound({ waMessageId: 'out1', phone: '5517999990001', kind: 'text', body: { text: 'x' }, status: 'accepted' });
    assert.strictEqual(await s.recordStatus({ waMessageId: 'out1', status: 'read' }), true);
    assert.strictEqual(await s.recordStatus({ waMessageId: 'out1', status: 'delivered' }), false);
    assert.strictEqual(await s.recordStatus({ waMessageId: 'out1', status: 'failed', error: 'código 1' }), true);
    assert.strictEqual(await s.recordStatus({ waMessageId: 'desconhecido', status: 'read' }), false);
    await s.insertOutbound({ waMessageId: null, phone: '5517999990001', kind: 'text', status: 'failed', error: 'sem token' });

    const inb = await s.listInbound({ since: null, limit: 10 });
    assert.strictEqual(inb.length, 1);
    assert.strictEqual(inb[0].action, 'auto_reply');
    const out = await s.listOutbound({ since: null, limit: 10 });
    assert.strictEqual(out.length, 2);
    assert.strictEqual(out.find(o => o.wa_message_id === 'out1').status, 'failed');
  } finally {
    await s.close();
  }
});
