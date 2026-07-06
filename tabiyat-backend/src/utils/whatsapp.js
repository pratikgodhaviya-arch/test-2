// WhatsApp message sender using Meta's official WhatsApp Cloud API, called
// directly over HTTPS \u2014 no SDK/package needed. Docs: https://developers.facebook.com/docs/whatsapp/cloud-api
//
// Real send requires a Meta developer app + WhatsApp Business number, with
// WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID set in .env. Until then
// (or if those aren't set), messages are logged to the console instead so
// the report-ready flow still works end-to-end in development.
//
// Important real-world nuance if you wire up real credentials: WhatsApp only
// allows free-form text messages within 24 hours of the customer last
// messaging your business number. Outside that window (which is the normal
// case for a "your report is ready" notification you're sending first),
// you must use a pre-approved Message Template instead of plain text \u2014
// see sendTemplateMessage() below for that shape. Approve templates in
// Meta Business Manager before relying on this in production.
const https = require('https');

function isConfigured() {
  return Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID);
}

function graphRequest(body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = https.request(
      {
        hostname: 'graph.facebook.com',
        path: `/v19.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          try {
            const json = data ? JSON.parse(data) : {};
            if (res.statusCode >= 200 && res.statusCode < 300) resolve(json);
            else reject(new Error(json.error?.message || `WhatsApp API error ${res.statusCode}`));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

function toWhatsAppNumber(phone) {
  const digits = String(phone).replace(/\D/g, '');
  // Assume Indian 10-digit mobile numbers if no country code is present.
  return digits.length === 10 ? `91${digits}` : digits;
}

/** Send a free-form text message (only works within a 24h customer-initiated session in production). */
async function sendTextMessage(toPhone, message) {
  if (!isConfigured()) {
    console.log(`[DEV WHATSAPP] To ${toPhone}: ${message}`);
    return { sent: true, dev: true };
  }
  return graphRequest({
    messaging_product: 'whatsapp',
    to: toWhatsAppNumber(toPhone),
    type: 'text',
    text: { body: message },
  });
}

/**
 * Send a pre-approved template message \u2014 the production-correct way to
 * notify a customer who hasn't messaged you in the last 24h. Replace
 * 'report_ready' with your actual approved template name and adjust the
 * parameters to match what you defined for it in Meta Business Manager.
 */
async function sendTemplateMessage(toPhone, templateName, params = []) {
  if (!isConfigured()) {
    console.log(`[DEV WHATSAPP TEMPLATE] To ${toPhone}: ${templateName}(${params.join(', ')})`);
    return { sent: true, dev: true };
  }
  return graphRequest({
    messaging_product: 'whatsapp',
    to: toWhatsAppNumber(toPhone),
    type: 'template',
    template: {
      name: templateName,
      language: { code: 'en' },
      components: params.length ? [{ type: 'body', parameters: params.map((p) => ({ type: 'text', text: String(p) })) }] : [],
    },
  });
}

/** Convenience helper for the one notification this app currently sends. */
async function sendReportReadyMessage(toPhone, { patientName, testName, orderCode }) {
  const message =
    `Hi ${patientName}, your lab report for *${testName}* is ready! ` +
    `(Order ${orderCode}) Open the Tabiyat app \u2192 My Orders to view it. \u2014 Team Tabiyat`;
  // Using free-form text here for simplicity; swap to sendTemplateMessage()
  // with an approved template for real production sends (see note above).
  return sendTextMessage(toPhone, message);
}

module.exports = { isConfigured, sendTextMessage, sendTemplateMessage, sendReportReadyMessage };
