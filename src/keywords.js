const { normalizeText } = require('./util');

// Decide se a mensagem é um pedido de SAIR ou VOLTAR. Compara a mensagem INTEIRA:
// "vou sair da loja agora" não pode tirar ninguém da lista.
function keywordAction(text, config) {
  const t = normalizeText(text);
  if (!t) return null;
  const norm = arr => arr.map(normalizeText);
  if (norm(config.optOutKeywords).includes(t)) return 'opt_out';
  if (norm(config.optInKeywords).includes(t)) return 'opt_in';
  return null;
}

module.exports = { keywordAction };
