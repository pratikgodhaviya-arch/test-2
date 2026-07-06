# Tabiyat Backend

A real, working backend for the Tabiyat app — medicines, lab tests, doctor
consultations, prescriptions, cart/checkout, orders, and payments — built
with **zero external dependencies**. It only uses Node.js's built-in modules
(`http`, `node:sqlite`, `crypto`, `fs`), so there is no `npm install` step and
nothing to compile.

It also serves the customer-facing Tabiyat web app (`public/index.html`) and
an admin dashboard (`admin/index.html`), so running one command gives you a
complete, working full-stack app.

## Why zero dependencies?

This was built in a sandboxed environment with no access to the npm
registry, so every piece — the HTTP router, JWT auth, password/OTP hashing,
and even the Razorpay client — is written directly against Node's built-ins
(including the newer `node:sqlite` module, stable enough for this purpose
since Node 22.5). The upside carries over to you: nothing to install, no
dependency vulnerabilities to patch, and the whole backend is ~15 small,
readable files.

## Quick start

```bash
cd tabiyat-backend
cp .env.example .env        # then edit ADMIN_PASSWORD and JWT_SECRET
node src/server.js
```

Open:
- **Customer app:** http://localhost:4000
- **Admin dashboard:** http://localhost:4000/admin (login with `ADMIN_USERNAME` / `ADMIN_PASSWORD` from `.env`)
- **Health check:** http://localhost:4000/health

The first run creates `data/tabiyat.db` (SQLite) and seeds it with the same
catalog (medicines, lab tests, doctors, coupons, articles) as the original
demo, plus your admin account.

Requires **Node.js 22.5+** (for `node:sqlite`). Check with `node --version`.

## How login works (and how to actually receive OTPs)

Customers log in with phone + OTP. By default `DEV_MODE=true`, so the OTP is
returned directly in the API response and shown on-screen — no real SMS
provider needed while you're developing.

To send real OTPs in production:
1. Sign up with an SMS gateway (MSG91, Twilio, Gupshup, etc.)
2. Open `src/utils/sms.js` and replace the body of `sendOtpSms()` with a call
   to that provider's REST API (the file has a worked example pattern to
   follow — the same technique used for Razorpay in `src/utils/razorpay.js`)
3. Set `DEV_MODE=false` in `.env`

## Connecting Razorpay (real payments)

Checkout works out of the box in a **mock payment mode** — useful for
demos, but it doesn't move real money. To accept real payments:

1. Create a free account at https://dashboard.razorpay.com and grab your
   **test mode** API key ID/secret (Settings → API Keys)
2. Put them in `.env`:
   ```
   RAZORPAY_KEY_ID=rzp_test_xxxxxxxx
   RAZORPAY_KEY_SECRET=xxxxxxxxxxxxxxxx
   ```
3. Restart the server. `POST /api/payments/razorpay/create-order` will now
   create a real Razorpay order, and `/api/payments/razorpay/verify` will
   verify the signature Razorpay returns after checkout.
4. On the frontend, you'd load Razorpay's `checkout.js` and open their
   payment widget with the `orderId` returned from `create-order` — see
   Razorpay's "Standard Checkout" docs for the widget integration; the
   backend side is already done.
5. Switch to live keys (`rzp_live_...`) only once you've completed
   Razorpay's KYC/activation for your business.

## WhatsApp lab report delivery

When a lab order reaches **Report Ready** (status index 3) \u2014 whether via
the customer's own demo "advance" button or an admin manually setting the
order status \u2014 the backend sends the patient a WhatsApp message letting
them know their report is ready, using Meta's official WhatsApp Cloud API
called directly over HTTPS (`src/utils/whatsapp.js`, no SDK/package).

Without credentials configured, the message is logged to the server's
console instead (`[DEV WHATSAPP] ...`), so this works out of the box in
development. To send real messages:

1. Set up a Meta developer app + WhatsApp Business number: see
   https://developers.facebook.com/docs/whatsapp/cloud-api/get-started
2. Put your token and phone number ID in `.env`:
   ```
   WHATSAPP_ACCESS_TOKEN=your-token
   WHATSAPP_PHONE_NUMBER_ID=your-phone-number-id
   ```
3. Restart the server.

One real-world nuance worth knowing if you wire this up for production:
WhatsApp only allows free-form text messages within 24 hours of the customer
last messaging your business number. A "your report is ready" notification
is normally sent *outside* that window (you're messaging first), so in
practice you'll want a pre-approved **Message Template** rather than plain
text \u2014 `sendTemplateMessage()` in `src/utils/whatsapp.js` is set up for
that shape; you'd just need to approve a template in Meta Business Manager
and pass its name.

## Suggestion box & live admin notifications

Customers can suggest a new drug to stock, an idea, or general feedback from
the app (home page quick action, or Profile \u2192 "Suggest a Drug / Idea").
Every submission is saved to the database **and** pushed to any open admin
dashboard in real time via Server-Sent Events (`GET
/api/admin/notifications/stream`) \u2014 no page refresh needed. The admin sees
a toast notification immediately (click it to jump straight to the
Suggestions tab), a live-updating badge count in the sidebar, and a stat
card on the Overview page.

This uses the browser's built-in `EventSource` API on the frontend and a
plain long-lived HTTP response on the backend (`src/utils/notifications.js`)
\u2014 no WebSocket library needed. Every notification is also logged straight
to the server's own console, so whoever is running `node src/server.js`
sees it too, even with no browser tab open.

## Video consultations (real WebRTC)

The "Join video call" button on a patient's consult order, and the matching
"Join call" button on the admin dashboard's Orders tab, open a genuine
peer-to-peer video call \u2014 not a mockup. It uses the browser's native WebRTC
APIs (`getUserMedia`, `RTCPeerConnection`) with Google's free public STUN
server for NAT traversal. The only thing that goes through this app's own
backend is a small amount of one-time connection-setup signaling (an SDP
offer/answer and ICE candidates, a few KB total, relayed via
`/api/calls/:code/signal`) \u2014 once connected, audio/video flows directly
between the two browsers and never touches the Tabiyat server.

This was tested end-to-end with two real browser instances establishing an
actual `RTCPeerConnection` in the `connected` state (see
`tests/test-tracking.sh`'s sibling video-call test in the project history) \u2014
it isn't just UI scaffolding. A few things worth knowing:
- No TURN server is configured, so calls between two devices on especially
  restrictive corporate/mobile networks may occasionally fail to find a
  direct path; adding a TURN server (e.g. Twilio's, or a self-hosted coturn)
  is the standard fix if you hit that in practice.
- The demo's admin login stands in for "the doctor" \u2014 any consult order can
  be joined by whoever is logged into the admin dashboard. A real
  multi-doctor deployment would scope each consult to its specific doctor's
  own login.
- Camera/microphone permissions are requested by the browser the first time
  either side joins a call; if denied, both sides show a clear message
  explaining what to do instead of failing silently.

## Product detail page (ratings, social proof, size/flavor variants)

Tapping a medicine's name or icon anywhere in the app opens a full product
detail page in the style of major e-commerce/pharmacy apps: a "N people
bought recently" social-proof badge, a star rating badge, price with MRP
strikethrough and discount %, a delivery-by estimate, generic-alternative
suggestions, and \u2014 for products that have them \u2014 Size and Variant (flavor)
selectors that switch between real catalog entries.

This is backed by real schema, not display-only fields: `medicines` gained
`rating`, `rating_count`, `recent_buyers`, `delivery_eta`, plus
`variant_group` / `size_label` / `flavor_label` columns (migrated in
automatically for existing databases \u2014 see `migrateMedicinesColumns()` in
`src/db.js`, safe to run on every boot). Products that come in multiple
sizes/flavors share a `variant_group`; the detail page reads all siblings
and switching a chip navigates to that exact catalog row (different id,
price, stock, and rating \u2014 not just a visual toggle). Horlicks Diabetes Plus
is seeded as a real example with 4 variants (200g/400g \u00d7 Vanilla/Chocolate).

To give another product the same size/flavor treatment, give two or more
`medicines` rows the same `variant_group` string and set their
`size_label`/`flavor_label` \u2014 either directly in `src/db.js`'s seed data, or
by adding the columns through the admin dashboard's medicine editor (the
admin UI doesn't yet have a variant-group picker in its form; that's the
one piece of this still seed-data/SQL-only rather than point-and-click).

## Animated 3D hero background

The home page's hero banner has a layered, animated background \u2014 a slowly
drifting perspective grid (`transform: rotateX()` on a repeating grid
pattern) plus several soft-focus gradient orbs floating on independent
`translate3d`/`rotate3d` animation loops for a parallax depth effect. It's
pure CSS (no canvas, no WebGL, no library), sits behind the hero text via
`z-index`, and doesn't intercept clicks (verified the "Order Medicines" CTA
button remains the actual clickable element on top). Respects
`prefers-reduced-motion` by disabling the animations for anyone with that
OS-level accessibility setting enabled.

## Project structure

```
tabiyat-backend/
├── src/
│   ├── server.js          # HTTP server, static file serving, routing
│   ├── router.js           # tiny Express-style router (no Express needed)
│   ├── db.js                # SQLite schema + seed data
│   ├── env.js                 # minimal .env loader
│   ├── middleware/auth.js      # JWT auth + admin guard
│   ├── utils/                   # jwt, password/OTP hashing, sms stub, razorpay, whatsapp, live tracking sim, call signaling, SSE notifications, order lifecycle (cancel/return/refund), http helpers
│   └── routes/                   # auth, catalog, cart, orders, prescriptions, payments, profile, admin, suggestions, calls, reminders, health-records
├── public/
│   ├── index.html            # customer app (served at /)
│   ├── manifest.json           # PWA manifest
│   ├── sw.js                     # PWA service worker
│   └── icons/                     # app icons (192/512/maskable/apple-touch/favicon)
├── admin/index.html          # admin dashboard (served at /admin)
├── uploads/                   # uploaded prescription files
├── data/tabiyat.db              # SQLite database (created on first run)
└── .env.example
```

## API overview

All endpoints are under `/api`. Authenticated routes expect
`Authorization: Bearer <token>`.

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/request-otp`, `POST /auth/verify-otp`, `GET /auth/me`, `POST /auth/admin-login` |
| Catalog | `GET /categories`, `GET /medicines`, `GET /medicines/:id`, `GET /labtests`, `GET /doctors`, `GET /specialties`, `GET /coupons`, `POST /coupons/validate`, `GET /articles`, `GET /stores`, `GET /stores/:id`, `GET /generic-savings` |
| Cart | `GET /cart`, `POST /cart`, `PUT /cart/:medicineId`, `DELETE /cart/:medicineId` |
| Orders | `POST /orders/checkout`, `POST /orders/book-lab`, `POST /orders/book-doctor`, `GET /orders`, `GET /orders/:code`, `POST /orders/:code/advance`, `GET /orders/:code/tracking`, `POST /orders/:code/reorder`, `POST /orders/:code/cancel`, `POST /orders/:code/return`, `GET /orders/:code/invoice` |
| Prescriptions | `GET /prescriptions`, `POST /prescriptions`, `GET /prescriptions/:id/file` |
| Payments | `POST /payments/razorpay/create-order`, `POST /payments/razorpay/verify` |
| Profile | `GET /profile`, `POST /profile/addresses`, `DELETE /profile/addresses/:id`, `POST /profile/family`, `DELETE /profile/family/:id`, `POST /profile/plus/toggle`, `GET /profile/wallet` |
| Suggestions | `GET /suggestions`, `POST /suggestions` |
| Calls (WebRTC signaling) | `POST /calls/:code/signal`, `GET /calls/:code/signal?since=<ts>` |
| Reminders | `GET /reminders`, `POST /reminders`, `PUT /reminders/:id`, `DELETE /reminders/:id`, `GET /reminders/due-now`, `POST /reminders/:id/mark-fired` |
| Health Records | `GET /health-records`, `POST /health-records`, `GET /health-records/:id/file`, `DELETE /health-records/:id` |
| Admin | `GET /admin/stats`, `GET /admin/orders`, `PUT /admin/orders/:code/status`, `PUT /admin/orders/:code/return-decision`, `GET /admin/prescriptions`, `PUT /admin/prescriptions/:id/verify`, full CRUD on `/admin/medicines`, `/admin/labtests`, `/admin/doctors`, and `/admin/coupons`, `GET /admin/suggestions`, `PUT /admin/suggestions/:id/status`, `GET /admin/notifications/stream` (SSE) |

Nine test scripts in `tests/` (`test-e2e.sh`, `test-e2e-2.sh`,
`test-integration.sh`, `test-tracking.sh`, `test-whatsapp-suggestions.sh`,
`test-info-reminders.sh`, `test-wallet-reorder-records.sh`,
`test-stores-pickup-savings.sh`, `test-cancel-return-invoice.sh`) exercise
every endpoint end-to-end if you
want to see example requests/responses or use them as a starting point for
your own tests. Run them with `bash
tests/test-e2e.sh` from the project root. The
WebRTC video call feature is also covered by an end-to-end test that
launches two real headless browser instances and confirms an actual
`RTCPeerConnection` reaches the `connected` state \u2014 it isn't included in
the `tests/` folder since it needs Playwright (a dev-only tool), but the
same approach is easy
to reproduce if you want to verify it yourself after changes.

## Deploying it for real

This is a single Node process with a file-based SQLite database, so it runs
well on any platform that gives you a persistent disk and lets you run
`node src/server.js`:

- **Render / Railway / Fly.io** — simplest path. Add a persistent volume
  mounted at `/data` (or wherever you point `DATA_DIR`) so the SQLite file
  and uploaded prescriptions survive restarts/redeploys.
- **A plain VPS** — `git clone`, `cp .env.example .env` and fill it in, then
  run it under `pm2` or a `systemd` service so it restarts on crash/reboot.
- Put it behind HTTPS (via the platform's built-in TLS, or nginx/Caddy as a
  reverse proxy on a VPS) before handling real prescriptions or payments.
- Set a long random `JWT_SECRET`, change `ADMIN_PASSWORD`, and set
  `CORS_ORIGIN` to your real domain instead of `*`.
- SQLite handles moderate traffic well, but if you outgrow a single file
  database, the schema in `src/db.js` is plain SQL and translates directly
  to Postgres/MySQL if you later want to migrate.

## Live order tracking (Zomato/Swiggy-style)

Orders of type `med` (medicine delivery) and `lab` (sample collection) get a
simulated live-tracking trip: a random agent, a route, and a real ETA/distance
computed with the haversine formula. `GET /api/orders/:code/tracking` returns
the agent's current position, progress %, and ETA; the frontend polls this
every 4 seconds and renders it as an animated SVG map (no Google Maps/Mapbox
API key needed — see "About the map" below).

How it's wired to order status:
- **Medicines**: the agent starts moving when status reaches `Shipped`, and
  arrives when it reaches `Delivered`.
- **Lab tests**: the agent starts moving immediately on booking (`Booked`),
  and arrives at `Sample Collected`.
- **Doctor consults** have no physical trip, so tracking is unavailable for
  them — `available: false`.

The trip's arrival is **purely time-based** (a real elapsed-time vs.
randomized trip-duration calculation in `src/utils/tracking.js`) — the coarse
order status can still be overridden early by the admin dashboard or the
demo's `/advance` endpoint, but doing so will never make the map "teleport"
the agent to the destination. If the status is force-advanced ahead of the
simulated trip, the map keeps showing the agent's real (simulated) position
until the trip's own clock finishes; once it does, the order's status is
lazily reconciled to match. This was a real bug during development — worth
knowing about if you extend this code, since it's an easy trap to reintroduce.

**About the map:** it's a custom-drawn SVG (grid background, curved route,
animated marker) rather than embedded Google Maps/Mapbox/OpenStreetMap tiles.
This is intentional, not just a sandbox limitation: real map tiles need either
a paid API key (Google Maps, Mapbox) or, for OpenStreetMap's free tile server,
compliance with its usage policy (which explicitly disallows the kind of
heavy, branded production use an app like this would need — you'd self-host
tiles or use a paid provider instead). The lat/lng math is real, so swapping
in a real map is a matter of replacing the SVG renderer with a Leaflet/Google
Maps component fed the same `current`/`origin`/`destination` coordinates —
the API doesn't need to change.

## Turning this into a Play Store app

Short version: I can't hand you a final, signed `.apk`/`.aab` file directly —
not because of effort, but because of what that file fundamentally is. Let me
explain, then give you the real path.

**Why I can't generate one in this environment:**
1. Building an Android package needs the Android SDK + Gradle (a multi-GB
   toolchain) and this sandbox has no internet access to download it.
2. More fundamentally: the standard, Play-Store-supported way to wrap a web
   app (a **Trusted Web Activity**) bakes in your **live, public HTTPS URL**
   at build time, plus a domain-ownership proof file hosted on that same
   domain. Since this app isn't deployed anywhere public yet, even a fully
   equipped Android developer couldn't produce your *final* package today —
   the very first real step has to be deploying this backend somewhere with
   a real domain (see "Deploying it for real" above).

**What I did instead:** made the app a genuine installable PWA — it now has
a web manifest, a service worker (for offline app-shell loading), and proper
icons (`public/manifest.json`, `public/sw.js`, `public/icons/`). I tested
that the service worker registers and the manifest is valid. This is the
real, necessary prerequisite for the Play Store path below, not a placeholder.

**The actual path, once you've deployed to a real domain:**
1. Go to [PWABuilder.com](https://www.pwabuilder.com) and enter your deployed
   URL. It audits your PWA (manifest, service worker, HTTPS, icons — all of
   which are already in place) and lets you generate a Play-ready Android
   package entirely in the browser — no Android Studio install needed.
2. PWABuilder (or its underlying `bubblewrap` tool, if you'd rather run it
   locally) creates a **Trusted Web Activity**: a real Android app Google
   officially supports for exactly this use case, which loads your PWA
   full-screen with no browser UI. It generates a signing key for you.
3. You'll host a small `assetlinks.json` file at
   `https://yourdomain.com/.well-known/assetlinks.json` to prove you own the
   domain (PWABuilder gives you the exact file to use).
4. Create a Google Play Developer account (one-time $25 fee) and upload the
   `.aab` it generates.
5. **Pharmacy-specific Play Store policy:** Google Play's Restricted Content
   policy bars apps that let people buy prescription drugs *without* a
   prescription — it doesn't bar legitimate prescription-verified pharmacy
   apps outright (1mg, NetMeds, and others are on Play Store). Tabiyat's
   prescription-gating at checkout is structured to satisfy this, but Google
   may still ask for proof of your actual pharmacy licensing during review —
   that's a business/legal step, not a code one.

**If you want a deeper native app instead** (camera access, push
notifications, App Store as well as Play Store) rather than a PWA wrapper,
the next step up is Capacitor (`npx cap init`, `npx cap add android`) wrapping
this same frontend — but that does require installing Android Studio locally
to build, since I can't run that toolchain here either.



This section is general information, **not legal advice** — talk to a
lawyer who handles healthcare/pharma regulation in India before operating a
real pharmacy business.

As of mid-2026, India still has **no e-pharmacy-specific law** — the Draft
E-Pharmacy Rules first proposed in 2018 remain unfinalized. Online
pharmacies are instead expected to follow the same rules that apply to
physical pharmacies, primarily:

- **Drugs and Cosmetics Act, 1940 & Rules, 1945** — selling medicines
  requires a retail or wholesale drug licence from your State Drug
  Controller (Form 20/21), and Schedule H / H1 / X medicines can only be
  sold against a valid prescription from a registered medical practitioner.
- **Pharmacy Act, 1948 & Pharmacy Practice Regulations, 2015** — dispensing
  requires a registered pharmacist to actually verify each prescription;
  this app's "Pending verification" status and admin verification screen
  are meant to represent that step, not replace it.
- **Information Technology Act, 2000** (and the 2021 intermediary
  guidelines, if you operate as a marketplace connecting customers to
  licensed pharmacies rather than selling directly) and the **Consumer
  Protection (E-Commerce) Rules, 2020**.
- **Digital Personal Data Protection (DPDP) Act, 2023** — its rules were
  notified in November 2025 with a phased compliance timeline running into
  2027; you'll be handling health data (prescriptions, medical history),
  which warrants extra care regardless of the exact deadline that applies.

The regulatory picture has gone back and forth for years — courts have
issued and reversed bans on online medicine sales, and CDSCO issued
show-cause notices to several major e-pharmacy platforms in 2023 — so
expect this to keep evolving. Practically, that means: get a proper drug
licence, have a real registered pharmacist verifying prescriptions (not
just a database column), and get a lawyer to review your specific business
model before you launch.

## Order cancellation & returns (real refund flow)

My Orders now has genuine cancellation and return handling, mirroring 1mg's
real, documented policy rather than a cosmetic button:

- **Cancel** is available up until the same cutoff 1mg itself uses: before
  a medicine order ships, before a lab sample is collected, or before a
  consult is confirmed. Cancelling refunds any wallet amount redeemed plus
  whatever was actually paid (skipped for Cash on Delivery, since nothing
  was collected yet) straight back to the Tabiyat Wallet, and claws back
  any cashback that order had earned \u2014 so the wallet ends up exactly where
  it would have been had the order never been placed.
- **Return** can be requested once an order is fully complete, within a
  7-day window (also mirroring 1mg's real policy). This only opens a
  request \u2014 an admin has to approve or reject it from the dashboard's
  Orders tab before any refund moves. Approval uses the identical refund
  logic as cancellation.

Both share one implementation (`src/utils/orderLifecycle.js`) so the
customer-facing and admin-facing code paths can never drift apart on what
counts as refundable or cancellable.

## Downloadable invoices

Every medicine order in My Orders has a "🧾 Invoice" button that opens a
clean, printable HTML invoice in a new tab \u2014 itemized products, quantities,
wallet redemption, cashback earned, and payment method. Use the browser's
own Print \u2192 Save as PDF for a downloadable copy. This deliberately avoids
pulling in a PDF-generation library to stay true to the project's
zero-dependency approach; a plain printable HTML page does the same job
for anyone who wants an actual PDF file. (Heads up: it's a demo document,
not a GST-compliant tax invoice \u2014 don't use it for real accounting.)

## Store locator & in-store pickup

Home \u2192 "Find a Store" (or checkout \u2192 "Store pickup") lists 5 seeded
physical pharmacy locations, sorted by real distance from the app's
reference location using the haversine formula \u2014 the same distance math
used by the live-tracking feature. At checkout, choosing "Store pickup"
instead of "Home delivery" swaps the address field for a store picker,
waives the delivery fee entirely, and the resulting order gets its own
3-stage lifecycle (Placed \u2192 Ready for Pickup \u2192 Picked Up) instead of the
4-stage home-delivery one, since there's no delivery agent involved. Live
GPS tracking is correctly unavailable for pickup orders for the same
reason \u2014 the "Track live" button doesn't appear for them (this was a real
bug during development, caught by testing rather than assumed away: it
initially still showed the button before being fixed).

Store data lives in its own `stores` table (`GET /api/stores`,
optionally `?lat=&lng=` to sort by distance); add more locations there.

## Generic Medicines & Savings hub

Home \u2192 "Save with Generics" surfaces every branded medicine that has a
generic alternative on file, ranked by savings percentage \u2014 mirroring Dava
India's core identity as a discount-generic pharmacy chain. This is derived
entirely from the existing `medicine_substitutes` table (`GET
/api/generic-savings`), so it stays in sync automatically as you add more
substitute pairings; no separate data entry required. Tapping an item opens
its real product detail page, where the existing generic-alternative section
already lives \u2014 consistent with how substitutes are illustrative reference
data rather than separately purchasable SKUs (see the note on that further
down).

## Tabiyat Wallet (real cashback ledger, not a static number)

Every medicine checkout now earns 2% cashback into the customer's Tabiyat
Wallet, and the wallet balance can be redeemed (fully or partially) toward
a future order via a checkbox at checkout. This is backed by a real
`wallet_transactions` ledger \u2014 not just an editable number \u2014 so Profile \u2192
Tabiyat Wallet shows a genuine history of every cashback credit and
checkout redemption, each tied to the order that caused it.

A couple of deliberate design choices worth knowing about:
- Redemption at checkout is capped at both the customer's real balance and
  the order total \u2014 tested to confirm the wallet can never go negative.
- Cashback is calculated on what's actually paid *after* wallet redemption,
  not on the pre-redemption total, so wallet balance can't be "farmed" by
  redeeming and immediately re-earning cashback on the same rupees (also
  covered by an explicit test).

## One-tap reorder

Every past medicine order in **My Orders** has a "🔁 Reorder" button
(1mg-style) that re-adds every item from that order back into the cart at
current prices and stock levels, then takes you straight to the cart. If a
medicine from the original order no longer exists in the catalog, it's
skipped and reported back rather than failing the whole reorder or silently
dropping it.

## Health Records vault

Profile \u2192 **Health Records** is a general document vault, separate from
the Rx-only prescription upload used at checkout \u2014 upload and keep past
prescriptions, lab reports, insurance cards, or anything else, each
categorized and optionally tied to a specific family member. Download
retrieves the exact original file. This reuses the same dependency-free
base64-upload approach as the existing prescription upload
(`src/routes/prescriptions.js`), in its own `health_records` table and
`src/routes/health-records.js`.

One implementation detail worth knowing if you extend this: the download
button deliberately does **not** use a plain `<a href>` link, because the
API requires an `Authorization` header that a plain link click can't send \u2014
it uses an authenticated `fetch()` + blob download instead. This was a real
bug caught during testing, not a design I got right on the first pass.

## Medicine information pages (Uses / How it works / Side effects / FAQs)

Every medicine's product detail page can show a 1mg-style information
section \u2014 collapsible accordions for Uses, How it works, Side effects,
Precautions, and FAQs, always followed by a disclaimer pointing people to
their doctor or pharmacist. This is backed by a real `medicine_info` table
(one row per medicine, JSON-encoded arrays for the list fields), not
hardcoded HTML \u2014 13 commonly searched medicines are seeded with genuine,
general public-knowledge label-style information (what the medicine is for,
how it works, common side effects, standard precautions). Medicines without
a seeded entry simply show no info section rather than a broken one.

This content is general and educational, not personalized dosing advice,
and both the API response and the UI attach the same disclaimer wherever
it's shown. To add info for more medicines, insert a row into
`medicine_info` (see the seed data function in `src/db.js` for the exact
shape) \u2014 there's no admin-UI form for this yet, so it's SQL/seed-data only
for now, same caveat as the product-variant feature above.

## Refill reminders (real, not a placeholder)

Reminders are a genuine feature backed by their own database table and API
\u2014 not a button that just shows a toast. From any medicine's detail page
("Set a refill reminder") or the Profile \u2192 Refill Reminders tab, you can
create a reminder with a time, optional dosage note, and repeat pattern
(daily / weekdays / weekends), toggle it active/inactive, or delete it.

While the app is open in a browser tab, it polls `GET
/api/reminders/due-now` once a minute and shows an in-app notification for
anything due, with a "Got it" dismiss button; each reminder is marked as
fired for the day so it won't repeat until its next scheduled occurrence.

**Important limitation to know about:** this only works while the Tabiyat
tab is open. It is *not* a push notification \u2014 closing the browser tab (or
the app, if packaged as a PWA/TWA) means reminders won't fire. Real
"notify me even when the app is closed" push notifications need:
1. The **Push API + a Service Worker** (`public/sw.js` already exists as a
   foundation) with a `push` event listener
2. A **push subscription**, saved server-side per user
3. A backend trigger \u2014 e.g. a cron job checking due reminders and calling
   the Web Push protocol (or Firebase Cloud Messaging on Android) to
   actually wake the browser/device
That's a meaningfully bigger lift (a scheduler process, VAPID keys, and a
push service integration) than the in-app version here, and was out of
scope for this pass \u2014 flagging it clearly rather than pretending the
current polling approach is equivalent.

## The medicine catalog

There are 107 medicines across 13 categories (103 distinct products, plus 4
extra catalog rows for Horlicks Diabetes Plus's size/flavor variants \u2014 see
"Product detail page" above), including many real, widely
recognized Indian brand names (Dolo 650, Crocin Advance, Combiflam, Augmentin
625 Duo, Becosules, Shelcal 500, and so on) with their real manufacturers and
realistic current MRPs, alongside generic-style entries. This is for catalog
realism in a demo/prototype — it isn't tens of thousands of SKUs (1mg's real
catalog), and actually selling these brands for real would require your
business to have a genuine distribution relationship with those manufacturers
and a real pharmacy licence, same as any physical pharmacy. Add more via
`src/db.js` (the seed data) or live through the admin dashboard's **Medicines
tab \u2192 "+ Add medicine manually"** \u2014 a full form (name, brand/manufacturer,
salt, pack, category, MRP, price, stock, Rx toggle, and an optional generic-
alternative pairing). IDs are auto-generated server-side, and the backend
validates that the category exists and the selling price never exceeds MRP.

The same pattern — a table plus a collapsible "+ Add ... manually" form with
matching backend validation and auto-generated IDs — also exists for the
admin dashboard's **Lab Tests**, **Doctors**, and **Coupons** tabs, so you
can grow the whole catalog (not just medicines) without touching `src/db.js`
at all if you don't want to.

## What's still a demo simplification

To keep this honest about its limits:
- The order status "advance" endpoint is a stand-in for real warehouse/lab/
  courier integrations — a real deployment would update order status from
  those systems instead.
- The SMS OTP and Razorpay payment flows work for real once you add your
  own provider keys, but ship with safe mock fallbacks so the app runs
  out of the box without any third-party account.
- There's no inventory/stock decrement logic, refund handling, or
  multi-pharmacy/multi-warehouse routing — all reasonable next steps once
  the core flow is validated.
