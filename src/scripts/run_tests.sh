#!/usr/bin/env bash
# JamRoom 테스트 18개 자동 실행 (명세서 Test 시트의 TEST-01 ~ TEST-18)
# 사용법: bash scripts/run_tests.sh      ※ 시작과 끝(Ctrl+C로 중단할 때 포함)에 db-init으로 DB를 초기화한다
cd "$(dirname "$0")/.."
export TZ=Asia/Seoul   # 서버 시간대와 상관없이 한국 시간 기준
J=./jamroom
PASS=0; FAIL=0
day() { date -d "+$1 days" +%F; }            # KST 기준 N일 뒤 날짜
val() { $J val "$@"; }
ok()  { echo "  => PASS: $1"; PASS=$((PASS+1)); }
ng()  { echo "  => FAIL: $1"; FAIL=$((FAIL+1)); }
hdr() { echo; echo "=================================================================="; echo "$1"; echo "=================================================================="; }
cnt_all() { val "SELECT (SELECT count(*) FROM reservation) || '/' || (SELECT count(*) FROM reservation_equipment) || '/' || (SELECT count(*) FROM reservation_history) || '/' || (SELECT count(*) FROM payment)"; }

hdr "준비: DB 초기화"
$J db-init || { echo "db-init 실패: DB 접속 정보(.env)를 확인하세요"; exit 2; }

# 도중에 Ctrl+C로 멈춰도 해제했던 운영시간 CHECK와 초기 데이터를 되돌린다
restore_on_abort() { echo; echo "중단됨: DB를 초기 상태로 되돌립니다"; $J db-init > /dev/null && echo "db-init 완료" || echo "db-init 실패: ./jamroom db-init 을 직접 실행하세요"; exit 130; }
trap restore_on_abort INT TERM

# 지금 시각(KST)이 운영시간 안이 아니면, '곧 시작' 예약이 필요한 TEST-08·10만을 위해 운영시간 CHECK를 잠시 해제
H=$(date +%H)
RELAX=0
if [ "$H" -lt 10 ] || [ "$H" -ge 20 ]; then RELAX=1; fi

# ---------------------------------------------------------------
hdr "TEST-01 정상 흐름: 검색 → 합주실+장비 예약·결제 → 내 예약 → 이력"
D=$(day 20)
$J search --from "$D 19:00" --to "$D 21:00" --people 3 | head -8
OUT=$($J reserve --user 7 --room 2 --from "$D 19:00" --to "$D 21:00" --people 3 --gear 1:2); echo "$OUT"
RID=$(echo "$OUT" | grep -o '예약번호 [0-9]*' | grep -o '[0-9]*')
$J my --user 7 | head -4
$J history --user 7 --id "$RID"
R=$(val "SELECT (SELECT count(*) FROM reservation WHERE reservation_id=$RID AND status='RESERVED')::text || (SELECT count(*) FROM reservation_equipment WHERE reservation_id=$RID AND quantity=2)::text || (SELECT count(*) FROM reservation_history WHERE reservation_id=$RID)::text || (SELECT count(*) FROM payment WHERE reservation_id=$RID AND amount=44000 AND refund_amount=0)::text")
AFTER=$($J search --from "$D 19:00" --to "$D 21:00" --people 3 | grep -c "B룸")
[[ "$OUT" == *"결제 44,000원"* && "$R" == "1111" && "$AFTER" == "0" ]] && ok "예약 1건·장비 1건(마이크 2, 무료)·이력 1건·결제 1건(44,000원) 저장, 재검색 시 B룸 제외" || ng "R=$R AFTER=$AFTER"

# ---------------------------------------------------------------
hdr "TEST-02 같은 합주실·겹치는 시간 동시 예약"
D=$(day 21)
$J race room --room 3 --from "$D 19:00" --to "$D 21:00" --other-from "$D 20:00" --other-to "$D 22:00" --users 3,4 | tee /tmp/t2.txt
N=$(val "SELECT count(*) FROM reservation WHERE room_id=3 AND status='RESERVED' AND period && tstzrange('$D 19:00+09','$D 22:00+09')")
grep -q "성공 1건 / 실패 1건" /tmp/t2.txt && grep -q "23P01" /tmp/t2.txt && [ "$N" = "1" ] && ok "1건만 COMMIT, 나머지는 23P01 거부. 해당 시간대 예약 $N행" || ng "N=$N"

# ---------------------------------------------------------------
hdr "TEST-03 마지막 장비(키보드 추가, 보유 1대) 동시 대여"
D=$(day 22)
B=$(cnt_all)
$J race gear --equipment 3 --qty 1 --from "$D 18:00" --to "$D 20:00" --users 5:1,6:2 | tee /tmp/t3.txt
U=$(val "SELECT COALESCE(sum(re.quantity),0) FROM reservation_equipment re JOIN reservation r USING (reservation_id) WHERE re.equipment_id=3 AND r.status IN ('RESERVED','CHECKED_IN') AND r.period && tstzrange('$D 18:00+09','$D 20:00+09')")
N6=$(val "SELECT count(*) FROM reservation WHERE user_id=6 AND period && tstzrange('$D 18:00+09','$D 20:00+09')")
grep -q "성공 1건 / 실패 1건" /tmp/t3.txt && [ "$U" = "1" ] && [ "$N6" = "0" ] && ok "대여 합계 $U (보유 1 이하), 실패한 user 6은 예약 행도 롤백(0행)" || ng "U=$U N6=$N6"

# ---------------------------------------------------------------
hdr "TEST-04 같은 이용자 동시 예약 (미래 예약 최대 3건)"
$J race user --user 9 | tee /tmp/t4.txt
F=$(val "SELECT count(*) FROM reservation WHERE user_id=9 AND status='RESERVED' AND lower(period) > now()")
grep -q "성공 1건 / 실패 1건" /tmp/t4.txt && [ "$F" = "3" ] && ok "1건만 성공, user 9 미래 예약 $F건 (3건 초과 없음)" || ng "F=$F"

# ---------------------------------------------------------------
hdr "TEST-05 장비 가용 수량: 초과 요청은 예약까지 롤백, 연이은 대여는 최대 동시 사용량으로 계산"
D=$(day 23)
B=$(cnt_all)
$J reserve --user 8 --room 2 --from "$D 19:00" --to "$D 21:00" --people 3 --gear 3:2 | tee /tmp/t5.txt
A=$(cnt_all)
# 가용 수량은 30분 칸별 최대 동시 사용량으로 계산: 기타앰프 추가(보유 2대)를 13~14시, 14~15시에 1대씩 빌려도 13~15시에는 1대가 남는다
D=$(day 30)
$J reserve --user 30 --room 1 --from "$D 13:00" --to "$D 14:00" --people 2 --gear 2:1 | tail -1
$J reserve --user 31 --room 2 --from "$D 14:00" --to "$D 15:00" --people 2 --gear 2:1 | tail -1
AV=$($J search --from "$D 13:00" --to "$D 15:00" --people 2 | awk '/기타앰프 추가/ {print $4; exit}'); echo "13~15시 기타앰프 추가 가용: $AV"
O3=$($J reserve --user 32 --room 3 --from "$D 13:00" --to "$D 15:00" --people 2 --gear 2:1); echo "$O3"
O4=$($J reserve --user 33 --room 4 --from "$D 13:30" --to "$D 14:30" --people 2 --gear 2:1); echo "$O4"
grep -q "가용 수량" /tmp/t5.txt && [ "$B" = "$A" ] && [[ "$AV" == "1" && "$O3" == *예약번호* && "$O4" == *"가용 수량 0"* ]] \
  && ok "초과 요청은 InsufficientEquipment로 롤백(행 수 변화 없음), 연이은 대여는 최대 동시 사용량 기준이라 13~15시 1대 대여 성공, 실제로 겹치는 13:30~14:30 추가 대여는 거부" || ng "B=$B A=$A AV=$AV"

# ---------------------------------------------------------------
hdr "TEST-06 규칙 위반 시간 입력 (CHECK 제약)"
D=$(day 23); D2=$(day 24)
O1=$($J reserve --user 8 --room 2 --from "$D 19:10" --to "$D 21:10" --people 3); echo "$O1"
O2=$($J reserve --user 8 --room 2 --from "$D 23:00" --to "$D2 01:00" --people 3); echo "$O2"
O3=$($J reserve --user 8 --room 2 --from "$D 10:00" --to "$D 15:00" --people 3); echo "$O3"
[[ "$O1" == *chk_period_30min* && "$O2" == *chk_period_open_hours* && "$O3" == *chk_period_length* ]] && ok "세 입력 모두 23514 CHECK 위반으로 거부" || ng "check"

# ---------------------------------------------------------------
hdr "TEST-07 예약 트랜잭션 도중 강제 종료 (Ctrl+C)"
D=$(day 24)
B=$(cnt_all)
NODE=node; command -v node >/dev/null 2>&1 || NODE=runtime/node
JAMROOM_PAUSE_AFTER=reservation JAMROOM_PAUSE_MS=8000 $NODE dist/scripts/cli.js reserve --user 8 --room 2 --from "$D 13:00" --to "$D 15:00" --people 3 --gear 1:2 &
P=$!; sleep 3; kill -INT $P; wait $P; echo "(프로세스 종료 코드 $?)"
sleep 1
A=$(cnt_all)
N=$(val "SELECT count(*) FROM reservation WHERE room_id=2 AND period && tstzrange('$D 13:00+09','$D 15:00+09')")
O=$($J reserve --user 8 --room 2 --from "$D 13:00" --to "$D 15:00" --people 3); echo "재예약: $O"
[ "$B" = "$A" ] && [ "$N" = "0" ] && [[ "$O" == *"예약 완료"* ]] && ok "중단 후 예약·장비·이력·결제 모두 반쯤 저장된 행 없음(0행), 같은 시간 재예약 성공" || ng "B=$B A=$A N=$N"

# ---------------------------------------------------------------
hdr "TEST-08 예약 취소 규칙 (본인만, 중복 취소 불가, 시작 3시간 이내 불가, 24시간 전 취소는 전액 환불)"
D=$(day 25)
RID=$($J reserve --user 10 --room 1 --from "$D 10:00" --to "$D 12:00" --people 2 | grep -o '예약번호 [0-9]*' | grep -o '[0-9]*')
echo "예약번호: ${RID:-없음}"
C1=$($J cancel --user 11 --id $RID); echo "타인 취소: $C1"
C2=$($J cancel --user 10 --id $RID); echo "본인 취소: $C2"
C3=$($J cancel --user 10 --id $RID); echo "재취소: $C3"
HN=$(val "SELECT count(*) FROM reservation_history WHERE reservation_id=$RID AND to_status='CANCELLED'")
[ $RELAX = 1 ] && $J relax-hours
T=$(( ( $(date +%s) + 3600 + 1799 ) / 1800 * 1800 ))     # 지금부터 1시간 뒤, 30분 단위로 올림 → 시작까지 1~1.5시간
ST=$(date -d @$T +"%F %H:%M"); ET=$(date -d @$((T + 7200)) +"%F %H:%M"); SH=$(date -d @$T +%H)
if [ "$SH" -lt 9 ] || [ "$SH" -ge 22 ]; then $J relax-hours; fi
RS=$($J search --from "$ST" --to "$ET" --people 2 | awk 'NR>2 && NF==0 {exit} NR>2 {print $1}' | head -1)
SOON=$($J reserve --user 34 --room $RS --from "$ST" --to "$ET" --people 2 | grep -o '예약번호 [0-9]*' | grep -o '[0-9]*')
echo "곧 시작하는 예약: ${SOON:-생성 실패} ($ST ~ $ET)"
C4=$($J cancel --user 34 --id ${SOON:-0}); echo "시작 3시간 이내 취소: $C4"
S4=$(val "SELECT r.status || '/' || p.refund_amount FROM reservation r JOIN payment p USING (reservation_id) WHERE reservation_id = ${SOON:-0}")
[[ -n "$RID" && -n "$SOON" && "$C1" == *실패* && "$C2" == *"(100%)"* && "$C3" == *실패* && "$C4" == *실패* && "$S4" == "RESERVED/0" && "$HN" == "1" ]] \
  && ok "본인 첫 취소만 반영(이력 1행, 전액 환불), 타인·재취소 거부, 1시간 뒤 시작 예약은 취소 거부되고 RESERVED·환불 0 유지" || ng "RID=$RID SOON=$SOON S4=$S4 HN=$HN"

# ---------------------------------------------------------------
hdr "TEST-09 같은 예약을 동시에 두 번 취소 (취소 버튼 두 번 클릭)"
D=$(day 26)
RID=$($J reserve --user 13 --room 1 --from "$D 10:00" --to "$D 12:00" --people 2 --gear 2:1 | grep -o '예약번호 [0-9]*' | grep -o '[0-9]*')
$J race cancel --user 13 --id $RID | tee /tmp/t9.txt
P=$(val "SELECT amount || '/' || refund_amount FROM payment WHERE reservation_id=$RID")
HN=$(val "SELECT count(*) FROM reservation_history WHERE reservation_id=$RID AND to_status='CANCELLED'")
grep -q "성공 1건 / 실패 1건" /tmp/t9.txt && [ "${P%/*}" = "${P#*/}" ] && [ "$HN" = "1" ] && ok "취소 1건만 COMMIT, 늦은 요청은 0행 갱신 → ROLLBACK. 결제/환불 $P (환불 1번), 취소 이력 $HN행" || ng "P=$P HN=$HN"

# ---------------------------------------------------------------
hdr "TEST-10 환불 규칙 (24시간 전 100%, 3~24시간 전 50%, 관리자 취소 100%) + 결제 제약"
T=$(( ( $(date +%s) + 5*3600 + 1799 ) / 1800 * 1800 ))      # 지금부터 5시간 뒤, 30분 단위로 올림
ST=$(date -d @$T +"%F %H:%M"); ET=$(date -d @$((T + 7200)) +"%F %H:%M"); SH=$(date -d @$T +%H)
if [ "$SH" -lt 9 ] || [ "$SH" -ge 22 ]; then $J relax-hours; fi
ROOMS=$($J search --from "$ST" --to "$ET" --people 2 | awk 'NR>2 && NF==0 {exit} NR>2 {print $1}' | head -2)
RA=$(echo "$ROOMS" | sed -n 1p); RB=$(echo "$ROOMS" | sed -n 2p)
R1=$($J reserve --user 14 --room $RA --from "$ST" --to "$ET" --people 2 | grep -o '예약번호 [0-9]*' | grep -o '[0-9]*')
R2=$($J reserve --user 15 --room $RB --from "$ST" --to "$ET" --people 2 | grep -o '예약번호 [0-9]*' | grep -o '[0-9]*')
H1=$($J cancel --user 14 --id $R1); echo "시작 약 5시간 전($ST) 이용자 취소: $H1"
H2=$($J cancel --user 1 --id $R2); echo "같은 시각 관리자 취소: $H2"
P1=$(val "SELECT refund_amount * 100 / amount FROM payment WHERE reservation_id=$R1")
P2=$(val "SELECT refund_amount * 100 / amount FROM payment WHERE reservation_id=$R2")
X1=$($J try "UPDATE payment SET refund_amount = amount + 1000, refunded_at = now() WHERE reservation_id = $RID"); echo "$X1"
X2=$($J try "INSERT INTO payment (reservation_id, amount) VALUES ($RID, 10000)"); echo "$X2"
[ "$P1" = "50" ] && [ "$P2" = "100" ] && [[ "$X1" == *chk_refund_le_amount* && "$X2" == *"23505"*"payment_reservation_id_key"* ]] \
  && ok "3~24시간 전 이용자 취소는 50%, 관리자 취소는 100% 환불. 결제액 초과 환불은 23514, 같은 예약 두 번째 결제는 23505로 거부" || ng "P1=$P1 P2=$P2"

# ---------------------------------------------------------------
hdr "TEST-11 권한 없는 호출, SQL 인젝션 문자열"
O1=$($J room set --admin 7 --id 4 --status MAINTENANCE); echo "이용자 계정의 관리자 기능: $O1"
O2=$($J find --admin 1 --name "'; DROP TABLE room; --"); echo "인젝션 문자열 검색: $O2"
RN=$(val "SELECT count(*) FROM room")
S4=$(val "SELECT status FROM room WHERE room_id=4")
[[ "$O1" == *"권한 없음"* && "$O2" == *"결과 없음"* && "$RN" == "5" && "$S4" == "AVAILABLE" ]] && ok "Forbidden 거부, 인젝션 문자열은 값으로만 처리(0건), room 테이블 그대로 ${RN}행" || ng "RN=$RN S4=$S4"

# ---------------------------------------------------------------
hdr "TEST-12 인덱스 유무 실행 계획 비교 (EXPLAIN ANALYZE)"
$J explain | tee /tmp/t12.txt
grep -q "Index Scan Backward using idx_reservation_user_start" /tmp/t12.txt && grep -q "Index Scan.*idx_reservation_status_start" /tmp/t12.txt && grep -q "Index Scan using idx_history_reservation" /tmp/t12.txt && grep -q "Seq Scan on reservation_history" /tmp/t12.txt \
  && ok "인덱스 있을 때 Index Scan, 삭제 시 Seq Scan + Sort로 바뀜" || ng "plan"

# ---------------------------------------------------------------
hdr "TEST-13 환경 재현: 스키마·초기 데이터 재생성"
$J db-init | tee /tmp/t13.txt
RC=$(val "SELECT count(*) FROM reservation"); CK=$(val "SELECT count(*) FROM pg_constraint WHERE conname='chk_period_open_hours'")
TG=$(val "SELECT count(*) FROM pg_trigger WHERE tgname='trg_equipment_limit'"); LM=$(val "SELECT count(*) FROM room_equipment_limit")
PC=$(val "SELECT count(*) FROM payment")
[ "$RC" -ge 1000 ] && [ "$PC" = "$RC" ] && [ "$CK" = "1" ] && [ "$TG" = "1" ] && [ "$LM" = "25" ] && ok "8개 테이블·트리거 재생성, 예약 ${RC}행·결제 ${PC}행, 방별 최대 수량 ${LM}행, 해제했던 CHECK도 복구" || ng "RC=$RC PC=$PC CK=$CK TG=$TG LM=$LM"

# ---------------------------------------------------------------
hdr "TEST-14 관리자 운영: 합주실 점검 전환, 입실 확인, 이용 종료 일괄 마감"
D=$(day 27)
$J room set --admin 1 --id 4 --status MAINTENANCE
S=$($J search --from "$D 10:00" --to "$D 12:00" --people 1 | grep -cE "^4 +D룸")
O=$($J reserve --user 12 --room 4 --from "$D 10:00" --to "$D 12:00" --people 1); echo "D룸 예약 시도: $O"
$J room set --admin 1 --id 4 --status AVAILABLE
S2=$($J search --from "$D 10:00" --to "$D 12:00" --people 1 | grep -cE "^4 +D룸")
[ $RELAX = 1 ] && $J relax-hours
OUT=$(JAMROOM_FORCE=$RELAX $J demo-setup); echo "$OUT"
PAST=$(echo "$OUT" | grep '마감 시연용' | grep -o '예약 [0-9]*' | grep -o '[0-9]*')
NOW=$(echo "$OUT" | grep '입실 시연용' | grep -o '예약 [0-9]*' | grep -o '[0-9]*')
I1=$($J checkin --admin 1 --id $NOW); echo "입실 확인: $I1"
I2=$($J checkin --admin 1 --id $NOW); echo "같은 예약 다시 입실 확인: $I2"
$J close --admin 1 | tee /tmp/t14.txt
PS=$(val "SELECT r.status || '/' || p.refund_amount || '/' || (SELECT reason FROM reservation_history h WHERE h.reservation_id = r.reservation_id ORDER BY changed_at DESC, history_id DESC LIMIT 1) FROM reservation r JOIN payment p USING (reservation_id) WHERE r.reservation_id = $PAST")
NS=$(val "SELECT status FROM reservation WHERE reservation_id = $NOW")
echo "마감 대상 예약 $PAST: $PS / 진행 중 예약 $NOW: $NS"
[ "$S" = "0" ] && [[ "$O" == *"점검 중"* ]] && [ "$S2" = "1" ] && [[ "$I1" == *"입실 확인"* && "$I2" == *"입실 처리할 수 없습니다"* ]] && [ "$PS" = "COMPLETED/0/이용 시간 종료 (미입실)" ] && [ "$NS" = "CHECKED_IN" ] \
  && ok "점검 중엔 검색 제외·예약 거부 후 복구, 입실 확인은 한 번만, 끝난 미입실 예약은 환불 없이 이용 완료로 마감(이력 사유 미입실)" || ng "S=$S S2=$S2 PS=$PS NS=$NS"

# ---------------------------------------------------------------
hdr "TEST-15 통계 교차 확인 (QRY-26 매출·환불·취소 vs 직접 집계, 결제액 = 예약 요금)"
M=$(date -d "-1 month" +%Y-%m)
$J stats --admin 1 --from "$M-01" --to "$(date -d "$M-01 +1 month" +%F)" | sed -n '1,4p' | tee /tmp/t15.txt
REV=$(val "SELECT to_char(SUM(p.amount - p.refund_amount), 'FM999,999,999') FROM payment p JOIN reservation r USING (reservation_id) WHERE to_char(lower(r.period),'YYYY-MM')='$M'")
REF=$(val "SELECT to_char(SUM(p.refund_amount), 'FM999,999,999') FROM payment p JOIN reservation r USING (reservation_id) WHERE to_char(lower(r.period),'YYYY-MM')='$M'")
CN=$(val "SELECT count(*) FROM reservation WHERE status='CANCELLED' AND to_char(lower(period),'YYYY-MM')='$M'")
MIS=$(val "SELECT count(*) FROM payment p JOIN reservation r USING (reservation_id) WHERE p.amount <> (r.room_rate + COALESCE((SELECT SUM(quantity * unit_fee) FROM reservation_equipment re WHERE re.reservation_id = r.reservation_id), 0)) * EXTRACT(EPOCH FROM upper(r.period) - lower(r.period)) / 3600")
echo "직접 집계: 매출 ${REV}원, 환불 ${REF}원, 취소 ${CN}건 / 결제액과 예약 요금이 다른 결제 ${MIS}건"
grep -qE "^$M +${REV}원 +${REF}원 +$CN " /tmp/t15.txt && [ "$MIS" = "0" ] && ok "월별 매출(결제−환불)·환불액·취소 건수가 직접 집계와 일치, 결제액 ≠ 예약 요금인 결제 0건" || ng "REV=$REV REF=$REF CN=$CN MIS=$MIS"

# ---------------------------------------------------------------
hdr "TEST-16 방별 최대 수량 초과 → DB 트리거가 거부 (앱 경유, SQL 직접 실행 모두)"
D=$(day 28)
B=$(cnt_all)
O1=$($J reserve --user 12 --room 5 --from "$D 10:00" --to "$D 12:00" --people 3 --gear 6:3); echo "E룸 일렉기타 3대: $O1"
A=$(cnt_all)
O2=$($J reserve --user 12 --room 1 --from "$D 10:00" --to "$D 12:00" --people 3 --gear 6:3); echo "A룸 일렉기타 3대: $O2"
RID=$(echo "$O2" | grep -o '예약번호 [0-9]*' | grep -o '[0-9]*')
O3=$($J try "INSERT INTO reservation_equipment VALUES ($RID, 2, 2, 2000)"); echo "$O3"
O4=$($J try "UPDATE reservation_equipment SET quantity = 4 WHERE reservation_id = $RID AND equipment_id = 6"); echo "$O4"
[[ "$O1" == *trg_equipment_limit* && "$B" == "$A" && "$O2" == *"예약 완료"* && "$O3" == *trg_equipment_limit* && "$O4" == *trg_equipment_limit* ]] \
  && ok "E룸 일렉기타 3대는 트리거 거부·전체 롤백(행 수 변화 없음), A룸 3대는 허용, SQL 직접 INSERT·UPDATE도 23514로 거부" || ng "B=$B A=$A"

# ---------------------------------------------------------------
hdr "TEST-17 로그인·세션: 비밀번호 해시 비교, 쿠키 없음·위조·권한 부족 거부, 이용자 현황표 이름 가림"
L1=$($J login --email user1@jamroom.test --password jamroom1234); echo "$L1"
L2=$($J login --email user1@jamroom.test --password wrong1234); echo "틀린 비밀번호: $L2"
L3=$($J login --email user5@jamroom.test --password jamroom1234); echo "비밀번호 없는 계정: $L3"
HASHED=$(val "SELECT count(*) FROM app_user WHERE password_hash LIKE 'scrypt\$%'")
PLAIN=$(val "SELECT count(*) FROM app_user WHERE password_hash LIKE '%jamroom1234%'")
echo "해시 저장 계정 $HASHED개, 평문 비밀번호 포함 $PLAIN개"
NODE=node; command -v node >/dev/null 2>&1 || NODE=runtime/node
TP=60900; while (ss -ltn 2>/dev/null || netstat -ltn 2>/dev/null) | grep -q ":$TP "; do TP=$((TP+1)); done
PORT=$TP $NODE dist/server.js > /tmp/t17_server.log 2>&1 & SP=$!
for i in 1 2 3 4 5 6 7 8 9 10; do curl -s -o /dev/null "localhost:$TP/" && break; sleep 0.5; done
U="localhost:$TP"; CJ=/tmp/t17_cookie.txt; rm -f $CJ
code() { curl -s -o /tmp/t17_body.txt -w "%{http_code}" "$@"; }
C1=$(code "$U/api/me"); echo "쿠키 없이 /api/me → $C1 $(cat /tmp/t17_body.txt)"
C2=$(code -c $CJ -H 'Content-Type: application/json' -d '{"email":"user1@jamroom.test","password":"jamroom1234"}' "$U/api/login"); echo "로그인 → $C2 $(cat /tmp/t17_body.txt)"
C3=$(code -b $CJ "$U/api/me"); echo "쿠키로 /api/me → $C3 $(cat /tmp/t17_body.txt)"
TOK=$(grep jr_session $CJ | awk '{print $7}'); FORGED="1.${TOK#*.}"
C4=$(code -b "jr_session=$FORGED" "$U/api/me"); echo "user_id만 1로 바꾼 위조 쿠키 → $C4 $(cat /tmp/t17_body.txt)"
C5=$(code -H "X-User-Id: 1" "$U/api/admin/stats?from=2026-01-01&to=2026-02-01"); echo "예전 방식 X-User-Id: 1 헤더 → $C5 $(cat /tmp/t17_body.txt)"
C6=$(code -b $CJ "$U/api/admin/stats?from=2026-01-01&to=2026-02-01"); echo "이용자 쿠키로 관리자 통계 → $C6 $(cat /tmp/t17_body.txt)"
SD=$(val "SELECT to_char((lower(period) AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') FROM reservation WHERE user_id <> 2 AND status IN ('RESERVED','CHECKED_IN','COMPLETED') GROUP BY 1 ORDER BY count(*) DESC, 1 DESC LIMIT 1")
C7=$(code -b $CJ "$U/api/schedule?date=$SD"); BARS=$(grep -o '"reservation_id":[0-9]' /tmp/t17_body.txt | wc -l)
OTHERS=$(grep -o '"user_name":"[^"]*"' /tmp/t17_body.txt | grep -vc '"user_name":"이용자1"')
echo "이용자 쿠키로 $SD 현황표 → $C7, 예약 막대 $BARS개, 다른 사람 이름 $OTHERS개"
CJ2=/tmp/t17_cookie_admin.txt; rm -f $CJ2
code -c $CJ2 -H 'Content-Type: application/json' -d '{"email":"admin@jamroom.test","password":"jamroom1234"}' "$U/api/login" >/dev/null
C8=$(code -b $CJ2 "$U/api/schedule?date=$SD"); NAMES=$(grep -o '"user_name":"[^"]*"' /tmp/t17_body.txt | wc -l)
echo "관리자 쿠키로 같은 날 현황표 → $C8, 이름 표시 $NAMES개"
kill $SP 2>/dev/null; wait $SP 2>/dev/null
[[ "$L1" == *"로그인 성공"* && "$L2" == *"맞지 않습니다"* && "$L3" == *"맞지 않습니다"* && "$HASHED" == "3" && "$PLAIN" == "0" \
   && "$C1" == "401" && "$C2" == "200" && "$C3" == "200" && "$C4" == "401" && "$C5" == "401" && "$C6" == "403" \
   && "$C7" == "200" && "$BARS" -gt 0 && "$OTHERS" == "0" && "$C8" == "200" && "$NAMES" == "$BARS" ]] \
  && ok "해시 비교로만 로그인(평문 저장 0), 쿠키 없음·위조 쿠키·헤더 조작은 401, 이용자의 관리자 기능은 403, 이용자 현황표에는 남의 이름 없음" || ng "L=$HASHED/$PLAIN C=$C1,$C2,$C3,$C4,$C5,$C6,$C7,$C8 bars=$BARS others=$OTHERS names=$NAMES"

# ---------------------------------------------------------------
hdr "TEST-18 무결성 위반: 중복 키(UNIQUE·PK), 존재하지 않는 FK"
B=$(val "SELECT (SELECT count(*) FROM room) || '/' || (SELECT count(*) FROM reservation) || '/' || (SELECT count(*) FROM reservation_equipment)")
O1=$($J room add --admin 1 --name A룸 --capacity 4 --rate 10000); echo "같은 이름 합주실 등록: $O1"
MR=$(val "SELECT reservation_id FROM reservation_equipment WHERE equipment_id = 1 ORDER BY reservation_id LIMIT 1")
O2=$($J try "INSERT INTO reservation_equipment VALUES ($MR, 1, 1, 0)"); echo "$O2"
D=$(day 29)
O3=$($J try "INSERT INTO reservation (user_id, room_id, period, headcount, room_rate) VALUES (999, 1, tstzrange('$D 10:00+09', '$D 12:00+09'), 2, 22000)"); echo "$O3"
O4=$($J try "INSERT INTO reservation_equipment VALUES ($MR, 99, 1, 0)"); echo "$O4"
A=$(val "SELECT (SELECT count(*) FROM room) || '/' || (SELECT count(*) FROM reservation) || '/' || (SELECT count(*) FROM reservation_equipment)")
echo "행 수 (room/reservation/reservation_equipment): 전 $B → 후 $A"
[[ "$O1" == *"23505 room_name_key"* && "$O2" == *"23505"*"reservation_equipment_pkey"* && "$O3" == *"23503"*"reservation_user_id_fkey"* && "$O4" == *"23503"* && "$B" == "$A" ]] \
  && ok "합주실 이름 중복·예약 장비 PK 중복은 23505, 없는 이용자·장비 참조는 23503으로 거부, 행 수 변화 없음" || ng "B=$B A=$A"

hdr "정리: DB 초기화 (테스트 중 해제한 운영시간 제약과 초기 데이터를 원래대로)"
trap - INT TERM
if $J db-init > /dev/null; then echo "db-init 완료"; else echo "db-init 실패: ./jamroom db-init 을 직접 실행하세요"; FAIL=$((FAIL+1)); fi

hdr "결과: PASS $PASS / FAIL $FAIL"
[ "$FAIL" -eq 0 ]       # 실패한 테스트(또는 마지막 초기화 실패)가 있으면 종료 코드 1
