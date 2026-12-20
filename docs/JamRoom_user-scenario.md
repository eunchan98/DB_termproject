# 사용자 시나리오 — JamRoom: 합주실 시간 예약 및 장비 대여 관리 시스템

| 항목 | 내용 |
|---|---|
| 팀명 | JamRoom |
| 팀원 (이름/학번) | 김은찬 / 2022112037 |
| 제출일 | 2026-12-20 |
| 문서 버전 | v4 (최종본) |

## 1. 프로젝트 개요

JamRoom은 밴드나 개인 연주자가 합주실을 30분 단위 시간 구간으로 예약하고, 앰프·마이크·키보드 같은 장비를 함께 대여하는 웹 기반 합주실 운영 시스템이다. 전화나 메신저로 예약을 받을 때 생기는 같은 시간대 중복 예약, 장비 수량 착오, 결제·환불 금액 착오를 데이터베이스 제약조건과 트랜잭션으로 막는 것을 목표로 한다. 예약할 때 바로 결제하는 선결제 방식이라, 오지 않은 팀(미입실)은 별도 제재 없이 결제한 시간이 그대로 지나간다.
관리하는 데이터는 이용자, 합주실(기본 장비 포함), 추가 장비, 방별 장비 최대 수량, 예약, 예약별 장비 대여 내역, 결제·환불, 예약 상태 변경 이력이다.
핵심 아이디어는 예약 시간을 PostgreSQL의 `tstzrange`로 저장하고 `EXCLUDE USING gist` 제약을 걸어, 같은 합주실의 겹치는 예약을 응용 프로그램이 아니라 DB가 직접 거부하게 하는 것이다. 추가 장비는 관리자가 정한 보유 수량을 행 잠금으로 보호하고, 방마다 설치할 수 있는 최대 수량은 트리거로 강제한다. 예약·장비 대여·이력·결제 저장은 하나의 트랜잭션으로 묶어 일부만 저장되는 일이 없게 하고, 취소와 환불도 한 트랜잭션에서 한 번만 일어나게 한다. 결제는 실제 결제 대행사 없이 예약 시점 요금으로 금액을 계산해 기록하는 모의 결제다.

### 주제 선정 이유

합주실 예약 서비스는 이미 많지만, 대부분은 방 예약만 온라인으로 받고 추가 악기(기타앰프, 키보드, 통기타, 베이스 등) 대여는 따로 전화나 메신저로 문의해 현장에서 따로 결제해야 한다. 그래서 가 보면 장비가 이미 다른 방에 나가 있거나, 방 요금과 장비 요금을 따로 정산해야 하는 번거로움이 생긴다. JamRoom은 방 예약, 장비 대여, 결제를 한 번의 예약으로 합쳤다. 예약 화면에서 시간대별 장비 남은 수량을 보여 주고, 방 요금과 장비 대여료를 합산해 한 번에 결제하며, 취소하면 규칙에 따라 한 번에 환불한다. 하나로 합친 만큼 방·장비·결제가 반드시 함께 저장되거나 함께 취소되어야 하고, 여러 사람이 같은 방이나 장비를 동시에 잡아도 어긋나면 안 된다. 이것을 DB 트랜잭션과 제약조건으로 보장하는 것이 이 프로젝트의 핵심이다.

## 2. 사용자

| 사용자 | 설명 | 데이터 접근 범위 |
|---|---|---|
| 이용자 (USER) | 합주실을 예약하고 장비를 대여하는 연주자 | 합주실·장비·예약 가능 시간 조회, 본인 예약 등록(결제)·취소(환불), 본인 예약 내역·결제·이력 조회, 날짜별 예약 현황표 조회(다른 사람 예약은 이름 없이 "예약됨"으로만 보임) |
| 관리자 (ADMIN) | 합주실을 운영하는 직원 | 합주실·장비 등록·수정·점검 상태 변경, 전체 예약 검색, 입실 확인, 이용 종료 일괄 마감, 통계 조회, 모든 예약 취소(전액 환불) |

웹은 이메일과 비밀번호로 로그인한다(FUNC-16). 회원가입은 없고, 로그인할 수 있는 시연 계정은 3개다. 모두 가짜 계정이다.

| 계정 | 역할 | 비밀번호 |
|---|---|---|
| admin@jamroom.test | 관리자 (user_id 1) | jamroom1234 |
| user1@jamroom.test | 이용자1 (user_id 2) | jamroom1234 |
| user2@jamroom.test | 이용자2 (user_id 3) | jamroom1234 |

- DB에는 비밀번호 원문 없이 scrypt 해시(`scrypt$솔트$해시`)만 저장한다. 나머지 이용자 38명은 지난 예약과 통계를 위한 가상 이용자라 `password_hash`가 NULL이고 로그인할 수 없다.
- 로그인하면 서버가 서명된 쿠키(HttpOnly, 12시간)를 준다. 이후 요청은 쿠키로 사용자를 확인하고, 관리자 기능은 요청마다 DB에서 `app_user.role`을 다시 확인한다(FUNC-13). 쿠키가 없거나 값을 고치면 401, 이용자가 관리자 기능을 부르면 403이다. 예약 현황표는 서버가 역할을 보고 이용자에게는 본인 예약 이름만 보내고 다른 예약은 이름을 비워서 보낸다(QRY-18).
- 시연용 CLI는 동시 요청을 보여주려고 `--user`, `--admin` 옵션으로 사용자를 직접 지정한다. 서버 안에서만 실행되는 도구라 웹 로그인을 거치지 않는다.

운영 규칙

| 규칙 | 값 |
|---|---|
| 운영 시간 | 09:00 ~ 24:00 (Asia/Seoul) |
| 예약 단위 | 30분 단위 시작·종료, 최소 1시간 ~ 최대 4시간 |
| 이용자당 미래 예약 | 최대 3건 |
| 결제 | 예약할 때 바로 결제(카드 또는 간편결제, 모의 결제). 예약 1건에 결제 1건 |
| 취소·환불 | 이용 시작 3시간 전까지 취소 가능 (변경은 취소 후 재예약). 환불은 시작 24시간 전까지 100%, 3~24시간 전 50%. 관리자가 취소하면(점검 등) 100% |
| 입실 확인 | 시작 30분 전 ~ 종료 전, 아직 RESERVED인 예약만 |
| 이용 종료 | 종료 시각이 지난 예약은 관리자의 일괄 마감으로 이용 완료가 된다. 입실하지 않은 예약도 이미 결제한 시간이므로 환불 없이 이용 완료로 닫고, 이력에 미입실로 남긴다 |
| 합주실 기본 장비 | A·B룸(8인, 22,000원): 드럼, 기타앰프 2, 베이스앰프 1, 키보드 2, 마이크 / C·D룸(6인, 19,000원): 드럼, 기타앰프 2, 베이스앰프 1, 키보드 1, 마이크 / E룸(5인, 16,000원): 드럼, 기타앰프 1, 베이스앰프 1, 키보드 1, 마이크 |
| 추가 장비 | 마이크(무료, 수량 제한 없음), 기타앰프 추가·키보드 추가(시간당 2,000원), 통기타·베이스·일렉기타(시간당 1,000원). 보유 수량은 관리자가 정하고, 고장 나면 수량을 줄이거나 사용 중지로 바꾼다 |
| 방별 최대 수량 | 기타앰프 추가·키보드 추가·통기타·베이스는 모든 방 1대, 일렉기타는 A~D룸 3대·E룸 2대 (방에 설치할 수 있는 양). 마이크는 제한 없음 |
| 요금 | (합주실 시간당 요금 + Σ 장비 시간당 대여료 × 수량) × 이용 시간. 예약 시점 요금을 저장하고, 같은 트랜잭션에서 이 금액으로 결제한다 |

## 3. 시나리오

실행 예시는 2026-12-17 12:56 `./jamroom db-init` 직후 실제로 실행한 출력이다. 초기 데이터는 실행 날짜·시각을 기준으로 만들어지므로, 다른 때 다시 실행하면 예약번호가 조금 달라질 수 있다.

아래 실행 예시는 웹 화면과 같은 서비스 함수(`lib/service`)를 호출하는 시연용 CLI `./jamroom`으로 실제 실행한 결과다. 예약번호와 시각은 실행 시점에 따라 달라진다. 초기 데이터의 이용자 이름은 `이용자N`이고 user_id는 N+1이다 (user_id 1은 관리자).

### SC-01. 이용자가 합주실과 장비를 함께 예약한다

- **사용자**: 이용자 (이용자6, user_id 7)
- **상황**: 12월 28일 저녁 3인 합주를 위해 합주실과 보컬 마이크 2개가 필요하다.
- **목표**: 원하는 시간에 비어 있는 합주실을 찾아 장비와 함께 한 번에 예약하고 결제한다.

**진행 흐름**

1. 이용자가 로그인한 뒤(웹은 이메일·비밀번호, QRY-32) 날짜 2026-12-28, 시간 19:00~21:00, 인원 3명으로 검색한다.
2. 프로그램이 `room`에서 점검 중이 아니고 수용 인원이 충분하며, `reservation`에 그 시간과 겹치는 활성 예약이 없는 합주실을 조회한다(QRY-09). 같은 시간대 장비별 가용 수량도 함께 보여준다(QRY-10).
3. 이용자가 B룸과 마이크 2개를 선택해 예약을 요청한다. 화면의 +/− 최대값은 그 시간대 남은 수량과 B룸의 최대 수량(QRY-31) 중 작은 값이다.
4. 프로그램이 트랜잭션을 시작한다.
   - `app_user` 행을 잠그고 미래 예약 수를 확인한다(QRY-01, QRY-02).
   - `room` 행을 공유 잠금으로 읽어 상태·수용 인원·요금을 확인한다(QRY-03).
   - `reservation`에 예약을 추가한다(QRY-04). 이때 EXCLUDE 제약이 시간 겹침을 검사한다.
   - `equipment` 행을 ID 순서로 잠그고(QRY-05), 보유 수량이 정해진 장비는 요청 시간의 최대 동시 사용량(30분 칸마다 대여 합계를 구해 그중 최대값)을 계산해(QRY-06) 가용 수량 안인지 확인한 뒤 `reservation_equipment`에 저장한다(QRY-07). 저장할 때 트리거 `trg_equipment_limit`가 방별 최대 수량을 검사한다. 마이크처럼 보유 수량이 비어 있는 장비는 수량 검사 없이 저장한다.
   - `reservation_history`에 생성 이력을 남긴다(QRY-08).
   - 방금 저장한 예약·장비 단가로 금액을 계산해 `payment`에 결제 1건을 저장한다(QRY-13, 모의 결제). 예약당 결제 1건은 UNIQUE 제약이 보장한다.
5. 모두 성공하면 COMMIT하고 예약 번호와 결제 금액을 보여준다. 어느 단계든 실패하면 결제도 함께 ROLLBACK된다.
6. 이용자는 내 예약 목록에서 예약과 결제·환불 금액을 확인한다(QRY-16).

**실행 예시**

```bash
$ ./jamroom search --from "2026-12-28 19:00" --to "2026-12-28 21:00" --people 3
ROOM  이름  수용  시간당 요금
----  ----  ----  -----------
5     E룸   5     16,000원
3     C룸   6     19,000원
4     D룸   6     19,000원
1     A룸   8     22,000원
2     B룸   8     22,000원

장비 가용 수량 (해당 시간대)
ID  장비           가용       시간당 대여료
--  -------------  ---------  -------------
1   마이크         제한 없음  무료
2   기타앰프 추가  2          2,000원
3   키보드 추가    1          2,000원
4   통기타         2          1,000원
5   베이스         2          1,000원
6   일렉기타       6          1,000원

방별 최대 수량 (없으면 제한 없음)
합주실  최대 수량
------  --------------------------------------------------------------
E룸     기타앰프 추가 1, 키보드 추가 1, 통기타 1, 베이스 1, 일렉기타 2
C룸     기타앰프 추가 1, 키보드 추가 1, 통기타 1, 베이스 1, 일렉기타 3
...

$ ./jamroom reserve --user 7 --room 2 --from "2026-12-28 19:00" --to "2026-12-28 21:00" --people 3 --gear 1:2
예약 완료: 예약번호 4007 / B룸 2026-12-28 19:00~21:00 / 결제 44,000원

$ ./jamroom my --user 7
예약번호  합주실  시작              종료   상태      결제      환불    
--------  ------  ----------------  -----  --------  --------  --------
4007      B룸     2026-12-28 19:00  21:00  예약      44,000원  -       
3975      E룸     2026-12-18 12:30  14:30  예약      32,000원  -       
3940      D룸     2026-12-12 10:00  12:00  이용완료  42,000원  -       
...
```

결제 금액은 B룸 22,000원 × 2시간 = 44,000원이다. 마이크는 무료라 수량만 기록된다.

**결과**: `reservation`에 (user 7, room 2, [12-28 19:00, 21:00), RESERVED, room_rate 22000) 1행, `reservation_equipment`에 (4007, 장비 1 마이크, 수량 2, unit_fee 0) 1행, `reservation_history`에 (NULL → RESERVED) 1행, `payment`에 (4007, 44000, CARD, 환불 0) 1행이 추가된다. 같은 조건으로 다시 검색하면 B룸은 결과에서 빠진다.

### SC-02. 두 이용자가 같은 합주실의 겹치는 시간을 동시에 예약한다 (예외: 동시 갱신)

- **사용자**: 이용자 A(user_id 3), 이용자 B(user_id 4)
- **상황**: C룸 12-29 19:00~21:00이 비어 있는 상태에서 A는 19:00~21:00, B는 20:00~22:00을 거의 동시에 예약한다.
- **기대 동작**: 한 건만 저장되고, 늦은 쪽은 "이미 예약된 시간" 오류를 받는다. 늦은 쪽 트랜잭션에서 실행한 작업은 전부 ROLLBACK된다.

**진행 흐름**

1. A의 트랜잭션이 `reservation`에 행을 INSERT한다(QRY-04). 아직 COMMIT 전이다. (시연용 CLI는 겹침이 눈에 보이도록 여기서 1.5초 기다린다.)
2. B의 트랜잭션도 INSERT를 시도한다. EXCLUDE 제약의 GiST 인덱스에서 A의 미커밋 행과 겹침이 발견되어, B는 A가 끝날 때까지 대기한다.
3. A가 COMMIT한다.
4. B의 INSERT가 SQLSTATE `23P01`(exclusion_violation)로 실패한다. 프로그램은 ROLLBACK하고 오류 메시지를 출력한다.
5. A가 ROLLBACK했다면 B의 INSERT는 그대로 성공한다.

**실행 예시**

```bash
$ ./jamroom race room --room 3 --from "2026-12-29 19:00" --to "2026-12-29 21:00" \
                      --other-from "2026-12-29 20:00" --other-to "2026-12-29 22:00" --users 3,4
같은 합주실(C룸) 겹치는 시간 동시 예약: user 3 2026-12-29 19:00~21:00 / user 4 2026-12-29 20:00~22:00

[12:56:15.054] [user 3] 이용자 행 잠금 요청
[12:56:15.058] [user 3] 이용자 행 잠금 획득, 미래 예약 1건 확인
[12:56:15.059] [user 3] 예약 INSERT 시도
[12:56:15.061] [user 3] 예약 INSERT 성공 (예약번호 4008, 아직 COMMIT 전)
[12:56:15.359] [user 4] 이용자 행 잠금 요청
[12:56:15.365] [user 4] 이용자 행 잠금 획득, 미래 예약 1건 확인
[12:56:15.366] [user 4] 예약 INSERT 시도                       ← 여기서 1.2초 대기
[12:56:16.567] [user 3] 결제 저장 38000원
[12:56:16.569] [user 3] ✔ 예약 완료 (예약번호 4008) COMMIT
[12:56:16.570] [user 4] ✘ 실패: 해당 시간에 이미 예약이 있습니다 (23P01 excl_room_period) → ROLLBACK

결과: 성공 1건 / 실패 1건
```

**결과**: C룸 12-29 저녁에는 user 3의 예약 1건만 남는다. user 4의 `reservation`, `reservation_equipment`, `reservation_history`, `payment` 행은 하나도 남지 않는다. 예약 가능 여부를 먼저 SELECT로 확인하고 INSERT하는 방식과 달리, 두 세션이 모두 "비어 있음"을 보고 둘 다 저장되는 일이 생기지 않는다.

### SC-03. 마지막 남은 장비를 두 이용자가 동시에 대여한다 (예외: 동시 갱신)

- **사용자**: 이용자 A(user_id 5), 이용자 B(user_id 6)
- **상황**: 키보드 추가(관리자가 정한 보유 수량 1대)를 12-29 18:00~20:00에 서로 다른 합주실(A룸, B룸)을 예약하면서 동시에 대여한다.
- **기대 동작**: 한 명만 대여에 성공한다. 실패한 쪽은 예약 자체도 저장되지 않는다(예약과 장비 대여는 함께 성공하거나 함께 실패).

**진행 흐름**

1. 두 트랜잭션이 각각 예약 행을 INSERT한다. 서로 다른 합주실이라 EXCLUDE 충돌은 없다.
2. 두 트랜잭션이 `SELECT … FROM equipment WHERE equipment_id = ANY($1) ORDER BY equipment_id FOR UPDATE`(QRY-05)를 실행한다. 먼저 잠근 A만 진행하고 B는 대기한다.
3. A가 사용량 0을 확인하고(QRY-06) 대여 내역을 저장한 뒤(QRY-07) COMMIT한다.
4. 잠금을 얻은 B가 사용량을 다시 계산한다. READ COMMITTED라 새 문장은 A가 커밋한 1대를 보므로 가용 수량이 0이 되고, 프로그램이 `InsufficientEquipment` 오류로 ROLLBACK한다.
5. 여러 장비를 함께 빌릴 때도 항상 equipment_id 오름차순으로 잠가서 교착 상태를 예방한다. 그래도 `40P01`(deadlock)이 발생하면 트랜잭션 전체를 다시 실행한다(처음 실행 포함 최대 3번, 재시도 2회).

**실행 예시**

```bash
$ ./jamroom race gear --equipment 3 --qty 1 --from "2026-12-29 18:00" --to "2026-12-29 20:00" --users 5:1,6:2
키보드 추가(보유 1) 1개를 2026-12-29 18:00~20:00에 두 이용자가 동시에 대여

[12:56:16.646] [user 5] 이용자 행 잠금 요청
[12:56:16.650] [user 5] 이용자 행 잠금 획득, 미래 예약 1건 확인
[12:56:16.651] [user 5] 예약 INSERT 시도
[12:56:16.654] [user 5] 예약 INSERT 성공 (예약번호 4010, 아직 COMMIT 전)
[12:56:16.654] [user 5] 장비 행 잠금 요청 (ID 3)
[12:56:16.656] [user 5] 장비 행 잠금 획득
[12:56:16.949] [user 6] 이용자 행 잠금 요청
[12:56:16.952] [user 6] 이용자 행 잠금 획득, 미래 예약 1건 확인
[12:56:16.954] [user 6] 예약 INSERT 시도
[12:56:16.956] [user 6] 예약 INSERT 성공 (예약번호 4011, 아직 COMMIT 전)
[12:56:16.957] [user 6] 장비 행 잠금 요청 (ID 3)              ← 여기서 1.2초 대기
[12:56:18.165] [user 5] 결제 저장 48000원
[12:56:18.166] [user 5] ✔ 예약+대여 완료 (예약번호 4010) COMMIT
[12:56:18.166] [user 6] 장비 행 잠금 획득
[12:56:18.168] [user 6] ✘ 실패: 키보드 추가 가용 수량 0 (요청 1) → ROLLBACK

결과: 성공 1건 / 실패 1건
```

**결과**: 해당 시간대 키보드 추가 대여 합계는 1로 보유 수량을 넘지 않는다. user 6의 B룸 예약 행(4011)과 결제도 롤백되어 남지 않는다.

### SC-04. 잘못된 입력과 예약 도중 중단 (예외: 제약조건 위반, 트랜잭션 중단)

- **사용자**: 이용자 (이용자7, user_id 8)
- **상황**: (a) 19:10 시작, 23:00~다음 날 01:00, 5시간 예약처럼 규칙에 맞지 않는 시간을 입력한다. (b) 장비 가용 수량보다 많이 요청한다. (c) 방의 최대 수량보다 많은 장비를 요청하거나, 앱을 거치지 않고 SQL로 장비나 두 번째 결제를 직접 넣는다. (d) 예약 트랜잭션 도중 프로그램이 강제 종료된다(Ctrl+C, 연결 끊김).
- **기대 동작**: (a)는 CHECK 제약 위반으로, (b)는 수량 검사로, (c)는 트리거 `trg_equipment_limit`와 `payment`의 UNIQUE 제약으로 거부되고 전부 ROLLBACK된다. (d)는 COMMIT 전이므로 서버가 트랜잭션을 자동으로 롤백한다. 어느 경우에도 예약만 있고 장비나 결제가 없는 반쪽 데이터가 남지 않는다.

**진행 흐름**

1. (a) 화면에서는 30분 단위 시각만 고를 수 있지만, 직접 호출해도 `reservation`의 CHECK 제약(`chk_period_30min`, `chk_period_open_hours`, `chk_period_length`)이 SQLSTATE `23514`로 거부한다.
2. (b) 예약 행 INSERT까지 성공한 뒤 장비 수량 검사에서 실패한다. 프로그램이 ROLLBACK하므로 이미 INSERT한 예약 행도 사라진다.
3. (c) 예약 행 INSERT 후 장비 저장 단계에서 트리거가 SQLSTATE `23514`(constraint `trg_equipment_limit`)로 거부해 전체가 ROLLBACK된다. `./jamroom try`로 SQL을 직접 실행해도 같은 트리거가 막고, 이미 결제된 예약에 결제를 하나 더 넣으면 UNIQUE(reservation_id)가 SQLSTATE `23505`로 막는다.
4. (d) 시연용 환경변수 `JAMROOM_PAUSE_AFTER=reservation`을 주면 예약 INSERT 직후 10초 멈춘다. 그 사이 Ctrl+C로 종료하면 연결이 끊기고, PostgreSQL이 미완료 트랜잭션을 롤백한다.

**실행 예시**

```bash
$ ./jamroom reserve --user 8 --room 2 --from "2026-12-30 19:10" --to "2026-12-30 21:10" --people 3
예약 실패: 예약 시간은 30분 단위여야 합니다 (23514 chk_period_30min)

$ ./jamroom reserve --user 8 --room 2 --from "2026-12-30 19:00" --to "2026-12-30 21:00" --people 3 --gear 3:2
예약 실패: 키보드 추가 가용 수량 1 (요청 2)

$ ./jamroom reserve --user 8 --room 5 --from "2026-12-30 13:00" --to "2026-12-30 15:00" --people 3 --gear 6:3
예약 실패: E룸에는 일렉기타을(를) 최대 2개까지 둘 수 있습니다 (요청 3) (23514 trg_equipment_limit)

$ ./jamroom try "INSERT INTO reservation_equipment VALUES (4007, 2, 2, 2000)"
실행: INSERT INTO reservation_equipment VALUES (4007, 2, 2, 2000)
→ DB가 거부: B룸에는 기타앰프 추가을(를) 최대 1개까지 둘 수 있습니다 (요청 2) (SQLSTATE 23514, trg_equipment_limit)

$ ./jamroom try "INSERT INTO payment (reservation_id, amount) VALUES (4007, 10000)"
실행: INSERT INTO payment (reservation_id, amount) VALUES (4007, 10000)
→ DB가 거부: duplicate key value violates unique constraint "payment_reservation_id_key" (SQLSTATE 23505, payment_reservation_id_key)

$ JAMROOM_PAUSE_AFTER=reservation ./jamroom reserve --user 8 --room 2 --from "2026-12-30 13:00" --to "2026-12-30 15:00" --people 3 --gear 1:2
[..] 예약 INSERT 성공 (예약번호 4015, 아직 COMMIT 전)
[..] reservation 단계 완료 (아직 COMMIT 전) - 10초 대기 중... 지금 Ctrl+C로 중단해 보세요
^C
$ ./jamroom q "SELECT (SELECT count(*) FROM reservation WHERE room_id = 2 AND period && tstzrange('2026-12-30 13:00+09','2026-12-30 15:00+09')) AS reservation, (SELECT count(*) FROM payment p JOIN reservation r USING (reservation_id) WHERE r.room_id = 2 AND r.period && tstzrange('2026-12-30 13:00+09','2026-12-30 15:00+09')) AS payment"
reservation  payment
-----------  -------
0            0      
```

**결과**: 네 경우 모두 `reservation`, `reservation_equipment`, `reservation_history`, `payment`에 새 행이 없다. 장비 가용 수량과 합주실 예약 현황도 요청 전과 같고, 중단했던 시간대는 바로 다시 예약할 수 있다.

### SC-05. 이용자가 예약을 취소하고 환불받는다

- **사용자**: 이용자 (user_id 7, user_id 9)
- **상황**: SC-01에서 만든 예약(11일 뒤)을 취소한다. 같은 요청을 두 번 보내거나, 다른 사람의 예약이나 시작 3시간 이내 예약을 취소하려고 하기도 한다. 다른 이용자는 오늘 저녁 예약을 5시간 전에 취소한다.
- **목표**: 규칙 안의 취소만 반영하고, 환불 규칙(24시간 전 100%, 3~24시간 전 50%)대로 환불액을 기록한다. 취소된 예약의 시간과 장비는 다시 예약할 수 있게 한다.

**진행 흐름**

1. 프로그램이 트랜잭션 안에서 `UPDATE reservation SET status = 'CANCELLED' WHERE reservation_id = $1 AND user_id = $2 AND status = 'RESERVED' AND 시작까지 3시간 이상`을 실행한다(QRY-11). 관리자는 user_id 조건 없이 취소한다.
2. 1행이 갱신되면 같은 트랜잭션에서 `payment`에 환불을 기록한다(QRY-14). 관리자 취소이거나 시작까지 24시간 이상 남았으면 결제액 전부, 아니면 절반이다. `refunded_at IS NULL` 조건이 있어 같은 결제를 두 번 환불하지 않고, CHECK `chk_refund_le_amount`가 결제액보다 많은 환불을 막는다.
3. 이력에 환불액을 사유로 남기고(QRY-08) COMMIT한다. 0행이면 이미 처리됐거나 3시간 이내이거나 본인 예약이 아니므로 ROLLBACK하고 사유를 알려준다(환불도 일어나지 않는다).
4. EXCLUDE 제약과 장비 사용량 계산은 활성 상태(`RESERVED`, `CHECKED_IN`)만 보므로, 취소 즉시 그 시간과 장비가 다시 예약 가능해진다.

**실행 예시**

```bash
$ ./jamroom cancel --user 7 --id 4007
취소 완료: 예약번호 4007 / 결제 44,000원 중 44,000원 환불 (100%)

$ ./jamroom cancel --user 7 --id 4007
취소 실패: 이미 취소·처리되었거나, 취소 가능 시간(시작 3시간 전)이 지났거나, 본인 예약이 아닙니다

$ ./jamroom reserve --user 9 --room 5 --from "2026-12-17 18:00" --to "2026-12-17 20:00" --people 2      # 12:56에 실행 → 시작 약 5시간 전
예약 완료: 예약번호 4016 / E룸 2026-12-17 18:00~20:00 / 결제 32,000원

$ ./jamroom cancel --user 9 --id 4016
취소 완료: 예약번호 4016 / 결제 32,000원 중 16,000원 환불 (50%)

$ ./jamroom history --user 9 --id 4016
시각              이전  이후  사유                         처리자 
----------------  ----  ----  ---------------------------  -------
2026-12-17 12:56  -     예약  예약 생성                    이용자8
2026-12-17 12:56  예약  취소  이용자 취소 (환불 16,000원)  이용자8
```

**결과**: 4007번 예약은 CANCELLED, 결제 44,000원 전액 환불, 이력 (RESERVED → CANCELLED) 1행. 두 번째 요청은 아무것도 바꾸지 않는다. 4016번은 시작 24시간 이내라 32,000원 중 16,000원만 환불된다.

### SC-06. 같은 예약을 동시에 두 번 취소한다 (예외: 동시 갱신)

- **사용자**: 이용자 (이용자12, user_id 13)
- **상황**: 결제 48,000원짜리 예약의 취소 버튼을 두 번 누르거나, 휴대폰과 PC에서 거의 동시에 취소를 요청한다.
- **기대 동작**: 취소와 환불은 한 번만 일어난다. 환불액이 결제액의 두 배가 되거나 취소 이력이 두 줄 생기면 안 된다.

**진행 흐름**

1. 요청 1의 트랜잭션이 QRY-11로 예약 행을 CANCELLED로 바꾼다. 아직 COMMIT 전이라 이 행에는 쓰기 잠금이 걸려 있다. (시연용 CLI는 경합이 보이도록 여기서 1.5초 기다린다.)
2. 요청 2도 같은 UPDATE를 실행하지만, 행 잠금 때문에 요청 1이 끝날 때까지 기다린다.
3. 요청 1이 환불(QRY-14)과 이력을 저장하고 COMMIT한다.
4. 요청 2는 READ COMMITTED에서 행을 다시 평가한다. status가 이미 CANCELLED라 `status = 'RESERVED'` 조건에 맞지 않아 0행 갱신이 되고, 프로그램은 환불 단계로 가지 않고 ROLLBACK한다.
5. 만약 환불 단계까지 가더라도 `refunded_at IS NULL` 조건 때문에 두 번째 환불은 0행이다. 조건부 갱신을 두 겹으로 둔 것이다.

**실행 예시**

```bash
$ ./jamroom reserve --user 13 --room 1 --from "2026-12-31 10:00" --to "2026-12-31 12:00" --people 2 --gear 2:1
예약 완료: 예약번호 4017 / A룸 2026-12-31 10:00~12:00 / 결제 48,000원

$ ./jamroom race cancel --user 13 --id 4017
예약 4017(결제 48,000원)을 같은 이용자가 동시에 두 번 취소 (예: 취소 버튼 두 번 클릭)

[12:56:41.605] [요청 1] 취소 UPDATE 실행
[12:56:41.608] [요청 1] 1행 갱신 (CANCELLED, 아직 COMMIT 전)
[12:56:41.908] [요청 2] 취소 UPDATE 실행                ← 행 잠금 대기
[12:56:43.111] [요청 1] 환불 48000원 / 결제 48000원
[12:56:43.114] [요청 1] ✔ 취소·환불 48,000원 COMMIT
[12:56:43.114] [요청 2] 0행 갱신 (이미 취소됐거나 취소할 수 없는 예약)
[12:56:43.115] [요청 2] ✘ 실패: 이미 취소·처리되었거나, 취소 가능 시간(시작 3시간 전)이 지났거나, 본인 예약이 아닙니다 → ROLLBACK

예약 4017 최종: 상태 CANCELLED, 결제 48,000원, 환불 48,000원, 취소 이력 1행

결과: 성공 1건 / 실패 1건
```

**결과**: 예약은 CANCELLED, `payment.refund_amount` = 48,000원(결제액과 같음), 취소 이력 1행. 늦은 요청은 아무 행도 바꾸지 않는다.

### SC-07. 관리자가 입실을 확인하고, 이용 종료를 마감하고, 합주실·장비와 통계를 관리한다

- **사용자**: 관리자 (user_id 1)
- **상황**: 도착한 팀의 입실을 확인하고, 어제 끝났는데 아직 마감되지 않은 예약(결제했지만 오지 않은 팀)을 정리한다. D룸 앰프가 고장 나 점검으로 돌리고, 키보드 추가용 건반을 1대 더 들였다. 월말에 이용 현황을 확인한다.
- **목표**: 운영 정보를 갱신하고 기간별·분류별 통계를 본다.

**진행 흐름**

1. 관리자 권한을 확인한다(QRY-28). 이용자 계정이면 거부한다.
2. 입실 확인은 `UPDATE … SET status = 'CHECKED_IN' WHERE reservation_id = $1 AND status = 'RESERVED' AND 시작 30분 전 ~ 종료 전` 조건부 갱신이다(QRY-12). 같은 예약을 두 번 확인하면 두 번째는 0행이라 거부된다.
3. 이용 종료 일괄 마감은 데이터 변경 CTE 한 문장이다(QRY-15). 종료 시각이 지난 RESERVED·CHECKED_IN 예약을 잠그고 COMPLETED로 바꾸면서, 바뀌기 전 상태에 따라 이력 사유를 "이용 시간 종료" 또는 "이용 시간 종료 (미입실)"로 남긴다. 선결제라 미입실이어도 환불하지 않는다. 입실 확인은 종료 전에만, 마감은 종료 후에만 대상이 되므로 두 작업이 같은 예약을 두고 경합하지 않는다.
4. 합주실·장비 목록을 보고(QRY-29, QRY-30) D룸 상태를 MAINTENANCE로 바꾼다(QRY-20). 진행 중인 예약 트랜잭션이 D룸에 FOR SHARE 잠금을 잡고 있으면 그 트랜잭션이 끝난 뒤 반영된다. 이후 D룸은 검색과 예약에서 제외된다.
5. 합주실의 수용 인원·요금을 고치고(QRY-20), 새 장비를 등록하고(QRY-21), 키보드 추가의 보유 수량을 1에서 2로 바꾸거나 대여료·설명을 고친다(QRY-22). 고장으로 빌려줄 수 없을 때는 반대로 수량을 줄이거나 사용 중지로 바꾼다. 모든 작업은 웹 관리 화면에서 할 수 있고, CLI(`room set`, `room add`, `equipment set`)로는 합주실 등록·수정과 장비 보유 수량·대여료·상태 변경을 할 수 있다(장비 등록과 설명 수정은 웹에서만).
6. 예약을 기간·합주실·상태·이용자 이름으로 검색하고 정렬·페이지를 넘긴다(QRY-17). 날짜별 합주실 예약 현황표(QRY-18)와 예약 처리 이력(QRY-27)도 본다.
7. 통계를 조회한다: 합주실·요일별 이용률(QRY-23), 시간대별 예약·취소 건수(QRY-24), 장비별 대여 횟수(QRY-25), 월별 매출(결제 − 환불)·환불액·취소율·미입실률(QRY-26).

**실행 예시**

```bash
$ ./jamroom demo-setup
마감 시연용: 예약 4018 (user 40, D룸 2026-12-16 18:00~20:00, 이미 끝났지만 입실 기록 없이 아직 RESERVED)
입실 시연용: 예약 4019 (user 39, E룸 2026-12-17 12:30~14:30, 진행 중·아직 입실 안 함, 결제 완료)

$ ./jamroom checkin --admin 1 --id 4019
입실 확인: 예약번호 4019

$ ./jamroom checkin --admin 1 --id 4019
오류: 입실 처리할 수 없습니다 (이미 처리된 예약이거나 입실 가능 시간이 아님)

$ ./jamroom close --admin 1
이용 완료 처리 1건 (그중 입실하지 않은 예약 1건, 선결제라 환불 없음)

$ ./jamroom history --user 1 --id 4018
시각              이전  이후      사유                     처리자  
----------------  ----  --------  -----------------------  --------
2026-12-17 12:56  -     예약      예약 생성 (시연 데이터)  이용자39
2026-12-17 12:56  예약  이용완료  이용 시간 종료 (미입실)  관리자  

$ ./jamroom room set --admin 1 --id 4 --status MAINTENANCE --memo "앰프 수리"
D룸 상태 변경: AVAILABLE → MAINTENANCE

$ ./jamroom equipment set --admin 1 --id 3 --qty 2
키보드 추가: 보유 1 → 2, 상태 ACTIVE

$ ./jamroom stats --admin 1 --from 2026-08-01 --to 2026-12-01
[월별 매출·환불·미입실] 2026-08-01 ~ 2026-12-01  (매출 = 결제 − 환불, 이용월 기준)
월       매출         환불       취소  취소율  미입실  미입실률
-------  -----------  ---------  ----  ------  ------  --------
2026-08  9,057,000원  784,000원  20    10.4%   14      8.1%    
2026-09  7,399,000원  608,000원  15    9.6%    11      7.8%    
2026-10  8,634,500원  949,500원  24    12.4%   16      9.5%    
2026-11  7,659,500원  574,500원  12    7.4%    12      8.0%    
...

$ ./jamroom room set --admin 7 --id 4 --status AVAILABLE
오류: 권한 없음: 관리자만 사용할 수 있는 기능입니다
```

**결과**: 입실 확인한 예약은 CHECKED_IN, 어제 끝난 미입실 예약은 COMPLETED(환불 0, 이력 사유 미입실)가 된다. `room`, `equipment` 행이 갱신된다. 통계 조회는 데이터를 바꾸지 않는다. 이용자 계정의 관리자 기능 호출은 DB 변경 없이 거부된다. 웹 화면에서는 같은 기능을 "입실 관리", "합주실·장비", "대시보드" 탭에서 쓴다.

## 4. 시스템 구조

### 4.1 구성 요소

```
[이용자/관리자 브라우저] ──HTTP(60000번대 포트)──▶ [웹 서버 (TypeScript → Node.js, Express)]
                                                     │  /api/* 라우트 → lib/service/*.ts (업무 규칙·트랜잭션)
[시연용 CLI ./jamroom] ─────────────────────────────▶│  같은 서비스 함수를 호출 (동시성·중단 시연, 테스트)
                                                     │
                                                     └──SQL (pg, 매개변수화 질의 $1, $2 …)──▶ [PostgreSQL 16, 127.0.0.1:5433]
                                                         오류 시 ROLLBACK, 교착 시 재시도            └─ DB: 서버 아이디 (btree_gist 확장)
```

| 구성 요소 | 역할 | 사용 기술 |
|---|---|---|
| 웹 화면 (`public/`) | 로그인, 예약하기(결제), 내 예약(결제·환불), 예약 현황표, 관리자 입실 관리, 예약 검색, 합주실·장비 관리, 대시보드 (탭 7개) | HTML, CSS, JavaScript (fetch로 /api 호출) |
| 웹 서버 (`server.ts`) | 로그인·로그아웃, 쿠키로 사용자 확인(쿠키 없으면 401), HTTP 요청을 서비스 함수로 연결, 오류를 JSON 메시지로 변환 | TypeScript 5, Node.js 18 이상, Express 4 |
| 로그인 (`lib/password.ts`, `lib/session.ts`) | 비밀번호 scrypt 해시·비교, 쿠키 서명·검증(HMAC-SHA256, 키는 `.env`의 `SESSION_SECRET`) | Node.js 내장 crypto |
| 서비스 계층 (`lib/service`) | 업무 규칙과 트랜잭션 처리 (FUNC-01 ~ FUNC-16) | TypeScript, node-postgres(pg) 8 |
| 질의 (`lib/queries.ts`) | 명세서 Query 시트의 QRY-01 ~ QRY-32와 같은 SQL. 명세서 데이터(spec_data.py)에서 자동 생성해 문서와 코드가 어긋나지 않게 함 | SQL |
| DB 접속 (`lib/db.ts`) | 연결 풀(최대 5개), 세션 시간대 Asia/Seoul, `withTransaction`(BEGIN/COMMIT/ROLLBACK, 40P01·40001 재시도) | pg Pool, 접속 정보는 `.env`의 `DATABASE_URL` |
| 시연용 CLI (`scripts/cli.ts`, `./jamroom`) | 시나리오 실행, 동시 요청 시연(race), 중단 시연, EXPLAIN 비교, DB 초기화 | Node.js |
| 테스트 (`scripts/run_tests.sh`) | 명세서 TEST-01 ~ TEST-18 자동 실행·판정 | bash |
| DBMS | 데이터 저장, 제약조건·EXCLUDE·행 잠금으로 무결성 보장 | PostgreSQL 16 + btree_gist |

### 4.2 테이블 구성

| 테이블 | 설명 | 기본키 | 외래키 | 주요 제약조건 (UNIQUE, CHECK, NOT NULL) |
|---|---|---|---|---|
| app_user | 이용자·관리자, 로그인 비밀번호 해시 | user_id | - | `UNIQUE(email)`, `CHECK (role IN ('USER','ADMIN'))`, `CHECK (password_hash IS NULL OR password_hash LIKE 'scrypt$%$%')`, name·email·role NOT NULL |
| room | 합주실 | room_id | - | `UNIQUE(name)`, `CHECK (capacity > 0)`, `CHECK (hourly_rate >= 0)`, `CHECK (status IN ('AVAILABLE','MAINTENANCE'))` |
| equipment | 추가 장비 (설명, 보유 수량, 시간당 대여료, 상태) | equipment_id | - | `UNIQUE(name)`, `CHECK (total_qty IS NULL OR total_qty >= 0)`(NULL = 수량 제한 없음), `CHECK (hourly_fee >= 0)`, category·status CHECK |
| room_equipment_limit | 방마다 설치할 수 있는 추가 장비 최대 수량 (행이 없으면 제한 없음, 0이면 추가 불가) | (room_id, equipment_id) | room_id → room, equipment_id → equipment | `CHECK (max_qty >= 0)` |
| reservation | 합주실 예약 (시간 구간 `period tstzrange`) | reservation_id | user_id → app_user, room_id → room | `EXCLUDE USING gist (room_id WITH =, period WITH &&) WHERE (status IN ('RESERVED','CHECKED_IN'))`, `chk_period_bounds`([시작, 종료)), `chk_period_30min`, `chk_period_length`(1~4시간), `chk_period_open_hours`(09~24시), `CHECK (headcount > 0)`, status CHECK |
| reservation_equipment | 예약별 대여 장비와 수량, 예약 시점 대여료 | (reservation_id, equipment_id) | reservation_id → reservation, equipment_id → equipment | `CHECK (quantity > 0)`, `CHECK (unit_fee >= 0)`, 트리거 `trg_equipment_limit`(BEFORE INSERT/UPDATE): quantity ≤ 그 방의 max_qty |
| payment | 예약의 선결제와 환불 (모의 결제) | payment_id | reservation_id → reservation | `UNIQUE(reservation_id)`(예약당 결제 1건), `CHECK (amount > 0)`, `CHECK (refund_amount >= 0)`, `chk_refund_le_amount`(환불액 ≤ 결제액), `chk_refund_time`(환불 시각과 환불액은 함께 있음), method CHECK |
| reservation_history | 예약 상태 변경 이력 (처리자, 시각, 변경 전후 상태, 사유) | history_id | reservation_id → reservation, changed_by → app_user | from_status·to_status CHECK, `CHECK (from_status IS DISTINCT FROM to_status)`, to_status·changed_at NOT NULL |

- 정규화 수준: 3NF (아래 함수 종속 기준으로는 모든 결정자가 후보키라 BCNF까지 만족한다). 근거는 4.2.2에 있다.

#### 4.2.1 데이터 사전

키: PK 기본키, FK 외래키, UQ 유일. NULL 열의 "불가"는 NOT NULL이다. 각 표의 컬럼 순서는 `db/schema.sql`과 같다.

app_user — 이용자와 관리자

| 컬럼 | 의미 | 자료형 | 키 | NULL | 기본값 | 제약·비고 |
|---|---|---|---|---|---|---|
| user_id | 사용자 번호 | SERIAL(INT) | PK | 불가 | 자동 증가 | |
| name | 이름 | VARCHAR(50) | | 불가 | | |
| email | 이메일, 로그인 아이디 | VARCHAR(100) | UQ | 불가 | | |
| phone | 연락처 | VARCHAR(20) | | 허용 | | 없으면 NULL |
| role | 역할 | VARCHAR(10) | | 불가 | 'USER' | USER, ADMIN |
| password_hash | 비밀번호 해시 | TEXT | | 허용 | | `scrypt$솔트$해시` 형식. NULL이면 로그인 불가 |
| created_at | 가입 시각 | TIMESTAMPTZ | | 불가 | now() | |

room — 합주실

| 컬럼 | 의미 | 자료형 | 키 | NULL | 기본값 | 제약·비고 |
|---|---|---|---|---|---|---|
| room_id | 합주실 번호 | SERIAL(INT) | PK | 불가 | 자동 증가 | |
| name | 이름 (A룸 등) | VARCHAR(30) | UQ | 불가 | | |
| capacity | 수용 인원 | INT | | 불가 | | > 0 |
| hourly_rate | 현재 시간당 요금(원) | INT | | 불가 | | ≥ 0 |
| status | 운영 상태 | VARCHAR(12) | | 불가 | 'AVAILABLE' | AVAILABLE, MAINTENANCE |
| description | 기본 장비 안내 (줄마다 하나) | TEXT | | 허용 | | 안내가 없으면 NULL |

equipment — 추가 장비

| 컬럼 | 의미 | 자료형 | 키 | NULL | 기본값 | 제약·비고 |
|---|---|---|---|---|---|---|
| equipment_id | 장비 번호 | SERIAL(INT) | PK | 불가 | 자동 증가 | |
| name | 장비 이름 | VARCHAR(50) | UQ | 불가 | | |
| category | 분류 | VARCHAR(20) | | 불가 | | MIC, AMP, KEYBOARD, GUITAR, BASS |
| description | 옵션 안내 문구 | TEXT | | 허용 | | |
| total_qty | 보유 수량 | INT | | 허용 | | ≥ 0. NULL이면 수량 제한 없음(마이크) |
| hourly_fee | 현재 시간당 대여료(원) | INT | | 불가 | | ≥ 0 (마이크는 0) |
| status | 대여 가능 여부 | VARCHAR(10) | | 불가 | 'ACTIVE' | ACTIVE, INACTIVE |

room_equipment_limit — 방별 추가 장비 최대 수량

| 컬럼 | 의미 | 자료형 | 키 | NULL | 기본값 | 제약·비고 |
|---|---|---|---|---|---|---|
| room_id | 합주실 | INT | PK, FK → room | 불가 | | ON DELETE CASCADE |
| equipment_id | 장비 | INT | PK, FK → equipment | 불가 | | ON DELETE CASCADE |
| max_qty | 그 방에 둘 수 있는 최대 수량 | INT | | 불가 | | ≥ 0. 행이 없으면 제한 없음, 0이면 추가 불가 |

reservation — 합주실 예약

| 컬럼 | 의미 | 자료형 | 키 | NULL | 기본값 | 제약·비고 |
|---|---|---|---|---|---|---|
| reservation_id | 예약 번호 | SERIAL(INT) | PK | 불가 | 자동 증가 | |
| user_id | 예약한 이용자 | INT | FK → app_user | 불가 | | |
| room_id | 예약한 합주실 | INT | FK → room | 불가 | | |
| period | 이용 시간 구간 [시작, 종료) | TSTZRANGE | | 불가 | | 30분 단위, 1~4시간, 09~24시. EXCLUDE로 같은 방 겹침 금지 |
| headcount | 인원 | INT | | 불가 | | > 0, 수용 인원 이하(앱에서 확인) |
| room_rate | 예약 시점 시간당 요금(원) | INT | | 불가 | | ≥ 0. 4.2.2 참고 |
| status | 예약 상태 | VARCHAR(12) | | 불가 | 'RESERVED' | RESERVED, CHECKED_IN, COMPLETED, CANCELLED. 입실하지 않고 끝난 예약도 COMPLETED(이력으로 구분) |
| created_at | 예약한 시각 | TIMESTAMPTZ | | 불가 | now() | |

reservation_equipment — 예약별 대여 장비

| 컬럼 | 의미 | 자료형 | 키 | NULL | 기본값 | 제약·비고 |
|---|---|---|---|---|---|---|
| reservation_id | 예약 | INT | PK, FK → reservation | 불가 | | ON DELETE CASCADE |
| equipment_id | 장비 | INT | PK, FK → equipment | 불가 | | |
| quantity | 대여 수량 | INT | | 불가 | | > 0, 트리거로 방별 최대 수량 이하 |
| unit_fee | 예약 시점 시간당 대여료(원) | INT | | 불가 | | ≥ 0. 4.2.2 참고 |

payment — 선결제와 환불

| 컬럼 | 의미 | 자료형 | 키 | NULL | 기본값 | 제약·비고 |
|---|---|---|---|---|---|---|
| payment_id | 결제 번호 | SERIAL(INT) | PK | 불가 | 자동 증가 | |
| reservation_id | 결제한 예약 | INT | FK → reservation, UQ | 불가 | | 예약당 1건. ON DELETE CASCADE |
| amount | 결제 금액(원) | INT | | 불가 | | > 0. 예약 시점 요금 × 시간. 4.2.2 참고 |
| method | 결제 수단 | VARCHAR(10) | | 불가 | 'CARD' | CARD, EASY_PAY (모의 결제) |
| paid_at | 결제 시각 | TIMESTAMPTZ | | 불가 | now() | 예약과 같은 트랜잭션 |
| refund_amount | 환불 금액(원) | INT | | 불가 | 0 | 0 ≤ refund_amount ≤ amount |
| refunded_at | 환불 시각 | TIMESTAMPTZ | | 허용 | | NULL이면 환불 전. 환불액이 0이 아니면 반드시 있음 |

reservation_history — 예약 상태 변경 이력

| 컬럼 | 의미 | 자료형 | 키 | NULL | 기본값 | 제약·비고 |
|---|---|---|---|---|---|---|
| history_id | 이력 번호 | SERIAL(INT) | PK | 불가 | 자동 증가 | |
| reservation_id | 대상 예약 | INT | FK → reservation | 불가 | | ON DELETE CASCADE |
| changed_by | 처리한 사람 | INT | FK → app_user | 불가 | | |
| from_status | 변경 전 상태 | VARCHAR(12) | | 허용 | | NULL이면 최초 생성 |
| to_status | 변경 후 상태 | VARCHAR(12) | | 불가 | | from_status와 달라야 함 |
| reason | 사유·메모 | VARCHAR(200) | | 허용 | | 취소 시 환불액, 마감 시 미입실 여부 포함 |
| changed_at | 처리 시각 | TIMESTAMPTZ | | 불가 | now() | |

#### 4.2.2 정규화 근거

함수 종속 (→ 왼쪽이 정해지면 오른쪽이 하나로 정해진다)

| 테이블 | 함수 종속 | 후보키 |
|---|---|---|
| app_user | user_id → name, email, phone, role, password_hash, created_at / email → user_id | user_id, email |
| room | room_id → name, capacity, hourly_rate, status, description / name → room_id | room_id, name |
| equipment | equipment_id → name, category, description, total_qty, hourly_fee, status / name → equipment_id | equipment_id, name |
| room_equipment_limit | (room_id, equipment_id) → max_qty | (room_id, equipment_id) |
| reservation | reservation_id → user_id, room_id, period, headcount, room_rate, status, created_at | reservation_id |
| reservation_equipment | (reservation_id, equipment_id) → quantity, unit_fee | (reservation_id, equipment_id) |
| payment | payment_id → reservation_id, amount, method, paid_at, refund_amount, refunded_at / reservation_id → payment_id | payment_id, reservation_id |
| reservation_history | history_id → reservation_id, changed_by, from_status, to_status, reason, changed_at | history_id |

- 1NF: 모든 컬럼이 하나의 값만 가진다. 예약 하나에 장비가 여러 개 붙는 부분은 `reservation_equipment`로 분리했다. 방별 최대 수량도 (방, 장비) 쌍마다 값이 하나라 `room_equipment_limit`로 분리했다. room에 "일렉기타 최대", "베이스 최대" 같은 컬럼을 두면 반복 그룹이 된다. `period`는 시작과 종료를 묶은 범위형 값 하나로 다룬다.
- 2NF: 복합키 테이블에서 quantity·unit_fee는 (예약, 장비) 쌍 전체에, max_qty는 (방, 장비) 쌍 전체에 종속한다. 키의 일부에만 종속하는 컬럼이 없다. 장비 이름이나 방 이름은 각자 테이블에만 있다.
- 3NF: 키가 아닌 컬럼이 다른 키가 아닌 컬럼을 결정하는 경우(이행 종속)가 없다. 예를 들어 예약에 합주실 이름·수용 인원을 넣지 않았다. 그 값들은 room_id → room을 거쳐서만 얻는다.
- 결제 정보는 예약과 1:1이지만 예약 테이블에 넣지 않고 `payment`로 분리했다. 결제하지 않은 예약(시연용 직접 입력 등)과 환불 정보가 예약 상태와 다른 생명주기를 갖고, 결제 관련 제약(환불액 ≤ 결제액)을 한 테이블에 모을 수 있다.
- 계산할 수 있는 값은 저장하지 않는다. 장비 가용 수량은 시간대마다 `total_qty − 최대 동시 사용량`으로(QRY-06, QRY-10) 계산한다. 앞뒤로 이어지는 대여(13~14시, 14~15시)는 동시에 쓰지 않으므로 합치지 않는다. 시간대마다 값이 달라 컬럼 하나로 둘 수 없고, 저장하면 갱신을 빠뜨렸을 때 서로 어긋난다.

비정규화로 보일 수 있는 부분: 이유와 위험

| 컬럼 | 왜 따로 저장하나 | 위험 | 대응 |
|---|---|---|---|
| reservation.room_rate, reservation_equipment.unit_fee | 예약 시점 요금이다. room.hourly_rate나 equipment.hourly_fee는 나중에 바뀔 수 있는데, 지난 예약의 금액과 매출 통계는 그때 요금으로 남아야 한다. 현재 요금이 아니라 "그 예약의 약정 요금"이라는 별개 사실이라 room_id → hourly_rate의 이행 종속이 아니다 | 예약할 때 잘못된 값을 복사하면 그 예약만 틀린 금액으로 남는다 | 같은 트랜잭션에서 room을 FOR SHARE로 읽은 값(QRY-03)과 equipment를 FOR UPDATE로 읽은 값(QRY-05)을 그대로 복사한다. 저장 뒤에는 바꾸는 질의가 없다 |
| payment.amount | (room_rate + Σ unit_fee × 수량) × 시간으로 계산할 수도 있지만, 결제 금액은 "실제로 청구한 금액"이라는 거래 사실이다. 매출 통계와 환불 상한(환불액 ≤ 결제액 CHECK)의 기준이 된다 | 계산 요금과 결제액이 어긋날 수 있다 | 예약·장비를 저장한 같은 트랜잭션에서 INSERT … SELECT로 계산해 저장한다(QRY-13). 예약 뒤 장비를 바꾸는 기능이 없고, TEST-15에서 결제액 ≠ 계산 요금인 결제가 0건임을 확인한다 |

NULL 처리

| 컬럼 | NULL의 뜻 | 질의에서 다루는 방법 |
|---|---|---|
| equipment.total_qty | 보유 수량 제한 없음 (마이크) | 가용 수량 계산과 수량 검사를 건너뛴다(QRY-10은 NULL을 그대로 돌려줌, FUNC-02) |
| payment.refunded_at | 아직 환불하지 않음 | 환불 질의(QRY-14)가 `refunded_at IS NULL`일 때만 갱신해 두 번 환불하지 않는다. `chk_refund_time`으로 환불액과 함께 있거나 함께 없다 |
| app_user.password_hash | 로그인할 수 없는 가상 이용자 | 로그인할 때 해시가 없으면 "이메일 또는 비밀번호가 맞지 않습니다"로 거부 |
| reservation_history.from_status | 최초 생성 이력 | `IS DISTINCT FROM`으로 비교해 NULL과 값도 서로 다르다고 본다 |
| room_equipment_limit 행 없음 | 그 방·장비는 최대 수량 제한 없음 | 트리거가 행이 없으면 통과시킨다. 화면은 LEFT JOIN 결과가 없으면 남은 수량만 본다 |
| 집계 결과 | 장비를 안 빌린 예약은 장비 요금 합이 NULL | `COALESCE(SUM(...), 0)`으로 0원 처리(QRY-13). 완료 예약이 없는 달의 미입실률은 `NULLIF`로 0 나누기를 막는다(QRY-26) |

### 4.3 트랜잭션·동시성 처리

기본 격리 수준은 READ COMMITTED다. 모든 트랜잭션은 `withTransaction` 헬퍼로 실행하고, 오류가 나면 ROLLBACK한다. `40P01`(deadlock)과 `40001`(serialization failure)이 나면 트랜잭션 전체를 다시 실행한다(처음 실행 포함 최대 3번, 재시도 2회).

| 작업 | 트랜잭션 범위 (포함되는 질의 ID) | 격리 수준 · 잠금 방식 | 사용 이유 |
|---|---|---|---|
| 예약 + 장비 대여 + 결제 (FUNC-02) | QRY-01 ~ QRY-08, QRY-13 | READ COMMITTED. app_user `FOR UPDATE` → room `FOR SHARE` → reservation INSERT(EXCLUDE) → equipment `FOR UPDATE` (ID 오름차순) → 사용량 계산 → INSERT → 결제 INSERT | 겹치는 예약은 EXCLUDE가 커밋 시점 기준으로 막는다. 장비 수량은 "읽고 확인 후 저장" 사이에 다른 대여가 끼지 않도록 장비 행을 잠근다. 이용자 행 잠금은 같은 이용자의 동시 요청으로 미래 예약 3건을 넘는 것을 막는다. 잠금 순서를 고정해 교착 상태를 예방한다. 결제는 마지막 단계라 앞에서 실패하면 결제도 남지 않는다. |
| 방별 최대 수량 검사 (FUNC-02 안의 QRY-07) | QRY-07 (트리거가 같은 트랜잭션 안에서 실행) | 행 단위 트리거. 한 예약의 장비 수량은 PK (reservation_id, equipment_id) 행 하나라 다른 트랜잭션과 경합하지 않음 | 앱을 거치지 않은 INSERT·UPDATE까지 DB가 막는다. 위반 시 23514로 예약 전체가 ROLLBACK된다. |
| 예약 취소 + 환불 (FUNC-03) | QRY-11, QRY-14, QRY-08 | READ COMMITTED + 조건부 UPDATE 두 겹 (`status = 'RESERVED'`, `refunded_at IS NULL`) | 동시에 두 번 취소해도 뒤 요청은 행 잠금 대기 후 0행이 되어 취소·환불이 한 번만 일어난다(갱신 손실·이중 환불 방지). 상태 변경·환불·이력을 함께 반영한다. |
| 입실 확인 (FUNC-04) | QRY-12, QRY-08 | READ COMMITTED + 조건부 UPDATE | 같은 예약을 두 번(또는 동시에) 확인해도 행 쓰기 잠금과 재평가 때문에 한 번만 1행을 갱신한다. |
| 이용 종료 일괄 마감 (FUNC-05) | QRY-15 | READ COMMITTED. 데이터 변경 CTE 한 문장에서 대상 `FOR UPDATE` → 상태 변경 → 이력 저장 | 상태만 바뀌고 이력이 빠지는 일을 막는다. 입실 확인(종료 전)과 대상 시간이 겹치지 않아 경합하지 않는다. |
| 합주실·장비 수정 (FUNC-10, FUNC-11) | QRY-20, QRY-22 | 단일 UPDATE. 진행 중인 예약의 `FOR SHARE`(room)·`FOR UPDATE`(equipment)가 끝날 때까지 대기 | 예약 저장 도중 합주실이 점검으로 바뀌거나 장비 수량이 바뀌어 규칙이 깨지는 것을 막는다. |
| 조회·통계 (FUNC-01, 06 ~ 09, 12, 15) | QRY-09, 10, 16 ~ 18, 23 ~ 27, 29, 30 | 트랜잭션 없음 (단일 SELECT) | 읽기 전용이라 잠금이 필요 없다. |

### 4.4 인덱스

| 인덱스 | 테이블(컬럼) | 사용하는 질의 ID | 이유 |
|---|---|---|---|
| excl_room_period (EXCLUDE가 만드는 GiST) | reservation(room_id, period) | QRY-04, QRY-09, QRY-18 | 겹침 제약 검사와 "이 시간대에 비어 있는 합주실" 검색을 인덱스로 처리한다. btree_gist 확장으로 room_id(=)와 period(&&)를 한 인덱스에 담는다. |
| idx_reservation_user_start | reservation(user_id, lower(period)) | QRY-02, QRY-16 | 이용자별 미래 예약 수 확인과 내 예약 목록을 시작 시각 순으로 정렬 없이 조회한다. |
| idx_reservation_status_start | reservation(status, lower(period)) | QRY-15, QRY-17, QRY-23, QRY-24, QRY-26 | 이용 종료 마감 대상(RESERVED·CHECKED_IN이면서 끝난 예약) 탐색과 상태·기간별 검색, 통계에 쓴다. |
| idx_res_equipment_equipment | reservation_equipment(equipment_id) | QRY-06, QRY-10, QRY-25 | PK가 (reservation_id, equipment_id) 순서라 장비 기준 조회에는 쓸 수 없어서 별도로 만든다. |
| idx_history_reservation | reservation_history(reservation_id, changed_at) | QRY-26, QRY-27 | 예약별 처리 이력을 시간 순으로 조회하고, 통계에서 예약별 입실 기록 유무를 확인한다. |
| payment_reservation_id_key (UNIQUE가 만드는 B-tree) | payment(reservation_id) | QRY-14, QRY-16, QRY-26 | 예약당 결제 1건을 보장하면서, 예약 번호로 결제를 바로 찾는다. |

검증 결과 (`./jamroom explain`, 예약·결제 4,006행·이력 11,242행, 2026-12-17 실행): 트랜잭션 안에서 인덱스를 삭제하고 `EXPLAIN ANALYZE`를 실행한 뒤 ROLLBACK해 비교했다. 실행 시간은 돌릴 때마다 조금씩 다르지만 실행 계획과 차이의 방향은 같다.

| 질의 | 인덱스 있음 | 인덱스 없음 |
|---|---|---|
| QRY-16 내 예약 목록 | Index Scan Backward (idx_reservation_user_start), 0.072 ms | Seq Scan + Sort, 0.997 ms |
| QRY-17 예약 복합 검색 (취소, 최근 60일) | Index Scan Backward (idx_reservation_status_start), 0.100 ms | Seq Scan + Sort, 0.445 ms |
| QRY-27 예약 처리 이력 | Index Scan (idx_history_reservation), 0.033 ms | Seq Scan, 0.593 ms |

### 4.5 실행 환경과 초기화 절차

- 실행 서버: 실습 서버 203.252.136.17 (Ubuntu 24.04, SSH 포트 22222)
- PostgreSQL 버전: 16, DB 이름·사용자 = 서버 아이디, btree_gist 확장
  - 서버 안에서 실행하는 프로그램(웹 서버, CLI, 서버의 psql): 127.0.0.1:5433
  - 서버 밖(내 PC의 DBeaver·psql)에서 확인할 때: 203.252.136.17:15433
- 웹 포트: 60037 (60000 ~ 60999 중 사용 중이 아닌 번호를 setup.sh가 자동 선택)
- Node.js: 18 이상이 필요하다. 라이브러리는 `src/package-lock.json`에 고정된 버전(TypeScript 5.9, Express 4.22, pg 8.23)을 `npm ci`로 설치한다.
- 접속 정보: `.env`의 `DATABASE_URL=postgres://<아이디>:<DB비밀번호>@127.0.0.1:5433/<아이디>` (setup.sh가 비밀번호를 입력받아 URL 인코딩해서 만들고, 저장소·제출 파일에는 `.env.example`만 포함)
- 처음 설치: `src/`에서 `npm ci && npm run build`로 빌드한 뒤 `bash setup.sh` (스키마 생성 + 초기 데이터 입력 + 웹 실행)
- 스키마 생성 + 초기 데이터만 다시: `./jamroom db-init` (= `db/schema.sql` → `db/seed.sql` 실행. psql이 있으면 `psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5433 -d "$(whoami)" -f db/schema.sql`, `-f db/seed.sql`과 같다)
- 웹 실행·중지: `bash setup.sh start`, `bash setup.sh stop` → 브라우저 `http://203.252.136.17:60037` (외부 접속이 막혀 있으면 `ssh -p 22222 -L 60037:localhost:60037 <아이디>@203.252.136.17` 후 `http://localhost:60037`)
- 로그인 쿠키 서명 키: setup.sh가 `.env`에 `SESSION_SECRET`(무작위 64자리)을 자동으로 추가한다. 시연 계정은 2장 표 참고
- 테스트 18개 자동 실행: `bash scripts/run_tests.sh` (시작과 끝에 DB를 초기화하고, 실패가 있으면 종료 코드 1)
- 소스 수정 후 다시 빌드: `npm run build`

## 5. 역할 분담

| 팀원 | 담당 |
|---|---|
| 김은찬 | 1인 팀으로 전체 담당. 요구사항·ERD·정규화 설계, 스키마·시드·트리거 작성(REQ-01 ~ REQ-15), 서비스 함수와 트랜잭션 구현(FUNC-01 ~ FUNC-16), 로그인과 웹 화면, 시연용 CLI, 테스트(TEST-01 ~ TEST-18)와 EXPLAIN 분석, 실습 서버 배포 |

## 6. UML 다이어그램

### 6.1 유스케이스 다이어그램

```mermaid
flowchart LR
    U(["👤 이용자"])
    A(["👤 관리자"])

    subgraph JamRoom
        UC1(["예약 가능 합주실 검색"])
        UC2(["합주실 예약"])
        UC3(["장비 대여"])
        UC4(["예약 취소"])
        UC5(["내 예약·이력 조회"])
        UC12(["예약 현황표 조회"])
        UC6(["입실 확인"])
        UC7(["이용 종료 일괄 마감"])
        UC8(["합주실·장비 관리"])
        UC9(["예약 검색"])
        UC10(["통계 조회"])
        UC11(["결제"])
        UC13(["환불"])
        UC0(["로그인"])
    end

    U --- UC0
    A --- UC0
    U --- UC1
    U --- UC2
    U --- UC4
    U --- UC5
    U --- UC12
    A --- UC4
    A --- UC6
    A --- UC7
    A --- UC8
    A --- UC9
    A --- UC10
    A --- UC12
    UC3 -. "«extend»" .-> UC2
    UC2 -. "«include»" .-> UC11
    UC4 -. "«include»" .-> UC13
    UC2 -. "«include»" .-> UC0
    UC8 -. "«include»" .-> UC0
```

### 6.2 시퀀스 다이어그램 — 예약 + 장비 대여 + 결제 트랜잭션 (SC-01, SC-02, SC-03)

```mermaid
sequenceDiagram
    actor U as 이용자
    participant W as 웹 응용 프로그램 (createReservation)
    participant D as PostgreSQL

    U->>W: 예약 요청 (합주실, 시간, 인원, 장비, 결제 수단)
    W->>D: BEGIN (READ COMMITTED)
    W->>D: QRY-01 SELECT … FROM app_user … FOR UPDATE
    D-->>W: role
    W->>D: QRY-02 미래 예약 수 조회
    alt 미래 예약 3건
        W->>D: ROLLBACK
        W-->>U: 예약 불가 안내
    end
    W->>D: QRY-03 SELECT … FROM room … FOR SHARE
    W->>D: QRY-04 INSERT INTO reservation (period = tstzrange)
    alt 겹치는 활성 예약 존재 (EXCLUDE 위반 23P01)
        D-->>W: ERROR 23P01
        W->>D: ROLLBACK
        W-->>U: 이미 예약된 시간
    else 정상
        D-->>W: reservation_id
    end
    W->>D: QRY-05 SELECT … FROM equipment … ORDER BY id FOR UPDATE
    W->>D: QRY-06 시간대 장비 최대 동시 사용량
    alt 가용 수량 부족
        W->>D: ROLLBACK (예약 행도 취소)
        W-->>U: 장비 수량 부족
    else 충분
        W->>D: QRY-07 INSERT INTO reservation_equipment
        Note over D: 트리거 trg_equipment_limit가<br/>방별 최대 수량 검사 (넘으면 23514 → 전체 ROLLBACK)
        W->>D: QRY-08 INSERT INTO reservation_history
        W->>D: QRY-13 INSERT INTO payment SELECT (예약·장비 단가로 금액 계산)
        Note over D: UNIQUE(reservation_id)로 예약당 결제 1건
        W->>D: COMMIT
        W-->>U: 예약 완료 (예약번호, 결제 금액)
    end
```

### 6.3 시퀀스 다이어그램 — 같은 예약을 동시에 두 번 취소 (SC-06)

```mermaid
sequenceDiagram
    actor U as 이용자
    participant W1 as 요청 1 (cancelReservation)
    participant W2 as 요청 2 (cancelReservation)
    participant D as PostgreSQL

    U->>W1: 예약 4017 취소
    W1->>D: BEGIN
    W1->>D: QRY-11 UPDATE reservation SET status='CANCELLED' WHERE id=4017 AND status='RESERVED' AND 시작까지 3시간 이상
    Note over D: 1행 갱신, 예약 4017 행에 쓰기 잠금
    U->>W2: 예약 4017 취소 (버튼 한 번 더)
    W2->>D: BEGIN
    W2->>D: QRY-11 같은 UPDATE
    Note over W2,D: 행 잠금 대기
    W1->>D: QRY-14 UPDATE payment SET refund_amount=… WHERE reservation_id=4017 AND refunded_at IS NULL
    W1->>D: QRY-08 이력 (RESERVED → CANCELLED, 환불 48,000원)
    W1->>D: COMMIT
    D-->>W2: 행 재평가 → status가 CANCELLED라 0행 갱신
    W2->>D: ROLLBACK (환불 단계로 가지 않음)
    W2-->>U: 이미 취소된 예약입니다
```

## 7. 기타 메모

- 실제 결제 대행사(PG)와 출입 장치 연동은 구현하지 않는다. 결제는 예약 트랜잭션 안에서 금액을 계산해 `payment`에 기록하는 모의 결제다. 실제 PG를 붙이면 외부 응답을 DB 트랜잭션 안에서 기다릴 수 없으므로 "결제 대기" 상태로 시간을 먼저 잡고 결제 완료 시 확정하는 구조로 바꾼다.
- 시각은 모두 `timestamptz`로 저장하고, 운영 시간 판단과 통계는 Asia/Seoul 기준이다.
- 예약 시간 구간은 `[시작, 종료)` 반열린 구간이다. 19:00~21:00 예약과 21:00~23:00 예약은 겹치지 않는 것으로 본다.
- 시연용 지연: `race` 명령과 `JAMROOM_PAUSE_AFTER`는 잠금 대기를 눈으로 보이게 하려고 트랜잭션 중간에 1.5~10초를 기다릴 뿐, 업무 로직은 웹 화면과 같다.
- v1 → v2 변경 사항
  - 실행 환경: Docker 대신 실습 서버(서버 안에서 PostgreSQL 127.0.0.1:5433, 웹 60000번대 포트)와 setup.sh로 변경했다. 교수님 안내에 맞춰 앱 연결 풀은 최대 5개로 잡았다.
  - 입실 확인 가능 시간: "시작 15분 후까지"에서 "종료 전까지(노쇼 처리 전)"로 바꿨다. 늦게 도착한 이용자도 입실할 수 있고, 이 구간에서 입실 확인과 노쇼 처리가 경합한다.
  - 질의: QRY-05에 장비 이름 추가, QRY-13이 처리된 예약 목록을 돌려주도록 변경, QRY-16의 장비 요금 계산을 해당 예약만 조회하는 상관 서브쿼리로 개선, QRY-29·30(합주실·장비 목록) 추가.
  - 함수: FUNC-15 listCatalog 추가.
  - 테스트: 정상 흐름(TEST-01)·점검 전환(TEST-14)·통계 교차 확인(TEST-15)을 추가해 15개로 늘리고, 실제 결과와 통과 여부를 기록했다.
  - 초기 데이터: 2년치 예약을 넣되, 평일 낮은 한산하고 평일 저녁·주말이 붐비도록 시간대별 예약 확률을 달리했다. 방 5개짜리 합주실 규모에 맞게 월 매출 약 700만원(연 8천만원대), 예약 약 4천 건이 되도록 맞췄다. 상태 이력도 앱이 실제로 남기는 순서대로 넣었다(예약 생성 → 입실 확인 → 이용 시간 종료, 시작 15분 후 노쇼, 시작 3시간 전까지 이용자 취소). 이력은 약 1만 1천 행이다.
  - 장비 구성: 실제 합주실처럼 방마다 기본 장비를 두고, 추가 장비를 마이크(무료, 제한 없음)·기타앰프 추가·키보드 추가·통기타·베이스·일렉기타로 바꿨다. 합주실 인원·요금도 조정했다.
  - 방별 장비 최대 수량: `room_equipment_limit` 테이블과 트리거 `trg_equipment_limit`를 추가했다 (REQ-14, QRY-31, TEST-16). 보유 수량이 비어 있으면(NULL) 제한 없음으로 처리한다.
  - 로그인: 화면에서 사용자를 고르던 방식을 이메일·비밀번호 로그인으로 바꿨다. `app_user.password_hash`(scrypt 해시) 추가, 서명 쿠키 세션, 시연 계정 3개 (REQ-12, FEAT-08, FUNC-16, QRY-32, TEST-17).
  - 예약 현황표 개인정보: 이용자에게 다른 사람의 예약자 이름이 보이던 것을 고쳤다. QRY-18이 조회자와 역할을 받아 이용자에게는 본인 예약 이름만 돌려준다 (FUNC-08, TEST-17에 확인 추가).
  - 무결성 검증: 중복 키(UNIQUE·PK)와 존재하지 않는 FK가 거부되는지 확인하는 TEST-18을 추가했다 (REQ-15). 테스트는 18개다.
  - 4.2에 데이터 사전(전 컬럼의 의미·자료형·키·NULL·기본값)과 정규화 근거(함수 종속, 비정규화로 보일 수 있는 컬럼의 이유와 위험, NULL 처리)를 추가했다.
- v2 → v3 변경 사항 (선결제 방식으로 전환)
  - 결제 방식: 이용 후 현장 결제를 가정하고 노쇼에 제재를 주던 방식에서, 예약할 때 결제하는 선결제로 바꿨다. 선결제에서는 이용자가 시간값을 이미 냈으므로 노쇼 처리·노쇼 3회 누적·14일 예약 제한을 없애고, 결제·환불 규칙으로 대신했다. 오지 않은 예약은 이용 시간이 끝나면 환불 없이 이용 완료로 닫고 이력에 미입실로 남긴다.
  - 테이블: `payment`(결제·환불) 추가로 8개. `app_user.no_show_count`, `banned_until`과 예약 상태 NO_SHOW를 없앴다. 결제 제약 UNIQUE(reservation_id), 환불액 ≤ 결제액 CHECK 추가.
  - 질의: QRY-13을 결제 저장(INSERT … SELECT, JOIN + 집계)으로, QRY-14를 환불(UPDATE … FROM, 환불 규칙)로 바꿨다. QRY-15는 입실하지 않은 예약도 마감하도록, QRY-16은 결제·환불 금액을, QRY-24·26은 취소·환불·미입실 통계를 보여주도록 바꿨다. 질의는 그대로 32개다.
  - 동시성 시나리오: SC-06을 "입실 확인 vs 노쇼 처리"에서 "같은 예약 동시 취소 → 취소·환불 1번"으로 바꿨다.
  - 테스트: TEST-09(동시 취소), TEST-10(환불 규칙·결제 제약), TEST-14(입실 확인·이용 종료 마감 추가), TEST-15(매출·환불 교차 확인, 결제액 = 예약 요금)를 바꿨다. 18개 모두 통과.
