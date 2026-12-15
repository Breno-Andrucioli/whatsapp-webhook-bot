const crypto = require('crypto');

// Comparação em tempo constante (não vaza, pelo tempo de resposta, quantos caracteres batem).
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

const onlyDigits = v => String(v || '').replace(/\D/g, '');

// Telefone no log sem expor o número inteiro: 5517*******10
function maskPhone(phone) {
  const d = onlyDigits(phone);
  if (d.length <= 6) return '*'.repeat(d.length);
  return d.slice(0, 4) + '*'.repeat(d.length - 6) + d.slice(-2);
}

const COMBINING_MARKS = new RegExp('[' + String.fromCharCode(0x300) + '-' + String.fromCharCode(0x36f) + ']', 'g');

// Tira acento, pontuação e emoji; maiúsculas; espaços simples.
function normalizeText(text) {
  return String(text || '')
    .normalize('NFD').replace(COMBINING_MARKS, '')
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ').trim().toUpperCase();
}

function hmacSha256(secret, body) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
}

module.exports = { safeEqual, onlyDigits, maskPhone, normalizeText, hmacSha256 };
