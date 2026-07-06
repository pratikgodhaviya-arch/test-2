// Password / OTP hashing helpers using Node's built-in crypto.scrypt.
// No external bcrypt package required.
const crypto = require('crypto');

function hashSecret(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifySecret(plain, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(hash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function randomOtp() {
  return String(crypto.randomInt(100000, 999999)); // 6-digit OTP
}

function randomCode(prefix = 'TBT') {
  return prefix + Date.now().toString().slice(-8) + crypto.randomInt(10, 99);
}

module.exports = { hashSecret, verifySecret, randomOtp, randomCode };
