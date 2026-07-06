// Live admin notifications via Server-Sent Events (SSE) \u2014 no WebSocket
// library needed. SSE is just a long-lived HTTP response with
// `Content-Type: text/event-stream`; the browser's built-in EventSource
// API reconnects automatically if the connection drops.
//
// This also logs every notification straight to the server's own console,
// so whoever is running `node src/server.js` sees it immediately too \u2014
// not just people with the admin dashboard open in a browser tab.
const clients = new Set();

function attachClient(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write('retry: 3000\n\n');
  clients.add(res);
  res.on('close', () => clients.delete(res));
}

function broadcast(event) {
  const payload = JSON.stringify({ ...event, time: new Date().toISOString() });
  console.log(`[ADMIN NOTIFICATION] ${event.type}: ${event.message}`);
  for (const res of clients) {
    try {
      res.write(`data: ${payload}\n\n`);
    } catch (e) {
      clients.delete(res);
    }
  }
}

module.exports = { attachClient, broadcast };
