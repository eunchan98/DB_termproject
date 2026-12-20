// 로그인 세션: 서버만 아는 키(SESSION_SECRET)로 서명한 쿠키.
// 쿠키 값 = <user_id>.<만료 시각(초)>.<HMAC-SHA256 서명>. 값을 고치면 서명이 맞지 않아 거부된다.
import { createHmac, randomBytes, timingSafeEqual } from "crypto";

export const COOKIE = "jr_session";
const TTL_SEC = 12 * 60 * 60;

let secret = process.env.SESSION_SECRET ?? "";
if (secret.length < 32) {
  secret = randomBytes(32).toString("hex");
  console.warn("[session] .env에 SESSION_SECRET이 없어 임시 키를 만들었습니다 (서버를 다시 켜면 다시 로그인해야 합니다)");
}

const sign = (payload: string) => createHmac("sha256", secret).update(payload).digest("base64url");

export function issue(userId: number): string {
  const payload = `${userId}.${Math.floor(Date.now() / 1000) + TTL_SEC}`;
  return `${payload}.${sign(payload)}`;
}

/** 서명과 만료를 확인해 user_id를 돌려준다. 잘못된 값이면 null. */
export function verify(token: string | undefined): number | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [uid, exp, sig] = parts;
  const expected = Buffer.from(sign(`${uid}.${exp}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  const n = Number(uid);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function cookieHeader(token: string | null): string {
  return token
    ? `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL_SEC}`
    : `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function readCookie(header: string | undefined): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return undefined;
}
