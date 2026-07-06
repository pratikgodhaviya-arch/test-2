const fs = require('fs');
const path = require('path');
const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = new Router();
const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const VALID_CATEGORIES = ['prescription', 'lab_report', 'insurance', 'other'];

function serialize(r) {
  return {
    id: r.id,
    category: r.category,
    title: r.title,
    filename: r.filename,
    familyMemberId: r.family_member_id,
    createdAt: r.created_at,
  };
}

router.get('/', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM health_records WHERE user_id = ? ORDER BY id DESC').all(req.user.id);
  sendJSON(res, 200, rows.map(serialize));
});

// POST / { title, category, familyMemberId?, filename, dataBase64 }
// Same dependency-free base64-upload approach as prescriptions.js.
router.post('/', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const title = String(body.title || '').trim();
  const category = VALID_CATEGORIES.includes(body.category) ? body.category : 'other';
  const filename = String(body.filename || `record-${Date.now()}`);
  const dataBase64 = String(body.dataBase64 || '');
  if (!title) return sendError(res, 400, 'A title is required.');
  if (!dataBase64) return sendError(res, 400, 'dataBase64 is required.');

  let familyMemberId = body.familyMemberId || null;
  if (familyMemberId && !db.prepare('SELECT id FROM family_members WHERE id = ? AND user_id = ?').get(familyMemberId, req.user.id)) {
    return sendError(res, 400, 'Unknown family member.');
  }

  let buffer;
  try {
    buffer = Buffer.from(dataBase64, 'base64');
  } catch (e) {
    return sendError(res, 400, 'Invalid base64 data.');
  }
  if (buffer.length > 6 * 1024 * 1024) return sendError(res, 413, 'File too large (max 6MB).');

  const safeName = `health-${req.user.id}-${Date.now()}-${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, safeName), buffer);

  const { lastInsertRowid } = db.prepare(
    'INSERT INTO health_records (user_id, family_member_id, category, title, filename, file_path) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(req.user.id, familyMemberId, category, title, filename, safeName);

  sendJSON(res, 201, serialize(db.prepare('SELECT * FROM health_records WHERE id = ?').get(lastInsertRowid)));
});

router.get('/:id/file', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM health_records WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!row) return sendError(res, 404, 'Record not found.');
  const filePath = path.join(UPLOAD_DIR, row.file_path);
  if (!fs.existsSync(filePath)) return sendError(res, 404, 'File missing on disk.');
  res.writeHead(200, { 'Content-Disposition': `attachment; filename="${row.filename}"` });
  fs.createReadStream(filePath).pipe(res);
});

router.delete('/:id', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM health_records WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!row) return sendError(res, 404, 'Record not found.');
  const filePath = path.join(UPLOAD_DIR, row.file_path);
  if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  db.prepare('DELETE FROM health_records WHERE id = ?').run(req.params.id);
  sendJSON(res, 200, { deleted: true });
});

module.exports = router;
