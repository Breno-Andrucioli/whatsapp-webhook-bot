// Ponto de partida: lê a configuração, prepara o banco e sobe o servidor.
const { readConfig } = require('./config');
const { createApp } = require('./app');
const { createSender } = require('./whatsapp');
const { createPostgresStore } = require('./store/postgres');
const { createMemoryStore } = require('./store/memory');

async function main() {
  const config = readConfig();
  let store;
  if (config.databaseUrl) {
    store = createPostgresStore(config.databaseUrl);
  } else if (config.production) {
    console.error('DATABASE_URL não definido. Em produção o robô precisa de um banco PostgreSQL.');
    process.exit(1);
  } else {
    console.warn('⚠️ Sem DATABASE_URL: guardando em memória (tudo some ao reiniciar).');
    store = createMemoryStore();
  }
  await store.init();

  const missing = ['WA_VERIFY_TOKEN', 'WA_APP_SECRET', 'WA_TOKEN', 'WA_PHONE_NUMBER_ID'].filter(k => !process.env[k]);
  if (missing.length) console.warn(`⚠️ Falta configurar: ${missing.join(', ')}`);

  const app = createApp({ config, store, sender: createSender(config) });
  const server = app.listen(config.port, () => console.log(`🤖 whatsapp-webhook-bot ouvindo na porta ${config.port}`));

  const stop = () => server.close(() => store.close().finally(() => process.exit(0)));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch(err => { console.error('Falha ao iniciar:', err.message); process.exit(1); });
