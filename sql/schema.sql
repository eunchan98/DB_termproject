-- JamRoom schema (PostgreSQL 16)
-- 실행: psql -h 127.0.0.1 -p 5433 -U <아이디> -d <아이디> -f db/schema.sql
-- 다시 실행하면 기존 테이블을 지우고 새로 만든다.
SET TIME ZONE 'Asia/Seoul';
CREATE EXTENSION IF NOT EXISTS btree_gist;

DROP TABLE IF EXISTS payment, reservation_history, reservation_equipment, reservation, room_equipment_limit, equipment, room, app_user CASCADE;
DROP FUNCTION IF EXISTS check_equipment_limit() CASCADE;

CREATE TABLE app_user (
    user_id        SERIAL PRIMARY KEY,
    name           VARCHAR(50)  NOT NULL,
    email          VARCHAR(100) NOT NULL UNIQUE,
    phone          VARCHAR(20),
    role           VARCHAR(10)  NOT NULL DEFAULT 'USER'
                   CHECK (role IN ('USER', 'ADMIN')),
    -- 로그인 비밀번호 해시(scrypt$솔트$해시). NULL이면 로그인할 수 없는 계정(과거 예약 데이터용 가상 이용자)
    password_hash  TEXT         CHECK (password_hash IS NULL OR password_hash LIKE 'scrypt$%$%'),
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE room (
    room_id      SERIAL PRIMARY KEY,
    name         VARCHAR(30) NOT NULL UNIQUE,
    capacity     INT         NOT NULL CHECK (capacity > 0),
    hourly_rate  INT         NOT NULL CHECK (hourly_rate >= 0),
    status       VARCHAR(12) NOT NULL DEFAULT 'AVAILABLE'
                 CHECK (status IN ('AVAILABLE', 'MAINTENANCE')),
    description  TEXT
);

CREATE TABLE equipment (
    equipment_id  SERIAL PRIMARY KEY,
    name          VARCHAR(50) NOT NULL UNIQUE,
    category      VARCHAR(20) NOT NULL
                  CHECK (category IN ('MIC', 'AMP', 'KEYBOARD', 'GUITAR', 'BASS')),
    description   TEXT,                                            -- 옵션 안내 문구
    total_qty     INT CHECK (total_qty IS NULL OR total_qty >= 0), -- 보유 수량, NULL = 제한 없음(마이크)
    hourly_fee    INT         NOT NULL CHECK (hourly_fee >= 0),
    status        VARCHAR(10) NOT NULL DEFAULT 'ACTIVE'
                  CHECK (status IN ('ACTIVE', 'INACTIVE'))
);

-- 방마다 설치할 수 있는 추가 장비의 최대 수량 (행이 없으면 제한 없음, 0이면 추가 불가)
CREATE TABLE room_equipment_limit (
    room_id       INT NOT NULL REFERENCES room (room_id) ON DELETE CASCADE,
    equipment_id  INT NOT NULL REFERENCES equipment (equipment_id) ON DELETE CASCADE,
    max_qty       INT NOT NULL CHECK (max_qty >= 0),
    PRIMARY KEY (room_id, equipment_id)
);

CREATE TABLE reservation (
    reservation_id  SERIAL PRIMARY KEY,
    user_id         INT         NOT NULL REFERENCES app_user (user_id),
    room_id         INT         NOT NULL REFERENCES room (room_id),
    period          TSTZRANGE   NOT NULL,
    headcount       INT         NOT NULL CHECK (headcount > 0),
    room_rate       INT         NOT NULL CHECK (room_rate >= 0),   -- 예약 시점의 시간당 요금
    status          VARCHAR(12) NOT NULL DEFAULT 'RESERVED'
                    CHECK (status IN ('RESERVED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED')),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- 시간 규칙: [시작, 종료) 형태, 30분 단위, 1~4시간, 운영시간 09:00~24:00
    CONSTRAINT chk_period_bounds CHECK (
        NOT isempty(period) AND lower_inc(period) AND NOT upper_inc(period)
        AND NOT lower_inf(period) AND NOT upper_inf(period)),
    CONSTRAINT chk_period_30min CHECK (
        date_trunc('minute', lower(period)) = lower(period)
        AND date_trunc('minute', upper(period)) = upper(period)
        AND EXTRACT(MINUTE FROM lower(period))::int % 30 = 0
        AND EXTRACT(MINUTE FROM upper(period))::int % 30 = 0),
    CONSTRAINT chk_period_length CHECK (
        upper(period) - lower(period) BETWEEN INTERVAL '1 hour' AND INTERVAL '4 hours'),
    CONSTRAINT chk_period_open_hours CHECK (
        (lower(period) AT TIME ZONE 'Asia/Seoul')::time >= TIME '09:00'
        AND (lower(period) AT TIME ZONE 'Asia/Seoul')::date
          = ((upper(period) - INTERVAL '1 microsecond') AT TIME ZONE 'Asia/Seoul')::date),

    -- 핵심 규칙: 같은 합주실의 활성 예약은 시간이 겹칠 수 없다
    CONSTRAINT excl_room_period EXCLUDE USING gist (room_id WITH =, period WITH &&)
        WHERE (status IN ('RESERVED', 'CHECKED_IN'))
);

CREATE TABLE reservation_equipment (
    reservation_id  INT NOT NULL REFERENCES reservation (reservation_id) ON DELETE CASCADE,
    equipment_id    INT NOT NULL REFERENCES equipment (equipment_id),
    quantity        INT NOT NULL CHECK (quantity > 0),
    unit_fee        INT NOT NULL CHECK (unit_fee >= 0),           -- 예약 시점의 시간당 대여료
    PRIMARY KEY (reservation_id, equipment_id)
);

CREATE TABLE reservation_history (
    history_id      SERIAL PRIMARY KEY,
    reservation_id  INT         NOT NULL REFERENCES reservation (reservation_id) ON DELETE CASCADE,
    changed_by      INT         NOT NULL REFERENCES app_user (user_id),
    from_status     VARCHAR(12)
                    CHECK (from_status IN ('RESERVED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED')),
    to_status       VARCHAR(12) NOT NULL
                    CHECK (to_status IN ('RESERVED', 'CHECKED_IN', 'COMPLETED', 'CANCELLED')),
    reason          VARCHAR(200),
    changed_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (from_status IS DISTINCT FROM to_status)
);

-- 선결제: 예약 트랜잭션 안에서 모의 결제 1건을 저장하고, 취소하면 환불 규칙에 따라 환불액을 기록한다
CREATE TABLE payment (
    payment_id      SERIAL PRIMARY KEY,
    reservation_id  INT         NOT NULL UNIQUE REFERENCES reservation (reservation_id) ON DELETE CASCADE,  -- 예약당 결제 1건
    amount          INT         NOT NULL CHECK (amount > 0),        -- 실제 결제한 금액 (예약 시점 요금으로 계산해 저장)
    method          VARCHAR(10) NOT NULL DEFAULT 'CARD'
                    CHECK (method IN ('CARD', 'EASY_PAY')),
    paid_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    refund_amount   INT         NOT NULL DEFAULT 0 CHECK (refund_amount >= 0),
    refunded_at     TIMESTAMPTZ,
    CONSTRAINT chk_refund_le_amount CHECK (refund_amount <= amount),               -- 결제액보다 많이 환불할 수 없다
    CONSTRAINT chk_refund_time      CHECK ((refunded_at IS NULL) = (refund_amount = 0))  -- 환불했으면 시각과 금액이 함께 있다
);

-- 업무 규칙: 예약 한 건에 담는 장비 수량은 그 방의 최대 수량을 넘을 수 없다 (앱을 거치지 않은 INSERT·UPDATE도 거부)
CREATE FUNCTION check_equipment_limit() RETURNS trigger AS $$
DECLARE
    v_max  INT;
    v_room TEXT;
    v_eq   TEXT;
BEGIN
    SELECT l.max_qty, rm.name, e.name INTO v_max, v_room, v_eq
    FROM reservation r
    JOIN room rm ON rm.room_id = r.room_id
    JOIN equipment e ON e.equipment_id = NEW.equipment_id
    LEFT JOIN room_equipment_limit l ON l.room_id = r.room_id AND l.equipment_id = NEW.equipment_id
    WHERE r.reservation_id = NEW.reservation_id;

    IF v_max IS NOT NULL AND NEW.quantity > v_max THEN
        RAISE EXCEPTION '%에는 %을(를) 최대 %개까지 둘 수 있습니다 (요청 %)', v_room, v_eq, v_max, NEW.quantity
            USING ERRCODE = 'check_violation', CONSTRAINT = 'trg_equipment_limit';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_equipment_limit
    BEFORE INSERT OR UPDATE OF quantity, equipment_id ON reservation_equipment
    FOR EACH ROW EXECUTE FUNCTION check_equipment_limit();

-- 인덱스 (PK·UNIQUE·EXCLUDE가 만드는 인덱스 외)
CREATE INDEX idx_reservation_user_start   ON reservation (user_id, lower(period));
CREATE INDEX idx_reservation_status_start ON reservation (status, lower(period));
CREATE INDEX idx_res_equipment_equipment  ON reservation_equipment (equipment_id);
CREATE INDEX idx_history_reservation      ON reservation_history (reservation_id, changed_at);
