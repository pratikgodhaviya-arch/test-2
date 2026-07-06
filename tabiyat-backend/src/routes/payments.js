const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');
const razorpay = require('../utils/razorpay');

const router = new Router();

// POST /razorpay/create-order { amount, orderCode }
// Creates a real Razorpay order if keys are configured, otherwise returns a
// mock order so the checkout flow still works end-to-end in development.
router.post('/razorpay/create-order', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const amount = Number(body.amount);
  if (!amount || amount <= 0) return sendError(res, 400, 'A valid amount is required.');

  if (!razorpay.isConfigured()) {
    return sendJSON(res, 200, {
      mock: true,
      orderId: `mock_order_${Date.now()}`,
      amount: Math.round(amount * 100),
      currency: 'INR',
      note: 'RAZORPAY_KEY_ID/SECRET not set \u2014 returning a mock order. Add real test keys in .env to use live Razorpay checkout.',
    });
  }

  try {
    const order = await razorpay.createOrder(amount, body.orderCode || `tbt_${Date.now()}`);
    sendJSON(res, 200, { mock: false, orderId: order.id, amount: order.amount, currency: order.currency, key: process.env.RAZORPAY_KEY_ID });
  } catch (e) {
    sendError(res, 502, `Razorpay error: ${e.message}`);
  }
});

// POST /razorpay/verify { orderCode, razorpay_order_id, razorpay_payment_id, razorpay_signature }
router.post('/razorpay/verify', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const order = db.prepare('SELECT * FROM orders WHERE order_code = ? AND user_id = ?').get(body.orderCode, req.user.id);
  if (!order) return sendError(res, 404, 'Order not found.');

  let verified = false;
  if (razorpay.isConfigured() && body.razorpay_signature) {
    verified = razorpay.verifySignature(body);
  } else {
    // Mock mode: accept the payment without a real signature check.
    verified = true;
  }

  if (!verified) return sendError(res, 400, 'Payment signature verification failed.');

  db.prepare('UPDATE orders SET payment_status = ?, razorpay_order_id = ?, razorpay_payment_id = ? WHERE id = ?')
    .run('paid', body.razorpay_order_id || null, body.razorpay_payment_id || null, order.id);

  sendJSON(res, 200, { verified: true });
});

module.exports = router;
