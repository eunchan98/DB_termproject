import { query } from "../db";
import { Q } from "../queries";
import { requireRole } from "./auth";

const num = (rows: any[], keys: string[]) =>
  rows.map((r) => { const o = { ...r }; for (const k of keys) o[k] = r[k] == null ? null : Number(r[k]); return o; });

/** FUNC-12 getStatistics: 통계 질의 4개 (QRY-23 ~ QRY-26) */
export async function getStatistics(adminId: number, from: string, to: string) {
  await requireRole(adminId, "ADMIN");
  const [utilization, hourly, equipment, monthly] = await Promise.all([
    query(Q.QRY_23, [from, to]),
    query(Q.QRY_24, [from, to]),
    query(Q.QRY_25, [from, to]),
    query(Q.QRY_26, [from, to]),
  ]);
  return {
    utilization: num(utilization, ["used_hours", "utilization_pct"]),
    hourly: num(hourly, ["reservations", "cancels"]),
    equipment: num(equipment, ["rental_count", "total_qty"]),
    monthly: num(monthly, ["revenue", "refunded", "cancel_cnt", "cancel_rate", "no_checkin_cnt", "no_checkin_rate"]),
  };
}
