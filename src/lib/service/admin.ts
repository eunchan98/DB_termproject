import { withTransaction, query, log } from "../db";
import { Q } from "../queries";
import { AppError } from "../errors";
import { requireRole } from "./auth";

/**
 * FUNC-04 checkIn: 시작 30분 전부터 종료 전까지, 아직 RESERVED인 예약만 입실 처리한다.
 * 같은 예약을 동시에 입실 처리하면 행 잠금 + 재평가로 한쪽만 1행을 갱신한다.
 */
export async function checkIn(adminId: number, reservationId: number, tag = ""): Promise<void> {
  await requireRole(adminId, "ADMIN");
  await withTransaction(async (c) => {
    log(`${tag}입실 확인 UPDATE 실행`);
    const r = await c.query(Q.QRY_12, [reservationId]); // QRY-12
    if (r.rowCount === 0) {
      log(`${tag}0행 갱신 (상태가 이미 RESERVED가 아님)`);
      throw new AppError("AlreadyProcessed", "입실 처리할 수 없습니다 (이미 처리된 예약이거나 입실 가능 시간이 아님)", 409);
    }
    log(`${tag}1행 갱신 (CHECKED_IN)`);
    await c.query(Q.QRY_08, [reservationId, adminId, "RESERVED", "CHECKED_IN", "입실 확인"]);
  });
}

/**
 * FUNC-05 processExpiredReservations
 * 이용 시간이 끝난 예약을 한 문장(데이터 변경 CTE, QRY-15)으로 이용 완료 처리하고 이력을 남긴다.
 * 선결제라 입실하지 않은 예약도 환불 없이 이용 완료로 닫는다 (사유: 이용 시간 종료 (미입실)).
 */
export async function processExpiredReservations(adminId: number)
  : Promise<{ completed: number; notCheckedIn: number }> {
  await requireRole(adminId, "ADMIN");
  return withTransaction(async (c) => {
    const r = (await c.query(Q.QRY_15, [adminId])).rows[0]; // QRY-15
    return { completed: Number(r.completed), notCheckedIn: Number(r.not_checked_in) };
  });
}

/** FUNC-10 saveRoom: roomId가 없으면 등록(QRY-19), 있으면 수정(QRY-20) */
export async function saveRoom(adminId: number, room: {
  roomId?: number; name: string; capacity: number; hourlyRate: number; status: "AVAILABLE" | "MAINTENANCE"; description?: string;
}): Promise<number> {
  await requireRole(adminId, "ADMIN");
  if (room.roomId) {
    const r = await withTransaction((c) => c.query(Q.QRY_20,
      [room.roomId, room.capacity, room.hourlyRate, room.status, room.description ?? null]));
    if (r.rowCount === 0) throw new AppError("NotFound", "존재하지 않는 합주실입니다", 404);
    return room.roomId;
  }
  const rows = await query(Q.QRY_19, [room.name, room.capacity, room.hourlyRate, room.description ?? null]);
  return rows[0].room_id;
}

/** FUNC-11 saveEquipment: equipmentId가 없으면 등록(QRY-21), 있으면 수정(QRY-22). totalQty가 null이면 보유 수량 제한 없음 */
export async function saveEquipment(adminId: number, eq: {
  equipmentId?: number; name: string; category: string; description?: string | null;
  totalQty: number | null; hourlyFee: number; status: "ACTIVE" | "INACTIVE";
}): Promise<number> {
  await requireRole(adminId, "ADMIN");
  const qty = eq.totalQty === null || eq.totalQty === undefined || (eq.totalQty as any) === "" ? null : Number(eq.totalQty);
  if (eq.equipmentId) {
    const r = await withTransaction((c) => c.query(Q.QRY_22, [eq.equipmentId, qty, eq.hourlyFee, eq.status, eq.description ?? null]));
    if (r.rowCount === 0) throw new AppError("NotFound", "존재하지 않는 장비입니다", 404);
    return eq.equipmentId;
  }
  const rows = await query(Q.QRY_21, [eq.name, eq.category, eq.description ?? null, qty, eq.hourlyFee]);
  return rows[0].equipment_id;
}

/** FUNC-15 listCatalog: 합주실·장비 전체 목록 (관리 화면) */
export async function listCatalog(): Promise<{ rooms: any[]; equipment: any[] }> {
  return { rooms: await query(Q.QRY_29), equipment: await query(Q.QRY_30) };
}
