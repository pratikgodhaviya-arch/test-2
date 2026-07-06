const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = new Router();

router.get('/', requireAuth, (req, res) => {
  const addresses = db.prepare('SELECT id, line FROM addresses WHERE user_id = ?').all(req.user.id);
  const family = db.prepare('SELECT id, name, relation, age FROM family_members WHERE user_id = ?').all(req.user.id);
  sendJSON(res, 200, {
    name: req.user.name,
    phone: req.user.phone,
    plus: Boolean(req.user.plus),
    walletBalance: req.user.wallet_balance,
    addresses,
    family,
  });
});

router.post('/addresses', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const line = String(body.line || '').trim();
  if (!line) return sendError(res, 400, 'Address line is required.');
  const { lastInsertRowid } = db.prepare('INSERT INTO addresses (user_id, line) VALUES (?, ?)').run(req.user.id, line);
  sendJSON(res, 201, { id: lastInsertRowid, line });
});

router.delete('/addresses/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM addresses WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  sendJSON(res, 200, { deleted: true });
});

router.post('/family', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const name = String(body.name || '').trim();
  if (!name) return sendError(res, 400, 'Name is required.');
  const relation = String(body.relation || '');
  const age = Number(body.age) || null;
  const { lastInsertRowid } = db.prepare('INSERT INTO family_members (user_id, name, relation, age) VALUES (?, ?, ?, ?)').run(req.user.id, name, relation, age);
  sendJSON(res, 201, { id: lastInsertRowid, name, relation, age });
});

router.delete('/family/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM family_members WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  sendJSON(res, 200, { deleted: true });
});

router.post('/plus/toggle', requireAuth, (req, res) => {
  const newValue = req.user.plus ? 0 : 1;
  db.prepare('UPDATE users SET plus = ? WHERE id = ?').run(newValue, req.user.id);
  sendJSON(res, 200, { plus: Boolean(newValue) });
});

// GET /wallet \u2014 current balance plus the transaction history behind it
// (cashback earned, amounts redeemed at checkout, any admin adjustments).
router.get('/wallet', requireAuth, (req, res) => {
  const transactions = db.prepare(
    'SELECT id, amount, type, order_code, note, created_at FROM wallet_transactions WHERE user_id = ? ORDER BY id DESC'
  ).all(req.user.id);
  sendJSON(res, 200, {
    balance: req.user.wallet_balance,
    transactions: transactions.map((t) => ({
      id: t.id, amount: t.amount, type: t.type, orderCode: t.order_code, note: t.note, createdAt: t.created_at,
    })),
  });
});

module.exports = router;
