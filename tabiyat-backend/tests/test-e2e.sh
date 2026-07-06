#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
rm -f data/tabiyat.db data/tabiyat.db-*
node src/server.js > /tmp/server.log 2>&1 &
SERVER_PID=$!
sleep 1.5
BASE=http://localhost:4000

echo "== request OTP =="
OTP_RESP=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9876543210"}')
echo "$OTP_RESP"
OTP=$(echo "$OTP_RESP" | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")

echo "== verify OTP =="
AUTH_RESP=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9876543210\",\"code\":\"$OTP\",\"name\":\"Rahul Sharma\"}")
echo "$AUTH_RESP"
TOKEN=$(echo "$AUTH_RESP" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
echo "TOKEN (first 20 chars): ${TOKEN:0:20}..."

echo "== GET /api/auth/me =="
curl -s $BASE/api/auth/me -H "Authorization: Bearer $TOKEN"; echo ""

echo "== add OTC medicine m1 qty 2 =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m1","qty":2}'; echo ""

echo "== add Rx medicine m9 qty 1 =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m9","qty":1}'; echo ""

echo "== GET cart =="
curl -s $BASE/api/cart -H "Authorization: Bearer $TOKEN"; echo ""

echo "== checkout WITHOUT prescription -> expect 400 PRESCRIPTION_REQUIRED =="
curl -s -w "\nHTTP_STATUS:%{http_code}\n" -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"221B Baker Street, Mumbai 400001","paymentMethod":"UPI"}'

echo "== upload a (fake) prescription =="
B64=$(echo -n "this is a fake prescription image for testing" | base64)
curl -s -X POST $BASE/api/prescriptions -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "{\"filename\":\"rx1.jpg\",\"dataBase64\":\"$B64\"}"; echo ""

echo "== checkout again WITH prescription -> expect 201 =="
CHECKOUT_RESP=$(curl -s -w "\nHTTP_STATUS:%{http_code}" -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"221B Baker Street, Mumbai 400001","paymentMethod":"UPI","couponCode":"TABIYAT100"}')
echo "$CHECKOUT_RESP"

echo "== book a lab test =="
curl -s -X POST $BASE/api/orders/book-lab -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"labTestId":"l3","date":"2026-07-01","time":"9:00 AM - 11:00 AM","address":"221B Baker Street"}'; echo ""

echo "== book a doctor consult =="
DOC_RESP=$(curl -s -X POST $BASE/api/orders/book-doctor -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"doctorId":"d2","mode":"Video call","slot":"6:00 PM","note":"skin rash on arm"}')
echo "$DOC_RESP"

echo "== get order history =="
curl -s $BASE/api/orders -H "Authorization: Bearer $TOKEN"; echo ""

echo "== advance the doctor order status =="
ORDER_CODE=$(echo "$DOC_RESP" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
curl -s -X POST $BASE/api/orders/$ORDER_CODE/advance -H "Authorization: Bearer $TOKEN"; echo ""

echo "== profile overview =="
curl -s $BASE/api/profile -H "Authorization: Bearer $TOKEN"; echo ""

echo "== add address =="
curl -s -X POST $BASE/api/profile/addresses -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"line":"42 MG Road, Bangalore 560001"}'; echo ""

echo "== toggle Plus membership =="
curl -s -X POST $BASE/api/profile/plus/toggle -H "Authorization: Bearer $TOKEN"; echo ""

echo "=================== ADMIN FLOW ==================="
echo "== admin login (wrong password -> 401) =="
curl -s -w "\nHTTP_STATUS:%{http_code}\n" -X POST $BASE/api/auth/admin-login -H "Content-Type: application/json" -d '{"username":"admin","password":"wrong"}'

echo "== admin login (correct) =="
ADMIN_RESP=$(curl -s -X POST $BASE/api/auth/admin-login -H "Content-Type: application/json" -d '{"username":"admin","password":"ChangeMe123!"}')
echo "$ADMIN_RESP"
ADMIN_TOKEN=$(echo "$ADMIN_RESP" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")

echo "== admin stats =="
curl -s $BASE/api/admin/stats -H "Authorization: Bearer $ADMIN_TOKEN"; echo ""

echo "== admin: list all orders =="
curl -s $BASE/api/admin/orders -H "Authorization: Bearer $ADMIN_TOKEN" | python3 -c "import json,sys;d=json.load(sys.stdin);print(len(d),'orders');[print(o['order_code'],o['type'],o['amount'],o['status']) for o in d]"

echo "== admin: list pending prescriptions =="
curl -s $BASE/api/admin/prescriptions -H "Authorization: Bearer $ADMIN_TOKEN"; echo ""

echo "== admin: verify prescription id 1 =="
curl -s -X PUT $BASE/api/admin/prescriptions/1/verify -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"status":"Verified"}'; echo ""

echo "== customer (non-admin) tries admin endpoint -> expect 403 =="
curl -s -w "\nHTTP_STATUS:%{http_code}\n" $BASE/api/admin/stats -H "Authorization: Bearer $TOKEN"

echo "== payments: create mock razorpay order (no keys configured) =="
curl -s -X POST $BASE/api/payments/razorpay/create-order -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"amount":499}'; echo ""

echo "== 404 route =="
curl -s -w "\nHTTP_STATUS:%{http_code}\n" $BASE/api/nonexistent

kill $SERVER_PID 2>/dev/null || true
echo "=================== TEST RUN COMPLETE ==================="
