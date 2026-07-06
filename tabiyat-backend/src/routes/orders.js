const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const { requireAuth, requireAuthViaQueryToken } = require('../middleware/auth');
const { randomCode } = require('../utils/crypto');
const tracking = require('../utils/tracking');
const whatsapp = require('../utils/whatsapp');
const { stagesFor, serializeOrder, canCancel, canReturn, processRefund } = require('../utils/orderLifecycle');

const router = new Router();

router.get('/', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC').all(req.user.id);
  sendJSON(res, 200, rows.map(serializeOrder));
});

router.get('/:code', requireAuth, (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE order_code = ? AND user_id = ?').get(req.params.code, req.user.id);
  if (!o) return sendError(res, 404, 'Order not found.');
  sendJSON(res, 200, serializeOrder(o));
});

// POST /checkout { address, paymentMethod, couponCode? }
// Builds an order from the user's current cart, validates Rx requirements,
// applies Tabiyat Plus / coupon discounts, then clears the cart.
router.post('/checkout', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const deliveryMode = body.deliveryMode === 'pickup' ? 'pickup' : 'delivery';
  const paymentMethod = String(body.paymentMethod || 'COD');

  let address = '';
  let store = null;
  if (deliveryMode === 'pickup') {
    if (!body.storeId) return sendError(res, 400, 'Please choose a store for pickup.');
    store = db.prepare('SELECT * FROM stores WHERE id = ?').get(body.storeId);
    if (!store) return sendError(res, 400, 'Selected store was not found.');
  } else {
    address = String(body.address || '').trim();
    if (!address) return sendError(res, 400, 'A delivery address is required.');
  }

  const items = db.prepare(
    `SELECT c.qty, m.* FROM cart_items c JOIN medicines m ON m.id = c.medicine_id WHERE c.user_id = ?`
  ).all(req.user.id);
  if (!items.length) return sendError(res, 400, 'Your cart is empty.');

  const hasRx = items.some((i) => i.rx_required);
  if (hasRx) {
    const rxCount = db.prepare('SELECT COUNT(*) AS n FROM prescriptions WHERE user_id = ?').get(req.user.id).n;
    if (rxCount === 0) {
      return sendError(res, 400, 'One or more items need a prescription. Please upload one before checkout.', { code: 'PRESCRIPTION_REQUIRED' });
    }
  }

  let subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  let discount = 0;
  if (req.user.plus) discount += Math.round(subtotal * 0.05);

  if (body.couponCode) {
    const coupon = db.prepare('SELECT * FROM coupons WHERE code = ?').get(String(body.couponCode).toUpperCase());
    if (coupon && subtotal >= coupon.min_order_amount) {
      discount += coupon.discount_type === 'percent' ? Math.round((subtotal * coupon.discount_value) / 100) : coupon.discount_value;
    }
  }

  // Store pickup has no delivery fee \u2014 the customer collects it themselves.
  const delivery = deliveryMode === 'pickup' ? 0 : (subtotal >= 499 ? 0 : 49);
  const totalBeforeWallet = Math.max(0, subtotal - discount) + delivery;

  // Optional wallet redemption \u2014 capped at both the user's real balance and
  // the order total, so it's never possible to redeem more than either.
  let walletRedeemed = 0;
  if (body.useWallet) {
    walletRedeemed = Math.min(req.user.wallet_balance, totalBeforeWallet);
  }
  const total = totalBeforeWallet - walletRedeemed;

  // Cashback: 2% of what's actually paid via the payment method (i.e. not
  // on the portion covered by wallet redemption, so wallet credit can't be
  // farmed by redeeming and immediately re-earning on the same rupees).
  const cashbackEarned = Math.round(total * 0.02);

  const title = items.length > 1 ? `${items.length} items` : items[0].name;
  const orderCode = randomCode();
  const meta = deliveryMode === 'pickup' ? `Pickup at ${store.name}, ${store.address}` : address;

  const { lastInsertRowid: orderId } = db.prepare(
    `INSERT INTO orders (order_code, user_id, type, title, amount, meta, payment_method, payment_status, wallet_redeemed, cashback_earned, delivery_mode, store_id)
     VALUES (?, ?, 'med', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(orderCode, req.user.id, title, total, meta, paymentMethod, paymentMethod === 'COD' ? 'pending' : 'paid', walletRedeemed, cashbackEarned, deliveryMode, store ? store.id : null);

  const insItem = db.prepare('INSERT INTO order_items (order_id, medicine_id, qty, price) VALUES (?, ?, ?, ?)');
  items.forEach((i) => insItem.run(orderId, i.id, i.qty, i.price));

  // Apply the wallet ledger changes and update the running balance.
  const netWalletChange = cashbackEarned - walletRedeemed;
  if (netWalletChange !== 0) {
    db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(netWalletChange, req.user.id);
  }
  if (walletRedeemed > 0) {
    db.prepare('INSERT INTO wallet_transactions (user_id, amount, type, order_code, note) VALUES (?, ?, ?, ?, ?)')
      .run(req.user.id, -walletRedeemed, 'redeemed', orderCode, `Redeemed at checkout for order ${orderCode}`);
  }
  if (cashbackEarned > 0) {
    db.prepare('INSERT INTO wallet_transactions (user_id, amount, type, order_code, note) VALUES (?, ?, ?, ?, ?)')
      .run(req.user.id, cashbackEarned, 'cashback', orderCode, `2% cashback on order ${orderCode}`);
  }

  db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(req.user.id);

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  // Pickup orders have no delivery agent, so there's no live GPS trip to
  // simulate \u2014 only prepare a tracking trip for home-delivery orders.
  if (deliveryMode === 'delivery') tracking.prepareTrip(orderCode, 'med');
  sendJSON(res, 201, serializeOrder(order));
});

// POST /:code/reorder \u2014 re-adds every item from a past medicine order back
// into the cart at current prices/stock (1mg-style "Reorder" button).
// Items that no longer exist in the catalog are skipped and reported back
// rather than silently dropped or failing the whole request.
router.post('/:code/reorder', requireAuth, (req, res) => {
  const order = db.prepare("SELECT * FROM orders WHERE order_code = ? AND user_id = ? AND type = 'med'").get(req.params.code, req.user.id);
  if (!order) return sendError(res, 404, 'Order not found.');
  const pastItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
  if (!pastItems.length) return sendError(res, 400, 'This order has no items to reorder.');

  const skipped = [];
  pastItems.forEach((item) => {
    const medicine = db.prepare('SELECT * FROM medicines WHERE id = ?').get(item.medicine_id);
    if (!medicine) { skipped.push(item.medicine_id); return; }
    const existing = db.prepare('SELECT * FROM cart_items WHERE user_id = ? AND medicine_id = ?').get(req.user.id, medicine.id);
    if (existing) {
      db.prepare('UPDATE cart_items SET qty = qty + ? WHERE id = ?').run(item.qty, existing.id);
    } else {
      db.prepare('INSERT INTO cart_items (user_id, medicine_id, qty) VALUES (?, ?, ?)').run(req.user.id, medicine.id, item.qty);
    }
  });

  const cart = db.prepare(
    `SELECT c.qty, m.* FROM cart_items c JOIN medicines m ON m.id = c.medicine_id WHERE c.user_id = ?`
  ).all(req.user.id);
  sendJSON(res, 200, {
    added: pastItems.length - skipped.length,
    skipped,
    cartCount: cart.reduce((s, i) => s + i.qty, 0),
  });
});

// POST /book-lab { labTestId, date, time, address }
router.post('/book-lab', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const test = db.prepare('SELECT * FROM lab_tests WHERE id = ?').get(body.labTestId);
  if (!test) return sendError(res, 404, 'Lab test not found.');
  const address = String(body.address || '').trim();
  const date = String(body.date || 'Tomorrow');
  const time = String(body.time || '');
  if (!address) return sendError(res, 400, 'A collection address is required.');

  const orderCode = randomCode();
  const meta = `${date} \u00b7 ${time} \u00b7 ${address}`;
  const { lastInsertRowid: orderId } = db.prepare(
    `INSERT INTO orders (order_code, user_id, type, title, amount, meta, payment_status) VALUES (?, ?, 'lab', ?, ?, ?, 'pending')`
  ).run(orderCode, req.user.id, test.name, test.price, meta);

  tracking.prepareTrip(orderCode, 'lab');
  tracking.onStatusChange(orderCode, 'lab', 0); // sample-collection agent starts moving immediately on booking
  sendJSON(res, 201, serializeOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId)));
});

// POST /book-doctor { doctorId, mode, slot, note }
router.post('/book-doctor', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const doctor = db.prepare('SELECT * FROM doctors WHERE id = ?').get(body.doctorId);
  if (!doctor) return sendError(res, 404, 'Doctor not found.');
  const mode = String(body.mode || 'Video call');
  const slot = String(body.slot || doctor.next_slot);

  const orderCode = randomCode();
  const meta = `${doctor.specialty_id} \u00b7 ${slot}${body.note ? ' \u00b7 Note: ' + String(body.note).slice(0, 200) : ''}`;
  const { lastInsertRowid: orderId } = db.prepare(
    `INSERT INTO orders (order_code, user_id, type, title, amount, meta, payment_status) VALUES (?, ?, 'consult', ?, ?, ?, 'pending')`
  ).run(orderCode, req.user.id, `${mode} with ${doctor.name}`, doctor.fee, meta);

  sendJSON(res, 201, serializeOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId)));
});

// POST /:code/advance \u2014 demo helper to move an order to its next status stage
// (in a real deployment, this would be driven by warehouse/lab/doctor systems
// or by the admin dashboard, not called directly by the customer app)
router.post('/:code/advance', requireAuth, async (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE order_code = ? AND user_id = ?').get(req.params.code, req.user.id);
  if (!o) return sendError(res, 404, 'Order not found.');
  const maxStage = stagesFor(o).length - 1;
  const next = Math.min(maxStage, o.status + 1);
  db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(next, o.id);
  if (!(o.type === 'med' && o.delivery_mode === 'pickup')) {
    tracking.onStatusChange(o.order_code, o.type, next);
  }

  // Lab "Report Ready" (status index 3) is the trigger point for delivering
  // the report to the patient over WhatsApp \u2014 see src/utils/whatsapp.js.
  if (o.type === 'lab' && next === 3) {
    whatsapp.sendReportReadyMessage(req.user.phone, { patientName: req.user.name, testName: o.title, orderCode: o.order_code }).catch(() => {});
  }

  sendJSON(res, 200, serializeOrder(db.prepare('SELECT * FROM orders WHERE id = ?').get(o.id)));
});

// GET /:code/tracking \u2014 live agent position for "Zomato-style" order tracking.
// Only meaningful for 'med' (home delivery) and 'lab' (sample collection)
// orders; returns { available: false } for 'consult' orders, store-pickup
// orders (no delivery agent), or before a trip exists.
router.get('/:code/tracking', requireAuth, (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE order_code = ? AND user_id = ?').get(req.params.code, req.user.id);
  if (!o) return sendError(res, 404, 'Order not found.');
  if (o.type === 'med' && o.delivery_mode === 'pickup') return sendJSON(res, 200, { available: false });
  const state = tracking.getTrackingState(o.order_code, o.type, o.status);
  // If the simulated trip has naturally finished but the coarse order status
  // hasn't caught up yet (e.g. nobody called /advance), reconcile it now.
  const endStatus = tracking.getEndStatus(o.type);
  if (state.phase === 'arrived' && endStatus !== null && o.status < endStatus) {
    db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(endStatus, o.id);
  }
  sendJSON(res, 200, state);
});

// POST /:code/cancel { reason } \u2014 customer-initiated cancellation, allowed
// only up to the same cutoff 1mg itself uses (before shipping / before
// sample collection / before the consult is confirmed). Refunds any wallet
// redemption and non-COD payment back to the wallet, and claws back any
// cashback earned on the voided purchase.
router.post('/:code/cancel', requireAuth, async (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE order_code = ? AND user_id = ?').get(req.params.code, req.user.id);
  if (!o) return sendError(res, 404, 'Order not found.');
  if (!canCancel(o)) {
    return sendError(res, 400, 'This order can no longer be cancelled \u2014 it has already progressed too far.');
  }
  const body = await readBody(req);
  const reason = String(body.reason || 'No reason given').slice(0, 300);
  const refund = processRefund(o, 'cancel_reason', reason, 'cancelled');
  sendJSON(res, 200, { cancelled: true, refundAmount: refund });
});

// POST /:code/return { reason } \u2014 customer requests a return/refund after
// the order is fully complete, within a 7-day window (mirrors 1mg's real
// policy). This only opens the request; an admin must approve it before any
// refund is issued \u2014 see PUT /admin/orders/:code/return-decision.
router.post('/:code/return', requireAuth, async (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE order_code = ? AND user_id = ?').get(req.params.code, req.user.id);
  if (!o) return sendError(res, 404, 'Order not found.');
  if (!canReturn(o)) {
    return sendError(res, 400, 'This order is not eligible for return (either not yet complete, already actioned, or outside the 7-day return window).');
  }
  const body = await readBody(req);
  const reason = String(body.reason || '').trim();
  if (!reason) return sendError(res, 400, 'Please describe the reason for return.');
  db.prepare("UPDATE orders SET order_state = 'return_requested', return_reason = ? WHERE id = ?").run(reason, o.id);
  sendJSON(res, 200, { returnRequested: true });
});

// GET /:code/invoice?token=... \u2014 a printable HTML invoice (use the
// browser's own Print \u2192 Save as PDF for a downloadable copy, avoiding the
// need for a PDF-generation library). Uses a query-token instead of an
// Authorization header since this is opened via plain browser navigation.
router.get('/:code/invoice', requireAuthViaQueryToken, (req, res) => {
  const o = db.prepare('SELECT * FROM orders WHERE order_code = ? AND user_id = ?').get(req.params.code, req.user.id);
  if (!o) return sendError(res, 404, 'Order not found.');
  const items = db.prepare(
    `SELECT oi.qty, oi.price, m.name, m.pack FROM order_items oi LEFT JOIN medicines m ON m.id = oi.medicine_id WHERE oi.order_id = ?`
  ).all(o.id);
  const itemsTotal = items.reduce((s, i) => s + i.price * i.qty, 0);
  const rowsHtml = items.length
    ? items.map((i) => `<tr><td>${i.name || 'Item'}</td><td>${i.pack || ''}</td><td style="text-align:center;">${i.qty}</td><td style="text-align:right;">\u20b9${i.price}</td><td style="text-align:right;">\u20b9${i.price * i.qty}</td></tr>`).join('')
    : `<tr><td colspan="5" style="text-align:center;color:#888;">${o.title}</td></tr>`;
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Invoice ${o.order_code}</title>
    <style>
      body{font-family:Arial,sans-serif;color:#1B2421;max-width:640px;margin:30px auto;padding:0 20px;}
      h1{color:#0F6E5C;font-size:22px;margin-bottom:2px;}
      .muted{color:#666;font-size:13px;}
      table{width:100%;border-collapse:collapse;margin-top:20px;}
      th,td{padding:8px 6px;border-bottom:1px solid #ddd;font-size:13.5px;text-align:left;}
      th{background:#EAF4F0;}
      .totals td{border-bottom:none;padding-top:4px;}
      .totals .label{color:#666;}
      .grand{font-weight:700;font-size:16px;border-top:2px solid #0F6E5C;}
      @media print{ button{display:none;} }
    </style></head>
    <body>
      <h1>Tabiyat</h1>
      <div class="muted">Tax invoice \u2014 this is a demo document, not a fiscal/GST-compliant invoice.</div>
      <button onclick="window.print()" style="margin-top:14px;padding:8px 16px;">Print / Save as PDF</button>
      <table>
        <tr><td class="muted">Order</td><td>${o.order_code}</td><td class="muted">Date</td><td>${o.created_at}</td></tr>
        <tr><td class="muted">Customer</td><td>${req.user.name}</td><td class="muted">Phone</td><td>${req.user.phone}</td></tr>
        <tr><td class="muted">Payment</td><td>${o.payment_method}</td><td class="muted">Status</td><td>${o.payment_status}</td></tr>
      </table>
      <table>
        <thead><tr><th>Item</th><th>Pack</th><th>Qty</th><th style="text-align:right;">Price</th><th style="text-align:right;">Total</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <table class="totals">
        ${itemsTotal ? `<tr><td colspan="4" class="label">Items total</td><td style="text-align:right;">\u20b9${itemsTotal}</td></tr>` : ''}
        ${o.wallet_redeemed ? `<tr><td colspan="4" class="label">Wallet redeemed</td><td style="text-align:right;">\u2212\u20b9${o.wallet_redeemed}</td></tr>` : ''}
        <tr class="grand"><td colspan="4">Amount paid</td><td style="text-align:right;">\u20b9${o.amount}</td></tr>
        ${o.cashback_earned ? `<tr><td colspan="4" class="label">Cashback earned</td><td style="text-align:right;color:#2E8B57;">+\u20b9${o.cashback_earned}</td></tr>` : ''}
      </table>
      <p class="muted" style="margin-top:30px;">Thank you for shopping with Tabiyat.</p>
    </body></html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});

module.exports = router;
