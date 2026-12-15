// Envio pela Cloud API da Meta (Graph API). Não grava nada: quem chama registra o envio.
// Texto livre só é entregue dentro da janela de 24h desde a última mensagem da pessoa;
// fora dela, a Meta exige um modelo (template) aprovado.

const { isUserId } = require('./util');

// Com telefone, a Meta espera "to"; com o ID de usuário (telefone escondido), "recipient".
const address = id => (isUserId(id) ? { recipient: id } : { to: id });

function createSender(config, fetchImpl = globalThis.fetch) {
  async function post(payload) {
    if (!config.token || !config.phoneNumberId) {
      return { ok: false, error: 'WA_TOKEN ou WA_PHONE_NUMBER_ID não configurado' };
    }
    const url = `https://graph.facebook.com/${config.graphVersion}/${config.phoneNumberId}/messages`;
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
        signal: AbortSignal.timeout(15000)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const e = data.error || {};
        const detail = e.error_data && e.error_data.details ? ` (${e.error_data.details})` : '';
        return { ok: false, status: res.status, error: `código ${e.code ?? res.status}: ${e.message || 'erro da Meta'}${detail}` };
      }
      return { ok: true, id: data.messages && data.messages[0] && data.messages[0].id };
    } catch (err) {
      return { ok: false, error: `falha de rede: ${err.message}` };
    }
  }

  return {
    sendText(to, text) {
      return post({ ...address(to), type: 'text', text: { body: String(text), preview_url: true } });
    },
    // params: variáveis do corpo, na ordem ({{1}}, {{2}}…). language: ex. pt_BR.
    sendTemplate(to, name, language = 'pt_BR', params = []) {
      const template = { name, language: { code: language } };
      if (params.length) {
        template.components = [{ type: 'body', parameters: params.map(p => ({ type: 'text', text: String(p) })) }];
      }
      return post({ ...address(to), type: 'template', template });
    }
  };
}

module.exports = { createSender };
