const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const { requireAdmin, requireAdminViaQueryToken } = require('../middleware/auth');
const tracking = require('../utils/tracking');
const notifications = require('../utils/notifications');
const whatsapp = require('../utils/whatsapp');
const { processRefund } = require('../utils/orderLifecycle');

const router = new Router();

// ---- Dashboard stats ----
router.get('/stats', requireAdmin, (req, res) => {
  const totalOrders = db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
  const revenue = db.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM orders WHERE payment_status = 'paid'").get().n;
  const pendingRx = db.prepare("SELECT COUNT(*) AS n FROM prescriptions WHERE status = 'Pending verification'").get().n;
  const totalUsers = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'customer'").get().n;
  const newSuggestions = db.prepare("SELECT COUNT(*) AS n FROM suggestions WHERE status = 'new'").get().n;
  sendJSON(res, 200, { totalOrders, revenue, pendingRx, totalUsers, newSuggestions });
});

// ---- Orders ----
router.get('/orders', requireAdmin, (req, res) => {
  const rows = db.prepare(
    `SELECT o.*, u.name AS customer_name, u.phone AS customer_phone FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.id DESC LIMIT 200`
  ).all();
  sendJSON(res, 200, rows);
});

router.put('/orders/:code/status', requireAdmin, async (req, res) => {
  const body = await readBody(req);
  const status = Number(body.status);
  const order = db.prepare('SELECT * FROM orders WHERE order_code = ?').get(req.params.code);
  if (!order) return sendError(res, 404, 'Order not found.');
  const maxStage = (order.type === 'med' && order.delivery_mode === 'pickup')
    ? 2  // PICKUP_STAGE_LABELS has 3 stages: indices 0-2
    : 3; // every other order type/mode has 4 stages: indices 0-3
  if (Number.isNaN(status) || status < 0 || status > maxStage) {
    return sendError(res, 400, `status must be 0-${maxStage} for this order.`);
  }
  db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, order.id);
  if (!(order.type === 'med' && order.delivery_mode === 'pickup')) {
    tracking.onStatusChange(order.order_code, order.type, status);
  }

  if (order.type === 'lab' && status === 3 && order.status !== 3) {
    const patient = db.prepare('SELECT name, phone FROM users WHERE id = ?').get(order.user_id);
    if (patient) {
      whatsapp.sendReportReadyMessage(patient.phone, { patientName: patient.name, testName: order.title, orderCode: order.order_code }).catch(() => {});
    }
  }

  sendJSON(res, 200, { updated: true });
});

// PUT /orders/:code/return-decision { approve: true|false }
// Approving issues the same refund logic as a customer-initiated
// cancellation (wallet-redeemed + amount paid refunded to wallet, minus any
// cashback clawback). Rejecting simply reopens the order as active again.
router.put('/orders/:code/return-decision', requireAdmin, async (req, res) => {
  const body = await readBody(req);
  const order = db.prepare('SELECT * FROM orders WHERE order_code = ?').get(req.params.code);
  if (!order) return sendError(res, 404, 'Order not found.');
  if (order.order_state !== 'return_requested') {
    return sendError(res, 400, 'This order has no pending return request.');
  }
  if (body.approve) {
    const refund = processRefund(order, 'return_reason', order.return_reason, 'returned');
    sendJSON(res, 200, { approved: true, refundAmount: refund });
  } else {
    db.prepare("UPDATE orders SET order_state = 'return_rejected' WHERE id = ?").run(order.id);
    sendJSON(res, 200, { approved: false });
  }
});

// ---- Prescriptions ----
router.get('/prescriptions', requireAdmin, (req, res) => {
  const rows = db.prepare(
    `SELECT p.*, u.name AS customer_name, u.phone AS customer_phone FROM prescriptions p JOIN users u ON u.id = p.user_id ORDER BY p.id DESC`
  ).all();
  sendJSON(res, 200, rows);
});

router.put('/prescriptions/:id/verify', requireAdmin, async (req, res) => {
  const body = await readBody(req);
  const status = String(body.status || 'Verified');
  db.prepare('UPDATE prescriptions SET status = ? WHERE id = ?').run(status, req.params.id);
  sendJSON(res, 200, { updated: true });
});

// ---- Medicines (CRUD) ----
router.get('/medicines', requireAdmin, (req, res) => {
  sendJSON(res, 200, db.prepare('SELECT * FROM medicines').all());
});

function nextMedicineId() {
  const rows = db.prepare("SELECT id FROM medicines WHERE id LIKE 'm%'").all();
  let max = 0;
  rows.forEach((r) => {
    const n = parseInt(r.id.slice(1), 10);
    if (!Number.isNaN(n) && n > max) max = n;
  });
  return `m${max + 1}`;
}

router.post('/medicines', requireAdmin, async (req, res) => {
  const b = await readBody(req);
  const name = String(b.name || '').trim();
  if (!name) return sendError(res, 400, 'Medicine name is required.');

  const mrp = Number(b.mrp) || 0;
  const price = Number(b.price) || 0;
  if (mrp < 0 || price < 0) return sendError(res, 400, 'Price and MRP must be zero or positive.');
  if (price > mrp && mrp > 0) return sendError(res, 400, 'Selling price cannot be higher than MRP.');

  let categoryId = b.category ? String(b.category) : null;
  if (categoryId) {
    const cat = db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId);
    if (!cat) return sendError(res, 400, `Unknown category "${categoryId}".`);
  }

  const id = b.id && String(b.id).trim() ? String(b.id).trim() : nextMedicineId();
  const existing = db.prepare('SELECT id FROM medicines WHERE id = ?').get(id);
  if (existing) return sendError(res, 409, `Medicine id "${id}" already exists.`);

  db.prepare(
    `INSERT INTO medicines (id, name, salt, brand, pack, category_id, mrp, price, rx_required, stock)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, name, b.salt || '', b.brand || '', b.pack || '', categoryId, mrp, price, b.rx ? 1 : 0, Number.isFinite(Number(b.stock)) ? Number(b.stock) : 200);

  if (b.substituteName && String(b.substituteName).trim()) {
    db.prepare('INSERT INTO medicine_substitutes (medicine_id, name, price) VALUES (?, ?, ?)')
      .run(id, String(b.substituteName).trim(), Number(b.substitutePrice) || 0);
  }

  const created = db.prepare('SELECT * FROM medicines WHERE id = ?').get(id);
  const subs = db.prepare('SELECT name, price FROM medicine_substitutes WHERE medicine_id = ?').all(id);
  sendJSON(res, 201, { ...created, substitutes: subs });
});

router.put('/medicines/:id', requireAdmin, async (req, res) => {
  const b = await readBody(req);
  const existing = db.prepare('SELECT * FROM medicines WHERE id = ?').get(req.params.id);
  if (!existing) return sendError(res, 404, 'Medicine not found.');
  const merged = { ...existing, ...b };
  db.prepare(
    `UPDATE medicines SET name=?, salt=?, brand=?, pack=?, category_id=?, mrp=?, price=?, rx_required=?, stock=? WHERE id=?`
  ).run(merged.name, merged.salt, merged.brand, merged.pack, merged.category_id ?? merged.category, merged.mrp, merged.price, merged.rx_required ?? (merged.rx ? 1 : 0), merged.stock, req.params.id);
  sendJSON(res, 200, db.prepare('SELECT * FROM medicines WHERE id = ?').get(req.params.id));
});

router.delete('/medicines/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM medicine_substitutes WHERE medicine_id = ?').run(req.params.id);
  db.prepare('DELETE FROM medicines WHERE id = ?').run(req.params.id);
  sendJSON(res, 200, { deleted: true });
});

// ---- Lab tests (CRUD) ----
function nextId(prefix, table) {
  const rows = db.prepare(`SELECT id FROM ${table} WHERE id LIKE ?`).all(`${prefix}%`);
  let max = 0;
  rows.forEach((r) => {
    const n = parseInt(r.id.slice(prefix.length), 10);
    if (!Number.isNaN(n) && n > max) max = n;
  });
  return `${prefix}${max + 1}`;
}

router.get('/labtests', requireAdmin, (req, res) => {
  sendJSON(res, 200, db.prepare('SELECT * FROM lab_tests').all());
});

router.post('/labtests', requireAdmin, async (req, res) => {
  const b = await readBody(req);
  const name = String(b.name || '').trim();
  if (!name) return sendError(res, 400, 'Test name is required.');
  const mrp = Number(b.mrp) || 0;
  const price = Number(b.price) || 0;
  if (price > mrp && mrp > 0) return sendError(res, 400, 'Price cannot be higher than MRP.');

  const id = b.id && String(b.id).trim() ? String(b.id).trim() : nextId('l', 'lab_tests');
  if (db.prepare('SELECT id FROM lab_tests WHERE id = ?').get(id)) {
    return sendError(res, 409, `Lab test id "${id}" already exists.`);
  }
  db.prepare(
    `INSERT INTO lab_tests (id, name, params, price, mrp, fasting_required, report_time) VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, name, b.params || '', price, mrp, b.fasting ? 1 : 0, b.reportTime || '24 hrs');
  sendJSON(res, 201, db.prepare('SELECT * FROM lab_tests WHERE id = ?').get(id));
});

router.put('/labtests/:id', requireAdmin, async (req, res) => {
  const b = await readBody(req);
  const existing = db.prepare('SELECT * FROM lab_tests WHERE id = ?').get(req.params.id);
  if (!existing) return sendError(res, 404, 'Lab test not found.');
  const merged = { ...existing, ...b };
  db.prepare(
    `UPDATE lab_tests SET name=?, params=?, price=?, mrp=?, fasting_required=?, report_time=? WHERE id=?`
  ).run(merged.name, merged.params, merged.price, merged.mrp, merged.fasting_required ?? (merged.fasting ? 1 : 0), merged.report_time, req.params.id);
  sendJSON(res, 200, db.prepare('SELECT * FROM lab_tests WHERE id = ?').get(req.params.id));
});

router.delete('/labtests/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM lab_tests WHERE id = ?').run(req.params.id);
  sendJSON(res, 200, { deleted: true });
});

// ---- Doctors (CRUD) ----
router.get('/doctors', requireAdmin, (req, res) => {
  sendJSON(res, 200, db.prepare('SELECT * FROM doctors').all());
});

router.post('/doctors', requireAdmin, async (req, res) => {
  const b = await readBody(req);
  const name = String(b.name || '').trim();
  if (!name) return sendError(res, 400, 'Doctor name is required.');
  if (!b.fee || Number(b.fee) <= 0) return sendError(res, 400, 'Consultation fee is required.');
  let specialtyId = b.specialty ? String(b.specialty) : null;
  if (specialtyId) {
    const spec = db.prepare('SELECT id FROM specialties WHERE id = ?').get(specialtyId);
    if (!spec) return sendError(res, 400, `Unknown specialty "${specialtyId}".`);
  }
  const id = b.id && String(b.id).trim() ? String(b.id).trim() : nextId('d', 'doctors');
  if (db.prepare('SELECT id FROM doctors WHERE id = ?').get(id)) {
    return sendError(res, 409, `Doctor id "${id}" already exists.`);
  }
  db.prepare(
    `INSERT INTO doctors (id, name, specialty_id, qualification, experience_years, rating, consults_count, fee, available, next_slot, emoji)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, name, specialtyId, b.qualification || '', Number(b.experience) || 0, Number(b.rating) || 4.5, b.consultsCount || '0', Number(b.fee), b.available !== false ? 1 : 0, b.nextSlot || 'Today', b.emoji || '\u{1FA7A}');
  sendJSON(res, 201, db.prepare('SELECT * FROM doctors WHERE id = ?').get(id));
});

router.put('/doctors/:id', requireAdmin, async (req, res) => {
  const b = await readBody(req);
  const existing = db.prepare('SELECT * FROM doctors WHERE id = ?').get(req.params.id);
  if (!existing) return sendError(res, 404, 'Doctor not found.');
  const merged = { ...existing, ...b };
  db.prepare(
    `UPDATE doctors SET name=?, specialty_id=?, qualification=?, experience_years=?, fee=?, available=?, next_slot=?, emoji=? WHERE id=?`
  ).run(
    merged.name, merged.specialty_id ?? merged.specialty, merged.qualification,
    merged.experience_years ?? merged.experience, merged.fee,
    merged.available !== undefined ? (merged.available ? 1 : 0) : existing.available,
    merged.next_slot ?? merged.nextSlot, merged.emoji, req.params.id
  );
  sendJSON(res, 200, db.prepare('SELECT * FROM doctors WHERE id = ?').get(req.params.id));
});

router.delete('/doctors/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM doctors WHERE id = ?').run(req.params.id);
  sendJSON(res, 200, { deleted: true });
});

// ---- Coupons (CRUD) ----
router.get('/coupons', requireAdmin, (req, res) => {
  sendJSON(res, 200, db.prepare('SELECT * FROM coupons').all());
});

router.post('/coupons', requireAdmin, async (req, res) => {
  const b = await readBody(req);
  const code = String(b.code || '').trim().toUpperCase();
  if (!code) return sendError(res, 400, 'Coupon code is required.');
  if (!['percent', 'flat'].includes(b.discountType)) return sendError(res, 400, 'discountType must be "percent" or "flat".');
  if (db.prepare('SELECT code FROM coupons WHERE code = ?').get(code)) {
    return sendError(res, 409, `Coupon code "${code}" already exists.`);
  }
  db.prepare(
    `INSERT INTO coupons (code, description, discount_type, discount_value, min_order_amount) VALUES (?, ?, ?, ?, ?)`
  ).run(code, b.description || '', b.discountType, Number(b.discountValue) || 0, Number(b.minOrderAmount) || 0);
  sendJSON(res, 201, db.prepare('SELECT * FROM coupons WHERE code = ?').get(code));
});

router.delete('/coupons/:code', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM coupons WHERE code = ?').run(req.params.code.toUpperCase());
  sendJSON(res, 200, { deleted: true });
});

// ---- Suggestions (customer-submitted drug requests / ideas / feedback) ----
router.get('/suggestions', requireAdmin, (req, res) => {
  const rows = db.prepare(
    `SELECT s.*, u.name AS customer_name, u.phone AS customer_phone
     FROM suggestions s JOIN users u ON u.id = s.user_id ORDER BY s.id DESC`
  ).all();
  sendJSON(res, 200, rows);
});

router.put('/suggestions/:id/status', requireAdmin, async (req, res) => {
  const b = await readBody(req);
  const status = ['new', 'seen', 'actioned'].includes(b.status) ? b.status : 'seen';
  db.prepare('UPDATE suggestions SET status = ? WHERE id = ?').run(status, req.params.id);
  sendJSON(res, 200, { updated: true });
});

// ---- Live notifications (Server-Sent Events) ----
// Uses a token query param instead of an Authorization header because
// browser EventSource can't set custom headers. See middleware/auth.js.
router.get('/notifications/stream', requireAdminViaQueryToken, (req, res) => {
  notifications.attachClient(res);
});

module.exports = router;
