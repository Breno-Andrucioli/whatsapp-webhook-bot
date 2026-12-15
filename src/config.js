// Lê a configuração das variáveis de ambiente. Tudo opcional, exceto o que a Meta exige para o webhook.
const DEFAULT_OPT_OUT = ['SAIR', 'PARAR', 'PARE', 'CANCELAR', 'DESCADASTRAR', 'STOP', 'UNSUBSCRIBE', 'SAIR DA LISTA', 'NAO QUERO RECEBER'];
const DEFAULT_OPT_IN = ['VOLTAR', 'RECEBER', 'QUERO RECEBER', 'ATIVAR', 'START', 'SUBSCRIBE'];

function list(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return String(value).split(',').map(s => s.trim()).filter(Boolean);
}

function number(value, fallback, min) {
  const n = Number(value);
  if (value === undefined || value === '' || !Number.isFinite(n)) return fallback;
  return Math.max(min, n);
}

function readConfig(env = process.env) {
  return {
    port: number(env.PORT, 3000, 1),
    production: env.NODE_ENV === 'production',
    databaseUrl: env.DATABASE_URL || '',

    // Meta / WhatsApp Cloud API
    verifyToken: env.WA_VERIFY_TOKEN || '',
    appSecret: env.WA_APP_SECRET || '',
    token: env.WA_TOKEN || '',
    phoneNumberId: env.WA_PHONE_NUMBER_ID || '',
    graphVersion: env.WA_GRAPH_VERSION || 'v23.0',

    // API própria (envio e leitura). Sem API_KEY, a API fica desligada.
    apiKey: env.API_KEY || '',

    // Resposta automática: vazio = não responde. Uma por telefone a cada N horas (mínimo 1).
    autoReplyText: env.AUTO_REPLY_TEXT || '',
    autoReplyIntervalHours: number(env.AUTO_REPLY_INTERVAL_HOURS, 24, 1),

    // SAIR / VOLTAR. A mensagem INTEIRA precisa ser a palavra (sem acento e pontuação), nunca "contém".
    optOutKeywords: list(env.OPT_OUT_KEYWORDS, DEFAULT_OPT_OUT),
    optInKeywords: list(env.OPT_IN_KEYWORDS, DEFAULT_OPT_IN),
    optOutReply: env.OPT_OUT_REPLY ?? 'Pronto! Você não vai mais receber nossas mensagens. Para voltar a receber, é só mandar VOLTAR.',
    optInReply: env.OPT_IN_REPLY ?? 'Pronto! Você voltou a receber nossas mensagens.',

    // Repassa cada mensagem recebida para o seu sistema (opcional), assinada com FORWARD_SECRET.
    forwardUrl: env.FORWARD_URL || '',
    forwardSecret: env.FORWARD_SECRET || '',

    // false = guarda só telefone, tipo e data (não guarda nome nem texto).
    storeContent: String(env.STORE_MESSAGE_CONTENT ?? 'true').toLowerCase() !== 'false'
  };
}

module.exports = { readConfig, DEFAULT_OPT_OUT, DEFAULT_OPT_IN };
