# Dev-only tests (need Playwright)

These two scripts were used during development to verify features that need
a real browser, and aren't part of the zero-dependency runtime \u2014 they're
included for reference / if you want to re-verify after making changes.

- **test-sse.js** \u2014 connects to the admin live-notifications stream
  (Server-Sent Events) using only Node's built-in `http` module (no
  Playwright needed) and confirms a suggestion submitted by a customer
  arrives in real time.
- **test-videocall.js** \u2014 launches two real headless Chromium instances
  (one as the patient, one as the admin/doctor) with fake camera/microphone
  devices, has them establish a real WebRTC video call through the app, and
  asserts both sides reach `RTCPeerConnection.connectionState === 'connected'`.

To run test-videocall.js you'll need Playwright's browser binaries installed
(`npx playwright install chromium`), since it launches a real browser:

```bash
npm install playwright --no-save   # or however you prefer to get it temporarily
node src/server.js &               # from the project root, in another terminal
node tests/dev-only/test-videocall.js
```

test-sse.js has no extra dependencies \u2014 just run the server and then:

```bash
node tests/dev-only/test-sse.js
```
