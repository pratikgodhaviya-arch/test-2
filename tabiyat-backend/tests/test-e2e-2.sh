#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
rm -f data/tabiyat.db data/tabiyat.db-*
node src/server.js > /tmp/server2.log 2>&1 &
SERVER_PID=$!
sleep 1.5
BASE=http://localhost:4000

OTP=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9123456789"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
TOKEN=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9123456789\",\"code\":\"$OTP\",\"name\":\"Priya Singh\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")

echo "== toggle Plus ON =="
curl -s -X POST $BASE/api/profile/plus/toggle -H "Authorization: Bearer $TOKEN"; echo ""

echo "== add 3x m13 (Vitamin D, price 108, no rx) =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m13","qty":3}'; echo ""

echo "== checkout with Plus active (subtotal=324, plus 5% off, delivery 49 since <499) =="
ORDER=$(curl -s -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"Test Address","paymentMethod":"UPI"}')
echo "$ORDER"
CODE=$(echo "$ORDER" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")

echo "== GET order by code =="
curl -s $BASE/api/orders/$CODE -H "Authorization: Bearer $TOKEN"; echo ""

echo "== cart update qty via PUT (add m1 then set qty=5) =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m1","qty":1}' > /dev/null
curl -s -X PUT $BASE/api/cart/m1 -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"qty":5}'; echo ""

echo "== cart remove via DELETE =="
curl -s -X DELETE $BASE/api/cart/m1 -H "Authorization: Bearer $TOKEN"; echo ""

echo "== upload prescription then download it back =="
B64=$(echo -n "fake prescription content" | base64)
RX=$(curl -s -X POST $BASE/api/prescriptions -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "{\"filename\":\"test.txt\",\"dataBase64\":\"$B64\"}")
echo "$RX"
RXID=$(echo "$RX" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
echo "-- downloaded file content --"
curl -s $BASE/api/prescriptions/$RXID/file -H "Authorization: Bearer $TOKEN"
echo ""

echo "== family member add/remove =="
FAM=$(curl -s -X POST $BASE/api/profile/family -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"name":"Anaya Singh","relation":"Daughter","age":8}')
echo "$FAM"
FAMID=$(echo "$FAM" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
curl -s -X DELETE $BASE/api/profile/family/$FAMID -H "Authorization: Bearer $TOKEN"; echo ""

kill $SERVER_PID 2>/dev/null || true
echo "=== SUPPLEMENTARY TEST COMPLETE ==="
