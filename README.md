# JamRoom: 합주실 시간 예약 및 장비 대여 관리 시스템

데이터베이스체제 텀프로젝트 · 1인 팀 JamRoom · 김은찬 (2022112037)

합주실을 30분 단위로 예약하면서 장비를 함께 빌리고 바로 결제(모의 결제)하는 웹 시스템이다. 같은 방의 시간 겹침, 장비 초과 대여, 예약·결제의 반쪽 저장, 이중 환불은 PostgreSQL의 제약조건(EXCLUDE, CHECK, UNIQUE, 트리거)과 트랜잭션·행 잠금으로 막는다. 이용자는 예약·결제·취소(환불)를 하고, 관리자는 입실 확인, 이용 종료 마감, 합주실·장비 관리(합주실 수용 인원·요금·상태 수정, 장비 추가와 보유 수량·대여료·설명·상태 수정), 통계 조회를 한다.

## 왜 이 주제인가

합주실 예약 서비스는 이미 많지만, 대부분은 방 예약만 온라인으로 받고 추가 악기(기타앰프, 키보드, 통기타, 베이스 등) 대여는 따로 전화나 메신저로 문의해 현장에서 따로 결제해야 한다. 그래서 가 보면 장비가 이미 다른 방에 나가 있거나, 방 요금과 장비 요금을 따로 정산해야 하는 번거로움이 생긴다. JamRoom은 방 예약, 장비 대여, 결제를 한 번의 예약으로 합쳤다. 예약 화면에서 시간대별 장비 남은 수량을 보여 주고, 방 요금과 장비 대여료를 합산해 한 번에 결제하며, 취소하면 규칙에 따라 한 번에 환불한다. 하나로 합친 만큼 방·장비·결제가 반드시 함께 저장되거나 함께 취소되어야 하고, 여러 사람이 같은 방이나 장비를 동시에 잡아도 어긋나면 안 된다. 이것을 DB 트랜잭션과 제약조건으로 보장하는 것이 이 프로젝트의 핵심이다.

## 실행 환경

| 항목 | 내용 |
|---|---|
| DBMS | PostgreSQL 16 (btree_gist 확장 사용) |
| 언어 | TypeScript 5.9, Node.js 18 이상 (실습 서버는 Node.js 18) |
| 라이브러리 | Express 4.22, pg (node-postgres) 8.23 (버전은 `src/package-lock.json`에 고정, `npm ci`로 설치) |
| 화면 | HTML, CSS, JavaScript |
| 실행 위치 | 실습 서버 203.252.136.17, DB 127.0.0.1:5433, 웹 포트 60037 |

## 저장소 구성

```
저장소/
├─ README.md
├─ docs/
│   ├─ JamRoom_user-scenario.md      사용자 시나리오
│   ├─ JamRoom_erd.pdf               ERD
│   ├─ JamRoom_spec.xlsx             요구사항·기능·함수·질의·테스트 명세
│   ├─ JamRoom_report.tex            최종 보고서 원본 (XeLaTeX)
│   ├─ JamRoom_report.pdf            최종 보고서
│   └─ *.png                         보고서 그림
├─ sql/
│   ├─ schema.sql                    테이블 8개, 제약조건, 트리거, 인덱스
│   └─ seed.sql                      초기 데이터 (가상 데이터)
├─ src/
│   ├─ package.json                  라이브러리 목록
│   ├─ server.ts                     웹 서버 (Express)
│   ├─ lib/                          DB 연결, 트랜잭션, 질의(queries.ts), 업무 함수(service/)
│   ├─ public/                       웹 화면 (HTML, CSS, JS)
│   ├─ scripts/                      시연·테스트 CLI (cli.ts), 테스트 18개 (run_tests.sh)
│   ├─ tools/                        명세서 SQL → queries.ts 생성 스크립트
│   ├─ setup.sh                      실습 서버 설치·실행 스크립트
│   ├─ jamroom                       CLI 실행 파일
│   └─ db → ../sql                   sql/ 폴더 링크 (./jamroom db-init이 읽음)
├─ slides/
│   └─ JamRoom_slides.pdf            발표자료
├─ .env.example                      접속 정보 형식 (비밀번호 자리는 비어 있음)
└─ .gitignore                        .env, node_modules, dist 등 제외
```

## 실행 절차

실습 서버에서 아래 명령을 차례로 실행한다. 실습 서버는 로그인 아이디가 DB 이름·DB 사용자와 같으므로 `$(whoami)`로 그대로 쓴다. 필요 조건은 PostgreSQL 16(btree_gist 확장 사용 가능)과 Node.js 18 이상이다.

```bash
# 0) 내려받기
git clone https://github.com/eunchan98/DB_termproject.git
cd DB_termproject

# 1) 스키마 생성 (테이블 8개, 제약조건, 트리거, 인덱스) - DB 비밀번호를 물으면 입력
psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5433 -U "$(whoami)" -d "$(whoami)" -f sql/schema.sql

# 2) 초기 데이터 입력 (가상 데이터: 이용자 41명, 합주실 5개, 예약·결제 약 4천 건, 이력 약 1만 1천 건)
psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 5433 -U "$(whoami)" -d "$(whoami)" -f sql/seed.sql

# 3) 접속 정보 설정: 예시 파일을 src/.env 로 복사한 뒤 비밀번호와 서명 키를 채운다
cp .env.example src/.env
nano src/.env
#   DATABASE_URL=postgres://<실습 서버 아이디>:<DB비밀번호>@127.0.0.1:5433/<실습 서버 아이디>
#   SESSION_SECRET=<32자 이상 아무 문자열>

# 4) 프로그램 빌드와 실행
cd src
npm ci             # package-lock.json에 적힌 버전 그대로 설치
npm run build
npm start          # 웹: http://203.252.136.17:60037
```

1)~3) 대신 `src/` 폴더에서 `npm ci && npm run build` 후 `bash setup.sh`를 실행해도 된다. DB 비밀번호만 입력받아 `.env`를 만들고, 스키마·초기 데이터 생성과 웹 실행까지 이어서 한다. 웹 서버 중지·재시작은 `bash setup.sh stop`, `bash setup.sh start`다.

시연 계정 (모두 가상 계정, 비밀번호 `jamroom1234`)

| 이메일 | 역할 |
|---|---|
| admin@jamroom.test | 관리자 |
| user1@jamroom.test | 이용자1 |
| user2@jamroom.test | 이용자2 |

## 시연 상황별 실행 방법

아래 명령은 모두 `src/` 폴더에서 실행한다. 초기 데이터는 실행한 날짜를 기준으로 만들어지고 약 1주 뒤까지만 예약이 있으므로, 시연 날짜는 예약이 비어 있는 실행일 20일 뒤로 잡는다. 먼저 아래 두 줄로 처음 상태를 만들고 날짜 변수 `D`를 정한다.

```bash
./jamroom db-init
D=$(date -d "+20 days" +%F)     # 예: 2027-01-09
```

### 1. 정상 실행과 결과 검증

웹에서 user1로 로그인 → `D` 날짜 19:00~21:00, 3명 검색 → B룸 선택, 마이크 2개 추가 → 결제하고 예약하기 (결제 44,000원). 아래 CLI 명령은 같은 예약을 터미널에서 하는 것이므로 웹과 CLI 중 하나만 실행한다. 둘 다 해 보려면 사이에 `./jamroom db-init`으로 초기화하거나 다른 시간대를 고른다(같은 방·같은 시간이면 중복 예약으로 거부된다). 예약 번호는 변수 `RID`에 담아 다음 명령에서 그대로 쓴다.

```bash
./jamroom search --from "$D 19:00" --to "$D 21:00" --people 3
OUT=$(./jamroom reserve --user 2 --room 2 --from "$D 19:00" --to "$D 21:00" --people 3 --gear 1:2); echo "$OUT"
RID=$(echo "$OUT" | grep -o '예약번호 [0-9]*' | grep -o '[0-9]*')
./jamroom my --user 2
# 결과 검증: 예약·장비·이력·결제가 각 1행 생겼는지
./jamroom q "SELECT (SELECT count(*) FROM reservation_equipment WHERE reservation_id=$RID) AS equipment, (SELECT count(*) FROM reservation_history WHERE reservation_id=$RID) AS history, (SELECT amount FROM payment WHERE reservation_id=$RID) AS paid"
```

### 2. 동시 트랜잭션

```bash
# 같은 합주실, 겹치는 시간을 두 이용자가 동시에 예약 → 1건만 성공, 늦은 쪽은 23P01로 거부
./jamroom race room --room 3 --from "$D 19:00" --to "$D 21:00" --other-from "$D 20:00" --other-to "$D 22:00" --users 3,4

# 보유 1대인 장비를 두 이용자가 동시에 대여 → 1건만 성공, 실패 쪽은 예약까지 ROLLBACK
./jamroom race gear --equipment 3 --qty 1 --from "$D 18:00" --to "$D 20:00" --users 5:1,6:5

# 같은 예약을 동시에 두 번 취소 → 취소·환불은 1번만
OUT=$(./jamroom reserve --user 13 --room 1 --from "$D 10:00" --to "$D 12:00" --people 2 --gear 2:1); echo "$OUT"
CID=$(echo "$OUT" | grep -o '예약번호 [0-9]*' | grep -o '[0-9]*')
./jamroom race cancel --user 13 --id "$CID"
```

### 3. 잘못된 입력

```bash
# 30분 단위가 아닌 시각 → CHECK chk_period_30min (23514)
./jamroom reserve --user 8 --room 5 --from "$D 10:10" --to "$D 12:10" --people 3
# 방별 최대 수량 초과 (E룸 일렉기타 최대 2대) → 트리거 trg_equipment_limit (23514)
./jamroom reserve --user 9 --room 5 --from "$D 16:00" --to "$D 18:00" --people 3 --gear 6:3
# 이미 결제된 예약에 두 번째 결제 → UNIQUE (23505)
# RID는 1번에서 CLI로 예약한 번호. 1번을 웹으로 했다면 가장 최근 예약 번호를 쓴다
RID=${RID:-$(./jamroom q "SELECT max(reservation_id) FROM payment" | tail -1 | tr -d ' ')}
./jamroom try "INSERT INTO payment (reservation_id, amount) VALUES ($RID, 10000)"
```

### 4. 실행 중 중단과 롤백

```bash
# 예약 INSERT 직후 10초 멈춤 → 그동안 Ctrl+C
JAMROOM_PAUSE_AFTER=reservation ./jamroom reserve --user 8 --room 2 --from "$D 13:00" --to "$D 15:00" --people 3
# 그 시간대 예약 0행 → PostgreSQL이 자동 ROLLBACK
./jamroom q "SELECT count(*) FROM reservation WHERE room_id=2 AND period && tstzrange('$D 13:00+09','$D 15:00+09')"
```

### 그 밖의 명령

```bash
OUT=$(./jamroom demo-setup); echo "$OUT"   # 입실·마감 시연용 예약 만들기 (09:15~23:00 사이에 실행)
KID=$(echo "$OUT" | grep -o '입실 시연용: 예약 [0-9]*' | grep -o '[0-9]*$')
./jamroom checkin --admin 1 --id "$KID"     # 입실 확인
./jamroom checkin --admin 1 --id "$KID"     # 같은 예약 두 번째 입실 확인은 거부
./jamroom close --admin 1                   # 이용 시간이 끝난 예약 일괄 마감 (미입실 포함)
./jamroom explain                           # 인덱스 유무 실행 계획 비교 (EXPLAIN ANALYZE)
bash scripts/run_tests.sh                   # 테스트 18개 자동 실행 (시작과 끝에 DB 초기화, 실패가 있으면 종료 코드 1)
./jamroom help
```

## 시연 동영상

- [시연 영상 (Google Drive, 약 4분, 자막 포함)](https://drive.google.com/file/d/1Nwjqh7P1JlON0Ry66_kN7PUTLubL73MF/view?usp=sharing)

## 보안

- 모든 SQL은 매개변수화 질의(`$1, $2 …`)로 실행한다. 정렬 컬럼만 화이트리스트에서 고른다.
- DB 비밀번호와 쿠키 서명 키는 `src/.env`에만 두고, `.env`는 `.gitignore`에 넣어 저장소에 올리지 않는다.
- 비밀번호는 scrypt 해시만 저장한다. 관리자 기능은 요청마다 DB의 역할을 다시 확인한다.
- 초기 데이터의 이름·연락처는 모두 가상 데이터다.
