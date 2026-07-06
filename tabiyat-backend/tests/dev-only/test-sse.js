const http = require('http');

async function main() {
  const BASE = 'http://localhost:4000';

  function post(path, body, token) {
    return new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = http.request(BASE + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      }, (res) => {
        let buf = '';
        res.on('data', (c) => (buf += c));
        res.on('end', () => resolve(JSON.parse(buf)));
      });
      req.on('error', reject);
      req.write(data);
      req.end();
    });
  }

  // Login as customer and admin
  const otpResp = await post('/api/auth/request-otp', { phone: '9888877776' });
  const verifyResp = await post('/api/auth/verify-otp', { phone: '9888877776', code: otpResp.devOtp, name: 'SSE Tester' });
  const customerToken = verifyResp.token;
  const adminResp = await post('/api/auth/admin-login', { username: 'admin', password: 'ChangeMe123!' });
  const adminToken = adminResp.token;

  // Connect to the SSE stream as admin
  let received = null;
  const sseReq = http.get(`${BASE}/api/admin/notifications/stream?token=${adminToken}`, (res) => {
    console.log('SSE connection status:', res.statusCode, res.headers['content-type']);
    res.on('data', (chunk) => {
      const text = chunk.toString();
      if (text.startsWith('data:')) {
        const json = JSON.parse(text.slice(5).trim());
        received = json;
        console.log('SSE EVENT RECEIVED:', JSON.stringify(json));
      }
    });
  });

  // give the SSE connection a moment to establish
  await new Promise((r) => setTimeout(r, 500));

  // Now submit a suggestion as the customer — should trigger a live SSE push
  console.log('Submitting suggestion...');
  await post('/api/suggestions', { type: 'drug', message: 'Please stock Allegra syrup' }, customerToken);

  // give the event time to arrive
  await new Promise((r) => setTimeout(r, 500));

  sseReq.destroy();

  if (received && received.kind === 'suggestion') {
    console.log('SSE TEST PASSED: live notification received in real time');
    process.exit(0);
  } else {
    console.log('SSE TEST FAILED: no notification received');
    process.exit(1);
  }
}

main().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
