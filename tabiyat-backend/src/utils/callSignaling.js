// Minimal WebRTC signaling relay \u2014 NOT the call itself. Once two browsers
// exchange an SDP offer/answer and ICE candidates through this mailbox, the
// actual audio/video flows directly peer-to-peer (or via a public STUN
// server for NAT traversal) \u2014 this server never sees or touches the call
// media, only a few KB of connection-setup metadata.
//
// Sessions are in-memory and keyed by order code, so a restart drops any
// signaling in flight (an active call already connected keeps working,
// since the server isn't part of the media path \u2014 only a fresh
// offer/answer exchange would need to redo signaling).
const sessions = new Map(); // orderCode -> [{ from, type, payload, ts }]
const MAX_AGE_MS = 30 * 60 * 1000; // drop sessions older than 30 min to avoid unbounded growth

function getSession(code) {
  let s = sessions.get(code);
  if (!s) { s = { messages: [], createdAt: Date.now() }; sessions.set(code, s); }
  return s;
}

function pushSignal(code, from, type, payload) {
  const s = getSession(code);
  s.messages.push({ from, type, payload, ts: Date.now() });
  // keep the mailbox small \u2014 signaling messages are tiny and short-lived
  if (s.messages.length > 200) s.messages.splice(0, s.messages.length - 200);
}

function pollSignals(code, as, since) {
  const s = sessions.get(code);
  if (!s) return [];
  return s.messages.filter((m) => m.from !== as && m.ts > since);
}

// periodic cleanup of stale sessions
setInterval(() => {
  const cutoff = Date.now() - MAX_AGE_MS;
  for (const [code, s] of sessions) {
    if (s.createdAt < cutoff) sessions.delete(code);
  }
}, 5 * 60 * 1000).unref();

module.exports = { pushSignal, pollSignals };
