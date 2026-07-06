const fs = require('fs');
const path = require('path');
const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = new Router();
const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

router.get('/', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT id, filename, status, created_at FROM prescriptions WHERE user_id = ? ORDER BY id DESC').all(req.user.id);
  sendJSON(res, 200, rows);
});

// POST / { filename, mimetype, dataBase64 }
// Accepts the file as a base64 JSON field rather than multipart/form-data,
// since no multer/formidable package is available \u2014 this keeps the
// implementation dependency-free. A real client would read the file with
// FileReader.readAsDataURL() and strip the "data:...;base64," prefix.
router.post('/', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const filename = String(body.filename || `prescription-${Date.now()}`);
  const dataBase64 = String(body.dataBase64 || '');
  if (!dataBase64) return sendError(res, 400, 'dataBase64 is required.');

  let buffer;
  try {
    buffer = Buffer.from(dataBase64, 'base64');
  } catch (e) {
    return sendError(res, 400, 'Invalid base64 data.');
  }
  if (buffer.length > 6 * 1024 * 1024) return sendError(res, 413, 'File too large (max 6MB).');

  const safeName = `${req.user.id}-${Date.now()}-${filename.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, safeName), buffer);

  const { lastInsertRowid } = db.prepare(
    'INSERT INTO prescriptions (user_id, filename, file_path) VALUES (?, ?, ?)'
  ).run(req.user.id, filename, safeName);

  sendJSON(res, 201, db.prepare('SELECT id, filename, status, created_at FROM prescriptions WHERE id = ?').get(lastInsertRowid));
});

// GET /:id/file \u2014 stream the stored file back (only to its owner)
router.get('/:id/file', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM prescriptions WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!row) return sendError(res, 404, 'Prescription not found.');
  const filePath = path.join(UPLOAD_DIR, row.file_path);
  if (!fs.existsSync(filePath)) return sendError(res, 404, 'File missing on disk.');
  res.writeHead(200, { 'Content-Disposition': `attachment; filename="${row.filename}"` });
  fs.createReadStream(filePath).pipe(res);
});

module.exports = router;
