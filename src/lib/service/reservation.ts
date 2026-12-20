import { withTransaction, pauseAt, log } from "../db";
import { Q } from "../queries";
import { AppError } from "../errors";
import { kst } from "../time";
import { requireRole } from "./auth";

export interface ReservationInput {
  userId: number; roomId: number; start: string; end: string; headcount: number;
  items?: { equipmentId: number; qty: number }[];
  payMethod?: "CARD" | "EASY_PAY";   // 모의 결제 수단
}

const MAX_FUTURE = 3;

/**
 * FUNC-02 createReservation
 * 하나의 트랜잭션(READ COMMITTED)에서
 *   이용자 행 잠금·제한 확인 → 합주실 공유 잠금 → 예약 INSERT(EXCLUDE 검사)
 *   → 장비 ID 오름차순 잠금 → 시간대 사용량 확인 → 대여·이력 INSERT → 모의 결제 저장 → COMMIT
 * 어느 단계든 실패하면 전부 ROLLBACK된다.
 */
export async function createReservation(input: ReservationInput, tag = "")
  : Promise<{ reservationId: number; totalFee: number; paymentId: number }> {
  const start = kst(input.start), end = kst(input.end);
  if (new Date(start) >= new Date(end)) throw new AppError("ValidationError", "종료 시각은 시작 시각보다 뒤여야 합니다");
  if (new Date(start).getTime() <= Date.now()) throw new AppError("ValidationError", "이미 지난 시각은 예약할 수 없습니다");
  if (!(input.headcount > 0)) throw new AppError("ValidationError", "인원은 1명 이상이어야 합니다");

  // 같은 장비를 두 번 적으면 합치고, ID 오름차순으로 정렬 (잠금 순서 고정 → 교착 상태 예방)
  const merged = new Map<number, number>();
  for (const it of input.items ?? []) {
    if (!(it.qty > 0)) throw new AppError("ValidationError", "장비 수량은 1개 이상이어야 합니다");
    merged.set(it.equipmentId, (merged.get(it.equipmentId) ?? 0) + it.qty);
  }
  const items = [...merged.entries()].sort((a, b) => a[0] - b[0]).map(([equipmentId, qty]) => ({ equipmentId, qty }));

  return withTransaction(async (c) => {
    // QRY-01 이용자 행 잠금: 같은 이용자의 동시 예약을 한 줄로 세운다
    log(`${tag}이용자 행 잠금 요청`);
    const u = (await c.query(Q.QRY_01, [input.userId])).rows[0];
    if (!u) throw new AppError("NotFound", "존재하지 않는 사용자입니다", 404);

    // QRY-02 미래 예약 수
    const cnt = Number((await c.query(Q.QRY_02, [input.userId])).rows[0].future_cnt);
    if (cnt >= MAX_FUTURE)
      throw new AppError("TooManyReservations", `미래 예약은 최대 ${MAX_FUTURE}건까지 가능합니다 (현재 ${cnt}건)`, 409);
    log(`${tag}이용자 행 잠금 획득, 미래 예약 ${cnt}건 확인`);
    await pauseAt("user", tag);

    // QRY-03 합주실 공유 잠금
    const room = (await c.query(Q.QRY_03, [input.roomId])).rows[0];
    if (!room) throw new AppError("NotFound", "존재하지 않는 합주실입니다", 404);
    if (room.status !== "AVAILABLE") throw new AppError("RoomUnavailable", "점검 중인 합주실은 예약할 수 없습니다", 409);
    if (input.headcount > room.capacity)
      throw new AppError("ValidationError", `수용 인원(${room.capacity}명)을 초과했습니다`);

    // QRY-04 예약 INSERT: 겹치는 활성 예약이 있으면 EXCLUDE 제약이 23P01로 거부
    log(`${tag}예약 INSERT 시도`);
    const reservationId: number = (await c.query(Q.QRY_04,
      [input.userId, input.roomId, start, end, input.headcount, room.hourly_rate])).rows[0].reservation_id;
    log(`${tag}예약 INSERT 성공 (예약번호 ${reservationId}, 아직 COMMIT 전)`);
    await pauseAt("reservation", tag);

    if (items.length > 0) {
      const ids = items.map((i) => i.equipmentId);
      // QRY-05 장비 행 잠금 (ID 오름차순)
      log(`${tag}장비 행 잠금 요청 (ID ${ids.join(", ")})`);
      const eqRows = (await c.query(Q.QRY_05, [ids])).rows;
      log(`${tag}장비 행 잠금 획득`);
      // QRY-06 그 시간대 사용량 (잠금을 잡은 뒤 계산 → 다른 트랜잭션이 끼어들 수 없음)
      const used = new Map<number, number>((await c.query(Q.QRY_06, [ids, start, end])).rows
        .map((r: any) => [r.equipment_id, Number(r.used_qty)]));
      for (const it of items) {
        const eq = eqRows.find((e: any) => e.equipment_id === it.equipmentId);
        if (!eq) throw new AppError("NotFound", `존재하지 않는 장비입니다 (ID ${it.equipmentId})`, 404);
        if (eq.status !== "ACTIVE") throw new AppError("EquipmentUnavailable", `사용 중지된 장비입니다 (ID ${it.equipmentId})`, 409);
        if (eq.total_qty === null) continue;                      // 보유 수량 제한 없음 (마이크)
        const avail = eq.total_qty - (used.get(it.equipmentId) ?? 0);
        if (it.qty > avail)
          throw new AppError("InsufficientEquipment", `${eq.name} 가용 수량 ${avail} (요청 ${it.qty})`, 409);
      }
      await pauseAt("equipment", tag);
      for (const it of items) {
        const eq = eqRows.find((e: any) => e.equipment_id === it.equipmentId);
        // QRY-07: 방별 최대 수량을 넘으면 트리거 trg_equipment_limit가 23514로 거부 → 전체 ROLLBACK
        await c.query(Q.QRY_07, [reservationId, it.equipmentId, it.qty, eq.hourly_fee]);
      }
    }

    // QRY-08 이력
    await c.query(Q.QRY_08, [reservationId, input.userId, null, "RESERVED", "예약 생성"]);
    // QRY-13 모의 결제: 방금 저장한 예약·장비 단가로 금액을 계산해 결제 1건 저장 (실패하면 예약까지 ROLLBACK)
    const pay = (await c.query(Q.QRY_13, [reservationId, input.payMethod ?? "CARD"])).rows[0];
    log(`${tag}결제 저장 ${pay.amount}원`);
    return { reservationId, totalFee: Number(pay.amount), paymentId: pay.payment_id };
  });
}

/**
 * FUNC-03 cancelReservation
 * 이용자는 본인 예약만, 관리자는 모든 예약을 시작 3시간 전까지 취소하고, 같은 트랜잭션에서 환불을 기록한다.
 * 환불 규칙: 관리자 취소 또는 시작 24시간 전까지 100%, 3~24시간 전 50% (QRY-14).
 * 현재 상태를 조건으로 하는 UPDATE라 동시에 두 번 취소해도 취소·환불은 한 번만 일어난다.
 */
export async function cancelReservation(actorId: number, reservationId: number, tag = "")
  : Promise<{ amount: number; refund: number }> {
  const actor = await requireRole(actorId, "USER"); // FUNC-13 (존재 확인)
  const isAdmin = actor.role === "ADMIN";
  return withTransaction(async (c) => {
    log(`${tag}취소 UPDATE 실행`);
    const r = await c.query(Q.QRY_11, [reservationId, isAdmin ? null : actorId]); // QRY-11
    if (r.rowCount === 0) {
      log(`${tag}0행 갱신 (이미 취소됐거나 취소할 수 없는 예약)`);
      throw new AppError("NotCancellable", "이미 취소·처리되었거나, 취소 가능 시간(시작 3시간 전)이 지났거나, 본인 예약이 아닙니다", 409);
    }
    log(`${tag}1행 갱신 (CANCELLED, 아직 COMMIT 전)`);
    await pauseAt("cancel", tag);
    const p = (await c.query(Q.QRY_14, [reservationId, isAdmin])).rows[0]; // QRY-14 환불
    if (!p) throw new AppError("PaymentMissing", "결제 내역이 없거나 이미 환불된 예약입니다", 409);
    log(`${tag}환불 ${p.refund_amount}원 / 결제 ${p.amount}원`);
    await c.query(Q.QRY_08, [reservationId, actorId, "RESERVED", "CANCELLED",
      `${isAdmin ? "관리자 취소" : "이용자 취소"} (환불 ${Number(p.refund_amount).toLocaleString("ko-KR")}원)`]);
    return { amount: Number(p.amount), refund: Number(p.refund_amount) };
  });
}
