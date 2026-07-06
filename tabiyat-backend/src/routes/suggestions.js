const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');
const notifications = require('../utils/notifications');

const router = new Router();

const VALID_TYPES = ['drug', 'idea', 'feedback'];

// POST / { type, message } — a customer suggesting a new drug to stock, or
// any other idea/feedback. Immediately pushed to any open admin dashboard
// via SSE, and logged to the server's own console either way.
router.post('/', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const type = VALID_TYPES.includes(body.type) ? body.type : 'idea';
  const message = String(body.message || '').trim();
  if (!message) return sendError(res, 400, 'Please write a message before submitting.');
  if (message.length > 1000) return sendError(res, 400, 'Message is too long (max 1000 characters).');

  const { lastInsertRowid } = db.prepare(
    'INSERT INTO suggestions (user_id, type, message) VALUES (?, ?, ?)'
  ).run(req.user.id, type, message);

  const labelByType = { drug: 'New drug request', idea: 'Idea', feedback: 'Feedback' };
  notifications.broadcast({
    kind: 'suggestion',
    type,
    message: `${labelByType[type]} from ${req.user.name}: "${message.slice(0, 80)}${message.length > 80 ? '\u2026' : ''}"`,
    suggestionId: lastInsertRowid,
  });

  sendJSON(res, 201, db.prepare('SELECT * FROM suggestions WHERE id = ?').get(lastInsertRowid));
});

// GET / — a customer's own past suggestions
router.get('/', requireAuth, (req, res) => {
  sendJSON(res, 200, db.prepare('SELECT * FROM suggestions WHERE user_id = ? ORDER BY id DESC').all(req.user.id));
});

module.exports = router;
