const { Router } = require('../router');
const { sendJSON, sendError, readBody } = require('../utils/http');
const { db } = require('../db');

const router = new Router();

function medicineWithExtras(row) {
  const subs = db.prepare('SELECT name, price FROM medicine_substitutes WHERE medicine_id = ?').all(row.id);
  let variants = [];
  if (row.variant_group) {
    variants = db.prepare(
      'SELECT id, name, price, mrp, stock, size_label, flavor_label FROM medicines WHERE variant_group = ? ORDER BY size_label, flavor_label'
    ).all(row.variant_group);
  }
  const infoRow = db.prepare('SELECT * FROM medicine_info WHERE medicine_id = ?').get(row.id);
  const info = infoRow ? {
    uses: JSON.parse(infoRow.uses || '[]'),
    howItWorks: infoRow.how_it_works || '',
    sideEffects: JSON.parse(infoRow.side_effects || '[]'),
    precautions: JSON.parse(infoRow.precautions || '[]'),
    faqs: JSON.parse(infoRow.faqs || '[]'),
    disclaimer: 'This information is for general awareness only and is not a substitute for professional medical advice. Always consult your doctor or pharmacist before starting, stopping, or changing any medication.',
  } : null;
  return {
    id: row.id,
    name: row.name,
    salt: row.salt,
    brand: row.brand,
    pack: row.pack,
    category: row.category_id,
    mrp: row.mrp,
    price: row.price,
    rx: Boolean(row.rx_required),
    stock: row.stock,
    substitutes: subs,
    rating: row.rating,
    ratingCount: row.rating_count,
    recentBuyers: row.recent_buyers,
    deliveryEta: row.delivery_eta,
    variantGroup: row.variant_group,
    sizeLabel: row.size_label,
    flavorLabel: row.flavor_label,
    variants,
    info,
  };
}

// ---- Categories ----
router.get('/categories', (req, res) => {
  sendJSON(res, 200, db.prepare('SELECT id, name, icon FROM categories').all());
});

// ---- Medicines ----
// GET /medicines?category=pain&search=para
router.get('/medicines', (req, res) => {
  const { category, search } = req.query;
  let rows = db.prepare('SELECT * FROM medicines').all();
  if (category && category !== 'all') rows = rows.filter((m) => m.category_id === category);
  if (search) {
    const term = search.toLowerCase();
    rows = rows.filter((m) => `${m.name} ${m.salt} ${m.brand}`.toLowerCase().includes(term));
  }
  sendJSON(res, 200, rows.map(medicineWithExtras));
});

router.get('/medicines/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM medicines WHERE id = ?').get(req.params.id);
  if (!row) return sendError(res, 404, 'Medicine not found.');
  sendJSON(res, 200, medicineWithExtras(row));
});

// ---- Lab tests ----
router.get('/labtests', (req, res) => {
  const rows = db.prepare('SELECT * FROM lab_tests').all();
  sendJSON(res, 200, rows.map((l) => ({
    id: l.id, name: l.name, params: l.params, price: l.price, mrp: l.mrp,
    fasting: Boolean(l.fasting_required), report: l.report_time,
  })));
});

router.get('/labtests/:id', (req, res) => {
  const l = db.prepare('SELECT * FROM lab_tests WHERE id = ?').get(req.params.id);
  if (!l) return sendError(res, 404, 'Lab test not found.');
  sendJSON(res, 200, {
    id: l.id, name: l.name, params: l.params, price: l.price, mrp: l.mrp,
    fasting: Boolean(l.fasting_required), report: l.report_time,
  });
});

// ---- Specialties & doctors ----
router.get('/specialties', (req, res) => {
  sendJSON(res, 200, db.prepare('SELECT id, name FROM specialties').all());
});

router.get('/doctors', (req, res) => {
  const { specialty } = req.query;
  let rows = db.prepare('SELECT * FROM doctors').all();
  if (specialty && specialty !== 'all') rows = rows.filter((d) => d.specialty_id === specialty);
  sendJSON(res, 200, rows.map((d) => ({
    id: d.id, name: d.name, specialty: d.specialty_id, qualification: d.qualification,
    experience: d.experience_years, rating: d.rating, consults: d.consults_count, fee: d.fee,
    available: Boolean(d.available), nextSlot: d.next_slot, emoji: d.emoji,
  })));
});

// ---- Stores (store locator + in-store pickup) ----
function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// GET /stores?lat=..&lng=.. — list all stores, sorted by distance if a
// reference point is given (falls back to unsorted if lat/lng are omitted).
router.get('/stores', (req, res) => {
  const rows = db.prepare('SELECT * FROM stores').all();
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  const hasRef = Number.isFinite(lat) && Number.isFinite(lng);
  let list = rows.map((s) => ({
    id: s.id, name: s.name, address: s.address, city: s.city,
    lat: s.lat, lng: s.lng, phone: s.phone, hoursText: s.hours_text,
    distanceKm: hasRef ? Math.round(haversineKm({ lat, lng }, s) * 10) / 10 : null,
  }));
  if (hasRef) list = list.sort((a, b) => a.distanceKm - b.distanceKm);
  sendJSON(res, 200, list);
});

router.get('/stores/:id', (req, res) => {
  const s = db.prepare('SELECT * FROM stores WHERE id = ?').get(req.params.id);
  if (!s) return sendError(res, 404, 'Store not found.');
  sendJSON(res, 200, { id: s.id, name: s.name, address: s.address, city: s.city, lat: s.lat, lng: s.lng, phone: s.phone, hoursText: s.hours_text });
});

// ---- Generic Medicines & Savings hub ----
// Surfaces every branded medicine that has a (illustrative) generic
// alternative on file, ranked by potential savings percentage — mirroring
// Dava India's core "save on generics" identity. Does not create separate
// purchasable generic SKUs; it points back to the branded product's own
// detail page, consistent with how substitutes are already presented there.
router.get('/generic-savings', (req, res) => {
  const rows = db.prepare(
    `SELECT m.id, m.name, m.brand, m.price, m.mrp, m.category_id,
            s.name AS sub_name, s.price AS sub_price
     FROM medicines m JOIN medicine_substitutes s ON s.medicine_id = m.id`
  ).all();
  const list = rows.map((r) => ({
    medicineId: r.id,
    name: r.name,
    brand: r.brand,
    price: r.price,
    mrp: r.mrp,
    category: r.category_id,
    substituteName: r.sub_name,
    substitutePrice: r.sub_price,
    savingsAmount: r.price - r.sub_price,
    savingsPct: Math.round((1 - r.sub_price / r.price) * 100),
  })).sort((a, b) => b.savingsPct - a.savingsPct);
  sendJSON(res, 200, list);
});

// ---- Coupons ----
router.get('/coupons', (req, res) => {
  sendJSON(res, 200, db.prepare('SELECT * FROM coupons').all());
});

router.post('/coupons/validate', async (req, res) => {
  const body = await readBody(req);
  const code = String(body.code || '').trim().toUpperCase();
  const orderAmount = Number(body.orderAmount || 0);
  const coupon = db.prepare('SELECT * FROM coupons WHERE code = ?').get(code);
  if (!coupon) return sendError(res, 404, 'Invalid or expired coupon code.');
  if (orderAmount < coupon.min_order_amount) {
    return sendError(res, 400, `This coupon needs a minimum order of \u20b9${coupon.min_order_amount}.`);
  }
  const discount = coupon.discount_type === 'percent'
    ? Math.round((orderAmount * coupon.discount_value) / 100)
    : coupon.discount_value;
  sendJSON(res, 200, { ...coupon, discountAmount: discount });
});

// ---- Articles ----
router.get('/articles', (req, res) => {
  sendJSON(res, 200, db.prepare('SELECT * FROM articles').all());
});

module.exports = router;
