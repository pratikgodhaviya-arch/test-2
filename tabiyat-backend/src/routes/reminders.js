const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');
const { requireAuth } = require('../middleware/auth');

const router = new Router();

function serialize(r) {
  return {
    id: r.id,
    medicineId: r.medicine_id,
    medicineName: r.medicine_name,
    dosage: r.dosage,
    timeOfDay: r.time_of_day,
    frequency: r.frequency,
    familyMemberId: r.family_member_id,
    active: Boolean(r.active),
    createdAt: r.created_at,
  };
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

router.get('/', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM reminders WHERE user_id = ? ORDER BY time_of_day').all(req.user.id);
  sendJSON(res, 200, rows.map(serialize));
});

// POST / { medicineId?, medicineName, dosage?, timeOfDay, frequency?, familyMemberId? }
router.post('/', requireAuth, async (req, res) => {
  const body = await readBody(req);
  const medicineName = String(body.medicineName || '').trim();
  const timeOfDay = String(body.timeOfDay || '').trim();
  if (!medicineName) return sendError(res, 400, 'Medicine name is required.');
  if (!TIME_RE.test(timeOfDay)) return sendError(res, 400, 'timeOfDay must be in 24-hour HH:MM format.');

  let medicineId = body.medicineId || null;
  if (medicineId && !db.prepare('SELECT id FROM medicines WHERE id = ?').get(medicineId)) {
    return sendError(res, 400, `Unknown medicine id "${medicineId}".`);
  }
  let familyMemberId = body.familyMemberId || null;
  if (familyMemberId && !db.prepare('SELECT id FROM family_members WHERE id = ? AND user_id = ?').get(familyMemberId, req.user.id)) {
    return sendError(res, 400, 'Unknown family member.');
  }
  const frequency = body.frequency && String(body.frequency).trim() ? String(body.frequency).trim() : 'daily';

  const { lastInsertRowid } = db.prepare(
    `INSERT INTO reminders (user_id, medicine_id, medicine_name, dosage, time_of_day, frequency, family_member_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(req.user.id, medicineId, medicineName, body.dosage || '', timeOfDay, frequency, familyMemberId);

  sendJSON(res, 201, serialize(db.prepare('SELECT * FROM reminders WHERE id = ?').get(lastInsertRowid)));
});

router.put('/:id', requireAuth, async (req, res) => {
  const existing = db.prepare('SELECT * FROM reminders WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!existing) return sendError(res, 404, 'Reminder not found.');
  const body = await readBody(req);

  if (body.timeOfDay !== undefined && !TIME_RE.test(body.timeOfDay)) {
    return sendError(res, 400, 'timeOfDay must be in 24-hour HH:MM format.');
  }
  const merged = {
    dosage: body.dosage !== undefined ? body.dosage : existing.dosage,
    time_of_day: body.timeOfDay !== undefined ? body.timeOfDay : existing.time_of_day,
    frequency: body.frequency !== undefined ? body.frequency : existing.frequency,
    active: body.active !== undefined ? (body.active ? 1 : 0) : existing.active,
  };
  db.prepare('UPDATE reminders SET dosage=?, time_of_day=?, frequency=?, active=? WHERE id=?')
    .run(merged.dosage, merged.time_of_day, merged.frequency, merged.active, req.params.id);
  sendJSON(res, 200, serialize(db.prepare('SELECT * FROM reminders WHERE id = ?').get(req.params.id)));
});

router.delete('/:id', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM reminders WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!existing) return sendError(res, 404, 'Reminder not found.');
  db.prepare('DELETE FROM reminders WHERE id = ?').run(req.params.id);
  sendJSON(res, 200, { deleted: true });
});

// GET /due-now \u2014 reminders whose time has passed for "today" (in the
// server's local time) and haven't already fired today. The frontend polls
// this periodically while the app is open and shows a real notification/
// toast for each one, then calls /mark-fired so it doesn't repeat.
// Note: this only fires while the app is open in a tab, same as any
// browser-based reminder without push notification infrastructure \u2014 see
// the README for what real push notifications would additionally require.
router.get('/due-now', requireAuth, (req, res) => {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const nowStr = `${hh}:${mm}`;
  const today = now.toISOString().slice(0, 10);
  const todayWeekday = ((now.getDay() + 6) % 7) + 1; // Mon=1..Sun=7

  const rows = db.prepare(
    `SELECT * FROM reminders WHERE user_id = ? AND active = 1 AND time_of_day <= ? AND (last_fired_date IS NULL OR last_fired_date != ?)`
  ).all(req.user.id, nowStr, today);

  const due = rows.filter((r) => {
    if (r.frequency === 'daily') return true;
    const days = r.frequency.split(',').map((d) => parseInt(d, 10));
    return days.includes(todayWeekday);
  });

  sendJSON(res, 200, due.map(serialize));
});

router.post('/:id/mark-fired', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM reminders WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!existing) return sendError(res, 404, 'Reminder not found.');
  const today = new Date().toISOString().slice(0, 10);
  db.prepare('UPDATE reminders SET last_fired_date = ? WHERE id = ?').run(today, req.params.id);
  sendJSON(res, 200, { marked: true });
});

module.exports = router;
