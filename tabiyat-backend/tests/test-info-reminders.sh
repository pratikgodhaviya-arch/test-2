#!/usr/bin/env bash
set -e
cd "$(dirname "$0")/.."
rm -f data/tabiyat.db data/tabiyat.db-*
node src/server.js > /tmp/info_reminders_server.log 2>&1 &
SERVER_PID=$!
sleep 1.5
BASE=http://localhost:4000

OTP=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9666677778"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
TOKEN=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9666677778\",\"code\":\"$OTP\",\"name\":\"Info Test\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")

echo "=================== MEDICINE INFO ==================="
echo "== fetch m1 (Paracetamol) - should have info block =="
curl -s $BASE/api/medicines/m1 > /tmp/m1_detail.json
python3 -c "
import json
d = json.load(open('/tmp/m1_detail.json'))
assert d['info'] is not None, 'info missing!'
assert len(d['info']['uses']) > 0
assert d['info']['howItWorks']
assert 'disclaimer' in d['info']
print('Uses:', d['info']['uses'])
print('How it works:', d['info']['howItWorks'][:60], '...')
print('Side effects:', d['info']['sideEffects'])
print('Disclaimer present:', bool(d['info']['disclaimer']))
print('MEDICINE INFO SHAPE OK')
"

echo "== fetch a medicine WITHOUT seeded info - should have info: null, no crash =="
curl -s $BASE/api/medicines/m2 > /tmp/m2_detail.json
python3 -c "
import json
d = json.load(open('/tmp/m2_detail.json'))
assert d['info'] is None, f\"expected None, got {d['info']}\"
print('NO-INFO MEDICINE HANDLED CORRECTLY')
"

echo "=================== REMINDERS ==================="
echo "== create a reminder tied to a real medicine =="
curl -s -X POST $BASE/api/reminders -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m1","medicineName":"Paracetamol 650mg Tablet","dosage":"1 tablet","timeOfDay":"08:00","frequency":"daily"}' > /tmp/reminder1.json
cat /tmp/reminder1.json
echo ""
RID=$(python3 -c "import json; print(json.load(open('/tmp/reminder1.json'))['id'])")

echo "== create a free-text reminder (no medicineId) =="
curl -s -X POST $BASE/api/reminders -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineName":"Grandma custom vitamin","timeOfDay":"20:30","frequency":"daily"}'
echo ""

echo "== invalid time format should fail =="
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/reminders -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineName":"Bad Time Test","timeOfDay":"25:99"}'

echo "== missing medicine name should fail =="
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/reminders -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"timeOfDay":"09:00"}'

echo "== unknown medicineId should fail =="
curl -s -w "\nHTTP:%{http_code}\n" -X POST $BASE/api/reminders -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"medicineId":"m99999","medicineName":"Fake","timeOfDay":"09:00"}'

echo "== list reminders =="
curl -s $BASE/api/reminders -H "Authorization: Bearer $TOKEN" > /tmp/reminders_list.json
python3 -c "
import json
rows = json.load(open('/tmp/reminders_list.json'))
print(len(rows), 'reminders')
for r in rows: print(' -', r['medicineName'], r['timeOfDay'], r['frequency'], 'active:', r['active'])
"

echo "== update reminder: change time and deactivate =="
curl -s -X PUT $BASE/api/reminders/$RID -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"timeOfDay":"09:15","active":false}'
echo ""

echo "== due-now check: reminder is inactive, should NOT appear =="
curl -s "$BASE/api/reminders/due-now" -H "Authorization: Bearer $TOKEN" > /tmp/due1.json
python3 -c "
import json
rows = json.load(open('/tmp/due1.json'))
ids = [r['id'] for r in rows]
assert $RID not in ids, 'inactive reminder should not be due'
print('INACTIVE REMINDER CORRECTLY EXCLUDED')
"

echo "== reactivate it, set time to the past (should now be due) =="
curl -s -X PUT $BASE/api/reminders/$RID -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"active":true,"timeOfDay":"00:01"}' > /dev/null
curl -s "$BASE/api/reminders/due-now" -H "Authorization: Bearer $TOKEN" > /tmp/due2.json
python3 -c "
import json
rows = json.load(open('/tmp/due2.json'))
ids = [r['id'] for r in rows]
assert $RID in ids, f'expected reminder due, got {rows}'
print('DUE REMINDER CORRECTLY INCLUDED:', rows)
"

echo "== mark it fired \u2014 should disappear from due-now for today =="
curl -s -X POST $BASE/api/reminders/$RID/mark-fired -H "Authorization: Bearer $TOKEN"
echo ""
curl -s "$BASE/api/reminders/due-now" -H "Authorization: Bearer $TOKEN" > /tmp/due3.json
python3 -c "
import json
rows = json.load(open('/tmp/due3.json'))
ids = [r['id'] for r in rows]
assert $RID not in ids, 'should not re-fire same day after marking fired'
print('MARK-FIRED CORRECTLY SUPPRESSES REPEAT')
"

echo "== delete reminder =="
curl -s -X DELETE $BASE/api/reminders/$RID -H "Authorization: Bearer $TOKEN"
echo ""

echo "== cross-user isolation: another user cannot see/edit reminder =="
OTP2=$(curl -s -X POST $BASE/api/auth/request-otp -H "Content-Type: application/json" -d '{"phone":"9555566667"}' | python3 -c "import json,sys;print(json.load(sys.stdin)['devOtp'])")
TOKEN2=$(curl -s -X POST $BASE/api/auth/verify-otp -H "Content-Type: application/json" -d "{\"phone\":\"9555566667\",\"code\":\"$OTP2\",\"name\":\"Other User\"}" | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])")
curl -s $BASE/api/reminders -H "Authorization: Bearer $TOKEN2" > /tmp/other_user_reminders.json
python3 -c "
import json
rows = json.load(open('/tmp/other_user_reminders.json'))
assert len(rows) == 0, f'expected empty, got {rows}'
print('CROSS-USER ISOLATION OK')
"

kill $SERVER_PID 2>/dev/null || true
echo "=== MEDICINE INFO + REMINDERS TEST COMPLETE ==="
