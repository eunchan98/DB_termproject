-- JamRoom 초기 데이터
-- 실행: psql -h 127.0.0.1 -p 5433 -U <아이디> -d <아이디> -f db/seed.sql
SET TIME ZONE 'Asia/Seoul';

INSERT INTO app_user (name, email, phone, role) VALUES
 ('관리자', 'admin@jamroom.test', '010-0000-0000', 'ADMIN');
INSERT INTO app_user (name, email, phone)
SELECT '이용자' || g, 'user' || g || '@jamroom.test', '010-1000-' || lpad(g::text, 4, '0')
FROM generate_series(1, 40) g;

-- 로그인할 수 있는 시연 계정 3개 (모두 가짜 계정, 비밀번호 jamroom1234의 scrypt 해시만 저장)
UPDATE app_user SET password_hash = 'scrypt$6d3cf074ce03832c40bf8ba53966e75a$845acac00a1ad18e7fa77258440e5be39d09dc4cedbfc98c148879aea0500507eef883831bdb3c3751f1c7fef4b35bed08b3fdd08dcc23112e815c9c27541809'
 WHERE email = 'admin@jamroom.test';
UPDATE app_user SET password_hash = 'scrypt$9f3625a36a3e54bd2f36bcde560c23f1$0951f63a121e27d1d5599b4b9342ba50cc970723bc4f45d1d3ca622a83341fdcbf179c1eafc9c5528f9163303fc19b6d6b771d5bf6530f4f0a8fcd222566f4d3'
 WHERE email = 'user1@jamroom.test';
UPDATE app_user SET password_hash = 'scrypt$b59b9610660fa9a9786737d5c8c85692$d41004a2d740a29f76a3db6c983df32ac3e54c49628f6e2e5206401bb8ec8ad207e9457362eb532b5dd52aba385f4cff6c4e1c510b0716c986968ffae3d23333'
 WHERE email = 'user2@jamroom.test';

INSERT INTO room (name, capacity, hourly_rate, description) VALUES
 ('A룸', 8, 22000, '드럼 1세트
기타앰프 2대
베이스앰프 1대
키보드 2대
마이크'),
 ('B룸', 8, 22000, '드럼 1세트
기타앰프 2대
베이스앰프 1대
키보드 2대
마이크'),
 ('C룸', 6, 19000, '드럼 1세트
기타앰프 2대
베이스앰프 1대
키보드 1대
마이크'),
 ('D룸', 6, 19000, '드럼 1세트
기타앰프 2대
베이스앰프 1대
키보드 1대
마이크'),
 ('E룸', 5, 16000, '드럼 1세트
기타앰프 1대
베이스앰프 1대
키보드 1대
마이크');

-- 추가 장비 (total_qty NULL = 수량 제한 없음)
INSERT INTO equipment (name, category, description, total_qty, hourly_fee) VALUES
 ('마이크',        'MIC',      '필요한 만큼 신청하세요. 추가 요금은 없습니다.', NULL, 0),
 ('기타앰프 추가', 'AMP',      '기종은 랜덤입니다. 특정 모델이 필요하면 미리 문의해 주세요.', 2, 2000),
 ('키보드 추가',   'KEYBOARD', '88건반 스테이지 키보드 랜덤. 수리 중이면 다른 건반으로 대체될 수 있습니다.', 1, 2000),
 ('통기타',        'GUITAR',   '국산 연습용 랜덤입니다.', 2, 1000),
 ('베이스',        'BASS',     '국산 연습용 랜덤입니다.', 2, 1000),
 ('일렉기타',      'GUITAR',   '국산 연습용 랜덤입니다.', 6, 1000);

-- 방별 최대 수량 (마이크는 행 없음 = 제한 없음)
INSERT INTO room_equipment_limit (room_id, equipment_id, max_qty)
SELECT r.room_id, e.equipment_id,
       CASE e.name WHEN '일렉기타' THEN CASE WHEN r.name = 'E룸' THEN 2 ELSE 3 END ELSE 1 END
FROM room r CROSS JOIN equipment e
WHERE e.name <> '마이크';

-- 지난 2년(730일) + 앞으로 7일 예약 (합주실·날짜별로 겹치지 않는 슬롯에 무작위 배치)
DO $$
DECLARE
    d DATE; r RECORD; s RECORD; v_id INT; v_status TEXT; v_user INT; v_start TIMESTAMPTZ;
    v_end TIMESTAMPTZ; v_created TIMESTAMPTZ; v_checkin TIMESTAMPTZ; v_cancel TIMESTAMPTZ;
    v_missed BOOLEAN; v_amount INT;
    future_cnt INT := 0;
BEGIN
    PERFORM setseed(0.42);
    FOR d IN SELECT generate_series(current_date - 730, current_date + 7, INTERVAL '1 day')::date LOOP
        FOR r IN SELECT room_id, hourly_rate FROM room ORDER BY room_id LOOP
            -- 평일 낮은 한산하고 평일 저녁·주말이 붐비도록 시간대별 예약 확률(wd: 평일, we: 주말)을 다르게 둔다
            FOR s IN SELECT * FROM (VALUES (10,0,2,0.05,0.20),(12,30,2,0.08,0.28),(15,0,3,0.14,0.36),
                                           (18,30,2,0.32,0.45),(21,0,3,0.27,0.36)) AS t(h, m, len, wd, we) LOOP
                CONTINUE WHEN random() >= CASE WHEN extract(isodow FROM d) >= 6 THEN s.we ELSE s.wd END;
                v_start := (d + make_time(s.h, s.m, 0)) AT TIME ZONE 'Asia/Seoul';
                v_user  := 2 + floor(random() * 38)::int;          -- 이용자1~38 (39·40은 시연용)
                v_missed := false;
                IF v_start > now() THEN
                    CONTINUE WHEN future_cnt >= 76;                 -- 이용자당 미래 예약 2건 이하
                    v_user := 2 + (future_cnt % 38);
                    future_cnt := future_cnt + 1;
                    v_status := 'RESERVED';
                ELSE
                    -- 약 8%는 결제만 하고 오지 않은 예약(미입실): 입실 기록 없이 이용 시간이 끝나면 이용 완료로 닫힌다
                    v_status := CASE WHEN random() < 0.08 THEN 'MISSED'
                                     WHEN random() < 0.10 THEN 'CANCELLED'
                                     ELSE 'COMPLETED' END;
                    IF v_status = 'MISSED' THEN v_missed := true; v_status := 'COMPLETED'; END IF;
                    -- 지금 진행 중인 슬롯은 아직 이용 완료 전: 온 팀은 입실 상태, 안 온 팀은 예약 상태
                    IF v_status = 'COMPLETED' AND v_start + make_interval(hours => s.len) > now() THEN
                        v_status := CASE WHEN v_missed THEN 'RESERVED' ELSE 'CHECKED_IN' END;
                    END IF;
                END IF;
                INSERT INTO reservation (user_id, room_id, period, headcount, room_rate, status, created_at)
                VALUES (v_user, r.room_id,
                        tstzrange(v_start, v_start + make_interval(hours => s.len), '[)'),
                        1 + floor(random() * 4)::int, r.hourly_rate, v_status,
                        LEAST(v_start - make_interval(days => 1 + floor(random() * 6)::int), now() - INTERVAL '1 hour'))
                RETURNING reservation_id, created_at, upper(period) INTO v_id, v_created, v_end;

                -- 장비 대여: 마이크(제한 없음)는 미래 예약에도, 수량 제한이 있는 장비는 지난 예약에만 넣는다
                IF random() < 0.45 THEN
                    INSERT INTO reservation_equipment (reservation_id, equipment_id, quantity, unit_fee)
                    VALUES (v_id, 1, 1 + floor(random() * 3)::int, 0);
                END IF;
                IF v_status <> 'RESERVED' THEN
                    IF random() < 0.15 THEN INSERT INTO reservation_equipment VALUES (v_id, 2, 1, 2000); END IF;
                    IF random() < 0.10 THEN INSERT INTO reservation_equipment VALUES (v_id, 3, 1, 2000); END IF;
                    IF random() < 0.08 THEN INSERT INTO reservation_equipment VALUES (v_id, 4, 1, 1000); END IF;
                    IF random() < 0.10 THEN INSERT INTO reservation_equipment VALUES (v_id, 5, 1, 1000); END IF;
                    IF random() < 0.18 THEN INSERT INTO reservation_equipment VALUES (v_id, 6, 1 + floor(random() * 2)::int, 1000); END IF;
                END IF;

                -- 선결제: 예약 시점 요금(방 요금 + 장비 대여료) × 시간을 예약과 동시에 결제
                SELECT (x.room_rate + COALESCE(SUM(re.quantity * re.unit_fee), 0)) * s.len INTO v_amount
                FROM reservation x LEFT JOIN reservation_equipment re ON re.reservation_id = x.reservation_id
                WHERE x.reservation_id = v_id GROUP BY x.reservation_id;
                INSERT INTO payment (reservation_id, amount, method, paid_at)
                VALUES (v_id, v_amount, CASE WHEN v_id % 3 = 0 THEN 'EASY_PAY' ELSE 'CARD' END, v_created);

                -- 상태 변경 이력: 앱이 실제로 남기는 순서·사유와 같게 만든다.
                -- 시각의 흔들림은 random()을 더 쓰지 않고 예약번호로 정해, 예약·장비 데이터는 그대로 두고 이력만 채운다.
                INSERT INTO reservation_history (reservation_id, changed_by, from_status, to_status, reason, changed_at)
                VALUES (v_id, v_user, NULL, 'RESERVED', '예약 생성', v_created);
                IF v_status IN ('CHECKED_IN', 'COMPLETED') AND NOT v_missed THEN
                    v_checkin := LEAST(v_start + make_interval(mins => (v_id * 13) % 16 - 10), now());   -- 시작 10분 전 ~ 5분 후 도착
                    INSERT INTO reservation_history (reservation_id, changed_by, from_status, to_status, reason, changed_at)
                    VALUES (v_id, 1, 'RESERVED', 'CHECKED_IN', '입실 확인', v_checkin);
                    IF v_status = 'COMPLETED' THEN
                        INSERT INTO reservation_history (reservation_id, changed_by, from_status, to_status, reason, changed_at)
                        VALUES (v_id, 1, 'CHECKED_IN', 'COMPLETED', '이용 시간 종료', LEAST(v_end + make_interval(mins => (v_id * 7) % 10), now()));
                    END IF;
                ELSIF v_status = 'COMPLETED' AND v_missed THEN                                    -- 결제했지만 오지 않음
                    INSERT INTO reservation_history (reservation_id, changed_by, from_status, to_status, reason, changed_at)
                    VALUES (v_id, 1, 'RESERVED', 'COMPLETED', '이용 시간 종료 (미입실)', LEAST(v_end + make_interval(mins => (v_id * 7) % 10), now()));
                ELSIF v_status = 'CANCELLED' THEN                                                 -- 시작 3시간 전까지, 예약한 뒤 어느 시점에 본인이 취소
                    v_cancel := v_created + ((v_start - INTERVAL '3 hours') - v_created) * (((v_id * 37) % 90 + 5) / 100.0);
                    INSERT INTO reservation_history (reservation_id, changed_by, from_status, to_status, reason, changed_at)
                    VALUES (v_id, v_user, 'RESERVED', 'CANCELLED', '이용자 취소', v_cancel);
                    -- 환불 규칙: 시작 24시간 전까지 100%, 그 뒤(3시간 전까지) 50%
                    UPDATE payment
                    SET refund_amount = CASE WHEN v_start - v_cancel >= INTERVAL '24 hours' THEN amount ELSE amount / 2 END,
                        refunded_at = v_cancel
                    WHERE reservation_id = v_id;
                END IF;
            END LOOP;
        END LOOP;
    END LOOP;
END $$;

ANALYZE app_user, room, equipment, room_equipment_limit, reservation, reservation_equipment, reservation_history, payment;
