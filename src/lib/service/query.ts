import { query } from "../db";
import { Q } from "../queries";
import { AppError } from "../errors";
import { requireRole } from "./auth";

/** FUNC-06 listMyReservations: 이용자의 예약을 최신순으로 요금과 함께 (QRY-16) */
export async function listMyReservations(userId: number, page = 1, pageSize = 10) {
  const rows = await query(Q.QRY_16, [userId, pageSize, (Math.max(1, page) - 1) * pageSize]);
  return rows.map((r: any) => ({ ...r, paid_amount: r.paid_amount == null ? null : Number(r.paid_amount), refund_amount: r.refund_amount == null ? 0 : Number(r.refund_amount) }));
}

const SORTS: Record<string, string> = {           // 정렬 컬럼 화이트리스트 (값은 모두 매개변수)
  start: "lower(r.period) DESC",
  room: "rm.name, lower(r.period) DESC",
  user: "u.name, lower(r.period) DESC",
  status: "r.status, lower(r.period) DESC",
};
const STATUSES = ["RESERVED", "CHECKED_IN", "COMPLETED", "CANCELLED", "NO_SHOW"];

/** FUNC-07 searchReservations: 관리자 복합 조건 검색 (QRY-17) */
export async function searchReservations(adminId: number,
  f: { roomId?: number | null; status?: string | null; userName?: string | null; from: string; to: string },
  sort = "start", page = 1, pageSize = 20) {
  await requireRole(adminId, "ADMIN");
  if (!SORTS[sort]) throw new AppError("ValidationError", `허용되지 않은 정렬 기준입니다: ${sort}`);
  if (f.status && !STATUSES.includes(f.status)) throw new AppError("ValidationError", `허용되지 않은 상태값입니다: ${f.status}`);
  const sql = Q.QRY_17.replace("ORDER BY lower(r.period) DESC", `ORDER BY ${SORTS[sort]}`);
  return query(sql, [f.roomId ?? null, f.status || null, f.userName || null, f.from, f.to,
    pageSize, (Math.max(1, page) - 1) * pageSize]);
}

/** FUNC-08 getDailySchedule: 날짜별 합주실 예약 현황표 (QRY-18)
 *  관리자는 예약자 이름을 모두 보고, 이용자는 본인 예약 이름만 받는다(다른 예약은 user_name = NULL). */
export async function getDailySchedule(actorId: number, date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AppError("ValidationError", "날짜 형식은 YYYY-MM-DD 입니다");
  const me = await requireRole(actorId, "USER");
  return query(Q.QRY_18, [date, actorId, me.role === "ADMIN"]);
}

/** FUNC-09 getReservationHistory: 예약 처리 이력 (본인 또는 관리자, QRY-27) */
export async function getReservationHistory(actorId: number, reservationId: number) {
  const actor = await requireRole(actorId, "USER");
  if (actor.role !== "ADMIN") {
    const mine = await query(Q.QRY_16, [actorId, 1000, 0]);
    if (!mine.some((r: any) => r.reservation_id === reservationId))
      throw new AppError("Forbidden", "본인 예약의 이력만 볼 수 있습니다", 403);
  }
  return query(Q.QRY_27, [reservationId]);
}
