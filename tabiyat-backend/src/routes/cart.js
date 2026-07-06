const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = new Router();

function cartWithDetails(userId) {
  const items = db.prepare(
    `SELECT c.qty, m.* FROM cart_items c JOIN medicines m ON m.id = c.medicine_id WHERE c.user_id = ?`
  ).all(userId);
  return items.map((row) => ({
    id: row.id,
    name: row.name,
    brand: row.brand,
    pack: row.pack,
    price: row.price,
    mrp: row.mrp,
    rx: Boolean(row.rx_required),
    qty: row.qty,
  }));
}

router.get('/', requireAuth, (req, res) => {
  sendJSON(res, 200, cartWithDetails(req.user.id));
});

// POST / { medicineId, qty } \u2014 add or increment
router.post('/', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const medicineId = String(body.medicineId || '');
  const qty = Math.max(1, Number(body.qty || 1));
  const medicine = db.prepare('SELECT * FROM medicines WHERE id = ?').get(medicineId);
  if (!medicine) return sendError(res, 404, 'Medicine not found.');

  const existing = db.prepare('SELECT * FROM cart_items WHERE user_id = ? AND medicine_id = ?').get(req.user.id, medicineId);
  if (existing) {
    db.prepare('UPDATE cart_items SET qty = qty + ? WHERE id = ?').run(qty, existing.id);
  } else {
    db.prepare('INSERT INTO cart_items (user_id, medicine_id, qty) VALUES (?, ?, ?)').run(req.user.id, medicineId, qty);
  }
  sendJSON(res, 200, cartWithDetails(req.user.id));
});

// PUT /:medicineId { qty } \u2014 set exact quantity (qty<=0 removes)
router.put('/:medicineId', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const qty = Number(body.qty);
  const existing = db.prepare('SELECT * FROM cart_items WHERE user_id = ? AND medicine_id = ?').get(req.user.id, req.params.medicineId);
  if (!existing) return sendError(res, 404, 'Item not in cart.');
  if (qty <= 0) {
    db.prepare('DELETE FROM cart_items WHERE id = ?').run(existing.id);
  } else {
    db.prepare('UPDATE cart_items SET qty = ? WHERE id = ?').run(qty, existing.id);
  }
  sendJSON(res, 200, cartWithDetails(req.user.id));
});

router.delete('/:medicineId', requireAuth, (req, res) => {
  db.prepare('DELETE FROM cart_items WHERE user_id = ? AND medicine_id = ?').run(req.user.id, req.params.medicineId);
  sendJSON(res, 200, cartWithDetails(req.user.id));
});

module.exports = router;
