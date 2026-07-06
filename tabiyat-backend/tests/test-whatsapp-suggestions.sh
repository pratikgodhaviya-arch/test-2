#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
rm -f data/tabiyat.db data/tabiyat.db-*
node src/server.js > /tmp/whatsapp_suggestions_server.log 2>&1 &
SERVER_PID=$!
sleep 1.5
BASE=http://localhost:4000

OTP=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9777788889"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
TOKEN=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9777788889\",\"code\":\"$OTP\",\"name\":\"Whatsapp Test\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")

ADMIN_TOKEN=$(curl -s -X POST $BASE/api/auth/admin-login -H "Content-Type: application/json" -d '{"username":"admin","password":"ChangeMe123!"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")

echo "=================== WHATSAPP REPORT-READY ==================="
echo "== book a lab test =="
ORDER=$(curl -s -X POST $BASE/api/orders/book-lab -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"labTestId":"l5","date":"Today","time":"9-11","address":"Test Address"}')
CODE=$(echo "$ORDER" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
echo "order: $CODE"

echo "== advance to Sample Collected (status 1) — no WhatsApp message expected yet =="
curl -s -X POST $BASE/api/orders/$CODE/advance -H "Authorization: Bearer $TOKEN" > /dev/null

echo "== advance to Processing (status 2) — no WhatsApp message expected yet =="
curl -s -X POST $BASE/api/orders/$CODE/advance -H "Authorization: Bearer $TOKEN" > /dev/null

echo "== advance to Report Ready (status 3) — WhatsApp message SHOULD fire (check server log below) =="
curl -s -X POST $BASE/api/orders/$CODE/advance -H "Authorization: Bearer $TOKEN" > /dev/null
sleep 0.3

echo "-- server log excerpt --"
grep "DEV WHATSAPP" /tmp/whatsapp_suggestions_server.log || echo "NOT FOUND - BUG"

echo "== Now test admin manual status-set path too =="
ORDER2=$(curl -s -X POST $BASE/api/orders/book-lab -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"labTestId":"l3","date":"Today","time":"9-11","address":"Test Address 2"}')
CODE2=$(echo "$ORDER2" | python3 -c "import json,sys;print(json.load(sys.stdin)['id'])")
curl -s -X PUT $BASE/api/admin/orders/$CODE2/status -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"status":3}' > /dev/null
sleep 0.3
echo "-- server log should now have 2 DEV WHATSAPP lines --"
grep -c "DEV WHATSAPP" /tmp/whatsapp_suggestions_server.log

echo "=================== SUGGESTION BOX + SSE ==================="
echo "== submit a drug suggestion =="
curl -s -X POST $BASE/api/suggestions -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"type":"drug","message":"Please add Crocin 650 syrup for kids"}'
echo ""

echo "== submit an idea =="
curl -s -X POST $BASE/api/suggestions -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"type":"idea","message":"Add a dark mode please"}'
echo ""

echo "== empty message should fail =="
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/suggestions -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"type":"idea","message":""}'

echo "== customer views own suggestions =="
curl -s $BASE/api/suggestions -H "Authorization: Bearer $TOKEN" | python3 -c "import json,sys; print(len(json.load(sys.stdin)), 'suggestions')"

echo "== admin views all suggestions =="
curl -s $BASE/api/admin/suggestions -H "Authorization: Bearer $ADMIN_TOKEN" > /tmp/admin_suggestions.json
python3 -c "
import json
rows = json.load(open('/tmp/admin_suggestions.json'))
print(len(rows), 'suggestions visible to admin')
for r in rows: print(' -', r['type'], '|', r['message'], '|', r['customer_name'], '|', r['status'])
"

echo "== admin marks one as actioned =="
SID=$(python3 -c "import json; print(json.load(open('/tmp/admin_suggestions.json'))[0]['id'])")
curl -s -X PUT $BASE/api/admin/suggestions/$SID/status -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" -d '{"status":"actioned"}'
echo ""

echo "== stats should show newSuggestions count =="
curl -s $BASE/api/admin/stats -H "Authorization: Bearer $ADMIN_TOKEN"
echo ""

echo "-- server console log should show [ADMIN NOTIFICATION] lines --"
grep -c "ADMIN NOTIFICATION" /tmp/whatsapp_suggestions_server.log

kill $SERVER_PID 2>/dev/null || true
echo "=== WHATSAPP + SUGGESTIONS TEST COMPLETE ==="
