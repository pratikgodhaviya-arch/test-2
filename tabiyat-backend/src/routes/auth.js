const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const jwt = require('../utils/jwt');
const { hashSecret, verifySecret, randomOtp } = require('../utils/crypto');
const { sendOtpSms } = require('../utils/sms');
const { requireAuth } = require('../middleware/auth');

const router = new Router();
const OTP_TTL_MIN = 10;

function issueToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, process.env.JWT_SECRET);
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    phone: user.phone,
    role: user.role,
    plus: Boolean(user.plus),
    walletBalance: user.wallet_balance,
  };
}

// POST /request-otp { phone }
router.post('/request-otp', async (req, res) => {
  const body = await readBody(req);
  const phone = String(body.phone || '').trim();
  if (!/^\d{10}$/.test(phone)) return sendError(res, 400, 'Enter a valid 10-digit mobile number.');

  const otp = randomOtp();
  const expiresAt = new Date(Date.now() + OTP_TTL_MIN * 60 * 1000).toISOString();
  db.prepare('INSERT INTO otps (phone, code_hash, expires_at) VALUES (?, ?, ?)').run(phone, hashSecret(otp), expiresAt);

  const result = await sendOtpSms(phone, otp).catch((e) => ({ sent: false, error: e.message }));
  const devMode = process.env.DEV_MODE !== 'false';
  sendJSON(res, 200, {
    message: 'OTP sent.',
    ...(devMode ? { devOtp: otp, note: 'devOtp is only included because DEV_MODE=true' } : {}),
    smsResult: result,
  });
});

// POST /verify-otp { phone, code, name? }
router.post('/verify-otp', async (req, res) => {
  const body = await readBody(req);
  const phone = String(body.phone || '').trim();
  const code = String(body.code || '').trim();
  if (!phone || !code) return sendError(res, 400, 'phone and code are required.');

  const otpRow = db.prepare('SELECT * FROM otps WHERE phone = ? AND consumed = 0 ORDER BY id DESC LIMIT 1').get(phone);
  if (!otpRow) return sendError(res, 400, 'No OTP requested for this number.');
  if (new Date(otpRow.expires_at) < new Date()) return sendError(res, 400, 'OTP expired. Please request a new one.');
  if (!verifySecret(code, otpRow.code_hash)) return sendError(res, 400, 'Incorrect OTP.');

  db.prepare('UPDATE otps SET consumed = 1 WHERE id = ?').run(otpRow.id);

  let user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
  if (!user) {
    const name = String(body.name || 'Tabiyat User').trim();
    const { lastInsertRowid } = db.prepare('INSERT INTO users (phone, name, role) VALUES (?, ?, ?)').run(phone, name, 'customer');
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid);
  }

  sendJSON(res, 200, { token: issueToken(user), user: publicUser(user) });
});

// GET /me
router.get('/me', requireAuth, (req, res) => {
  sendJSON(res, 200, { user: publicUser(req.user) });
});

// POST /admin-login { username, password } \u2014 separate flow for the admin dashboard
router.post('/admin-login', async (req, res) => {
  const body = await readBody(req);
  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  const user = db.prepare("SELECT * FROM users WHERE phone = ? AND role = 'admin'").get(username);
  if (!user || !user.password_hash || !verifySecret(password, user.password_hash)) {
    return sendError(res, 401, 'Invalid admin credentials.');
  }
  sendJSON(res, 200, { token: issueToken(user), user: publicUser(user) });
});

module.exports = router;
