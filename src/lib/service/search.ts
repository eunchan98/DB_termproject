import { query } from "../db";
import { Q } from "../queries";
import { AppError } from "../errors";
import { kst } from "../time";

export interface Room { room_id: number; name: string; capacity: number; hourly_rate: number }
export interface EquipmentAvailability { equipment_id: number; name: string; description: string | null; hourly_fee: number; total_qty: number | null; available_qty: number | null }
export interface RoomLimit { room_id: number; equipment_id: number; max_qty: number }

/** FUNC-01 searchAvailableRooms: 예약 가능한 합주실과 그 시간대 장비 가용 수량 */
export async function searchAvailableRooms(start: string, end: string, headcount: number)
  : Promise<{ rooms: Room[]; equipment: EquipmentAvailability[]; limits: RoomLimit[] }> {
  const s = kst(start), e = kst(end);
  if (new Date(s) >= new Date(e)) throw new AppError("ValidationError", "종료 시각은 시작 시각보다 뒤여야 합니다");
  if (!(headcount > 0)) throw new AppError("ValidationError", "인원은 1명 이상이어야 합니다");
  const rooms = await query<Room>(Q.QRY_09, [s, e, headcount]);
  const equipment = await query<EquipmentAvailability>(Q.QRY_10, [s, e]);
  // 방별 최대 수량 (QRY-31): 화면의 +/− 최대값 표시용. 실제로 넘는 요청은 DB 트리거가 거부한다.
  const limits = rooms.length ? await query<RoomLimit>(Q.QRY_31, [rooms.map((r) => r.room_id)]) : [];
  return {
    rooms,
    equipment: equipment.map((x) => ({ ...x, available_qty: x.available_qty === null ? null : Number(x.available_qty) })),
    limits,
  };
}
