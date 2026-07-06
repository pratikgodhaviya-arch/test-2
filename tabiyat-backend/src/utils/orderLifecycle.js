// Shared order-lifecycle logic used by both src/routes/orders.js (customer
// self-service cancel/return) and src/routes/admin.js (admin return
// approval) \u2014 kept in one place so the two can never drift out of sync on
// what counts as "still cancellable" or how a refund is calculated.
const { db } = require('../db');

const STAGE_LABELS = {
  med: ['Placed', 'Packed', 'Shipped', 'Delivered'],
  lab: ['Booked', 'Sample Collected', 'Processing', 'Report Ready'],
  consult: ['Booked', 'Confirmed', 'In Progress', 'Completed'],
};
const PICKUP_STAGE_LABELS = ['Placed', 'Ready for Pickup', 'Picked Up'];

function stagesFor(o) {
  return (o.type === 'med' && o.delivery_mode === 'pickup') ? PICKUP_STAGE_LABELS : STAGE_LABELS[o.type];
}

function serializeOrder(o) {
  const stages = stagesFor(o);
  return {
    id: o.order_code,
    type: o.type,
    title: o.title,
    amount: o.amount,
    status: o.status,
    statusLabel: stages[o.status],
    stages,
    meta: o.meta,
    paymentMethod: o.payment_method,
    paymentStatus: o.payment_status,
    createdAt: o.created_at,
    walletRedeemed: o.wallet_redeemed || 0,
    cashbackEarned: o.cashback_earned || 0,
    deliveryMode: o.delivery_mode || 'delivery',
    storeId: o.store_id || null,
    orderState: o.order_state || 'active',
    cancelReason: o.cancel_reason || null,
    returnReason: o.return_reason || null,
    refundAmount: o.refund_amount || 0,
    canCancel: canCancel(o),
    canReturn: canReturn(o),
  };
}

// The stage index at which an order is no longer cancellable (mirrors 1mg's
// real policy: "cancel till we ship it" for medicines, "till sample
// collection" for lab tests). Booking-stage orders (index 0) can always be
// cancelled; this is the first index that's already too far along.
const CANCEL_CUTOFF = { med: 2, lab: 1, consult: 1 }; // med: before 'Shipped'; lab: before 'Sample Collected'; consult: before 'Confirmed'
const PICKUP_CANCEL_CUTOFF = 1; // pickup: before 'Ready for Pickup'
const RETURN_WINDOW_DAYS = 7; // mirrors 1mg's real 7-day return window

function canCancel(o) {
  if (o.order_state !== 'active') return false;
  const cutoff = (o.type === 'med' && o.delivery_mode === 'pickup') ? PICKUP_CANCEL_CUTOFF : CANCEL_CUTOFF[o.type];
  return o.status < cutoff;
}
function canReturn(o) {
  if (o.order_state !== 'active') return false;
  if (o.type === 'consult') return false; // consultations aren't physically returnable
  const stages = stagesFor(o);
  if (o.status !== stages.length - 1) return false; // must be fully completed
  const ageMs = Date.now() - new Date(o.created_at.replace(' ', 'T') + 'Z').getTime();
  return ageMs <= RETURN_WINDOW_DAYS * 24 * 60 * 60 * 1000;
}

/** Refund logic shared by both cancellation and approved returns: restores
 * wallet-redeemed amounts, refunds the amount actually paid (unless it was
 * Cash on Delivery, where nothing was collected yet), and claws back any
 * cashback earned on the now-voided purchase. Returns the refund amount
 * credited (before the cashback clawback), for the caller to report back. */
function processRefund(order, reasonField, reasonValue, newState) {
  const refund = (order.wallet_redeemed || 0) + (order.payment_method !== 'Cash on Delivery' ? order.amount : 0);
  const clawback = order.cashback_earned || 0;
  const netChange = refund - clawback;

  if (netChange !== 0) {
    db.prepare('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?').run(netChange, order.user_id);
  }
  if (refund > 0) {
    db.prepare('INSERT INTO wallet_transactions (user_id, amount, type, order_code, note) VALUES (?, ?, ?, ?, ?)')
      .run(order.user_id, refund, 'refund', order.order_code, `Refund for ${newState} order ${order.order_code}`);
  }
  if (clawback > 0) {
    db.prepare('INSERT INTO wallet_transactions (user_id, amount, type, order_code, note) VALUES (?, ?, ?, ?, ?)')
      .run(order.user_id, -clawback, 'admin_adjustment', order.order_code, `Cashback reversed \u2014 order ${order.order_code} was ${newState}`);
  }
  db.prepare(`UPDATE orders SET order_state = ?, ${reasonField} = ?, refund_amount = ?, payment_status = ? WHERE id = ?`)
    .run(newState, reasonValue, refund, refund > 0 ? 'refunded' : order.payment_status, order.id);

  return refund;
}

module.exports = {
  STAGE_LABELS, PICKUP_STAGE_LABELS, stagesFor, serializeOrder,
  canCancel, canReturn, processRefund, RETURN_WINDOW_DAYS,
};
