import { Pool, PoolClient } from "pg";
import { AppError, fromPgError } from "./errors";

// 접속 정보는 환경변수(.env)에서 읽는다. 코드에 비밀번호를 넣지 않는다.
//   DATABASE_URL=postgres://<아이디>:<비밀번호>@127.0.0.1:5433/<아이디>
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,            // 교수님 안내: 앱 연결 풀은 5개 이하 (서버 전체 동시 연결 약 100개 공유)
  options: "-c timezone=Asia/Seoul",
});

const RETRYABLE = new Set(["40P01", "40001"]); // deadlock_detected, serialization_failure

/**
 * FUNC-14 withTransaction
 * Pool에서 연결 하나를 빌려 BEGIN → fn → COMMIT. 예외가 나면 ROLLBACK.
 * 교착 상태(40P01)·직렬화 실패(40001)는 트랜잭션 전체를 처음부터 재시도한다.
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>, retries = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN"); // 기본 격리 수준 READ COMMITTED
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (e: any) {
      await client.query("ROLLBACK").catch(() => {});
      if (RETRYABLE.has(e?.code) && attempt < retries) {
        log(`트랜잭션 재시도 ${attempt}/${retries - 1} (${e.code})`);
        continue;
      }
      throw e instanceof AppError ? e : fromPgError(e);
    } finally {
      client.release();
    }
  }
}

/** 단일 질의 실행 (트랜잭션 밖, 자동 커밋) */
export async function query<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  try {
    const r = await pool.query(sql, params);
    return r.rows as T[];
  } catch (e) {
    throw fromPgError(e);
  }
}

// ---- 시연용 훅: 동시성·중단 상황을 눈으로 보이게 하기 위한 지연 ----
// JAMROOM_PAUSE_AFTER=reservation        → 예약 INSERT 직후 10초 대기 (Ctrl+C 중단 시연)
// pauseAt("reservation", 1500) 형태로 코드에서 지정한 지연은 race 명령이 사용한다.
const pauses: Record<string, number> = {};
export function setPause(point: string, ms: number) { pauses[point] = ms; }
export async function pauseAt(point: string, tag = "") {
  let ms = pauses[point] ?? 0;
  if (process.env.JAMROOM_PAUSE_AFTER === point) {
    ms = Number(process.env.JAMROOM_PAUSE_MS ?? 10000);
    log(`${tag}${point} 단계 완료 (아직 COMMIT 전) - ${ms / 1000}초 대기 중... 지금 Ctrl+C로 중단해 보세요`);
  }
  if (ms > 0) await new Promise((r) => setTimeout(r, ms));
}

let quiet = false;
export function setQuiet(q: boolean) { quiet = q; }
export function log(msg: string) {
  if (quiet) return;
  const t = new Date();
  const ts = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}:${String(t.getSeconds()).padStart(2, "0")}.${String(t.getMilliseconds()).padStart(3, "0")}`;
  console.log(`[${ts}] ${msg}`);
}
