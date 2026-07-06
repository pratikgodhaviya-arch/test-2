#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
rm -f data/tabiyat.db data/tabiyat.db-*
node src/server.js > /tmp/cancel_return_invoice_server.log 2>&1 &
SERVER_PID=$!
sleep 1.5
BASE=http://localhost:4000

OTP=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9556677889"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
TOKEN=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9556677889\",\"code\":\"$OTP\",\"name\":\"Cancel Test\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
ADMIN_TOKEN=$(curl -s -X POST $BASE/api/auth/admin-login -H "Content-Type: application/json" -d '{"username":"admin","password":"ChangeMe123!"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")

echo "=================== CANCELLATION ==================="
echo "== place a medicine order (status 0 = Placed, cancellable) =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m1","qty":2}' > /dev/null
ORDER=$(curl -s -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"Test Addr","paymentMethod":"UPI"}')
CODE=$(echo "$ORDER" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
AMOUNT=$(echo "$ORDER" | python3 -c "import json,sys;print(json.load(sys.stdin)['amount'])")
echo "order $CODE, amount $AMOUNT"

echo "== check wallet balance before cancel =="
curl -s $BASE/api/profile/wallet -H "Authorization: Bearer $TOKEN" > /tmp/wallet_before_cancel.json
BAL_BEFORE=$(python3 -c "import json; print(json.load(open('/tmp/wallet_before_cancel.json'))['balance'])")
echo "balance before cancel: $BAL_BEFORE"

echo "== cancel it (still at status 0, well before cutoff of 2) =="
CANCEL_RESP=$(curl -s -X POST $BASE/api/orders/$CODE/cancel -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"reason":"Changed my mind"}')
echo "$CANCEL_RESP"
python3 -c "
import json
r = json.loads('''$CANCEL_RESP''')
assert r['cancelled'] == True
assert r['refundAmount'] == $AMOUNT, f\"expected refund {$AMOUNT}, got {r['refundAmount']}\"
print('CANCEL REFUND AMOUNT CORRECT')
"

echo "== verify wallet balance increased by the refund (minus any cashback clawback) =="
curl -s $BASE/api/profile/wallet -H "Authorization: Bearer $TOKEN" > /tmp/wallet_after_cancel.json
python3 -c "
import json
w = json.load(open('/tmp/wallet_after_cancel.json'))
print('balance after cancel:', w['balance'])
print('transactions:', json.dumps(w['transactions'], indent=2))
assert w['balance'] > $BAL_BEFORE, 'wallet should have increased after refund'
types = [t['type'] for t in w['transactions']]
assert 'refund' in types
print('WALLET REFUND LEDGER CORRECT')
"

echo "== order should now show orderState=cancelled =="
curl -s $BASE/api/orders/$CODE -H "Authorization: Bearer $TOKEN" | python3 -c "
import json,sys
o = json.load(sys.stdin)
assert o['orderState'] == 'cancelled', o
assert o['cancelReason'] == 'Changed my mind'
print('ORDER STATE CORRECT:', o['orderState'])
"

echo "== cancelling an already-cancelled order should fail =="
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/orders/$CODE/cancel -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"reason":"again"}'

echo "== place another order, advance it PAST the cancel cutoff, then verify cancel is refused =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m2","qty":1}' > /dev/null
ORDER2=$(curl -s -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"Test Addr","paymentMethod":"UPI"}')
CODE2=$(echo "$ORDER2" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
curl -s -X POST $BASE/api/orders/$CODE2/advance -H "Authorization: Bearer $TOKEN" > /dev/null  # -> Packed (1)
curl -s -X POST $BASE/api/orders/$CODE2/advance -H "Authorization: Bearer $TOKEN" > /dev/null  # -> Shipped (2) = cutoff, no longer cancellable
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/orders/$CODE2/cancel -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"reason":"too late"}'

echo "=================== RETURNS ==================="
echo "== advance order2 to fully Delivered (status 3) =="
curl -s -X POST $BASE/api/orders/$CODE2/advance -H "Authorization: Bearer $TOKEN" > /tmp/order2_final.json
python3 -c "
import json
o = json.load(open('/tmp/order2_final.json'))
assert o['statusLabel'] == 'Delivered', o
print('ORDER 2 NOW DELIVERED')
"

echo "== requesting a return without a reason should fail =="
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/orders/$CODE2/return -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'

echo "== request a return with a reason \u2014 should succeed (within 7-day window, fully delivered) =="
curl -s -X POST $BASE/api/orders/$CODE2/return -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"reason":"Wrong item received"}'
echo ""

echo "== order should now show orderState=return_requested =="
curl -s $BASE/api/orders/$CODE2 -H "Authorization: Bearer $TOKEN" | python3 -c "
import json,sys
o = json.load(sys.stdin)
assert o['orderState'] == 'return_requested', o
print('RETURN REQUEST STATE CORRECT')
"

echo "== a second return request while one is pending should fail =="
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/orders/$CODE2/return -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"reason":"again"}'

echo "== admin approves the return \u2014 should refund to wallet =="
curl -s $BASE/api/profile/wallet -H "Authorization: Bearer $TOKEN" > /tmp/wallet_before_return.json
BAL_BEFORE_RETURN=$(python3 -c "import json; print(json.load(open('/tmp/wallet_before_return.json'))['balance'])")
APPROVE_RESP=$(curl -s -X PUT $BASE/api/admin/orders/$CODE2/return-decision -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"approve":true}')
echo "$APPROVE_RESP"
python3 -c "
import json
r = json.loads('''$APPROVE_RESP''')
assert r['approved'] == True
assert r['refundAmount'] > 0
print('RETURN APPROVAL REFUND:', r['refundAmount'])
"
curl -s $BASE/api/profile/wallet -H "Authorization: Bearer $TOKEN" > /tmp/wallet_after_return.json
python3 -c "
import json
w = json.load(open('/tmp/wallet_after_return.json'))
print('balance after return approval:', w['balance'])
assert w['balance'] > $BAL_BEFORE_RETURN
print('RETURN REFUND CREDITED TO WALLET - OK')
"

echo "== approving/rejecting a return that no longer exists (already returned) should fail =="
curl -s -w "\nHTTP:%{http_code}\n" -X PUT $BASE/api/admin/orders/$CODE2/return-decision -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"approve":true}'

echo "== test return REJECTION path on a fresh order =="
curl -s -X POST $BASE/api/cart -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m3","qty":1}' > /dev/null
ORDER3=$(curl -s -X POST $BASE/api/orders/checkout -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"address":"Test Addr","paymentMethod":"UPI"}')
CODE3=$(echo "$ORDER3" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
curl -s -X POST $BASE/api/orders/$CODE3/advance -H "Authorization: Bearer $TOKEN" > /dev/null
curl -s -X POST $BASE/api/orders/$CODE3/advance -H "Authorization: Bearer $TOKEN" > /dev/null
curl -s -X POST $BASE/api/orders/$CODE3/advance -H "Authorization: Bearer $TOKEN" > /dev/null
curl -s -X POST $BASE/api/orders/$CODE3/return -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"reason":"test rejection"}' > /dev/null
REJECT_RESP=$(curl -s -X PUT $BASE/api/admin/orders/$CODE3/return-decision -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"approve":false}')
echo "$REJECT_RESP"
curl -s $BASE/api/orders/$CODE3 -H "Authorization: Bearer $TOKEN" | python3 -c "
import json,sys
o = json.load(sys.stdin)
assert o['orderState'] == 'return_rejected', o
print('RETURN REJECTION STATE CORRECT')
"

echo "=================== INVOICE ==================="
echo "== fetch invoice with a valid token query param =="
curl -s "$BASE/api/orders/$CODE2/invoice?token=$TOKEN" -o /tmp/invoice.html
grep -q "Tabiyat" /tmp/invoice.html && echo "INVOICE HTML CONTAINS BRANDING - OK"
grep -q "$CODE2" /tmp/invoice.html && echo "INVOICE CONTAINS ORDER CODE - OK"

echo "== invoice without a token should fail =="
curl -s -w "\nHTTP:%{http_code}\n" "$BASE/api/orders/$CODE2/invoice"

echo "== invoice for someone else's order should fail (cross-user isolation) =="
OTP2=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9445566771"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
TOKEN2=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9445566771\",\"code\":\"$OTP2\",\"name\":\"Other\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
curl -s -w "\nHTTP:%{http_code}\n" "$BASE/api/orders/$CODE2/invoice?token=$TOKEN2"

kill $SERVER_PID 2>/dev/null || true
echo "=== CANCEL + RETURN + INVOICE TEST COMPLETE ==="
