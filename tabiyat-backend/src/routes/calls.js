const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');
const signaling = require('../utils/callSignaling');

const router = new Router();

function roleFor(req) {
  return req.user.role === 'admin' ? 'admin' : 'customer';
}

function canAccessOrder(req, code) {
  if (req.user.role === 'admin') {
    // Doctors/admins can join any consult order \u2014 this demo has one shared
    // admin login standing in for "the doctor"; a multi-doctor deployment
    // would scope this to the specific doctor assigned to the order.
    return Boolean(db.prepare("SELECT id FROM orders WHERE order_code = ? AND type = 'consult'").get(code));
  }
  return Boolean(db.prepare("SELECT id FROM orders WHERE order_code = ? AND user_id = ? AND type = 'consult'").get(code, req.user.id));
}

// POST /:code/signal { type, payload } \u2014 send an offer/answer/ICE-candidate
router.post('/:code/signal', requireAuth, async (req, res) => {
  if (!canAccessOrder(req, req.params.code)) return sendError(res, 404, 'Consultation not found.');
  const body = await readBody(req);
  if (!body.type) return sendError(res, 400, 'Signal type is required.');
  signaling.pushSignal(req.params.code, roleFor(req), body.type, body.payload);
  sendJSON(res, 200, { sent: true });
});

// GET /:code/signal?since=<timestamp> \u2014 poll for new signals from the other party
router.get('/:code/signal', requireAuth, (req, res) => {
  if (!canAccessOrder(req, req.params.code)) return sendError(res, 404, 'Consultation not found.');
  const since = Number(req.query.since) || 0;
  const messages = signaling.pollSignals(req.params.code, roleFor(req), since);
  sendJSON(res, 200, { messages, serverTime: Date.now() });
});

module.exports = router;
