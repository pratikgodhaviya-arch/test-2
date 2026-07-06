// Minimal JWT implementation (HS256) using only Node's built-in crypto module.
// Functionally equivalent to the common subset of the "jsonwebtoken" package
// that this app needs: sign(payload, secret, {expiresIn}) and verify(token, secret).
const crypto = require('crypto');

function base64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64urlDecode(input) {
  let str = input.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  return Buffer.from(str, 'base64').toString('utf8');
}

function hmac(data, secret) {
  return crypto.createHmac('sha256', secret).update(data).digest('base64')
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * Sign a payload into a JWT.
 * @param {object} payload
 * @param {string} secret
 * @param {number} expiresInSec seconds until expiry (default 7 days)
 */
function sign(payload, secret, expiresInSec = 60 * 60 * 24 * 7) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const body = { ...payload, iat: now, exp: now + expiresInSec };
  const data = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(body))}`;
  return `${data}.${hmac(data, secret)}`;
}

/**
 * Verify a JWT and return its decoded payload. Throws on invalid/expired tokens.
 */
function verify(token, secret) {
  if (!token || typeof token !== 'string') throw new Error('Missing token');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed token');
  const [headerEnc, bodyEnc, sig] = parts;
  const expected = hmac(`${headerEnc}.${bodyEnc}`, secret);
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) {
    throw new Error('Invalid signature');
  }
  const payload = JSON.parse(base64urlDecode(bodyEnc));
  if (payload.exp && Math.floor(Date.now() / 1000) > payload.exp) {
    throw new Error('Token expired');
  }
  return payload;
}

module.exports = { sign, verify };
