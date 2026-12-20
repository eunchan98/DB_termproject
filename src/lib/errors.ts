// 업무 오류와 PostgreSQL 오류(SQLSTATE)를 사용자 메시지로 바꾼다.
export class AppError extends Error {
  constructor(public code: string, message: string, public status = 400, public sqlstate?: string) {
    super(message);
  }
}

const CHECK_MESSAGES: Record<string, string> = {
  chk_period_30min: "예약 시간은 30분 단위여야 합니다",
  chk_period_length: "예약은 1시간 이상 4시간 이하로만 가능합니다",
  chk_period_open_hours: "운영 시간(09:00~24:00) 안에서만 예약할 수 있습니다",
  chk_period_bounds: "예약 시간 구간이 올바르지 않습니다",
  reservation_headcount_check: "인원은 1명 이상이어야 합니다",
  reservation_equipment_quantity_check: "장비 수량은 1개 이상이어야 합니다",
  room_capacity_check: "수용 인원은 1명 이상이어야 합니다",
  room_hourly_rate_check: "요금은 0원 이상이어야 합니다",
  equipment_total_qty_check: "보유 수량은 0 이상이어야 합니다",
  equipment_hourly_fee_check: "대여료는 0원 이상이어야 합니다",
};

export function fromPgError(e: any): AppError {
  if (e instanceof AppError) return e;
  const c = e?.constraint as string | undefined;
  switch (e?.code) {
    case "23P01": // exclusion_violation
      return new AppError("TimeConflict", "해당 시간에 이미 예약이 있습니다", 409, `23P01 ${c ?? ""}`.trim());
    case "23514": // check_violation (트리거 trg_equipment_limit도 같은 코드로 거부)
      if (c === "trg_equipment_limit")
        return new AppError("EquipmentLimit", e.message, 409, "23514 trg_equipment_limit");
      return new AppError("ValidationError", CHECK_MESSAGES[c ?? ""] ?? `입력값이 규칙에 맞지 않습니다 (${c})`, 400, `23514 ${c ?? ""}`.trim());
    case "23505": // unique_violation
      return new AppError("DuplicateName", "이미 같은 이름이 등록되어 있습니다", 409, `23505 ${c ?? ""}`.trim());
    case "23503": // foreign_key_violation
      return new AppError("NotFound", "참조하는 데이터가 없습니다", 404, `23503 ${c ?? ""}`.trim());
    case "22P02": case "22007": case "22008":
      return new AppError("ValidationError", "입력 형식이 올바르지 않습니다", 400, e.code);
    case "40P01":
      return new AppError("Deadlock", "교착 상태가 반복되어 처리하지 못했습니다. 다시 시도해 주세요", 409, "40P01");
  }
  return new AppError("DbError", e?.message ?? String(e), 500, e?.code);
}

export function describe(e: any): string {
  const a = e instanceof AppError ? e : fromPgError(e);
  return a.sqlstate ? `${a.message} (${a.sqlstate})` : a.message;
}
