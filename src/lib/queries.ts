// 자동 생성 파일: gen_queries.py (spec_data.py → 명세서 Query 시트와 동일한 SQL)
export const Q = {
  // QRY-01 이용자 잠금 조회
  QRY_01: `SELECT role
FROM app_user
WHERE user_id = $1
FOR UPDATE;`,
  // QRY-02 미래 예약 수 조회
  QRY_02: `SELECT count(*) AS future_cnt
FROM reservation
WHERE user_id = $1
  AND status = 'RESERVED'
  AND lower(period) > now();`,
  // QRY-03 합주실 공유 잠금 조회
  QRY_03: `SELECT capacity, hourly_rate, status
FROM room
WHERE room_id = $1
FOR SHARE;`,
  // QRY-04 예약 저장
  QRY_04: `INSERT INTO reservation (user_id, room_id, period, headcount, room_rate)
VALUES ($1, $2, tstzrange($3::timestamptz, $4::timestamptz, '[)'), $5, $6)
RETURNING reservation_id;`,
  // QRY-05 장비 잠금 조회
  QRY_05: `SELECT equipment_id, name, total_qty, hourly_fee, status
FROM equipment
WHERE equipment_id = ANY($1::int[])
ORDER BY equipment_id
FOR UPDATE;`,
  // QRY-06 시간대 장비 사용량 조회
  QRY_06: `-- 요청 시간을 30분 칸으로 나눠 칸마다 대여 합계를 구하고, 그중 최대값(최대 동시 사용량)을 사용량으로 본다
WITH slot AS (
    SELECT tstzrange(t, t + INTERVAL '30 minutes', '[)') AS s
    FROM generate_series($2::timestamptz, $3::timestamptz - INTERVAL '30 minutes', INTERVAL '30 minutes') AS t
), per_slot AS (
    SELECT re.equipment_id, slot.s, SUM(re.quantity) AS qty
    FROM slot
    JOIN reservation r ON r.period && slot.s AND r.status IN ('RESERVED', 'CHECKED_IN')
    JOIN reservation_equipment re ON re.reservation_id = r.reservation_id
    WHERE re.equipment_id = ANY($1::int[])
    GROUP BY re.equipment_id, slot.s
)
SELECT equipment_id, MAX(qty) AS used_qty
FROM per_slot
GROUP BY equipment_id;`,
  // QRY-07 장비 대여 저장
  QRY_07: `INSERT INTO reservation_equipment (reservation_id, equipment_id, quantity, unit_fee)
VALUES ($1, $2, $3, $4);`,
  // QRY-08 예약 이력 저장
  QRY_08: `INSERT INTO reservation_history (reservation_id, changed_by, from_status, to_status, reason)
VALUES ($1, $2, $3, $4, $5);`,
  // QRY-09 예약 가능 합주실 검색
  QRY_09: `SELECT rm.room_id, rm.name, rm.capacity, rm.hourly_rate
FROM room rm
WHERE rm.status = 'AVAILABLE'
  AND rm.capacity >= $3
  AND NOT EXISTS (
      SELECT 1 FROM reservation r
      WHERE r.room_id = rm.room_id
        AND r.status IN ('RESERVED', 'CHECKED_IN')
        AND r.period && tstzrange($1::timestamptz, $2::timestamptz, '[)'))
ORDER BY rm.hourly_rate, rm.room_id;`,
  // QRY-10 시간대 장비 가용 수량 조회
  QRY_10: `WITH slot AS (
    SELECT tstzrange(t, t + INTERVAL '30 minutes', '[)') AS s
    FROM generate_series($1::timestamptz, $2::timestamptz - INTERVAL '30 minutes', INTERVAL '30 minutes') AS t
), used AS (                               -- 장비별 최대 동시 사용량 (30분 칸 기준)
    SELECT equipment_id, MAX(qty) AS used_qty
    FROM (SELECT re.equipment_id, slot.s, SUM(re.quantity) AS qty
          FROM slot
          JOIN reservation r ON r.period && slot.s AND r.status IN ('RESERVED', 'CHECKED_IN')
          JOIN reservation_equipment re ON re.reservation_id = r.reservation_id
          GROUP BY re.equipment_id, slot.s) per_slot
    GROUP BY equipment_id
)
SELECT e.equipment_id, e.name, e.description, e.hourly_fee, e.total_qty,
       e.total_qty - COALESCE(u.used_qty, 0) AS available_qty   -- total_qty가 NULL이면 NULL(제한 없음)
FROM equipment e
LEFT JOIN used u ON u.equipment_id = e.equipment_id
WHERE e.status = 'ACTIVE'
ORDER BY e.equipment_id;`,
  // QRY-11 예약 취소 (조건부 갱신)
  QRY_11: `UPDATE reservation
SET status = 'CANCELLED'
WHERE reservation_id = $1
  AND ($2::int IS NULL OR user_id = $2)
  AND status = 'RESERVED'
  AND lower(period) - now() >= INTERVAL '3 hours'
RETURNING reservation_id;`,
  // QRY-12 입실 확인 (조건부 갱신)
  QRY_12: `UPDATE reservation
SET status = 'CHECKED_IN'
WHERE reservation_id = $1
  AND status = 'RESERVED'
  AND now() >= lower(period) - INTERVAL '30 minutes'
  AND now() <  upper(period)
RETURNING reservation_id, user_id;`,
  // QRY-13 결제 저장 (모의 결제)
  QRY_13: `INSERT INTO payment (reservation_id, amount, method)
SELECT r.reservation_id,
       (r.room_rate + COALESCE(SUM(re.quantity * re.unit_fee), 0))
         * EXTRACT(EPOCH FROM upper(r.period) - lower(r.period)) / 3600,
       $2
FROM reservation r
LEFT JOIN reservation_equipment re ON re.reservation_id = r.reservation_id
WHERE r.reservation_id = $1
GROUP BY r.reservation_id
RETURNING payment_id, amount;`,
  // QRY-14 환불 기록 (환불 규칙)
  QRY_14: `UPDATE payment p
SET refund_amount = CASE WHEN $2 OR lower(r.period) - now() >= INTERVAL '24 hours'
                         THEN p.amount        -- 관리자 취소 또는 24시간 전: 100%
                         ELSE p.amount / 2    -- 3~24시간 전: 50%
                    END,
    refunded_at = now()
FROM reservation r
WHERE r.reservation_id = p.reservation_id
  AND p.reservation_id = $1
  AND p.refunded_at IS NULL
RETURNING p.amount, p.refund_amount;`,
  // QRY-15 이용 종료 일괄 처리 + 이력 저장
  QRY_15: `WITH target AS (
    SELECT reservation_id, status
    FROM reservation
    WHERE status IN ('RESERVED', 'CHECKED_IN')
      AND upper(period) <= now()
    FOR UPDATE
), done AS (
    UPDATE reservation r
    SET status = 'COMPLETED'
    FROM target t
    WHERE r.reservation_id = t.reservation_id
    RETURNING r.reservation_id, t.status AS from_status
), h AS (
    INSERT INTO reservation_history (reservation_id, changed_by, from_status, to_status, reason)
    SELECT reservation_id, $1, from_status, 'COMPLETED',
           CASE WHEN from_status = 'RESERVED' THEN '이용 시간 종료 (미입실)' ELSE '이용 시간 종료' END
    FROM done
)
SELECT count(*) AS completed,
       count(*) FILTER (WHERE from_status = 'RESERVED') AS not_checked_in
FROM done;`,
  // QRY-16 내 예약 목록 (결제·환불 포함)
  QRY_16: `SELECT r.reservation_id, rm.name AS room_name,
       lower(r.period) AS start_at, upper(r.period) AS end_at, r.status,
       p.amount AS paid_amount, p.refund_amount
FROM reservation r
JOIN room rm ON rm.room_id = r.room_id
LEFT JOIN payment p ON p.reservation_id = r.reservation_id
WHERE r.user_id = $1
ORDER BY lower(r.period) DESC
LIMIT $2 OFFSET $3;`,
  // QRY-17 예약 복합 조건 검색 (관리자)
  QRY_17: `SELECT r.reservation_id, u.name AS user_name, rm.name AS room_name,
       lower(r.period) AS start_at, upper(r.period) AS end_at, r.status
FROM reservation r
JOIN app_user u ON u.user_id = r.user_id
JOIN room rm ON rm.room_id = r.room_id
WHERE ($1::int  IS NULL OR r.room_id = $1)
  AND ($2::text IS NULL OR r.status = $2)
  AND ($3::text IS NULL OR u.name LIKE '%' || $3 || '%')
  AND lower(r.period) >= $4::date
  AND lower(r.period) <  $5::date
ORDER BY lower(r.period) DESC   -- 정렬 컬럼은 화이트리스트에서 선택
LIMIT $6 OFFSET $7;`,
  // QRY-18 날짜별 합주실 예약 현황표
  QRY_18: `SELECT rm.room_id, rm.name AS room_name, r.reservation_id,
       lower(r.period) AS start_at, upper(r.period) AS end_at, r.status,
       CASE WHEN $3 OR r.user_id = $2 THEN u.name END AS user_name,  -- 이용자에게는 본인 이름만
       (r.user_id = $2) AS mine
FROM room rm
LEFT JOIN reservation r
       ON r.room_id = rm.room_id
      AND r.status IN ('RESERVED', 'CHECKED_IN', 'COMPLETED')
      AND r.period && tstzrange($1::date, $1::date + 1, '[)')
LEFT JOIN app_user u ON u.user_id = r.user_id
ORDER BY rm.room_id, lower(r.period);`,
  // QRY-19 합주실 등록
  QRY_19: `INSERT INTO room (name, capacity, hourly_rate, description)
VALUES ($1, $2, $3, $4)
RETURNING room_id;`,
  // QRY-20 합주실 정보·상태 수정
  QRY_20: `UPDATE room
SET capacity = $2, hourly_rate = $3, status = $4, description = $5
WHERE room_id = $1;`,
  // QRY-21 장비 등록
  QRY_21: `INSERT INTO equipment (name, category, description, total_qty, hourly_fee)
VALUES ($1, $2, $3, $4, $5)
RETURNING equipment_id;`,
  // QRY-22 장비 보유 수량·요금·상태·설명 수정
  QRY_22: `UPDATE equipment
SET total_qty = $2, hourly_fee = $3, status = $4, description = $5
WHERE equipment_id = $1;   -- total_qty NULL = 제한 없음`,
  // QRY-23 합주실·요일별 이용률 통계
  QRY_23: `WITH used AS (
    SELECT r.room_id,
           EXTRACT(ISODOW FROM lower(r.period))::int AS dow,
           SUM(EXTRACT(EPOCH FROM upper(r.period) - lower(r.period)) / 3600) AS hours
    FROM reservation r
    WHERE r.status IN ('CHECKED_IN', 'COMPLETED')
      AND lower(r.period) >= $1::date AND lower(r.period) < $2::date
    GROUP BY r.room_id, dow
), days AS (
    SELECT EXTRACT(ISODOW FROM d)::int AS dow, count(*) AS n
    FROM generate_series($1::date, $2::date - 1, INTERVAL '1 day') d
    GROUP BY dow
)
SELECT rm.name AS room_name, days.dow,
       COALESCE(used.hours, 0) AS used_hours,
       round(100.0 * COALESCE(used.hours, 0) / (days.n * 15), 1) AS utilization_pct
FROM room rm
CROSS JOIN days
LEFT JOIN used ON used.room_id = rm.room_id AND used.dow = days.dow
ORDER BY rm.room_id, days.dow;`,
  // QRY-24 시간대별 예약 건수 통계
  QRY_24: `SELECT EXTRACT(HOUR FROM lower(period))::int AS start_hour,
       count(*) FILTER (WHERE status <> 'CANCELLED') AS reservations,
       count(*) FILTER (WHERE status = 'CANCELLED') AS cancels
FROM reservation
WHERE lower(period) >= $1::date AND lower(period) < $2::date
GROUP BY start_hour
ORDER BY start_hour;`,
  // QRY-25 장비별 대여 통계
  QRY_25: `SELECT e.name, e.category,
       count(r.reservation_id) AS rental_count,
       COALESCE(SUM(re.quantity) FILTER (WHERE r.reservation_id IS NOT NULL), 0) AS total_qty
FROM equipment e
LEFT JOIN reservation_equipment re ON re.equipment_id = e.equipment_id
LEFT JOIN reservation r
       ON r.reservation_id = re.reservation_id
      AND r.status IN ('CHECKED_IN', 'COMPLETED')
      AND lower(r.period) >= $1::date AND lower(r.period) < $2::date
GROUP BY e.equipment_id
ORDER BY rental_count DESC;`,
  // QRY-26 월별 매출·환불·미입실 통계
  QRY_26: `WITH pay AS (
    SELECT date_trunc('month', lower(r.period)) AS month, r.status,
           p.amount, p.refund_amount,
           EXISTS (SELECT 1 FROM reservation_history h
                   WHERE h.reservation_id = r.reservation_id
                     AND h.to_status = 'CHECKED_IN') AS checked_in
    FROM reservation r
    JOIN payment p ON p.reservation_id = r.reservation_id
    WHERE lower(r.period) >= $1::date AND lower(r.period) < $2::date
)
SELECT month,
       SUM(amount - refund_amount) AS revenue,
       SUM(refund_amount) AS refunded,
       count(*) FILTER (WHERE status = 'CANCELLED') AS cancel_cnt,
       round(100.0 * count(*) FILTER (WHERE status = 'CANCELLED') / count(*), 1) AS cancel_rate,
       count(*) FILTER (WHERE status = 'COMPLETED' AND NOT checked_in) AS no_checkin_cnt,
       round(100.0 * count(*) FILTER (WHERE status = 'COMPLETED' AND NOT checked_in)
             / NULLIF(count(*) FILTER (WHERE status = 'COMPLETED'), 0), 1) AS no_checkin_rate
FROM pay
GROUP BY month
ORDER BY month;`,
  // QRY-27 예약 처리 이력 조회
  QRY_27: `SELECT h.changed_at, h.from_status, h.to_status, h.reason, u.name AS changed_by_name
FROM reservation_history h
JOIN app_user u ON u.user_id = h.changed_by
WHERE h.reservation_id = $1
ORDER BY h.changed_at;`,
  // QRY-28 사용자 조회 (역할 확인)
  QRY_28: `SELECT user_id, name, role
FROM app_user
WHERE ($1::int IS NULL OR user_id = $1)
ORDER BY user_id;`,
  // QRY-29 합주실 전체 목록 조회
  QRY_29: `SELECT room_id, name, capacity, hourly_rate, status, description
FROM room
ORDER BY room_id;`,
  // QRY-30 장비 전체 목록 조회
  QRY_30: `SELECT equipment_id, name, category, description, total_qty, hourly_fee, status
FROM equipment
ORDER BY equipment_id;`,
  // QRY-31 합주실별 장비 최대 수량 조회
  QRY_31: `SELECT room_id, equipment_id, max_qty
FROM room_equipment_limit
WHERE room_id = ANY($1::int[])
ORDER BY room_id, equipment_id;`,
  // QRY-32 로그인 계정 조회
  QRY_32: `SELECT user_id, name, role, password_hash
FROM app_user
WHERE email = $1;`,
} as const;
