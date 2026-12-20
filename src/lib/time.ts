// 시각은 모두 Asia/Seoul(+09:00) 기준으로 주고받는다.
import { AppError } from "./errors";

/** "2026-12-10 19:00", "2026-12-10T19:00", ISO 문자열 → "2026-12-10T19:00:00+09:00" */
export function kst(input: string | Date): string {
  if (input instanceof Date) return toKstIso(input);
  const s = String(input).trim();
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(s)) return toKstIso(new Date(s));
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) throw new AppError("ValidationError", `시각 형식이 올바르지 않습니다: ${s} (예: 2026-12-10 19:00)`);
  return `${m[1]}T${m[2].padStart(2, "0")}:${m[3]}:${m[4] ?? "00"}+09:00`;
}

export function toKstIso(d: Date): string {
  const k = new Date(d.getTime() + 9 * 3600_000);
  return k.toISOString().replace(/\.\d{3}Z$/, "+09:00");
}

/** 화면 표시용 "2026-12-10 19:00" */
export function fmt(d: Date | string | null | undefined): string {
  if (!d) return "-";
  const k = new Date(new Date(d).getTime() + 9 * 3600_000).toISOString();
  return `${k.slice(0, 10)} ${k.slice(11, 16)}`;
}

export function hours(start: string, end: string): number {
  return (new Date(end).getTime() - new Date(start).getTime()) / 3600_000;
}

export const won = (n: number | string) => `${Math.round(Number(n)).toLocaleString("ko-KR")}원`;
