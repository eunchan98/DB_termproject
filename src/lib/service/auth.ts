import { query } from "../db";
import { Q } from "../queries";
import { AppError } from "../errors";
import { verifyPassword } from "../password";

export interface AppUser { user_id: number; name: string; role: "USER" | "ADMIN" }

/** FUNC-13 requireRole: 사용자 역할을 DB에서 확인해 요구 역할이 아니면 거부한다. */
export async function requireRole(userId: number, role: "USER" | "ADMIN"): Promise<AppUser> {
  const rows = await query<AppUser>(Q.QRY_28, [userId]);
  if (rows.length === 0) throw new AppError("NotFound", "존재하지 않는 사용자입니다", 404);
  const u = rows[0];
  if (role === "ADMIN" && u.role !== "ADMIN")
    throw new AppError("Forbidden", "권한 없음: 관리자만 사용할 수 있는 기능입니다", 403);
  return u;
}

/** 사용자 목록 (CLI users 명령용, QRY-28에 NULL 전달) */
export async function listUsers(): Promise<AppUser[]> {
  return query<AppUser>(Q.QRY_28, [null]);
}

/** FUNC-16 login: 이메일로 계정을 찾고(QRY-32) scrypt 해시를 비교한다. 틀린 이유(계정 없음/비밀번호 틀림)는 구분해 알려주지 않는다. */
export async function login(email: string, password: string): Promise<AppUser> {
  const rows = await query<AppUser & { password_hash: string | null }>(Q.QRY_32, [String(email ?? "").trim().toLowerCase()]);
  const u = rows[0];
  if (!u || !verifyPassword(String(password ?? ""), u.password_hash))
    throw new AppError("InvalidLogin", "이메일 또는 비밀번호가 맞지 않습니다", 401);
  return { user_id: u.user_id, name: u.name, role: u.role };
}
