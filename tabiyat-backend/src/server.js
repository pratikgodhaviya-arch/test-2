const http = require('http');
const url = require('url');
const fs = require('fs');
const path = require('path');

// Load .env BEFORE requiring ./db, since db.js seeds the admin user from
// process.env on first run.
const { loadEnv } = require('./env');
loadEnv();
process.env.JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

const { Router } = require('./router');
const { sendJSON, sendError } = require('./utils/http');

const authRoutes = require('./routes/auth');
const catalogRoutes = require('./routes/catalog');
const cartRoutes = require('./routes/cart');
const ordersRoutes = require('./routes/orders');
const prescriptionsRoutes = require('./routes/prescriptions');
const paymentsRoutes = require('./routes/payments');
const profileRoutes = require('./routes/profile');
const adminRoutes = require('./routes/admin');
const suggestionsRoutes = require('./routes/suggestions');
const callsRoutes = require('./routes/calls');
const remindersRoutes = require('./routes/reminders');
const healthRecordsRoutes = require('./routes/health-records');

const root = new Router();
root.mount('/api/auth', authRoutes);
root.mount('/api', catalogRoutes); // /api/categories, /api/medicines, /api/labtests, /api/doctors, /api/coupons, /api/articles, /api/specialties
root.mount('/api/cart', cartRoutes);
root.mount('/api/orders', ordersRoutes);
root.mount('/api/prescriptions', prescriptionsRoutes);
root.mount('/api/payments', paymentsRoutes);
root.mount('/api/profile', profileRoutes);
root.mount('/api/admin', adminRoutes);
root.mount('/api/suggestions', suggestionsRoutes);
root.mount('/api/calls', callsRoutes);
root.mount('/api/reminders', remindersRoutes);
root.mount('/api/health-records', healthRecordsRoutes);

const ADMIN_DASHBOARD_DIR = path.join(__dirname, '..', 'admin');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

function serveStatic(req, res, dir, urlPrefix) {
  if (!req.pathname.startsWith(urlPrefix)) return false;
  let rel = req.pathname.slice(urlPrefix.length) || '/index.html';
  if (rel === '/') rel = '/index.html';
  const filePath = path.join(dir, rel);
  if (!filePath.startsWith(dir)) return false; // path traversal guard
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) return false;
  const ext = path.extname(filePath);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  const corsOrigin = process.env.CORS_ORIGIN || '*';
  res.setHeader('Access-Control-Allow-Origin', corsOrigin);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }

  const parsed = url.parse(req.url, true);
  req.pathname = decodeURIComponent(parsed.pathname);
  req.query = parsed.query;

  try {
    if (req.pathname === '/health') return sendJSON(res, 200, { ok: true, time: new Date().toISOString() });
    if (serveStatic(req, res, ADMIN_DASHBOARD_DIR, '/admin')) return;

    const handled = await root.handle(req, res);
    if (handled || res.writableEnded) return;

    // Fall back to the customer-facing frontend (Tabiyat app) for any other
    // GET request that isn't an API route \u2014 this is a single-page app
    // served from public/index.html.
    if (req.method === 'GET' && serveStatic(req, res, PUBLIC_DIR, '')) return;

    if (!res.writableEnded) sendError(res, 404, `No route for ${req.method} ${req.pathname}`);
  } catch (e) {
    console.error(e);
    if (!res.writableEnded) sendError(res, e.status || 500, e.message || 'Internal server error');
  }
});

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => {
  console.log(`Tabiyat backend running on http://localhost:${PORT}`);
  console.log(`Admin dashboard:        http://localhost:${PORT}/admin`);
  console.log(`Health check:           http://localhost:${PORT}/health`);
});
