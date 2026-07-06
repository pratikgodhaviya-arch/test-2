#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
rm -f data/tabiyat.db data/tabiyat.db-*
node src/server.js > /tmp/server5.log 2>&1 &
SERVER_PID=$!
sleep 1.5
BASE=http://localhost:4000

echo "== Simulate loadCatalog() Promise.all =="
for ep in categories medicines labtests specialties doctors coupons articles; do
  CODE=$(curl -s -o /dev/null -w "%{http_code}" $BASE/api/$ep)
  echo "$ep -> $CODE"
done

echo "== Simulate frontend login flow =="
OTP=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9001122334"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
LOGIN=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9001122334\",\"code\":\"$OTP\",\"name\":\"Test User\"}")
TOKEN=$(echo "$LOGIN" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
echo "Login OK, token acquired"

echo "== afterLogin(): refreshProfile + refreshPrescriptions + cart =="
curl -s $BASE/api/profile -H "Authorization: Bearer $TOKEN" > /tmp/profile.json
python3 -c "import json; p=json.load(open('/tmp/profile.json')); print('profile fields:', sorted(p.keys()))"
curl -s $BASE/api/prescriptions -H "Authorization: Bearer $TOKEN" > /tmp/rx.json
python3 -c "import json; print('prescriptions:', json.load(open('/tmp/rx.json')))"
curl -s $BASE/api/cart -H "Authorization: Bearer $TOKEN" > /tmp/cart.json
python3 -c "import json; print('cart:', json.load(open('/tmp/cart.json')))"

echo "== addToCart('m13') then renderCart's cartItemRef fields check =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m13","qty":2}' > /tmp/cart2.json
python3 -c "
import json
items = json.load(open('/tmp/cart2.json'))
for it in items:
    assert 'id' in it and 'name' in it and 'price' in it and 'mrp' in it and 'rx' in it and 'qty' in it, it
print('cart item shape OK:', items)
"

echo "== applyCoupon equivalent: validate FREEDEL on small cart =="
curl -s -X POST $BASE/api/coupons/validate -H "Content-Type: application/json" -d '{"code":"FREEDEL","orderAmount":216}'
echo ""

echo "== checkout (no Rx items, should succeed) =="
curl -s -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"Test Lane 1","paymentMethod":"UPI"}' > /tmp/order.json
python3 -c "
import json
o = json.load(open('/tmp/order.json'))
for f in ['id','type','title','amount','status','statusLabel','stages','meta','paymentMethod','paymentStatus','createdAt']:
    assert f in o, f'MISSING FIELD: {f}'
print('order shape OK:', o)
"
ORDER_CODE=$(python3 -c "import json; print(json.load(open('/tmp/order.json'))['id'])")

echo "== renderOrders() equivalent: GET /api/orders =="
curl -s $BASE/api/orders -H "Authorization: Bearer $TOKEN" > /tmp/orders.json
python3 -c "
import json
orders = json.load(open('/tmp/orders.json'))
print(len(orders), 'orders')
for o in orders:
    assert 'stages' in o and 'statusLabel' in o and 'createdAt' in o, o
print('all orders have expected shape')
"

echo "== simulateProgress equivalent: advance order 3x =="
for i in 1 2 3; do
  curl -s -X POST $BASE/api/orders/$ORDER_CODE/advance -H "Authorization: Bearer $TOKEN" | python3 -c "import json,sys; d=json.load(sys.stdin); print('status now:', d['status'], d['statusLabel'])"
done

kill $SERVER_PID 2>/dev/null || true
echo "=== INTEGRATION SHAPE TEST COMPLETE ==="
