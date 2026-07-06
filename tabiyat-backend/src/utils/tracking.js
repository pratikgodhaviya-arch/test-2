// Live order tracking — a Zomato/Swiggy-style "agent moving toward you" feed.
//
// There's no real GPS hardware or rider app behind this (this is a demo
// backend), so positions are simulated: each trip gets a random agent, an
// origin (warehouse / lab) and destination (a point near the delivery area),
// and the agent's position is linearly interpolated between them over a
// randomized trip duration. The math (haversine distance, ETA) is real —
// only the underlying GPS feed is synthetic. Swapping in a real fleet-
// tracking/rider-app integration later only means replacing getPosition()
// below; the API shape (GET /api/orders/:code/tracking) would stay the same.
const crypto = require('crypto');

// Gondal, Gujarat — matches the "Deliver to" location shown in the app header.
const ANCHOR = { lat: 21.9624, lng: 70.8029 };

const DELIVERY_AGENTS = [
  { name: 'Suresh Patel', phone: '+91 98XXX 11223', vehicle: 'Scooter \u2022 GJ-03-AB-4521', emoji: '\u{1F6F5}' },
  { name: 'Kiran Vora', phone: '+91 98XXX 33445', vehicle: 'Scooter \u2022 GJ-03-CD-7782', emoji: '\u{1F6F5}' },
  { name: 'Ramesh Joshi', phone: '+91 98XXX 55667', vehicle: 'Bike \u2022 GJ-03-EF-9013', emoji: '\u{1F3CD}\uFE0F' },
];
const LAB_AGENTS = [
  { name: 'Anita Solanki', phone: '+91 98XXX 22334', vehicle: 'Sample Collection Executive', emoji: '\u{1FA78}' },
  { name: 'Dilip Rana', phone: '+91 98XXX 44556', vehicle: 'Sample Collection Executive', emoji: '\u{1FA78}' },
];

// Which order status index marks "agent is now moving", and which marks "trip is over".
const TRIP_CONFIG = {
  med: { startStatus: 2, endStatus: 3, originLabel: 'Tabiyat Warehouse', destLabel: 'Your address', agents: DELIVERY_AGENTS, minMin: 5, maxMin: 9 },
  lab: { startStatus: 0, endStatus: 1, originLabel: 'Diagnostics Lab', destLabel: 'Your address', agents: LAB_AGENTS, minMin: 4, maxMin: 7 },
};

const trips = new Map(); // orderCode -> trip state

function rnd(min, max) { return min + Math.random() * (max - min); }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Called when an order is created — reserves an agent/route, but doesn't start moving yet. */
function prepareTrip(orderCode, type) {
  const cfg = TRIP_CONFIG[type];
  if (!cfg) return; // 'consult' has no physical trip
  const origin = { lat: ANCHOR.lat + rnd(-0.045, 0.045), lng: ANCHOR.lng + rnd(-0.045, 0.045) };
  const destination = { lat: ANCHOR.lat + rnd(-0.012, 0.012), lng: ANCHOR.lng + rnd(-0.012, 0.012) };
  trips.set(orderCode, {
    type,
    agent: pick(cfg.agents),
    origin, destination,
    originLabel: cfg.originLabel, destLabel: cfg.destLabel,
    distanceKm: haversineKm(origin, destination),
    durationMs: rnd(cfg.minMin, cfg.maxMin) * 60 * 1000,
    startedAt: null,
    arrivedAt: null,
    // a little perpendicular bow on the route so it doesn't look like a perfectly straight line
    bow: rnd(-0.15, 0.15),
  });
}

/** Called whenever an order's status changes — starts/ends the simulated trip as appropriate. */
function onStatusChange(orderCode, type, newStatus) {
  const cfg = TRIP_CONFIG[type];
  if (!cfg) return;
  let trip = trips.get(orderCode);
  if (!trip) { prepareTrip(orderCode, type); trip = trips.get(orderCode); }
  if (newStatus === cfg.startStatus && !trip.startedAt) trip.startedAt = Date.now();
  if (newStatus >= cfg.endStatus && !trip.arrivedAt) trip.arrivedAt = trip.startedAt ? Date.now() : Date.now();
}

function lerp(a, b, t) { return a + (b - a) * t; }

function getTrackingState(orderCode, type, currentStatus) {
  const cfg = TRIP_CONFIG[type];
  if (!cfg) return { available: false };
  const trip = trips.get(orderCode);
  if (!trip) return { available: false };

  if (!trip.startedAt) {
    return {
      available: true, phase: 'not_started',
      agent: trip.agent, originLabel: trip.originLabel, destLabel: trip.destLabel,
      distanceKm: Math.round(trip.distanceKm * 10) / 10,
    };
  }

  const elapsed = Date.now() - trip.startedAt;
  const rawProgress = Math.min(1, elapsed / trip.durationMs);
  const arrived = rawProgress >= 1;
  const progress = rawProgress;

  // straight-line interpolation plus a perpendicular bow for a road-like curve
  const lat = lerp(trip.origin.lat, trip.destination.lat, progress);
  const lng = lerp(trip.origin.lng, trip.destination.lng, progress);
  const bowAmount = Math.sin(progress * Math.PI) * trip.bow;
  const dx = trip.destination.lng - trip.origin.lng;
  const dy = trip.destination.lat - trip.origin.lat;
  const current = { lat: lat + dx * bowAmount, lng: lng - dy * bowAmount };

  const remainingMs = Math.max(0, trip.durationMs - elapsed);
  return {
    available: true,
    phase: arrived ? 'arrived' : 'enroute',
    agent: trip.agent,
    origin: trip.origin, destination: trip.destination,
    originLabel: trip.originLabel, destLabel: trip.destLabel,
    current,
    bow: trip.bow,
    progressPct: Math.round(progress * 100),
    etaMinutes: arrived ? 0 : Math.max(1, Math.ceil(remainingMs / 60000)),
    distanceKm: Math.round(trip.distanceKm * 10) / 10,
  };
}

/** The order-status index at which this type's trip is considered complete (for DB reconciliation). */
function getEndStatus(type) {
  return TRIP_CONFIG[type] ? TRIP_CONFIG[type].endStatus : null;
}
/** The order-status index at which this type's trip begins moving. */
function getStartStatus(type) {
  return TRIP_CONFIG[type] ? TRIP_CONFIG[type].startStatus : null;
}

module.exports = { prepareTrip, onStatusChange, getTrackingState, getEndStatus, getStartStatus };
