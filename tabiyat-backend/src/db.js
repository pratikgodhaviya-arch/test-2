// Database layer using Node's built-in `node:sqlite` module (experimental,
// available from Node 22.5+). No external SQLite driver/package required.
//
// On first run this creates data/tabiyat.db, builds the schema, and seeds it
// with catalog data that mirrors the Tabiyat frontend prototype (medicines,
// lab tests, doctors, coupons, articles) plus an admin user from .env.
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { hashSecret } = require('./utils/crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'tabiyat.db');
const isNewDb = !fs.existsSync(DB_PATH);

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'customer',
  plus INTEGER NOT NULL DEFAULT 0,
  wallet_balance INTEGER NOT NULL DEFAULT 120,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS otps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS addresses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  line TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS family_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  relation TEXT,
  age INTEGER
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  icon TEXT
);

CREATE TABLE IF NOT EXISTS medicines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  salt TEXT,
  brand TEXT,
  pack TEXT,
  category_id TEXT REFERENCES categories(id),
  mrp INTEGER NOT NULL,
  price INTEGER NOT NULL,
  rx_required INTEGER NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 200,
  rating REAL DEFAULT 4.3,
  rating_count INTEGER DEFAULT 0,
  recent_buyers INTEGER DEFAULT 0,
  delivery_eta TEXT DEFAULT '9pm, Tomorrow',
  variant_group TEXT,
  size_label TEXT,
  flavor_label TEXT
);

CREATE TABLE IF NOT EXISTS medicine_substitutes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  medicine_id TEXT NOT NULL REFERENCES medicines(id),
  name TEXT NOT NULL,
  price INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS lab_tests (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  params TEXT,
  price INTEGER NOT NULL,
  mrp INTEGER NOT NULL,
  fasting_required INTEGER NOT NULL DEFAULT 0,
  report_time TEXT
);

CREATE TABLE IF NOT EXISTS specialties (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS doctors (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  specialty_id TEXT REFERENCES specialties(id),
  qualification TEXT,
  experience_years INTEGER,
  rating REAL,
  consults_count TEXT,
  fee INTEGER NOT NULL,
  available INTEGER NOT NULL DEFAULT 1,
  next_slot TEXT,
  emoji TEXT
);

CREATE TABLE IF NOT EXISTS prescriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  filename TEXT NOT NULL,
  file_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Pending verification',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS cart_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  medicine_id TEXT NOT NULL REFERENCES medicines(id),
  qty INTEGER NOT NULL,
  UNIQUE(user_id, medicine_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_code TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL, -- 'med' | 'lab' | 'consult'
  title TEXT NOT NULL,
  amount INTEGER NOT NULL,
  status INTEGER NOT NULL DEFAULT 0,
  meta TEXT,
  payment_method TEXT,
  payment_status TEXT NOT NULL DEFAULT 'pending',
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  medicine_id TEXT REFERENCES medicines(id),
  qty INTEGER,
  price INTEGER
);

CREATE TABLE IF NOT EXISTS coupons (
  code TEXT PRIMARY KEY,
  description TEXT,
  discount_type TEXT NOT NULL, -- 'percent' | 'flat'
  discount_value INTEGER NOT NULL,
  min_order_amount INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  icon TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL DEFAULT 'idea', -- 'drug' | 'idea' | 'feedback'
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new', -- 'new' | 'seen' | 'actioned'
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Structured "medicine information" content (uses, how it works, side
-- effects, precautions, FAQs) \u2014 mirrors 1mg's medicine info pages. JSON
-- columns hold arrays/objects as text; the API parses them before sending.
CREATE TABLE IF NOT EXISTS medicine_info (
  medicine_id TEXT PRIMARY KEY REFERENCES medicines(id),
  uses TEXT,              -- JSON array of strings
  how_it_works TEXT,      -- plain text paragraph
  side_effects TEXT,      -- JSON array of strings
  precautions TEXT,       -- JSON array of strings
  faqs TEXT                -- JSON array of {q, a}
);

CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  medicine_id TEXT REFERENCES medicines(id), -- nullable: a reminder can be free-text too
  medicine_name TEXT NOT NULL,
  dosage TEXT,
  time_of_day TEXT NOT NULL, -- 'HH:MM', 24-hour
  frequency TEXT NOT NULL DEFAULT 'daily', -- 'daily' | comma-separated weekday numbers e.g. '1,3,5' (Mon=1..Sun=7)
  family_member_id INTEGER REFERENCES family_members(id),
  active INTEGER NOT NULL DEFAULT 1,
  last_fired_date TEXT, -- 'YYYY-MM-DD' of the last day a notification was shown, to avoid duplicate fires
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A real ledger backing the wallet balance shown in the customer's profile
-- (cashback earned on orders, redemptions at checkout, manual admin
-- adjustments) \u2014 rather than wallet_balance being just a static number with
-- nothing behind it.
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL, -- positive = credit (cashback/topup), negative = debit (redeemed at checkout)
  type TEXT NOT NULL, -- 'cashback' | 'redeemed' | 'admin_adjustment'
  order_code TEXT, -- nullable: which order this credit/debit relates to, if any
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Digital health records vault (separate from the checkout-only prescription
-- upload) \u2014 lets a customer keep past prescriptions, lab reports, insurance
-- cards, and other documents in one place, mirroring 1mg's "digital health
-- records" feature. Reuses the same uploads/ directory as prescriptions.
CREATE TABLE IF NOT EXISTS health_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  family_member_id INTEGER REFERENCES family_members(id), -- nullable: record can be for the account holder themself
  category TEXT NOT NULL DEFAULT 'other', -- 'prescription' | 'lab_report' | 'insurance' | 'other'
  title TEXT NOT NULL,
  filename TEXT NOT NULL,
  file_path TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Physical pharmacy store locations (Dava India-style store locator +
-- in-store pickup, alongside the existing home-delivery flow).
CREATE TABLE IF NOT EXISTS stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  city TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  phone TEXT,
  hours_text TEXT DEFAULT '9:00 AM - 10:00 PM, all days'
);
`;

db.exec(SCHEMA);

// Idempotent migration: add new product-detail columns to `medicines` if an
// older database (predating this feature) is being reused. Safe to run on
// every boot \u2014 ALTER TABLE ADD COLUMN is skipped for columns that already exist.
function migrateMedicinesColumns() {
  const existing = new Set(db.prepare('PRAGMA table_info(medicines)').all().map((c) => c.name));
  const wanted = [
    ['rating', "REAL DEFAULT 4.3"],
    ['rating_count', "INTEGER DEFAULT 0"],
    ['recent_buyers', "INTEGER DEFAULT 0"],
    ['delivery_eta', "TEXT DEFAULT '9pm, Tomorrow'"],
    ['variant_group', "TEXT"],
    ['size_label', "TEXT"],
    ['flavor_label', "TEXT"],
  ];
  wanted.forEach(([col, def]) => {
    if (!existing.has(col)) db.exec(`ALTER TABLE medicines ADD COLUMN ${col} ${def}`);
  });
}
migrateMedicinesColumns();

// Idempotent migration: add wallet redemption/cashback tracking columns to
// `orders` if an older database is being reused.
function migrateOrdersColumns() {
  const existing = new Set(db.prepare('PRAGMA table_info(orders)').all().map((c) => c.name));
  const wanted = [
    ['wallet_redeemed', 'INTEGER DEFAULT 0'],
    ['cashback_earned', 'INTEGER DEFAULT 0'],
    ['delivery_mode', "TEXT DEFAULT 'delivery'"], // 'delivery' | 'pickup'
    ['store_id', 'INTEGER REFERENCES stores(id)'],
    ['order_state', "TEXT DEFAULT 'active'"], // 'active' | 'cancelled' | 'return_requested' | 'returned' | 'return_rejected'
    ['cancel_reason', 'TEXT'],
    ['return_reason', 'TEXT'],
    ['refund_amount', 'INTEGER DEFAULT 0'],
  ];
  wanted.forEach(([col, def]) => {
    if (!existing.has(col)) db.exec(`ALTER TABLE orders ADD COLUMN ${col} ${def}`);
  });
}
migrateOrdersColumns();

// Backfill medicine_info for any medicine that doesn't have it yet \u2014 runs on
// every boot (not just fresh databases), so upgrading an existing install
// still gets this content without a full reseed. Kept as a small, separate
// dataset here (rather than sharing seed()'s copy) so it can run
// independently of whether seed() itself runs.
function backfillMedicineInfo() {
  const hasAnyMedicines = db.prepare('SELECT 1 FROM medicines LIMIT 1').get();
  if (!hasAnyMedicines) return; // nothing to backfill onto yet (fresh db \u2014 seed() will run instead)

  const info = {
    m1: {
      uses: ['Fever', 'Mild to moderate pain (headache, body ache, toothache)'],
      howItWorks: 'Paracetamol is a pain reliever (analgesic) and fever reducer (antipyretic). It is thought to work by reducing the production of prostaglandins, chemicals in the body that cause pain and trigger fever.',
      sideEffects: ['Nausea (uncommon at recommended doses)', 'Allergic skin rash (rare)', 'Liver damage with overdose or long-term high-dose use'],
      precautions: ['Do not exceed the labeled dose or combine with other paracetamol-containing products', 'Avoid alcohol while taking this medicine', 'Use caution if you have liver disease \u2014 consult your doctor'],
      faqs: [
        { q: 'Can I take this on an empty stomach?', a: 'Yes, paracetamol is generally gentle on the stomach and can be taken with or without food.' },
        { q: 'Is it safe to take with other pain relievers?', a: 'Combining with NSAIDs like ibuprofen is generally considered safe at standard doses, but always check with a pharmacist if you\u2019re unsure, especially if taking other medications.' },
      ],
    },
    m9: {
      uses: ['Type 2 diabetes \u2014 to help control blood sugar levels'],
      howItWorks: 'Metformin reduces the amount of sugar your liver releases into the blood and helps your body respond better to insulin, lowering blood glucose levels.',
      sideEffects: ['Nausea, diarrhea or stomach upset (often improves over time)', 'Metallic taste in the mouth', 'Vitamin B12 deficiency with long-term use (rare)'],
      precautions: ['Take with food to reduce stomach upset', 'Inform your doctor before any surgery or contrast-dye imaging scan', 'Not suitable for people with significant kidney impairment \u2014 your doctor will check this'],
      faqs: [
        { q: 'Will this medicine cause low blood sugar by itself?', a: 'Metformin alone rarely causes hypoglycemia, unlike some other diabetes medicines, but risk increases if combined with insulin or sulfonylureas.' },
        { q: 'Can I stop taking it once my sugar is normal?', a: 'No \u2014 stopping on your own can cause blood sugar to rise again. Any changes to your regimen should be guided by your doctor.' },
      ],
    },
    m11: {
      uses: ['High cholesterol', 'Reducing risk of heart attack and stroke in at-risk individuals'],
      howItWorks: 'Atorvastatin belongs to a class of medicines called statins. It blocks an enzyme the liver needs to produce cholesterol, lowering LDL ("bad") cholesterol and raising HDL ("good") cholesterol over time.',
      sideEffects: ['Muscle aches or weakness', 'Headache', 'Digestive issues like gas or diarrhea', 'Liver enzyme changes (monitored via blood tests)'],
      precautions: ['Avoid grapefruit juice, which can increase side effects', 'Report unexplained muscle pain or weakness to your doctor promptly', 'Routine liver function tests may be advised by your doctor'],
      faqs: [
        { q: 'What time of day should I take it?', a: 'Many people take statins in the evening, though modern statins like atorvastatin can be taken at any consistent time \u2014 follow your doctor\u2019s specific instructions.' },
        { q: 'How long before it starts working?', a: 'Cholesterol levels typically improve within 2\u20134 weeks, though full benefit is usually assessed after a few months on a stable dose.' },
      ],
    },
    m7: {
      uses: ['Acid reflux (GERD)', 'Stomach and duodenal ulcers', 'Excess stomach acid conditions'],
      howItWorks: 'Pantoprazole is a proton pump inhibitor (PPI) that reduces the amount of acid produced by the stomach lining, allowing irritated tissue to heal and relieving acid-related symptoms.',
      sideEffects: ['Headache', 'Diarrhea or constipation', 'Stomach pain', 'Long-term use has been linked to vitamin B12 or magnesium deficiency'],
      precautions: ['Best taken on an empty stomach, about 30 minutes before a meal', 'Long-term use should be periodically reviewed with your doctor', 'May affect absorption of certain other medications \u2014 mention all medicines to your pharmacist'],
      faqs: [{ q: 'Can I take this every day long-term?', a: 'Short courses are common for acid reflux, but long-term daily use should be under your doctor\u2019s guidance, as it can carry additional considerations over time.' }],
    },
    m5: {
      uses: ['Bacterial infections of the respiratory tract, skin, and certain other infections as prescribed'],
      howItWorks: 'Azithromycin is an antibiotic that stops bacteria from producing proteins they need to grow and multiply, helping the body\u2019s immune system clear the infection.',
      sideEffects: ['Nausea, stomach pain, or diarrhea', 'Headache', 'Rare but serious: allergic reactions or heart rhythm changes'],
      precautions: ['Complete the full course even if you feel better \u2014 stopping early can contribute to antibiotic resistance', 'This is a prescription antibiotic; only use as directed by a registered doctor', 'Inform your doctor of any heart rhythm conditions'],
      faqs: [{ q: 'Will this work for a cold or flu?', a: 'No \u2014 antibiotics like azithromycin only work against bacterial infections, not viral illnesses like the common cold or flu.' }],
    },
    m3: {
      uses: ['Allergic rhinitis (sneezing, runny nose, itchy eyes)', 'Hives (urticaria) and other allergic skin reactions'],
      howItWorks: 'Cetirizine is an antihistamine. It blocks histamine, a chemical your body releases during an allergic reaction, which relieves symptoms like sneezing, itching, and watery eyes.',
      sideEffects: ['Drowsiness (less common than older antihistamines, but possible)', 'Dry mouth', 'Headache'],
      precautions: ['Use caution when driving or operating machinery until you know how it affects you', 'Consult a doctor before use if pregnant or breastfeeding'],
      faqs: [{ q: 'Is this non-drowsy?', a: 'Cetirizine causes less drowsiness than older antihistamines for most people, but some individuals may still feel sleepy \u2014 it varies by person.' }],
    },
    m97: {
      uses: ['Bacterial infections \u2014 respiratory tract, ENT, urinary tract, skin, and dental infections as prescribed'],
      howItWorks: 'Augmentin combines amoxicillin (a penicillin antibiotic) with clavulanic acid, which blocks a bacterial defense enzyme, making the antibiotic effective against a broader range of bacteria.',
      sideEffects: ['Diarrhea or stomach upset', 'Nausea', 'Skin rash', 'Rare but serious: allergic reactions, especially in those with penicillin allergy'],
      precautions: ['Do not use if you have a known penicillin allergy', 'Take with food to reduce stomach upset', 'Complete the full prescribed course'],
      faqs: [{ q: 'Can I take this if I\u2019m allergic to penicillin?', a: 'No \u2014 Augmentin contains a penicillin-type antibiotic and should be avoided if you have a known penicillin allergy. Tell your doctor about any drug allergies.' }],
    },
    m71: {
      uses: ['Calcium and Vitamin D3 supplementation', 'Supporting bone health, especially in deficiency or at-risk individuals'],
      howItWorks: 'Shelcal provides calcium, the main mineral in bones and teeth, along with Vitamin D3, which helps the body absorb that calcium effectively from the gut.',
      sideEffects: ['Mild stomach upset or constipation', 'Rare: elevated blood calcium with excessive use'],
      precautions: ['Avoid taking with iron supplements at the same time, as calcium can reduce iron absorption \u2014 space them apart', 'Inform your doctor if you have a history of kidney stones'],
      faqs: [{ q: 'What\u2019s the best time to take this?', a: 'Calcium supplements are often best absorbed when taken with food, split across the day if more than one tablet is recommended by your doctor.' }],
    },
    m66: {
      uses: ['Vitamin B-complex and Vitamin C deficiency', 'General nutritional supplementation'],
      howItWorks: 'Becosules supplies a combination of B-vitamins and Vitamin C, which support energy metabolism, nervous system function, and general wellbeing, especially when dietary intake is insufficient.',
      sideEffects: ['Generally well tolerated', 'Mild stomach upset (uncommon)', 'Urine may appear bright yellow \u2014 this is harmless and due to riboflavin (B2)'],
      precautions: ['Not a substitute for a balanced diet', 'Consult your doctor if symptoms of deficiency persist despite supplementation'],
      faqs: [],
    },
    m6: {
      uses: ['Rehydration during diarrhea, vomiting, or excessive fluid loss'],
      howItWorks: 'Oral Rehydration Salts contain a precise balance of glucose and electrolytes (sodium, potassium) that helps the intestine absorb water more effectively than plain water alone, replacing fluids lost during illness.',
      sideEffects: ['Generally very safe', 'Mild nausea if prepared too concentrated \u2014 always follow the mixing instructions on the pack'],
      precautions: ['Use the full sachet with the exact amount of clean water specified on the label \u2014 not more concentrated', 'Seek medical attention for diarrhea lasting more than 2 days, or if there are signs of severe dehydration'],
      faqs: [{ q: 'Can children use this?', a: 'ORS is commonly used for children, but the right approach for infants and young children should be guided by a pediatrician, especially for ongoing or severe symptoms.' }],
    },
    m37: {
      uses: ['Relief from cold and flu symptoms: fever, body ache, nasal congestion'],
      howItWorks: 'This combines paracetamol (fever/pain relief), phenylephrine (a decongestant that narrows swollen nasal blood vessels), and caffeine (which can enhance the pain-relieving effect and reduce drowsiness).',
      sideEffects: ['Mild restlessness or difficulty sleeping (due to caffeine)', 'Dry mouth', 'Increased heart rate in sensitive individuals'],
      precautions: ['Avoid if you have uncontrolled high blood pressure \u2014 phenylephrine is a decongestant that can raise blood pressure', 'Avoid combining with other decongestant or caffeine-containing products'],
      faqs: [],
    },
    m33: {
      uses: ['Pain and inflammation from arthritis, muscle sprains, and minor injuries'],
      howItWorks: 'Diclofenac is a nonsteroidal anti-inflammatory drug (NSAID) that blocks enzymes (COX-1 and COX-2) involved in producing inflammation-causing chemicals, reducing pain, swelling, and stiffness.',
      sideEffects: ['Stomach upset or acidity', 'Heartburn', 'Rare but serious: stomach ulcers or bleeding with prolonged use'],
      precautions: ['Take with food to reduce stomach irritation', 'Avoid if you have a history of stomach ulcers or are on blood thinners, unless advised by your doctor', 'Not recommended for long-term daily use without medical supervision'],
      faqs: [],
    },
    m60: {
      uses: ['Low-dose aspirin used to help prevent blood clots in those at risk of heart attack or stroke, as advised by a doctor'],
      howItWorks: 'At this low dose, aspirin works mainly as an antiplatelet agent \u2014 it makes blood platelets less likely to clump together and form clots, rather than acting primarily as a pain reliever at this strength.',
      sideEffects: ['Stomach irritation', 'Increased bleeding tendency (e.g. easy bruising)', 'Rare but serious: stomach bleeding with long-term use'],
      precautions: ['Only use for this purpose under a doctor\u2019s guidance, as it is typically prescribed based on individual cardiovascular risk', 'Inform your doctor before any surgery or dental procedure', 'Avoid if you have a known aspirin allergy or active stomach ulcer'],
      faqs: [],
    },
  };

  const existingIds = new Set(db.prepare('SELECT medicine_id FROM medicine_info').all().map((r) => r.medicine_id));
  const validMedicineIds = new Set(db.prepare('SELECT id FROM medicines').all().map((r) => r.id));
  const insInfo = db.prepare(
    'INSERT INTO medicine_info (medicine_id, uses, how_it_works, side_effects, precautions, faqs) VALUES (?, ?, ?, ?, ?, ?)'
  );
  Object.entries(info).forEach(([medId, entry]) => {
    if (existingIds.has(medId) || !validMedicineIds.has(medId)) return;
    insInfo.run(medId, JSON.stringify(entry.uses), entry.howItWorks, JSON.stringify(entry.sideEffects), JSON.stringify(entry.precautions), JSON.stringify(entry.faqs));
  });
}
backfillMedicineInfo();

// Backfill store locations for existing databases that predate this
// feature (same idempotent pattern as backfillMedicineInfo above).
function backfillStores() {
  const hasAnyStores = db.prepare('SELECT 1 FROM stores LIMIT 1').get();
  if (hasAnyStores) return;
  const stores = [
    ['Tabiyat Pharmacy - Gondal Main Road', 'Shop 4, Gondal Main Road, Near Bus Stand, Gondal', 'Gondal', 21.9624, 70.8029, '+91 98240 11122', '8:00 AM - 11:00 PM, all days'],
    ['Tabiyat Pharmacy - Station Road', '12 Station Road, Opp. Railway Station, Gondal', 'Gondal', 21.9585, 70.7975, '+91 98240 22233', '9:00 AM - 10:00 PM, all days'],
    ['Tabiyat Pharmacy - Rajkot Highway', 'Plot 7, Rajkot-Gondal Highway, Gondal', 'Gondal', 21.9701, 70.8145, '+91 98240 33344', '24 hours'],
    ['Tabiyat Pharmacy - Rajkot Central', '221 Yagnik Road, Rajkot', 'Rajkot', 22.2939, 70.7938, '+91 98250 44455', '8:00 AM - 11:00 PM, all days'],
    ['Tabiyat Pharmacy - Rajkot Kalawad Road', '45 Kalawad Road, Near Big Bazaar, Rajkot', 'Rajkot', 22.2833, 70.7628, '+91 98250 55566', '9:00 AM - 9:00 PM, all days'],
  ];
  const insStore = db.prepare('INSERT INTO stores (name, address, city, lat, lng, phone, hours_text) VALUES (?, ?, ?, ?, ?, ?, ?)');
  stores.forEach((s) => insStore.run(...s));
}
backfillStores();

if (isNewDb) {
  seed();
}

function seed() {
  const categories = [
    ['pain', 'Pain Relief', '\u{1F48A}'],
    ['cold', 'Cold & Fever', '\u{1F912}'],
    ['digest', 'Digestive Care', '\u{1F343}'],
    ['diabetes', 'Diabetes Care', '\u{1FA78}'],
    ['cardiac', 'Cardiac Care', '\u2764\uFE0F'],
    ['vitamins', 'Vitamins & Supplements', '\u{1F34A}'],
    ['skin', 'Skin Care', '\u{1F9F4}'],
    ['baby', 'Baby Care', '\u{1F37C}'],
    ['ayurveda', 'Ayurveda & Herbal', '\u{1F33F}'],
    ['devices', 'Devices & Equipment', '\u{1F321}\uFE0F'],
    ['women', "Women's Care", '\u{1F338}'],
    ['elder', 'Elder Care', '\u{1F9AF}'],
    ['antibiotics', 'Antibiotics & Infection', '\u{1F9A0}'],
  ];
  const insCat = db.prepare('INSERT INTO categories (id, name, icon) VALUES (?, ?, ?)');
  categories.forEach((c) => insCat.run(...c));

  const medicines = [
    ['m1', 'Paracetamol 650mg Tablet', 'Paracetamol', 'Tabiyat Wellness', 'Strip of 15', 'pain', 45, 32, 0, [['Paracetamol 650 (Generic)', 18]]],
    ['m2', 'Diclofenac Gel 30g', 'Diclofenac Diethylamine', 'ReliefCare', '1 Tube', 'pain', 120, 96, 0, []],
    ['m3', 'Cetirizine 10mg Tablet', 'Cetirizine HCl', 'Tabiyat Wellness', 'Strip of 10', 'cold', 35, 24, 0, [['Cetirizine 10 (Generic)', 12]]],
    ['m4', 'Cough Syrup (Honey & Tulsi) 100ml', 'Herbal Expectorant', 'AyurNeer', '1 Bottle', 'cold', 140, 118, 0, []],
    ['m5', 'Azithromycin 500mg Tablet', 'Azithromycin', 'CurePharma', 'Strip of 3', 'cold', 95, 78, 1, []],
    ['m6', 'ORS Electrolyte Sachet', 'Oral Rehydration Salts', 'HydraLife', 'Pack of 5', 'digest', 40, 34, 0, []],
    ['m7', 'Pantoprazole 40mg Tablet', 'Pantoprazole', 'GastroCare', 'Strip of 10', 'digest', 110, 88, 1, []],
    ['m8', 'Probiotic Sachet', 'Lactobacillus Blend', 'GutWell', 'Pack of 10', 'digest', 180, 150, 0, []],
    ['m9', 'Metformin 500mg Tablet', 'Metformin HCl', 'GlucoNorm', 'Strip of 15', 'diabetes', 60, 46, 1, [['Metformin 500 (Generic)', 22]]],
    ['m10', 'Glucometer Test Strips (25)', 'Blood Glucose Strips', 'SugarCheck', 'Pack of 25', 'diabetes', 450, 399, 0, []],
    ['m11', 'Atorvastatin 10mg Tablet', 'Atorvastatin', 'CardioSafe', 'Strip of 10', 'cardiac', 130, 104, 1, []],
    ['m12', 'Digital Blood Pressure Monitor', 'BP Measuring Device', 'PulseCheck', '1 Unit', 'cardiac', 2199, 1799, 0, []],
    ['m13', 'Vitamin D3 60K Sachet', 'Cholecalciferol', 'SunBoost', 'Pack of 4', 'vitamins', 130, 108, 0, []],
    ['m14', 'Multivitamin Capsules', 'Multivitamin & Minerals', 'DailyFit', 'Strip of 15', 'vitamins', 210, 165, 0, []],
    ['m15', 'Vitamin C 500mg Chewable', 'Ascorbic Acid', 'ImmunoPlus', 'Pack of 20', 'vitamins', 160, 129, 0, []],
    ['m16', 'Moisturising Sunscreen SPF 50', 'Broad Spectrum Sunscreen', 'DermaGlow', '50g Tube', 'skin', 399, 329, 0, []],
    ['m17', 'Acne Control Face Wash', 'Salicylic Acid 2%', 'ClearSkin', '100ml Bottle', 'skin', 240, 199, 0, []],
    ['m18', 'Baby Diaper Rash Cream', 'Zinc Oxide', 'LittleCare', '50g Tube', 'baby', 165, 139, 0, []],
    ['m19', 'Infant Multivitamin Drops', 'Vitamin A,D,C', 'TinyGrow', '15ml Bottle', 'baby', 180, 152, 0, []],
    ['m20', 'Ashwagandha Capsules', 'Withania Somnifera', 'AyurNeer', 'Bottle of 60', 'ayurveda', 399, 339, 0, []],
    ['m21', 'Chyawanprash 500g', 'Herbal Immunity Jam', 'AyurNeer', '1 Jar', 'ayurveda', 280, 239, 0, []],
    ['m22', 'N95 Mask (Pack of 5)', 'Particulate Respirator', 'SafeBreathe', 'Pack of 5', 'devices', 250, 199, 0, []],
    ['m23', 'Pulse Oximeter', 'SpO2 Measuring Device', 'PulseCheck', '1 Unit', 'devices', 1499, 1199, 0, []],
    ['m24', 'Folic Acid 5mg Tablet', 'Folic Acid', 'MomCare', 'Strip of 30', 'women', 55, 42, 1, []],
    ['m25', 'Iron + Folic Acid Syrup', 'Ferrous Ascorbate', 'MomCare', '200ml Bottle', 'women', 165, 139, 1, []],
    ['m26', 'Joint Support Glucosamine Tablet', 'Glucosamine + MSM', 'ElderEase', 'Strip of 15', 'elder', 320, 268, 0, []],
    ['m27', 'Adult Diaper (Medium, 10 pcs)', 'Absorbent Pad', 'ElderEase', 'Pack of 10', 'elder', 399, 339, 0, []],

    // ---- Real, well-known Indian brand-name medicines (added on request) ----
    // Brand names, manufacturers and prices reflect real, publicly available
    // products and approximate current Indian MRPs \u2014 included for catalog
    // realism in this demo. Actually selling these brands would require the
    // operating business to be a properly licensed pharmacy/distributor with
    // the real manufacturers \u2014 that's a business/legal step, not a code one.
    ['m28', 'Dolo 650 Tablet', 'Paracetamol 650mg', 'Micro Labs Ltd', 'Strip of 15', 'pain', 32, 28, 0, [['Paracetamol 650 (Generic)', 18]]],
    ['m29', 'Crocin Advance Tablet', 'Paracetamol 500mg', 'GlaxoSmithKline', 'Strip of 15', 'pain', 28, 24, 0, [['Paracetamol 500 (Generic)', 14]]],
    ['m30', 'Combiflam Tablet', 'Ibuprofen 400mg + Paracetamol 325mg', 'Sanofi India', 'Strip of 20', 'pain', 38, 33, 0, []],
    ['m31', 'Saridon Tablet', 'Paracetamol + Propyphenazone + Caffeine', 'Piramal Healthcare', 'Strip of 10', 'pain', 52, 45, 0, []],
    ['m32', 'Disprin Tablet', 'Aspirin 325mg (Effervescent)', 'Reckitt Benckiser', 'Strip of 10', 'pain', 8, 7, 0, []],
    ['m33', 'Voveran 50 Tablet', 'Diclofenac Sodium 50mg', 'Novartis India', 'Strip of 10', 'pain', 38, 32, 1, []],
    ['m34', 'Zerodol-SP Tablet', 'Aceclofenac + Paracetamol + Serratiopeptidase', 'Ipca Laboratories', 'Strip of 10', 'pain', 89, 76, 1, []],
    ['m35', 'Flexon Tablet', 'Ibuprofen + Paracetamol', 'Abbott India', 'Strip of 20', 'pain', 42, 36, 0, []],
    ['m36', 'Meftal Spas Tablet', 'Mefenamic Acid + Dicyclomine', 'Blue Cross Laboratories', 'Strip of 15', 'pain', 65, 56, 1, []],

    ['m37', 'Vicks Action 500 Extra Tablet', 'Paracetamol + Phenylephrine + Caffeine', 'Procter & Gamble', 'Strip of 10', 'cold', 35, 30, 0, []],
    ['m38', "D'Cold Total Tablet", 'Paracetamol + Phenylephrine + Chlorpheniramine', "Reckitt Benckiser", 'Strip of 10', 'cold', 32, 27, 0, []],
    ['m39', 'Sinarest Tablet', 'Paracetamol + Phenylephrine + Chlorpheniramine + Caffeine', 'Centaur Pharmaceuticals', 'Strip of 10', 'cold', 30, 26, 0, []],
    ['m40', 'Crocin Cold & Flu Max Tablet', 'Paracetamol + Phenylephrine + Cetirizine', 'GlaxoSmithKline', 'Strip of 15', 'cold', 45, 39, 0, []],
    ['m41', 'Benadryl Cough Syrup', 'Diphenhydramine + Ammonium Chloride', 'Johnson & Johnson', '100ml Bottle', 'cold', 110, 95, 0, []],
    ['m42', 'Ascoril LS Syrup', 'Ambroxol + Levosalbutamol + Guaifenesin', "Glenmark Pharmaceuticals", '100ml Bottle', 'cold', 125, 108, 1, []],
    ['m43', 'Cheston Cold Capsule', 'Cetirizine + Phenylephrine + Paracetamol', 'Cipla', 'Strip of 10', 'cold', 38, 33, 0, []],
    ['m44', 'Otrivin Nasal Spray', 'Xylometazoline 0.1%', 'GlaxoSmithKline', '10ml Bottle', 'cold', 95, 82, 0, []],

    ['m45', 'Digene Acidity & Gas Relief Tablet', 'Magaldrate + Simethicone', 'Abbott India', 'Strip of 15', 'digest', 45, 39, 0, []],
    ['m46', 'ENO Fruit Salt', 'Sodium Bicarbonate + Citric Acid', 'GlaxoSmithKline', '100g Pack', 'digest', 60, 52, 0, []],
    ['m47', 'Pan 40 Tablet', 'Pantoprazole 40mg', 'Alkem Laboratories', 'Strip of 15', 'digest', 145, 124, 1, [['Pantoprazole 40 (Generic)', 55]]],
    ['m48', 'Pantocid 40 Tablet', 'Pantoprazole 40mg', 'Sun Pharma', 'Strip of 15', 'digest', 138, 118, 1, []],
    ['m49', 'Gelusil Tablet', 'Aluminium Hydroxide + Magnesium Hydroxide + Simethicone', 'Sun Pharma', 'Strip of 10', 'digest', 28, 24, 0, []],
    ['m50', 'Aciloc 150 Tablet', 'Ranitidine 150mg', 'Cadila Pharmaceuticals', 'Strip of 10', 'digest', 32, 27, 1, []],
    ['m51', 'Cyclopam Tablet', 'Dicyclomine + Paracetamol', 'Sanofi India', 'Strip of 15', 'digest', 35, 30, 1, []],
    ['m52', 'Sompraz 40 Tablet', 'Esomeprazole 40mg', 'Sun Pharma', 'Strip of 14', 'digest', 165, 141, 1, []],
    ['m53', 'Liv 52 Tablet', 'Himalaya Herbal Liver Formula', 'Himalaya Wellness', 'Strip of 60', 'digest', 130, 112, 0, []],
    ['m54', 'Cremaffin Syrup', 'Liquid Paraffin + Milk of Magnesia', 'Abbott India', '225ml Bottle', 'digest', 175, 150, 0, []],

    ['m55', 'Glycomet 500 SR Tablet', 'Metformin 500mg (Sustained Release)', 'USV Pvt Ltd', 'Strip of 20', 'diabetes', 68, 58, 1, [['Metformin 500 SR (Generic)', 28]]],
    ['m56', 'Glucored Forte Tablet', 'Glibenclamide + Metformin', 'Sun Pharma', 'Strip of 15', 'diabetes', 85, 73, 1, []],
    ['m57', 'Galvus Met 50/500 Tablet', 'Vildagliptin + Metformin', 'Novartis India', 'Strip of 15', 'diabetes', 245, 210, 1, []],
    ['m58', 'Januvia 100 Tablet', 'Sitagliptin 100mg', 'MSD Pharmaceuticals', 'Strip of 7', 'diabetes', 395, 339, 1, []],
    ['m59', 'Amaryl 2 Tablet', 'Glimepiride 2mg', 'Sanofi India', 'Strip of 15', 'diabetes', 115, 99, 1, []],

    ['m60', 'Ecosprin 75 Tablet', 'Aspirin 75mg', 'USV Pvt Ltd', 'Strip of 14', 'cardiac', 18, 15, 1, []],
    ['m61', 'Telma 40 Tablet', 'Telmisartan 40mg', 'Glenmark Pharmaceuticals', 'Strip of 15', 'cardiac', 145, 124, 1, []],
    ['m62', 'Amlokind 5 Tablet', 'Amlodipine 5mg', 'Mankind Pharma', 'Strip of 15', 'cardiac', 35, 30, 1, []],
    ['m63', 'Rosuvas 10 Tablet', 'Rosuvastatin 10mg', 'Sun Pharma', 'Strip of 15', 'cardiac', 105, 90, 1, []],
    ['m64', 'Atorva 10 Tablet', 'Atorvastatin 10mg', 'Zydus Cadila', 'Strip of 15', 'cardiac', 98, 84, 1, [['Atorvastatin 10 (Generic)', 35]]],
    ['m65', 'Concor 5 Tablet', 'Bisoprolol 5mg', 'Merck Ltd', 'Strip of 15', 'cardiac', 125, 107, 1, []],

    ['m66', 'Becosules Capsule', 'B-Complex + Vitamin C', 'Pfizer Ltd', 'Strip of 20', 'vitamins', 62, 50, 0, []],
    ['m67', 'Neurobion Forte Tablet', 'Vitamin B1 + B6 + B12', 'Procter & Gamble', 'Strip of 30', 'vitamins', 48, 40, 0, []],
    ['m68', 'Limcee Vitamin C Chewable Tablet', 'Ascorbic Acid 500mg', 'Abbott India', 'Strip of 15', 'vitamins', 25, 20, 0, []],
    ['m69', 'Zincovit Tablet', 'Multivitamin + Zinc + Antioxidants', 'Apex Laboratories', 'Strip of 15', 'vitamins', 95, 81, 0, []],
    ['m70', 'Revital H Capsule', 'Multivitamin + Ginseng + Minerals', 'Sun Pharma Consumer', 'Bottle of 30', 'vitamins', 215, 184, 0, []],
    ['m71', 'Shelcal 500 Tablet', 'Calcium Citrate + Vitamin D3', 'Torrent Pharmaceuticals', 'Strip of 15', 'vitamins', 115, 98, 0, []],
    ['m72', 'Evion 400 Capsule', 'Vitamin E 400mg', 'Merck Ltd', 'Strip of 10', 'vitamins', 38, 32, 0, []],
    ['m73', 'Supradyn Daily Tablet', 'Multivitamin + Multimineral', 'Abbott India', 'Strip of 15', 'vitamins', 135, 115, 0, []],

    ['m74', 'Candid B Cream', 'Clotrimazole + Beclomethasone', 'Glenmark Pharmaceuticals', '20g Tube', 'skin', 110, 94, 1, []],
    ['m75', 'Betnovate-N Cream', 'Betamethasone + Neomycin', 'GlaxoSmithKline', '20g Tube', 'skin', 65, 55, 1, []],
    ['m76', 'Soframycin Skin Cream', 'Framycetin Sulphate', 'Sanofi India', '30g Tube', 'skin', 58, 49, 0, []],
    ['m77', "Quadriderm Cream", 'Betamethasone + Clotrimazole + Neomycin + Tolnaftate', 'GlaxoSmithKline', '15g Tube', 'skin', 145, 123, 1, []],

    ['m78', "Johnson's Baby Powder", 'Talc-free Cornstarch Formula', 'Kenvue (J&J)', '200g Pack', 'baby', 199, 175, 0, []],
    ['m79', 'Cetaphil Baby Wash & Shampoo', 'Mild Cleansing Formula', 'Galderma India', '230ml Bottle', 'baby', 425, 365, 0, []],
    ['m80', 'Wellbaby Vitamin D3 Drops', 'Cholecalciferol Drops', 'Wallace Pharmaceuticals', '15ml Bottle', 'baby', 145, 124, 0, []],
    ['m81', 'Colicaid Drops', 'Simethicone Anti-colic Drops', 'Wallace Pharmaceuticals', '15ml Bottle', 'baby', 110, 94, 0, []],

    ['m82', 'Himalaya Confido Tablet', "Men's Wellness Herbal Formula", 'Himalaya Wellness', 'Strip of 60', 'ayurveda', 175, 150, 0, []],
    ['m83', 'Dabur Chyawanprash', 'Ayurvedic Immunity Formula', 'Dabur India', '1kg Jar', 'ayurveda', 395, 339, 0, []],
    ['m84', 'Himalaya Septilin Tablet', 'Immune Support Herbal Formula', 'Himalaya Wellness', 'Strip of 60', 'ayurveda', 195, 167, 0, []],
    ['m85', 'Baidyanath Ashwagandha Capsule', 'Withania Somnifera Extract', 'Baidyanath', 'Bottle of 60', 'ayurveda', 245, 209, 0, []],
    ['m86', 'Himalaya Rumalaya Forte Tablet', 'Joint & Muscle Care Herbal Formula', 'Himalaya Wellness', 'Strip of 60', 'ayurveda', 215, 184, 0, []],

    ['m87', 'Dr Trust Digital BP Monitor', 'Automatic Blood Pressure Monitor', 'Dr Trust', '1 Unit', 'devices', 2599, 2099, 0, []],
    ['m88', 'Accu-Chek Active Glucometer Kit', 'Blood Glucose Monitoring System', 'Roche Diabetes Care', '1 Kit', 'devices', 1199, 999, 0, []],
    ['m89', 'Omron Compressor Nebulizer', 'NE-C28 Nebulizer', 'Omron Healthcare', '1 Unit', 'devices', 2299, 1899, 0, []],
    ['m90', 'Dr Trust Infrared Thermometer', 'Non-Contact Digital Thermometer', 'Dr Trust', '1 Unit', 'devices', 1599, 1299, 0, []],

    ['m91', 'i-Pill Emergency Contraceptive', 'Levonorgestrel 1.5mg', 'Mankind Pharma', '1 Tablet', 'women', 99, 85, 0, []],
    ['m92', 'Evecare Capsule', "Women's Health Herbal Formula", 'Himalaya Wellness', 'Strip of 30', 'women', 165, 141, 0, []],
    ['m93', 'Duphaston 10mg Tablet', 'Dydrogesterone 10mg', 'Abbott India', 'Strip of 10', 'women', 285, 244, 1, []],
    ['m94', 'Prega News Pregnancy Test Kit', 'hCG Detection Test Card', 'Mankind Pharma', '1 Kit', 'women', 50, 42, 0, []],

    ['m95', 'Calcimax Forte Tablet', 'Calcium + Vitamin D3 + Zinc', 'Cadila Pharmaceuticals', 'Strip of 15', 'elder', 145, 124, 0, []],
    ['m96', 'Dabur Stresscom Capsule', 'Stress & Wellness Herbal Formula', 'Dabur India', 'Strip of 10', 'elder', 95, 81, 0, []],

    ['m97', 'Augmentin 625 Duo Tablet', 'Amoxicillin + Clavulanic Acid', 'GlaxoSmithKline', 'Strip of 10', 'antibiotics', 195, 167, 1, []],
    ['m98', 'Azithral 500 Tablet', 'Azithromycin 500mg', 'Alembic Pharmaceuticals', 'Strip of 5', 'antibiotics', 110, 94, 1, [['Azithromycin 500 (Generic)', 45]]],
    ['m99', 'Ciplox 500 Tablet', 'Ciprofloxacin 500mg', 'Cipla', 'Strip of 10', 'antibiotics', 85, 73, 1, []],
    ['m100', 'Norflox-TZ Tablet', 'Norfloxacin + Tinidazole', 'Cipla', 'Strip of 10', 'antibiotics', 78, 67, 1, []],
    ['m101', 'Taxim-O 200 Tablet', 'Cefixime 200mg', 'Alkem Laboratories', 'Strip of 10', 'antibiotics', 145, 124, 1, []],
    ['m102', 'Flagyl 400 Tablet', 'Metronidazole 400mg', 'Sanofi India', 'Strip of 20', 'antibiotics', 65, 56, 1, []],
    ['m103', "T-Bact Ointment", 'Mupirocin 2% Topical Antibiotic', 'Glaxo SmithKline', '5g Tube', 'antibiotics', 85, 73, 1, []],
  ];
  const insMed = db.prepare(
    `INSERT INTO medicines (id, name, salt, brand, pack, category_id, mrp, price, rx_required, rating, rating_count, recent_buyers, delivery_eta, variant_group, size_label, flavor_label)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insSub = db.prepare('INSERT INTO medicine_substitutes (medicine_id, name, price) VALUES (?, ?, ?)');
  // Deterministic pseudo-random social-proof numbers, seeded from the
  // medicine id, so re-seeding a fresh database always produces the same
  // (still varied-looking) values rather than different numbers every run.
  function seededRange(seedStr, min, max) {
    let h = 0;
    for (let i = 0; i < seedStr.length; i++) h = (h * 31 + seedStr.charCodeAt(i)) >>> 0;
    return min + (h % (max - min + 1));
  }
  medicines.forEach(([id, name, salt, brand, pack, cat, mrp, price, rx, subs]) => {
    const rating = Math.round((3.9 + (seededRange(id, 0, 10) / 10)) * 10) / 10; // 3.9\u20134.9
    const ratingCount = seededRange(id + 'rc', 38, 1840);
    const recentBuyers = seededRange(id + 'rb', 12, 240);
    insMed.run(id, name, salt, brand, pack, cat, mrp, price, rx, rating, ratingCount, recentBuyers, '9pm, Tomorrow', null, null, null);
    subs.forEach(([sname, sprice]) => insSub.run(id, sname, sprice));
  });

  // ---- A real product with size + flavor variants (the screenshot the
  // user referenced was Horlicks Diabetes Plus) \u2014 each combination is its
  // own catalog row sharing a variant_group, exactly like a real e-commerce
  // catalog would model it. The product detail page reads variant_group to
  // build the size/flavor selector UI and switches between these rows.
  const horlicksVariants = [
    ['m104', 'Horlicks Diabetes Plus Powder Vanilla', 'Diabetic-friendly Nutritional Drink Mix', 'HUL (Horlicks)', '400 gm Powder', 'diabetes', 820, 672, 0, 4.5, 424, 186, '400 gm Powder', 'Vanilla'],
    ['m105', 'Horlicks Diabetes Plus Powder Chocolate', 'Diabetic-friendly Nutritional Drink Mix', 'HUL (Horlicks)', '400 gm Powder', 'diabetes', 820, 672, 0, 4.4, 318, 142, '400 gm Powder', 'Chocolate'],
    ['m106', 'Horlicks Diabetes Plus Powder Vanilla', 'Diabetic-friendly Nutritional Drink Mix', 'HUL (Horlicks)', '200 gm Powder', 'diabetes', 460, 389, 0, 4.5, 211, 67, '200 gm Powder', 'Vanilla'],
    ['m107', 'Horlicks Diabetes Plus Powder Chocolate', 'Diabetic-friendly Nutritional Drink Mix', 'HUL (Horlicks)', '200 gm Powder', 'diabetes', 460, 389, 0, 4.3, 156, 54, '200 gm Powder', 'Chocolate'],
  ];
  const insVariant = db.prepare(
    `INSERT INTO medicines (id, name, salt, brand, pack, category_id, mrp, price, rx_required, rating, rating_count, recent_buyers, delivery_eta, variant_group, size_label, flavor_label)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  horlicksVariants.forEach(([id, name, salt, brand, pack, cat, mrp, price, rx, rating, ratingCount, recentBuyers, size, flavor]) => {
    insVariant.run(id, name, salt, brand, pack, cat, mrp, price, rx, rating, ratingCount, recentBuyers, '10pm, Tomorrow', 'horlicks-diabetes-plus', size, flavor);
  });

  const labTests = [
    ['l1', 'Full Body Checkup', '71 parameters \u00b7 CBC, Lipid, Liver, Kidney, Thyroid & more', 999, 2999, 1, '24 hrs'],
    ['l2', 'Diabetes Screening (HbA1c + FBS)', '4 parameters', 399, 799, 1, '12 hrs'],
    ['l3', 'Thyroid Profile (T3, T4, TSH)', '3 parameters', 499, 999, 0, '24 hrs'],
    ['l4', 'Vitamin D Total Test', '1 parameter', 799, 1499, 0, '48 hrs'],
    ['l5', 'Complete Blood Count (CBC)', '28 parameters', 299, 599, 0, '6 hrs'],
    ['l6', 'Lipid Profile', '8 parameters \u00b7 Cholesterol, HDL, LDL, Triglycerides', 449, 899, 1, '24 hrs'],
    ['l7', 'Liver Function Test (LFT)', '12 parameters', 599, 1199, 1, '24 hrs'],
    ['l8', 'Kidney Function Test (KFT)', '10 parameters', 599, 1199, 0, '24 hrs'],
    ['l9', "Women's Health Panel", 'CBC, Thyroid, Vitamin D, Iron studies', 1299, 2599, 1, '48 hrs'],
    ['l10', 'Senior Citizen Health Package', '85 parameters \u00b7 Full body + Cardiac risk markers', 1499, 3499, 1, '48 hrs'],
    ['l11', 'Allergy Panel (Food & Environmental)', '52 allergens', 2499, 4999, 0, '5 days'],
    ['l12', 'Vitamin B12 Test', '1 parameter', 599, 1099, 0, '24 hrs'],
  ];
  const insLab = db.prepare('INSERT INTO lab_tests (id, name, params, price, mrp, fasting_required, report_time) VALUES (?, ?, ?, ?, ?, ?, ?)');
  labTests.forEach((l) => insLab.run(...l));

  const specialties = ['General Physician', 'Dermatologist', 'Gynecologist', 'Pediatrician', 'Cardiologist', 'Mental Wellness', 'Dietitian & Nutritionist', 'Orthopedician', 'ENT Specialist', 'Dentist', 'Ayurveda Doctor', 'Sexologist'];
  const insSpec = db.prepare('INSERT INTO specialties (id, name) VALUES (?, ?)');
  specialties.forEach((s) => insSpec.run(s.toLowerCase().replace(/[^a-z]+/g, '-'), s));

  const doctors = [
    ['d1', 'Dr. Aarav Mehta', 'general-physician', 'MBBS, MD (Medicine)', 14, 4.8, '12.4k', 299, 1, 'Today, 4:30 PM', '\u{1FA7A}'],
    ['d2', 'Dr. Priya Nair', 'dermatologist', 'MBBS, MD (Dermatology)', 9, 4.7, '8.1k', 399, 1, 'Today, 6:00 PM', '\u{1F9D1}\u200D\u2695\uFE0F'],
    ['d3', 'Dr. Sunita Rao', 'gynecologist', 'MBBS, MS (OBG)', 16, 4.9, '15.2k', 449, 0, 'Tomorrow, 10:00 AM', '\u{1F469}\u200D\u2695\uFE0F'],
    ['d4', 'Dr. Karan Shah', 'pediatrician', 'MBBS, MD (Pediatrics)', 11, 4.8, '9.8k', 349, 1, 'Today, 5:15 PM', '\u{1F9D1}\u200D\u2695\uFE0F'],
    ['d5', 'Dr. Ramesh Iyer', 'cardiologist', 'MBBS, DM (Cardiology)', 20, 4.9, '18.6k', 599, 0, 'Tomorrow, 9:30 AM', '\u{1FAC0}'],
    ['d6', 'Dr. Neha Kapoor', 'mental-wellness', 'MBBS, MD (Psychiatry)', 8, 4.7, '6.3k', 499, 1, 'Today, 7:00 PM', '\u{1F9E0}'],
    ['d7', 'Anjali Deshmukh', 'dietitian-nutritionist', 'M.Sc (Nutrition), RD', 7, 4.6, '5.4k', 249, 1, 'Today, 3:00 PM', '\u{1F957}'],
    ['d8', 'Dr. Vikram Sengupta', 'orthopedician', 'MBBS, MS (Ortho)', 13, 4.7, '7.9k', 399, 1, 'Today, 8:00 PM', '\u{1F9B4}'],
    ['d9', 'Dr. Farah Khan', 'ent-specialist', 'MBBS, MS (ENT)', 10, 4.6, '6.7k', 349, 0, 'Tomorrow, 11:00 AM', '\u{1F442}'],
    ['d10', 'Dr. Rohit Verma', 'dentist', 'BDS, MDS', 9, 4.5, '4.2k', 299, 1, 'Today, 2:30 PM', '\u{1F9B7}'],
    ['d11', 'Dr. Lakshmi Pillai', 'ayurveda-doctor', 'BAMS, MD (Ayurveda)', 15, 4.8, '10.1k', 299, 1, 'Today, 6:45 PM', '\u{1F33F}'],
    ['d12', 'Dr. Sanjay Bhatt', 'sexologist', 'MBBS, MD', 12, 4.6, '5.9k', 449, 0, 'Tomorrow, 1:00 PM', '\u{1FA7A}'],
  ];
  const insDoc = db.prepare('INSERT INTO doctors (id, name, specialty_id, qualification, experience_years, rating, consults_count, fee, available, next_slot, emoji) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  doctors.forEach((d) => insDoc.run(...d));

  const coupons = [
    ['FIRST20', '20% off on your first medicine order, up to \u20b9150', 'percent', 20, 0],
    ['TABIYAT100', 'Flat \u20b9100 off on orders above \u20b9999', 'flat', 100, 999],
    ['LAB15', '15% off on all lab test bookings', 'percent', 15, 0],
    ['FREEDEL', 'Free delivery on orders below \u20b9499', 'flat', 49, 0],
    ['PLUS5', 'Extra 5% off for Tabiyat Plus members', 'percent', 5, 0],
  ];
  const insCoupon = db.prepare('INSERT INTO coupons (code, description, discount_type, discount_value, min_order_amount) VALUES (?, ?, ?, ?, ?)');
  coupons.forEach((c) => insCoupon.run(...c));

  const articles = [
    ['\u{1F957}', '5 everyday foods that support your immunity', 'Simple additions like citrus fruits, curd, nuts and leafy greens can meaningfully strengthen the body and its natural defences over time.'],
    ['\u2764\uFE0F', 'Understanding your blood pressure numbers', 'Learn what the two numbers in a BP reading actually mean, and at what point a casual reading becomes worth discussing with a doctor.'],
    ['\u{1F327}\uFE0F', 'Monsoon health: common infections and prevention', 'Waterborne and vector-borne illnesses rise sharply during the monsoon. Here are practical habits that lower the risk for a household.'],
    ['\u{1FA78}', 'Managing diabetes with everyday diet choices', 'Small, consistent changes to meal timing and carbohydrate choices often matter more for blood sugar control than occasional strict dieting.'],
    ['\u{1F9D3}', 'Why regular checkups matter more after 40', 'Many conditions like hypertension and high cholesterol show no symptoms early on \u2014 routine screening is what actually catches them.'],
    ['\u{1F9E0}', 'Mental health: when it is time to see a therapist', 'Persistent changes in sleep, appetite, motivation or mood that last more than two weeks are a reasonable signal to seek support.'],
  ];
  const insArt = db.prepare('INSERT INTO articles (icon, title, body) VALUES (?, ?, ?)');
  articles.forEach((a) => insArt.run(...a));
  // Store locations are seeded by backfillStores() below, which runs
  // unconditionally on every boot (before this seed() function), so they
  // don't need to be inserted again here.

  // ---- Medicine information pages (1mg-style "Uses / How it works / Side
  // effects / Precautions / FAQs") for the most commonly searched medicines.
  // This is general, publicly known, label-style information \u2014 not
  // individualized dosing advice \u2014 and the API/frontend both attach a
  // "consult your doctor or pharmacist" disclaimer wherever this is shown.
  // Medicines without an entry here simply show no info section.
  const medicineInfo = {
    m1: { // Paracetamol 650mg Tablet
      uses: ['Fever', 'Mild to moderate pain (headache, body ache, toothache)'],
      howItWorks: 'Paracetamol is a pain reliever (analgesic) and fever reducer (antipyretic). It is thought to work by reducing the production of prostaglandins, chemicals in the body that cause pain and trigger fever.',
      sideEffects: ['Nausea (uncommon at recommended doses)', 'Allergic skin rash (rare)', 'Liver damage with overdose or long-term high-dose use'],
      precautions: ['Do not exceed the labeled dose or combine with other paracetamol-containing products', 'Avoid alcohol while taking this medicine', 'Use caution if you have liver disease \u2014 consult your doctor'],
      faqs: [
        { q: 'Can I take this on an empty stomach?', a: 'Yes, paracetamol is generally gentle on the stomach and can be taken with or without food.' },
        { q: 'Is it safe to take with other pain relievers?', a: 'Combining with NSAIDs like ibuprofen is generally considered safe at standard doses, but always check with a pharmacist if you\u2019re unsure, especially if taking other medications.' },
      ],
    },
    m9: { // Metformin 500mg Tablet
      uses: ['Type 2 diabetes \u2014 to help control blood sugar levels'],
      howItWorks: 'Metformin reduces the amount of sugar your liver releases into the blood and helps your body respond better to insulin, lowering blood glucose levels.',
      sideEffects: ['Nausea, diarrhea or stomach upset (often improves over time)', 'Metallic taste in the mouth', 'Vitamin B12 deficiency with long-term use (rare)'],
      precautions: ['Take with food to reduce stomach upset', 'Inform your doctor before any surgery or contrast-dye imaging scan', 'Not suitable for people with significant kidney impairment \u2014 your doctor will check this'],
      faqs: [
        { q: 'Will this medicine cause low blood sugar by itself?', a: 'Metformin alone rarely causes hypoglycemia, unlike some other diabetes medicines, but risk increases if combined with insulin or sulfonylureas.' },
        { q: 'Can I stop taking it once my sugar is normal?', a: 'No \u2014 stopping on your own can cause blood sugar to rise again. Any changes to your regimen should be guided by your doctor.' },
      ],
    },
    m11: { // Atorvastatin 10mg Tablet
      uses: ['High cholesterol', 'Reducing risk of heart attack and stroke in at-risk individuals'],
      howItWorks: 'Atorvastatin belongs to a class of medicines called statins. It blocks an enzyme the liver needs to produce cholesterol, lowering LDL ("bad") cholesterol and raising HDL ("good") cholesterol over time.',
      sideEffects: ['Muscle aches or weakness', 'Headache', 'Digestive issues like gas or diarrhea', 'Liver enzyme changes (monitored via blood tests)'],
      precautions: ['Avoid grapefruit juice, which can increase side effects', 'Report unexplained muscle pain or weakness to your doctor promptly', 'Routine liver function tests may be advised by your doctor'],
      faqs: [
        { q: 'What time of day should I take it?', a: 'Many people take statins in the evening, though modern statins like atorvastatin can be taken at any consistent time \u2014 follow your doctor\u2019s specific instructions.' },
        { q: 'How long before it starts working?', a: 'Cholesterol levels typically improve within 2\u20134 weeks, though full benefit is usually assessed after a few months on a stable dose.' },
      ],
    },
    m7: { // Pantoprazole 40mg Tablet
      uses: ['Acid reflux (GERD)', 'Stomach and duodenal ulcers', 'Excess stomach acid conditions'],
      howItWorks: 'Pantoprazole is a proton pump inhibitor (PPI) that reduces the amount of acid produced by the stomach lining, allowing irritated tissue to heal and relieving acid-related symptoms.',
      sideEffects: ['Headache', 'Diarrhea or constipation', 'Stomach pain', 'Long-term use has been linked to vitamin B12 or magnesium deficiency'],
      precautions: ['Best taken on an empty stomach, about 30 minutes before a meal', 'Long-term use should be periodically reviewed with your doctor', 'May affect absorption of certain other medications \u2014 mention all medicines to your pharmacist'],
      faqs: [
        { q: 'Can I take this every day long-term?', a: 'Short courses are common for acid reflux, but long-term daily use should be under your doctor\u2019s guidance, as it can carry additional considerations over time.' },
      ],
    },
    m5: { // Azithromycin 500mg Tablet
      uses: ['Bacterial infections of the respiratory tract, skin, and certain other infections as prescribed'],
      howItWorks: 'Azithromycin is an antibiotic that stops bacteria from producing proteins they need to grow and multiply, helping the body\u2019s immune system clear the infection.',
      sideEffects: ['Nausea, stomach pain, or diarrhea', 'Headache', 'Rare but serious: allergic reactions or heart rhythm changes'],
      precautions: ['Complete the full course even if you feel better \u2014 stopping early can contribute to antibiotic resistance', 'This is a prescription antibiotic; only use as directed by a registered doctor', 'Inform your doctor of any heart rhythm conditions'],
      faqs: [
        { q: 'Will this work for a cold or flu?', a: 'No \u2014 antibiotics like azithromycin only work against bacterial infections, not viral illnesses like the common cold or flu.' },
      ],
    },
    m3: { // Cetirizine 10mg Tablet
      uses: ['Allergic rhinitis (sneezing, runny nose, itchy eyes)', 'Hives (urticaria) and other allergic skin reactions'],
      howItWorks: 'Cetirizine is an antihistamine. It blocks histamine, a chemical your body releases during an allergic reaction, which relieves symptoms like sneezing, itching, and watery eyes.',
      sideEffects: ['Drowsiness (less common than older antihistamines, but possible)', 'Dry mouth', 'Headache'],
      precautions: ['Use caution when driving or operating machinery until you know how it affects you', 'Consult a doctor before use if pregnant or breastfeeding'],
      faqs: [
        { q: 'Is this non-drowsy?', a: 'Cetirizine causes less drowsiness than older antihistamines for most people, but some individuals may still feel sleepy \u2014 it varies by person.' },
      ],
    },
    m97: { // Augmentin 625 Duo
      uses: ['Bacterial infections \u2014 respiratory tract, ENT, urinary tract, skin, and dental infections as prescribed'],
      howItWorks: 'Augmentin combines amoxicillin (a penicillin antibiotic) with clavulanic acid, which blocks a bacterial defense enzyme, making the antibiotic effective against a broader range of bacteria.',
      sideEffects: ['Diarrhea or stomach upset', 'Nausea', 'Skin rash', 'Rare but serious: allergic reactions, especially in those with penicillin allergy'],
      precautions: ['Do not use if you have a known penicillin allergy', 'Take with food to reduce stomach upset', 'Complete the full prescribed course'],
      faqs: [
        { q: 'Can I take this if I\u2019m allergic to penicillin?', a: 'No \u2014 Augmentin contains a penicillin-type antibiotic and should be avoided if you have a known penicillin allergy. Tell your doctor about any drug allergies.' },
      ],
    },
    m71: { // Shelcal 500
      uses: ['Calcium and Vitamin D3 supplementation', 'Supporting bone health, especially in deficiency or at-risk individuals'],
      howItWorks: 'Shelcal provides calcium, the main mineral in bones and teeth, along with Vitamin D3, which helps the body absorb that calcium effectively from the gut.',
      sideEffects: ['Mild stomach upset or constipation', 'Rare: elevated blood calcium with excessive use'],
      precautions: ['Avoid taking with iron supplements at the same time, as calcium can reduce iron absorption \u2014 space them apart', 'Inform your doctor if you have a history of kidney stones'],
      faqs: [
        { q: 'What\u2019s the best time to take this?', a: 'Calcium supplements are often best absorbed when taken with food, split across the day if more than one tablet is recommended by your doctor.' },
      ],
    },
    m66: { // Becosules Capsule
      uses: ['Vitamin B-complex and Vitamin C deficiency', 'General nutritional supplementation'],
      howItWorks: 'Becosules supplies a combination of B-vitamins and Vitamin C, which support energy metabolism, nervous system function, and general wellbeing, especially when dietary intake is insufficient.',
      sideEffects: ['Generally well tolerated', 'Mild stomach upset (uncommon)', 'Urine may appear bright yellow \u2014 this is harmless and due to riboflavin (B2)'],
      precautions: ['Not a substitute for a balanced diet', 'Consult your doctor if symptoms of deficiency persist despite supplementation'],
      faqs: [],
    },
    m6: { // ORS Electrolyte Sachet
      uses: ['Rehydration during diarrhea, vomiting, or excessive fluid loss'],
      howItWorks: 'Oral Rehydration Salts contain a precise balance of glucose and electrolytes (sodium, potassium) that helps the intestine absorb water more effectively than plain water alone, replacing fluids lost during illness.',
      sideEffects: ['Generally very safe', 'Mild nausea if prepared too concentrated \u2014 always follow the mixing instructions on the pack'],
      precautions: ['Use the full sachet with the exact amount of clean water specified on the label \u2014 not more concentrated', 'Seek medical attention for diarrhea lasting more than 2 days, or if there are signs of severe dehydration'],
      faqs: [
        { q: 'Can children use this?', a: 'ORS is commonly used for children, but the right approach for infants and young children should be guided by a pediatrician, especially for ongoing or severe symptoms.' },
      ],
    },
    m37: { // Vicks Action 500 Extra Tablet
      uses: ['Relief from cold and flu symptoms: fever, body ache, nasal congestion'],
      howItWorks: 'This combines paracetamol (fever/pain relief), phenylephrine (a decongestant that narrows swollen nasal blood vessels), and caffeine (which can enhance the pain-relieving effect and reduce drowsiness).',
      sideEffects: ['Mild restlessness or difficulty sleeping (due to caffeine)', 'Dry mouth', 'Increased heart rate in sensitive individuals'],
      precautions: ['Avoid if you have uncontrolled high blood pressure \u2014 phenylephrine is a decongestant that can raise blood pressure', 'Avoid combining with other decongestant or caffeine-containing products'],
      faqs: [],
    },
    m33: { // Voveran 50 (Diclofenac)
      uses: ['Pain and inflammation from arthritis, muscle sprains, and minor injuries'],
      howItWorks: 'Diclofenac is a nonsteroidal anti-inflammatory drug (NSAID) that blocks enzymes (COX-1 and COX-2) involved in producing inflammation-causing chemicals, reducing pain, swelling, and stiffness.',
      sideEffects: ['Stomach upset or acidity', 'Heartburn', 'Rare but serious: stomach ulcers or bleeding with prolonged use'],
      precautions: ['Take with food to reduce stomach irritation', 'Avoid if you have a history of stomach ulcers or are on blood thinners, unless advised by your doctor', 'Not recommended for long-term daily use without medical supervision'],
      faqs: [],
    },
    m60: { // Ecosprin 75 (Aspirin)
      uses: ['Low-dose aspirin used to help prevent blood clots in those at risk of heart attack or stroke, as advised by a doctor'],
      howItWorks: 'At this low dose, aspirin works mainly as an antiplatelet agent \u2014 it makes blood platelets less likely to clump together and form clots, rather than acting primarily as a pain reliever at this strength.',
      sideEffects: ['Stomach irritation', 'Increased bleeding tendency (e.g. easy bruising)', 'Rare but serious: stomach bleeding with long-term use'],
      precautions: ['Only use for this purpose under a doctor\u2019s guidance, as it is typically prescribed based on individual cardiovascular risk', 'Inform your doctor before any surgery or dental procedure', 'Avoid if you have a known aspirin allergy or active stomach ulcer'],
      faqs: [],
    },
  };
  const insInfo = db.prepare(
    'INSERT INTO medicine_info (medicine_id, uses, how_it_works, side_effects, precautions, faqs) VALUES (?, ?, ?, ?, ?, ?)'
  );
  Object.entries(medicineInfo).forEach(([medId, info]) => {
    insInfo.run(medId, JSON.stringify(info.uses), info.howItWorks, JSON.stringify(info.sideEffects), JSON.stringify(info.precautions), JSON.stringify(info.faqs));
  });

  // Seed the admin user from .env (or sensible defaults)
  const adminUser = process.env.ADMIN_USERNAME || 'admin';
  const adminPass = process.env.ADMIN_PASSWORD || 'ChangeMe123!';
  db.prepare('INSERT INTO users (phone, name, password_hash, role, wallet_balance) VALUES (?, ?, ?, ?, ?)')
    .run(adminUser, 'Tabiyat Admin', hashSecret(adminPass), 'admin', 0);

  console.log('Database seeded with catalog data and an admin user.');
}

module.exports = { db };
