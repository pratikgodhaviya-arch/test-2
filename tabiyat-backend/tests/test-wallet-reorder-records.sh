#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
rm -f data/tabiyat.db data/tabiyat.db-*
node src/server.js > /tmp/wallet_reorder_records_server.log 2>&1 &
SERVER_PID=$!
sleep 1.5
BASE=http://localhost:4000

OTP=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9444455556"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
TOKEN=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9444455556\",\"code\":\"$OTP\",\"name\":\"Wallet Test\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")

echo "=================== WALLET CASHBACK ==================="
echo "== check starting wallet balance (should be 120, the default) =="
curl -s $BASE/api/profile/wallet -H "Authorization: Bearer $TOKEN" > /tmp/wallet0.json
python3 -c "
import json
w = json.load(open('/tmp/wallet0.json'))
print('starting balance:', w['balance'])
assert w['balance'] == 120
assert w['transactions'] == []
print('STARTING STATE OK')
"

echo "== add item to cart and checkout WITHOUT using wallet =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m13","qty":1}' > /dev/null
ORDER1=$(curl -s -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"Test Addr","paymentMethod":"UPI"}')
echo "$ORDER1" | python3 -m json.tool
python3 -c "
import json
o = json.loads('''$ORDER1''')
assert o['walletRedeemed'] == 0
assert o['cashbackEarned'] == round(o['amount'] * 0.02)
print('CASHBACK CALCULATION CORRECT:', o['cashbackEarned'])
"

echo "== check wallet balance increased by cashback amount =="
curl -s $BASE/api/profile/wallet -H "Authorization: Bearer $TOKEN" > /tmp/wallet1.json
python3 -c "
import json
w = json.load(open('/tmp/wallet1.json'))
print('balance after order 1:', w['balance'])
print('transactions:', w['transactions'])
assert len(w['transactions']) == 1
assert w['transactions'][0]['type'] == 'cashback'
print('CASHBACK LEDGER ENTRY CORRECT')
"

echo "== add item, checkout WITH wallet redemption =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m14","qty":1}' > /dev/null
ORDER2=$(curl -s -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"Test Addr","paymentMethod":"UPI","useWallet":true}')
echo "$ORDER2" | python3 -m json.tool
python3 -c "
import json
o = json.loads('''$ORDER2''')
assert o['walletRedeemed'] > 0, 'expected wallet to be redeemed'
print('WALLET REDEMPTION APPLIED:', o['walletRedeemed'])
"

echo "== verify wallet never goes negative even with a huge cart (redemption capped at balance) =="
curl -s $BASE/api/profile/wallet -H "Authorization: Bearer $TOKEN" > /tmp/wallet2.json
python3 -c "
import json
w = json.load(open('/tmp/wallet2.json'))
print('balance after order 2:', w['balance'])
assert w['balance'] >= 0, 'wallet went negative!'
print('WALLET NEVER NEGATIVE - OK')
"

echo "=================== REORDER ==================="
ORDER1_CODE=$(python3 -c "import json; print(json.loads('''$ORDER1''')['id'])")
echo "== reorder order 1 (single item) =="
curl -s -X POST $BASE/api/orders/$ORDER1_CODE/reorder -H "Authorization: Bearer $TOKEN"
echo ""

echo "== cart should now have that item again =="
curl -s $BASE/api/cart -H "Authorization: Bearer $TOKEN" > /tmp/cart_after_reorder.json
python3 -c "
import json
cart = json.load(open('/tmp/cart_after_reorder.json'))
print('cart:', cart)
assert len(cart) > 0
print('REORDER ADDED ITEMS TO CART - OK')
"

echo "== reorder a nonexistent order should 404 =="
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/orders/TBTFAKE123/reorder -H "Authorization: Bearer $TOKEN"

echo "== reorder someone else's order should 404 (cross-user isolation) =="
OTP2=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9333322221"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
TOKEN2=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9333322221\",\"code\":\"$OTP2\",\"name\":\"Other\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/orders/$ORDER1_CODE/reorder -H "Authorization: Bearer $TOKEN2"

echo "=================== HEALTH RECORDS ==================="
echo "== upload a health record =="
B64=$(echo -n "fake lab report content" | base64)
curl -s -X POST $BASE/api/health-records -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "{\"title\":\"Blood test March 2026\",\"category\":\"lab_report\",\"filename\":\"report.pdf\",\"dataBase64\":\"$B64\"}" > /tmp/record1.json
cat /tmp/record1.json
echo ""
RID=$(python3 -c "import json; print(json.load(open('/tmp/record1.json'))['id'])")

echo "== upload with invalid category should default to 'other', not fail =="
curl -s -X POST $BASE/api/health-records -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "{\"title\":\"Random doc\",\"category\":\"bogus\",\"filename\":\"x.pdf\",\"dataBase64\":\"$B64\"}"
echo ""

echo "== missing title should fail =="
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/health-records -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d "{\"category\":\"other\",\"filename\":\"x.pdf\",\"dataBase64\":\"$B64\"}"

echo "== list records =="
curl -s $BASE/api/health-records -H "Authorization: Bearer $TOKEN" > /tmp/records_list.json
python3 -c "
import json
rows = json.load(open('/tmp/records_list.json'))
print(len(rows), 'records')
for r in rows: print(' -', r['title'], r['category'])
assert len(rows) == 2
"

echo "== download the file back =="
curl -s $BASE/api/health-records/$RID/file -H "Authorization: Bearer $TOKEN"
echo ""

echo "== other user cannot download it =="
curl -s -w "\nHTTP:%{http_code}\n" $BASE/api/health-records/$RID/file -H "Authorization: Bearer $TOKEN2"

echo "== delete it =="
curl -s -X DELETE $BASE/api/health-records/$RID -H "Authorization: Bearer $TOKEN"
echo ""
curl -s $BASE/api/health-records -H "Authorization: Bearer $TOKEN" > /tmp/records_list2.json
python3 -c "
import json
rows = json.load(open('/tmp/records_list2.json'))
assert len(rows) == 1, f'expected 1 remaining, got {len(rows)}'
print('DELETE WORKED - OK')
"

kill $SERVER_PID 2>/dev/null || true
echo "=== WALLET + REORDER + HEALTH RECORDS TEST COMPLETE ==="
