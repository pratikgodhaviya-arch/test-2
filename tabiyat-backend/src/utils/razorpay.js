// Minimal Razorpay REST client using only Node's built-in `https` module.
// No "razorpay" npm package required \u2014 this calls Razorpay's documented
// REST API directly: https://razorpay.com/docs/api/orders/
//
// If RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are not set, the app falls back to
// a mock payment flow (see routes/payments.js) so checkout still works
// end-to-end during development without a real Razorpay account.
const https = require('https');
const crypto = require('crypto');

function isConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}

function request(method, path, body) {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request(
      {
        hostname: 'api.razorpay.com',
        path,
        method,
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            const json = data ? JSON.parse(data) : {};
            if (res.statusCode >= 200 && res.statusCode < 300) resolve(json);
            else reject(new Error(json.error?.description || `Razorpay error ${res.statusCode}`));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** Create a Razorpay order (amount is in rupees; Razorpay expects paise). */
async function createOrder(amountInRupees, receipt) {
  return request('POST', '/v1/orders', {
    amount: Math.round(amountInRupees * 100),
    currency: 'INR',
    receipt,
    payment_capture: 1,
  });
}

/** Verify the signature Razorpay sends back after a successful checkout. */
function verifySignature({ razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
  const expected = crypto
    .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex');
  return expected === razorpay_signature;
}

module.exports = { isConfigured, createOrder, verifySignature };
