const jwt = require('../utils/jwt');
const { sendError } = require('../utils/http');
const { db } = require('../db');

function getTokenFromHeader(req) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme === 'Bearer' && token) return token;
  return null;
}

function requireAuth(req, res) {
  const token = getTokenFromHeader(req);
  if (!token) return sendError(res, 401, 'Missing Authorization header (Bearer token).');
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
    if (!user) return sendError(res, 401, 'User no longer exists.');
    req.user = user;
  } catch (e) {
    return sendError(res, 401, 'Invalid or expired token.');
  }
}

function requireAdmin(req, res) {
  requireAuth(req, res);
  if (res.writableEnded) return;
  if (req.user.role !== 'admin') return sendError(res, 403, 'Admin access required.');
}

// Browser EventSource (used for Server-Sent Events) cannot set custom
// headers, so the live-notifications stream accepts the JWT as a `?token=`
// query param instead of an Authorization header. Everywhere else still
// uses the header-based requireAdmin above.
function requireAdminViaQueryToken(req, res) {
  const token = req.query.token;
  if (!token) return sendError(res, 401, 'Missing token query parameter.');
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
    if (!user) return sendError(res, 401, 'User no longer exists.');
    if (user.role !== 'admin') return sendError(res, 403, 'Admin access required.');
    req.user = user;
  } catch (e) {
    return sendError(res, 401, 'Invalid or expired token.');
  }
}

// Same rationale as above, for regular (non-admin) users \u2014 used only by the
// invoice view route, since it's opened via a plain browser navigation
// (window.open / new tab) rather than a fetch() call that could set a
// custom Authorization header.
function requireAuthViaQueryToken(req, res) {
  const token = req.query.token;
  if (!token) return sendError(res, 401, 'Missing token query parameter.');
  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.sub);
    if (!user) return sendError(res, 401, 'User no longer exists.');
    req.user = user;
  } catch (e) {
    return sendError(res, 401, 'Invalid or expired token.');
  }
}

module.exports = { requireAuth, requireAdmin, requireAdminViaQueryToken, requireAuthViaQueryToken };
