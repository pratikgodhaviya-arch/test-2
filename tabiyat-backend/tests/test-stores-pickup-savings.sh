#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
rm -f data/tabiyat.db data/tabiyat.db-*
node src/server.js > /tmp/stores_pickup_savings_server.log 2>&1 &
SERVER_PID=$!
sleep 1.5
BASE=http://localhost:4000

OTP=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9223344551"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
TOKEN=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9223344551\",\"code\":\"$OTP\",\"name\":\"Store Test\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
ADMIN_TOKEN=$(curl -s -X POST $BASE/api/auth/admin-login -H "Content-Type: application/json" -d '{"username":"admin","password":"ChangeMe123!"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")

echo "=================== STORE LOCATOR ==================="
echo "== list all stores (no reference point) =="
curl -s $BASE/api/stores > /tmp/stores_all.json
python3 -c "
import json
rows = json.load(open('/tmp/stores_all.json'))
print(len(rows), 'stores')
for s in rows: print(' -', s['name'], s['city'], 'distanceKm:', s['distanceKm'])
assert len(rows) == 5
assert all(s['distanceKm'] is None for s in rows)
print('NO-REFERENCE LISTING OK')
"

echo "== list stores near Gondal anchor \u2014 should be sorted by distance =="
curl -s "$BASE/api/stores?lat=21.9624&lng=70.8029" > /tmp/stores_near.json
python3 -c "
import json
rows = json.load(open('/tmp/stores_near.json'))
dists = [s['distanceKm'] for s in rows]
print('distances:', dists)
assert dists == sorted(dists), 'not sorted by distance'
assert rows[0]['name'] == 'Tabiyat Pharmacy - Gondal Main Road', 'closest store should be the one AT the anchor coords'
assert rows[0]['distanceKm'] == 0.0
print('DISTANCE SORTING CORRECT')
"

echo "== get single store detail =="
curl -s $BASE/api/stores/1
echo ""

echo "== nonexistent store should 404 =="
curl -s -w "\nHTTP:%{http_code}\n" $BASE/api/stores/9999

echo "=================== PICKUP CHECKOUT ==================="
echo "== checkout with pickup mode, no storeId \u2014 should fail =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m1","qty":2}' > /dev/null
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"deliveryMode":"pickup","paymentMethod":"UPI"}'

echo "== checkout with pickup mode + valid store \u2014 should succeed, no delivery fee =="
PICKUP_ORDER=$(curl -s -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"deliveryMode":"pickup","storeId":1,"paymentMethod":"UPI"}')
echo "$PICKUP_ORDER" | python3 -m json.tool
python3 -c "
import json
o = json.loads('''$PICKUP_ORDER''')
assert o['deliveryMode'] == 'pickup'
assert o['stages'] == ['Placed', 'Ready for Pickup', 'Picked Up'], f\"unexpected stages: {o['stages']}\"
assert 'Pickup at Tabiyat Pharmacy' in o['meta']
# Paracetamol m1 price 32 x qty2 = 64, well under 499, so home delivery would add \u20b949 \u2014
# for pickup that fee must NOT be charged.
assert o['amount'] == 64 + round(64*0.02*0), o['amount']  # no delivery fee, no discount applied here
print('PICKUP ORDER FIELDS CORRECT, amount (no delivery fee):', o['amount'])
"
PICKUP_CODE=$(python3 -c "import json; print(json.loads('''$PICKUP_ORDER''')['id'])")

echo "== tracking should be unavailable for a pickup order =="
curl -s "$BASE/api/orders/$PICKUP_CODE/tracking" -H "Authorization: Bearer $TOKEN"
echo ""

echo "== advance pickup order through its 3 stages (not 4) =="
curl -s -X POST $BASE/api/orders/$PICKUP_CODE/advance -H "Authorization: Bearer $TOKEN" > /tmp/pickup_adv1.json
python3 -c "
import json
o = json.load(open('/tmp/pickup_adv1.json'))
assert o['statusLabel'] == 'Ready for Pickup', o
print('ADVANCE 1 OK:', o['statusLabel'])
"
curl -s -X POST $BASE/api/orders/$PICKUP_CODE/advance -H "Authorization: Bearer $TOKEN" > /tmp/pickup_adv2.json
python3 -c "
import json
o = json.load(open('/tmp/pickup_adv2.json'))
assert o['statusLabel'] == 'Picked Up', o
print('ADVANCE 2 OK (final stage):', o['statusLabel'])
"
echo "== advancing beyond the final stage should stay capped, not error or go out of bounds =="
curl -s -X POST $BASE/api/orders/$PICKUP_CODE/advance -H "Authorization: Bearer $TOKEN" > /tmp/pickup_adv3.json
python3 -c "
import json
o = json.load(open('/tmp/pickup_adv3.json'))
assert o['statusLabel'] == 'Picked Up', o
print('CAPPED AT FINAL STAGE - OK')
"

echo "== admin cannot set pickup order status beyond index 2 =="
curl -s -w "\nHTTP:%{http_code}\n" -X PUT $BASE/api/admin/orders/$PICKUP_CODE/status -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"status":3}'

echo "== a regular home-delivery order still works exactly as before (regression check) =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m2","qty":1}' > /dev/null
DELIVERY_ORDER=$(curl -s -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"123 Test St","paymentMethod":"UPI"}')
python3 -c "
import json
o = json.loads('''$DELIVERY_ORDER''')
assert o['deliveryMode'] == 'delivery'
assert o['stages'] == ['Placed', 'Packed', 'Shipped', 'Delivered']
print('REGULAR DELIVERY ORDER STILL WORKS - OK')
"
DELIVERY_CODE=$(python3 -c "import json; print(json.loads('''$DELIVERY_ORDER''')['id'])")
curl -s "$BASE/api/orders/$DELIVERY_CODE/tracking" -H "Authorization: Bearer $TOKEN" > /tmp/delivery_track.json
python3 -c "
import json
t = json.load(open('/tmp/delivery_track.json'))
assert t['available'] == True, 'home delivery order should still have tracking available'
print('HOME DELIVERY TRACKING STILL AVAILABLE - OK')
"

echo "=================== GENERIC SAVINGS HUB ==================="
echo "== fetch generic savings list, sorted by savings % descending =="
curl -s $BASE/api/generic-savings > /tmp/savings.json
python3 -c "
import json
rows = json.load(open('/tmp/savings.json'))
print(len(rows), 'medicines with generic alternatives')
for r in rows[:5]: print(' -', r['name'], f\"{r['savingsPct']}% off -> {r['substituteName']}\")
pcts = [r['savingsPct'] for r in rows]
assert pcts == sorted(pcts, reverse=True), 'not sorted descending by savings %'
assert len(rows) > 0
print('GENERIC SAVINGS SORTING CORRECT')
"

kill $SERVER_PID 2>/dev/null || true
echo "=== STORES + PICKUP + GENERIC SAVINGS TEST COMPLETE ==="
