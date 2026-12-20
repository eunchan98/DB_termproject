// JamRoom 시연·테스트용 CLI. 웹 화면과 같은 서비스 함수(lib/service)를 호출한다.
//   ./jamroom <명령> [옵션]      (도움말: ./jamroom help)
import "../lib/env";
import * as fs from "fs";
import * as path from "path";
import { pool, setPause, setQuiet, log } from "../lib/db";
import { Q } from "../lib/queries";
import { describe } from "../lib/errors";
import { kst, fmt, won } from "../lib/time";
import { listUsers, login } from "../lib/service/auth";
import { searchAvailableRooms } from "../lib/service/search";
import { createReservation, cancelReservation } from "../lib/service/reservation";
import { checkIn, processExpiredReservations, saveRoom, saveEquipment, listCatalog } from "../lib/service/admin";
import { listMyReservations, searchReservations, getDailySchedule, getReservationHistory } from "../lib/service/query";
import { getStatistics } from "../lib/service/stats";

// 출력이 head 같은 명령으로 잘려도(EPIPE) 오류 없이 끝낸다
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code === "EPIPE") process.exit(0); throw e; });

// ---------- 공통 ----------
const argv = process.argv.slice(2);
const opts: Record<string, string> = {};
const pos: string[] = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i].startsWith("--")) {
    const k = argv[i].slice(2);
    const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    opts[k] = v;
  } else pos.push(argv[i]);
}
const need = (k: string) => { if (opts[k] === undefined) throw new Error(`--${k} 옵션이 필요합니다`); return opts[k]; };
const int = (k: string) => Number(need(k));

const w = (s: string) => [...s].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? 2 : 1), 0);
function table(rows: any[], cols: [string, string][]) {
  if (rows.length === 0) { console.log("(결과 없음)"); return; }
  const cells = rows.map((r) => cols.map(([k]) => (r[k] === null || r[k] === undefined ? "-" : String(r[k]))));
  const widths = cols.map(([, h], i) => Math.max(w(h), ...cells.map((c) => w(c[i]))));
  const line = (vals: string[]) => vals.map((v, i) => v + " ".repeat(widths[i] - w(v))).join("  ");
  console.log(line(cols.map(([, h]) => h)));
  console.log(widths.map((x) => "-".repeat(x)).join("  "));
  for (const c of cells) console.log(line(c));
}
const STATUS_KO: Record<string, string> = {
  RESERVED: "예약", CHECKED_IN: "입실", COMPLETED: "이용완료", CANCELLED: "취소",
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const today = (offset = 0) => kst(new Date(Date.now() + offset * 86400_000)).slice(0, 10);

function parseGear(s?: string) {
  if (!s) return [];
  return s.split(",").map((p) => { const [id, q] = p.split(":"); return { equipmentId: Number(id), qty: Number(q ?? 1) }; });
}

async function roomName(id: number) {
  const r = await pool.query("SELECT name FROM room WHERE room_id = $1", [id]);
  return r.rows[0]?.name ?? `room ${id}`;
}

// ---------- 명령 ----------
const commands: Record<string, () => Promise<void>> = {
  async help() {
    console.log(`JamRoom CLI
  db-init                                 스키마 생성 + 초기 데이터 입력 (db/schema.sql, db/seed.sql)
  db-count                                테이블별 행 수
  q "SELECT ..."                          DB 상태 확인용 읽기 전용 질의
  try "INSERT/UPDATE ..."                 SQL을 직접 실행해 DB 제약·트리거가 막는지 확인 (항상 ROLLBACK)
  users                                   사용자 목록
  login --email 이메일 --password 비밀번호    로그인 확인 (웹 로그인과 같은 함수, 비밀번호는 scrypt 해시와 비교)
  search --from "YYYY-MM-DD HH:MM" --to "..." --people N
  reserve --user U --room R --from ... --to ... --people N [--gear 장비ID:수량,...] [--pay CARD|EASY_PAY]
  cancel --user U --id 예약번호            취소 + 환불 (24시간 전 100%, 3~24시간 전 50%, 관리자 취소 100%)
  my --user U [--page P]                  내 예약 목록
  history --user U --id 예약번호           예약 처리 이력
  schedule --date YYYY-MM-DD [--user N]   날짜별 합주실 현황표 (기본 관리자 1, 이용자면 남의 이름은 비움)
  checkin --admin A --id 예약번호           입실 확인
  close --admin A                         이용 시간이 끝난 예약 일괄 이용 완료 처리 (입실 안 한 예약 포함)
  find --admin A [--room R --status S --name 이름 --from 날짜 --to 날짜 --sort start|room|user|status --page P]
  catalog                                 합주실·장비 목록
  room set --admin A --id R --status AVAILABLE|MAINTENANCE [--capacity N --rate N --memo 설명]
  room add --admin A --name 이름 --capacity N --rate N [--memo 설명]
  equipment set --admin A --id E --qty N|none [--fee N --status ACTIVE|INACTIVE]   (none = 보유 수량 제한 없음)
  stats --admin A [--from 날짜 --to 날짜]
  race room  --room R --from ... --to ... --other-from ... --other-to ... --users U1,U2
  race gear  --equipment E --qty N --from ... --to ... --users U1:방1,U2:방2
  race user  --user U                     같은 이용자의 동시 예약 (미래 예약 3건 제한)
  race cancel --user U --id 예약번호        같은 예약 동시 취소 2건 (취소·환불은 1번만)
  demo-setup                              시연용 예약 준비 (어제 끝났는데 마감 안 된 예약, 지금 진행 중이고 아직 입실 안 한 예약)
  explain                                 인덱스 유무에 따른 실행 계획 비교
  (중단 시연) JAMROOM_PAUSE_AFTER=reservation ./jamroom reserve ...  → 10초 대기 중 Ctrl+C`);
  },

  async "db-init"() {
    const root = path.resolve(__dirname, __dirname.includes(`${path.sep}dist${path.sep}`) ? "../.." : "..");
    for (const f of ["db/schema.sql", "db/seed.sql"]) {
      const sql = fs.readFileSync(path.join(root, f), "utf8");
      const c = await pool.connect();
      try { c.on("notice", () => {}); await c.query(sql); } finally { c.release(); }
      console.log(`${f} 실행 완료`);
    }
    await commands["db-count"]();
  },

  async "db-count"() {
    const r = await pool.query(`
      SELECT 'app_user' AS table_name, count(*) AS rows FROM app_user UNION ALL
      SELECT 'room', count(*) FROM room UNION ALL
      SELECT 'equipment', count(*) FROM equipment UNION ALL
      SELECT 'room_equipment_limit', count(*) FROM room_equipment_limit UNION ALL
      SELECT 'reservation', count(*) FROM reservation UNION ALL
      SELECT 'reservation_equipment', count(*) FROM reservation_equipment UNION ALL
      SELECT 'reservation_history', count(*) FROM reservation_history UNION ALL
      SELECT 'payment', count(*) FROM payment`);
    table(r.rows, [["table_name", "테이블"], ["rows", "행 수"]]);
  },

  async q() {
    // 읽기 전용 확인용 SELECT (시연 중 DB 상태 확인). READ ONLY 트랜잭션이라 데이터를 바꿀 수 없다.
    const c = await pool.connect();
    try {
      await c.query("BEGIN READ ONLY");
      const r = await c.query(pos.slice(1).join(" "));
      await c.query("ROLLBACK");
      if (r.rows.length && r.fields.length) table(r.rows.map((x: any) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v instanceof Date ? fmt(v) : v]))), r.fields.map((f: any) => [f.name, f.name]));
      else console.log("(결과 없음)");
    } finally { c.release(); }
  },

  async val() {
    // 테스트 스크립트용: 읽기 전용 질의의 첫 행 첫 열만 출력
    const c = await pool.connect();
    try {
      await c.query("BEGIN READ ONLY");
      const r = await c.query(pos.slice(1).join(" "));
      await c.query("ROLLBACK");
      const v = r.rows[0] ? Object.values(r.rows[0])[0] : "";
      console.log(v instanceof Date ? fmt(v) : String(v ?? ""));
    } finally { c.release(); }
  },

  async try() {
    // DB 규칙 시연: 앱 검사를 거치지 않고 SQL을 직접 실행해 본 뒤 항상 ROLLBACK (데이터는 바뀌지 않음)
    const sql = pos.slice(1).join(" ");
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      console.log(`실행: ${sql}`);
      const r = await c.query(sql);
      console.log(`→ 성공 (${r.rowCount ?? 0}행). 시연이므로 ROLLBACK`);
    } catch (e: any) {
      console.log(`→ DB가 거부: ${e.message} (SQLSTATE ${e.code}${e.constraint ? ", " + e.constraint : ""})`);
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      c.release();
    }
  },

  async "relax-hours"() {
    // 테스트 전용: 운영시간 외(새벽 등)에 '진행 중 예약'이 필요한 테스트를 하려고 운영시간 CHECK를 잠시 해제. db-init으로 원상복구.
    await pool.query("ALTER TABLE reservation DROP CONSTRAINT IF EXISTS chk_period_open_hours");
    console.log("chk_period_open_hours 일시 해제 (테스트 종료 후 db-init으로 복구)");
  },

  async login() {
    const u = await login(need("email"), need("password"));
    console.log(`로그인 성공: ${u.name} (user_id ${u.user_id}, ${u.role === "ADMIN" ? "관리자" : "이용자"})`);
  },

  async users() {
    table(await listUsers(), [["user_id", "ID"], ["name", "이름"], ["role", "역할"]]);
  },

  async search() {
    const { rooms, equipment } = await searchAvailableRooms(need("from"), need("to"), int("people"));
    table(rooms.map((r) => ({ ...r, rate: won(r.hourly_rate) })),
      [["room_id", "ROOM"], ["name", "이름"], ["capacity", "수용"], ["rate", "시간당 요금"]]);
    console.log("\n장비 가용 수량 (해당 시간대)");
    table(equipment.map((e) => ({ ...e, fee: e.hourly_fee ? won(e.hourly_fee) : "무료", avail: e.available_qty === null ? "제한 없음" : e.available_qty })),
      [["equipment_id", "ID"], ["name", "장비"], ["avail", "가용"], ["fee", "시간당 대여료"]]);
    if (rooms.length) {
      const { limits } = await searchAvailableRooms(need("from"), need("to"), int("people"));
      const names = new Map(equipment.map((e) => [e.equipment_id, e.name]));
      console.log("\n방별 최대 수량 (없으면 제한 없음)");
      table(rooms.map((r) => ({ name: r.name, lim: limits.filter((l) => l.room_id === r.room_id).map((l) => `${names.get(l.equipment_id)} ${l.max_qty}`).join(", ") })),
        [["name", "합주실"], ["lim", "최대 수량"]]);
    }
  },

  async reserve() {
    setQuiet(!process.env.JAMROOM_PAUSE_AFTER && opts.verbose === undefined);
    const r = await createReservation({
      userId: int("user"), roomId: int("room"), start: need("from"), end: need("to"),
      headcount: int("people"), items: parseGear(opts.gear), payMethod: (opts.pay ?? "CARD") as any,
    });
    console.log(`예약 완료: 예약번호 ${r.reservationId} / ${await roomName(int("room"))} ${fmt(kst(need("from")))}~${fmt(kst(need("to"))).slice(11)} / 결제 ${won(r.totalFee)}`);
  },

  async cancel() {
    const r = await cancelReservation(int("user"), int("id"));
    console.log(`취소 완료: 예약번호 ${opts.id} / 결제 ${won(r.amount)} 중 ${won(r.refund)} 환불 (${Math.round(100 * r.refund / r.amount)}%)`);
  },

  async my() {
    const rows = await listMyReservations(int("user"), Number(opts.page ?? 1));
    table(rows.map((r: any) => ({ ...r, s: fmt(r.start_at), e: fmt(r.end_at).slice(11), st: STATUS_KO[r.status],
        paid: r.paid_amount === null ? "-" : won(r.paid_amount), ref: r.refund_amount ? won(r.refund_amount) : "-" })),
      [["reservation_id", "예약번호"], ["room_name", "합주실"], ["s", "시작"], ["e", "종료"], ["st", "상태"], ["paid", "결제"], ["ref", "환불"]]);
  },

  async history() {
    const rows = await getReservationHistory(int("user"), int("id"));
    table(rows.map((r: any) => ({ ...r, at: fmt(r.changed_at), f: r.from_status ? STATUS_KO[r.from_status] : "-", t: STATUS_KO[r.to_status] })),
      [["at", "시각"], ["f", "이전"], ["t", "이후"], ["reason", "사유"], ["changed_by_name", "처리자"]]);
  },

  async schedule() {
    const rows = await getDailySchedule(opts.user ? int("user") : 1, need("date"));
    table(rows.map((r: any) => ({ ...r, time: r.reservation_id ? `${fmt(r.start_at).slice(11)}~${fmt(r.end_at).slice(11)}` : "(예약 없음)", st: r.status ? STATUS_KO[r.status] : "" })),
      [["room_name", "합주실"], ["time", "시간"], ["user_name", "이용자"], ["st", "상태"], ["reservation_id", "예약번호"]]);
  },

  async checkin() {
    await checkIn(int("admin"), int("id"));
    console.log(`입실 확인: 예약번호 ${opts.id}`);
  },

  async close() {
    const r = await processExpiredReservations(int("admin"));
    console.log(`이용 완료 처리 ${r.completed}건 (그중 입실하지 않은 예약 ${r.notCheckedIn}건, 선결제라 환불 없음)`);
  },

  async find() {
    const rows = await searchReservations(int("admin"), {
      roomId: opts.room ? Number(opts.room) : null, status: opts.status ?? null, userName: opts.name ?? null,
      from: opts.from ?? today(-30), to: opts.to ?? today(15),
    }, opts.sort ?? "start", Number(opts.page ?? 1));
    table(rows.map((r: any) => ({ ...r, s: fmt(r.start_at), e: fmt(r.end_at).slice(11), st: STATUS_KO[r.status] })),
      [["reservation_id", "예약번호"], ["user_name", "이용자"], ["room_name", "합주실"], ["s", "시작"], ["e", "종료"], ["st", "상태"]]);
  },

  async catalog() {
    const { rooms, equipment } = await listCatalog();
    table(rooms, [["room_id", "ID"], ["name", "이름"], ["capacity", "수용"], ["hourly_rate", "시간당 요금"], ["status", "상태"]]);
    console.log();
    table(equipment.map((e: any) => ({ ...e, qty: e.total_qty === null ? "제한 없음" : e.total_qty })),
      [["equipment_id", "ID"], ["name", "장비"], ["category", "분류"], ["qty", "보유"], ["hourly_fee", "대여료"], ["status", "상태"]]);
  },

  async room() {
    const sub = pos[1];
    const { rooms } = await listCatalog();
    if (sub === "set") {
      const cur = rooms.find((r: any) => r.room_id === int("id"));
      if (!cur) throw new Error("존재하지 않는 합주실입니다");
      await saveRoom(int("admin"), {
        roomId: cur.room_id, name: cur.name, capacity: Number(opts.capacity ?? cur.capacity),
        hourlyRate: Number(opts.rate ?? cur.hourly_rate), status: (opts.status ?? cur.status) as any,
        description: opts.memo ?? cur.description,
      });
      console.log(`${cur.name} 상태 변경: ${cur.status} → ${opts.status ?? cur.status}`);
    } else if (sub === "add") {
      const id = await saveRoom(int("admin"), { name: need("name"), capacity: int("capacity"), hourlyRate: int("rate"), status: "AVAILABLE", description: opts.memo });
      console.log(`합주실 등록: ID ${id}`);
    } else throw new Error("room set | room add");
  },

  async equipment() {
    const { equipment } = await listCatalog();
    const cur = equipment.find((e: any) => e.equipment_id === int("id"));
    if (!cur) throw new Error("존재하지 않는 장비입니다");
    const qty = opts.qty === undefined ? cur.total_qty : (opts.qty === "none" ? null : Number(opts.qty));
    await saveEquipment(int("admin"), {
      equipmentId: cur.equipment_id, name: cur.name, category: cur.category, description: cur.description,
      totalQty: qty, hourlyFee: Number(opts.fee ?? cur.hourly_fee), status: (opts.status ?? cur.status) as any,
    });
    const show = (v: any) => (v === null ? "제한 없음" : v);
    console.log(`${cur.name}: 보유 ${show(cur.total_qty)} → ${show(qty)}, 상태 ${opts.status ?? cur.status}`);
  },

  async stats() {
    const from = opts.from ?? today(-180), to = opts.to ?? today(1);
    const s = await getStatistics(int("admin"), from, to);
    console.log(`[월별 매출·환불·미입실] ${from} ~ ${to}  (매출 = 결제 − 환불, 이용월 기준)`);
    table(s.monthly.map((m: any) => ({ month: fmt(m.month).slice(0, 7), rev: won(m.revenue ?? 0), ref: won(m.refunded ?? 0),
        c: m.cancel_cnt, cr: `${Number(m.cancel_rate ?? 0).toFixed(1)}%`, n: m.no_checkin_cnt, nr: `${Number(m.no_checkin_rate ?? 0).toFixed(1)}%` })),
      [["month", "월"], ["rev", "매출"], ["ref", "환불"], ["c", "취소"], ["cr", "취소율"], ["n", "미입실"], ["nr", "미입실률"]]);
    console.log(`\n[장비별 대여]`);
    table(s.equipment, [["name", "장비"], ["rental_count", "대여 횟수"], ["total_qty", "총 수량"]]);
    console.log(`\n[시간대별 예약]`);
    table(s.hourly, [["start_hour", "시작 시각"], ["reservations", "예약"], ["cancels", "취소"]]);
    console.log(`\n[합주실·요일별 이용률] (1=월 … 7=일)`);
    const byRoom = new Map<string, any>();
    for (const u of s.utilization) {
      const row = byRoom.get(u.room_name) ?? { room: u.room_name };
      row[`d${u.dow}`] = `${u.utilization_pct}%`;
      byRoom.set(u.room_name, row);
    }
    table([...byRoom.values()], [["room", "합주실"], ["d1", "월"], ["d2", "화"], ["d3", "수"], ["d4", "목"], ["d5", "금"], ["d6", "토"], ["d7", "일"]]);
  },

  async race() {
    const kind = pos[1];
    const settle = async (label: string, p: Promise<any>) => {
      try { const r = await p; log(`${label}✔ ${typeof r === "string" ? r : "성공"}`); return true; }
      catch (e) { log(`${label}✘ 실패: ${describe(e)} → ROLLBACK`); return false; }
    };
    let results: boolean[] = [];
    if (kind === "room") {
      const [u1, u2] = need("users").split(",").map(Number);
      const room = int("room");
      console.log(`같은 합주실(${await roomName(room)}) 겹치는 시간 동시 예약: user ${u1} ${need("from")}~${need("to").slice(11)} / user ${u2} ${need("other-from")}~${need("other-to").slice(11)}\n`);
      setPause("reservation", 1500); // INSERT 후 1.5초 동안 COMMIT하지 않고 잡고 있음
      results = await Promise.all([
        settle(`[user ${u1}] `, createReservation({ userId: u1, roomId: room, start: need("from"), end: need("to"), headcount: 2 }, `[user ${u1}] `)
          .then((r) => `예약 완료 (예약번호 ${r.reservationId}) COMMIT`)),
        sleep(300).then(() => settle(`[user ${u2}] `, createReservation({ userId: u2, roomId: room, start: need("other-from"), end: need("other-to"), headcount: 2 }, `[user ${u2}] `)
          .then((r) => `예약 완료 (예약번호 ${r.reservationId}) COMMIT`))),
      ]);
    } else if (kind === "gear") {
      const pairs = need("users").split(",").map((p) => p.split(":").map(Number));
      const eq = int("equipment"), qty = int("qty");
      const name = (await pool.query("SELECT name, total_qty FROM equipment WHERE equipment_id = $1", [eq])).rows[0];
      console.log(`${name.name}(보유 ${name.total_qty}) ${qty}개를 ${need("from")}~${need("to").slice(11)}에 두 이용자가 동시에 대여\n`);
      setPause("equipment", 1500); // 수량 확인 후 1.5초 동안 잠금을 잡고 있음
      results = await Promise.all(pairs.map(([u, room], i) => sleep(i * 300).then(() => settle(`[user ${u}] `,
        createReservation({ userId: u, roomId: room, start: need("from"), end: need("to"), headcount: 2, items: [{ equipmentId: eq, qty }] }, `[user ${u}] `)
          .then((r) => `예약+대여 완료 (예약번호 ${r.reservationId}) COMMIT`)))));
    } else if (kind === "user") {
      const u = int("user");
      setQuiet(true);
      // 미래 예약이 2건이 되도록 채운다 (서로 다른 날 10:00~12:00 빈 방)
      const slots: { room: number; s: string; e: string }[] = [];
      for (let d = 21; slots.length < 4 && d < 60; d++) {
        const s = `${today(d)} 10:00`, e = `${today(d)} 12:00`;
        const { rooms } = await searchAvailableRooms(s, e, 1);
        if (rooms.length) slots.push({ room: rooms[0].room_id, s, e });
      }
      let cnt = Number((await pool.query(Q.QRY_02, [u])).rows[0].future_cnt);
      while (cnt < 2) { const sl = slots.shift()!; await createReservation({ userId: u, roomId: sl.room, start: sl.s, end: sl.e, headcount: 1 }); cnt++; }
      if (cnt > 2) throw new Error(`user ${u}의 미래 예약이 이미 ${cnt}건입니다. 다른 이용자로 해 보세요.`);
      setQuiet(false);
      console.log(`user ${u}: 현재 미래 예약 2건 (최대 3건). 서로 다른 예약 2건을 동시에 요청\n`);
      setPause("user", 1500); // 이용자 행 잠금을 잡은 채 1.5초 대기
      const [a, b] = [slots.shift()!, slots.shift()!];
      results = await Promise.all([a, b].map((sl, i) => sleep(i * 300).then(() => settle(`[요청 ${i + 1}] `,
        createReservation({ userId: u, roomId: sl.room, start: sl.s, end: sl.e, headcount: 1 }, `[요청 ${i + 1}] `)
          .then((r) => `예약 완료 (예약번호 ${r.reservationId}) COMMIT`)))));
      console.log(`\nuser ${u} 미래 예약 수: ${(await pool.query(Q.QRY_02, [u])).rows[0].future_cnt}건`);
    } else if (kind === "cancel") {
      const u = int("user"), id = int("id");
      const p0 = (await pool.query("SELECT amount FROM payment WHERE reservation_id = $1", [id])).rows[0];
      console.log(`예약 ${id}(결제 ${won(p0?.amount ?? 0)})을 같은 이용자가 동시에 두 번 취소 (예: 취소 버튼 두 번 클릭)\n`);
      setPause("cancel", 1500); // 취소 UPDATE 후 1.5초 동안 COMMIT하지 않고 행 잠금을 잡고 있음
      results = await Promise.all([1, 2].map((n, i) => sleep(i * 300).then(() => settle(`[요청 ${n}] `,
        cancelReservation(u, id, `[요청 ${n}] `).then((r) => `취소·환불 ${won(r.refund)} COMMIT`)))));
      const p = (await pool.query(
        `SELECT r.status, p.amount, p.refund_amount,
                (SELECT count(*) FROM reservation_history h WHERE h.reservation_id = r.reservation_id AND h.to_status = 'CANCELLED') AS cancel_hist
         FROM reservation r JOIN payment p USING (reservation_id) WHERE r.reservation_id = $1`, [id])).rows[0];
      console.log(`\n예약 ${id} 최종: 상태 ${p.status}, 결제 ${won(p.amount)}, 환불 ${won(p.refund_amount)}, 취소 이력 ${p.cancel_hist}행`);
    } else throw new Error("race room | gear | user | cancel");
    console.log(`\n결과: 성공 ${results.filter(Boolean).length}건 / 실패 ${results.filter((x) => !x).length}건`);
  },

  async "demo-setup"() {
    // 1) 이용 종료 마감 시연: 어제 끝났는데 아직 마감하지 않은(RESERVED) 예약 — 결제했지만 오지 않은 팀
    let done = false;
    for (const [d, h, room] of [[-1, 18, 4], [-1, 18, 5], [-1, 15, 4], [-2, 18, 4], [-2, 15, 5]] as [number, number, number][]) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const r1 = await c.query(
          `INSERT INTO reservation (user_id, room_id, period, headcount, room_rate, created_at)
           VALUES (40, $1, tstzrange($2::timestamptz, $3::timestamptz, '[)'), 2, (SELECT hourly_rate FROM room WHERE room_id = $1), now() - INTERVAL '3 days')
           RETURNING reservation_id`, [room, kst(`${today(d)} ${h}:00`), kst(`${today(d)} ${h + 2}:00`)]);
        const id = r1.rows[0].reservation_id;
        await c.query(Q.QRY_08, [id, 40, null, "RESERVED", "예약 생성 (시연 데이터)"]);
        await c.query(Q.QRY_13, [id, "CARD"]);
        await c.query("COMMIT");
        console.log(`마감 시연용: 예약 ${id} (user 40, ${await roomName(room)} ${today(d)} ${h}:00~${h + 2}:00, 이미 끝났지만 입실 기록 없이 아직 RESERVED)`);
        done = true;
        break;
      } catch { await c.query("ROLLBACK"); /* 겹치면 다른 시간 */ } finally { c.release(); }
    }
    if (!done) console.log("마감 시연용 예약을 만들지 못함 (빈 시간 없음)");

    // 2) 입실 확인 시연: 지금 진행 중인데 아직 입실하지 않은 예약 (결제 포함). 시작 30분 전 ~ 종료 전에만 입실 확인 가능
    const now = Date.now();
    const start = new Date(Math.floor((now - 15 * 60_000) / 1_800_000) * 1_800_000);
    const end = new Date(start.getTime() + 2 * 3600_000);
    const sh = Number(kst(start).slice(11, 13)), endDay = kst(end).slice(0, 10), startDay = kst(start).slice(0, 10);
    const endOk = endDay === startDay || kst(end).slice(11, 16) === "00:00";
    if (!((sh >= 9 && endOk) || process.env.JAMROOM_FORCE === "1")) {
      console.log("진행 중 시연 예약은 운영 시간(09:15~23:00 사이)에만 만들 수 있어 건너뜀");
      return;
    }
    for (const room of [5, 3, 2, 1, 4]) {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const r2 = await c.query(
          `INSERT INTO reservation (user_id, room_id, period, headcount, room_rate)
           VALUES (39, $1, tstzrange($2::timestamptz, $3::timestamptz, '[)'), 2, (SELECT hourly_rate FROM room WHERE room_id = $1)) RETURNING reservation_id`,
          [room, kst(start), kst(end)]);
        const id = r2.rows[0].reservation_id;
        await c.query(Q.QRY_08, [id, 39, null, "RESERVED", "예약 생성 (시연 데이터)"]);
        await c.query(Q.QRY_13, [id, "CARD"]);
        await c.query("COMMIT");
        console.log(`입실 시연용: 예약 ${id} (user 39, ${await roomName(room)} ${fmt(start)}~${fmt(end).slice(11)}, 진행 중·아직 입실 안 함, 결제 완료)`);
        return;
      } catch { await c.query("ROLLBACK"); /* 겹치면 다른 방 */ } finally { c.release(); }
    }
    console.log("비어 있는 방이 없어 시연 예약을 만들지 못함");
  },

  async explain() {
    const cases: [string, string, any[], string[]][] = [
      ["QRY-16 내 예약 목록", Q.QRY_16, [7, 10, 0], ["idx_reservation_user_start"]],
      ["QRY-17 예약 복합 검색 (취소, 최근 60일)", Q.QRY_17, [null, "CANCELLED", null, today(-60), today(), 20, 0], ["idx_reservation_status_start"]],
      ["QRY-27 예약 처리 이력 조회", Q.QRY_27, [5000], ["idx_history_reservation"]],
    ];
    const c = await pool.connect();
    try {
      for (const [title, sql, params, idx] of cases) {
        console.log(`\n=== ${title} ===`);
        for (const withIdx of [true, false]) {
          await c.query("BEGIN");
          if (!withIdx) for (const i of idx) {
            if (i === "excl_room_period") await c.query("ALTER TABLE reservation DROP CONSTRAINT excl_room_period");
            else await c.query(`DROP INDEX ${i}`);
          }
          await c.query(sql.replace(/;\s*$/, ""), params); // 캐시 예열
          const plan = (await c.query(`EXPLAIN (ANALYZE, COSTS OFF, TIMING ON) ${sql.replace(/;\s*$/, "")}`, params)).rows.map((r: any) => r["QUERY PLAN"]);
          await c.query("ROLLBACK"); // 인덱스 삭제와 UPDATE를 모두 되돌린다
          const scans = plan.filter((l: string) => /Scan|Sort|Execution Time/.test(l)).map((l: string) => l.trim().replace(/\s+\(actual.*?\)$/, ""));
          console.log(`  [${withIdx ? "인덱스 있음" : "인덱스 없음 (" + idx.join(", ") + " 삭제)"}]`);
          for (const l of scans) console.log(`    ${l}`);
        }
      }
    } finally { c.release(); }
  },
};

(async () => {
  const cmd = pos[0] ?? "help";
  const fn = commands[cmd];
  if (!fn) { console.log(`알 수 없는 명령: ${cmd}`); await commands.help(); process.exitCode = 1; }
  else {
    try { if (cmd !== "race") setQuiet(process.env.JAMROOM_PAUSE_AFTER === undefined); await fn(); }
    catch (e: any) {
      const msg = e?.code && !e?.status ? describe(e) : (e?.status ? describe(e) : e?.message ?? String(e));
      const verb = cmd === "reserve" ? "예약 실패" : cmd === "cancel" ? "취소 실패" : cmd === "login" ? "로그인 실패" : "오류";
      console.log(`${verb}: ${msg}`);
      process.exitCode = 1;
    }
  }
  await pool.end();
})();
