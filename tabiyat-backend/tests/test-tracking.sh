#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
rm -f data/tabiyat.db data/tabiyat.db-*
node src/server.js > /tmp/tracking_server.log 2>&1 &
SERVER_PID=$!
sleep 1.5
BASE=http://localhost:4000

OTP=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9555512345"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
TOKEN=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9555512345\",\"code\":\"$OTP\",\"name\":\"Track Test\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")

echo "== Book a lab test (trip should start immediately) =="
curl -s -X POST $BASE/api/orders/book-lab -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"labTestId":"l5","date":"Today","time":"9-11 AM","address":"Test Home"}' > /tmp/lab_order.json
LAB_CODE=$(python3 -c "import json; print(json.load(open('/tmp/lab_order.json'))['id'])")
echo "order: $LAB_CODE"

echo "== Tracking state right after booking (should be enroute, phase + agent) =="
curl -s $BASE/api/orders/$LAB_CODE/tracking -H "Authorization: Bearer $TOKEN" > /tmp/track1.json
python3 -c "
import json
t = json.load(open('/tmp/track1.json'))
print(json.dumps(t, indent=2))
assert t['available'] == True
assert t['phase'] == 'enroute'
assert 'agent' in t and 'current' in t and 'progressPct' in t and 'etaMinutes' in t
print('LAB TRACKING SHAPE OK')
"

sleep 2

echo "== Tracking state 2s later (progress should have advanced) =="
curl -s $BASE/api/orders/$LAB_CODE/tracking -H "Authorization: Bearer $TOKEN" > /tmp/track2.json
python3 -c "
import json
t1 = json.load(open('/tmp/track1.json'))
t2 = json.load(open('/tmp/track2.json'))
print('progress1:', t1['progressPct'], 'progress2:', t2['progressPct'])
assert t2['progressPct'] >= t1['progressPct']
print('PROGRESS ADVANCES OK')
"

echo "== Order a medicine (med trip should NOT start yet \u2014 status=0) =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m1","qty":1}' > /dev/null
curl -s -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"Test Home","paymentMethod":"UPI"}' > /tmp/med_order.json
MED_CODE=$(python3 -c "import json; print(json.load(open('/tmp/med_order.json'))['id'])")
echo "order: $MED_CODE"

curl -s $BASE/api/orders/$MED_CODE/tracking -H "Authorization: Bearer $TOKEN" > /tmp/track3.json
python3 -c "
import json
t = json.load(open('/tmp/track3.json'))
print(json.dumps(t, indent=2))
assert t['phase'] == 'not_started', t
print('MED TRIP CORRECTLY NOT STARTED YET')
"

echo "== Advance med order to status 2 (Shipped) \u2014 trip should now start =="
curl -s -X POST $BASE/api/orders/$MED_CODE/advance -H "Authorization: Bearer $TOKEN" > /dev/null
curl -s -X POST $BASE/api/orders/$MED_CODE/advance -H "Authorization: Bearer $TOKEN" > /tmp/med_status2.json
python3 -c "
import json
o = json.load(open('/tmp/med_status2.json'))
print('status now:', o['status'], o['statusLabel'])
assert o['status'] == 2
"
curl -s $BASE/api/orders/$MED_CODE/tracking -H "Authorization: Bearer $TOKEN" > /tmp/track4.json
python3 -c "
import json
t = json.load(open('/tmp/track4.json'))
print(json.dumps(t, indent=2))
assert t['phase'] == 'enroute', t
print('MED TRIP STARTED AT SHIPPED STATUS - OK')
"

echo "== Advance to Delivered (status 3) \u2014 map must NOT teleport, stays time-accurate =="
curl -s -X POST $BASE/api/orders/$MED_CODE/advance -H "Authorization: Bearer $TOKEN" > /dev/null
curl -s $BASE/api/orders/$MED_CODE/tracking -H "Authorization: Bearer $TOKEN" > /tmp/track5.json
python3 -c "
import json
t = json.load(open('/tmp/track5.json'))
print(json.dumps(t, indent=2))
assert t['phase'] == 'enroute', f\"BUG: map teleported to arrived despite ~0s real elapsed time: {t}\"
assert t['progressPct'] < 5, f\"BUG: progress jumped ahead of real elapsed time: {t}\"
print('MAP CORRECTLY DID NOT TELEPORT ON STATUS OVERRIDE - OK')
"

echo "== Book a doctor consult \u2014 tracking should be unavailable (no physical trip) =="
curl -s -X POST $BASE/api/orders/book-doctor -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"doctorId":"d1","mode":"Video call","slot":"5:00 PM"}' > /tmp/consult_order.json
CONSULT_CODE=$(python3 -c "import json; print(json.load(open('/tmp/consult_order.json'))['id'])")
curl -s $BASE/api/orders/$CONSULT_CODE/tracking -H "Authorization: Bearer $TOKEN" > /tmp/track6.json
python3 -c "
import json
t = json.load(open('/tmp/track6.json'))
print(t)
assert t['available'] == False
print('CONSULT TRACKING CORRECTLY UNAVAILABLE')
"

kill $SERVER_PID 2>/dev/null || true
echo "=== ALL TRACKING TESTS PASSED ==="
