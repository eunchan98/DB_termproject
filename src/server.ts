import "./lib/env";
import express, { Request, Response, NextFunction } from "express";
import * as path from "path";
import { AppError, fromPgError } from "./lib/errors";
import { login, requireRole } from "./lib/service/auth";
import { issue, verify, readCookie, cookieHeader } from "./lib/session";
import { searchAvailableRooms } from "./lib/service/search";
import { createReservation, cancelReservation } from "./lib/service/reservation";
import { checkIn, processExpiredReservations, saveRoom, saveEquipment, listCatalog } from "./lib/service/admin";
import { listMyReservations, searchReservations, getDailySchedule, getReservationHistory } from "./lib/service/query";
import { getStatistics } from "./lib/service/stats";
import { setQuiet } from "./lib/db";

setQuiet(true);
const app = express();
app.use(express.json());
app.use(express.static(path.resolve(__dirname, __dirname.endsWith("dist") ? ".." : ".", "public")));

// 로그인한 사용자는 서명된 쿠키로 식별한다. 브라우저가 보낸 사용자 번호는 믿지 않는다.
// 권한(관리자 여부)은 요청마다 서버가 DB에서 다시 확인한다(FUNC-13).
app.post("/api/login", (req, res, next) =>
  login(req.body?.email, req.body?.password).then((u) => {
    res.setHeader("Set-Cookie", cookieHeader(issue(u.user_id)));
    res.json({ ok: true, data: u });
  }).catch(next));
app.post("/api/logout", (_req, res) => { res.setHeader("Set-Cookie", cookieHeader(null)); res.json({ ok: true, data: null }); });
app.use("/api", (req, _res, next) => {
  const id = verify(readCookie(req.headers.cookie));
  if (!id) return next(new AppError("Unauthorized", "로그인이 필요합니다", 401));
  (req as any).uid = id;
  next();
});
const uid = (req: Request) => (req as any).uid as number;
const h = (fn: (req: Request) => Promise<any>) => (req: Request, res: Response, next: NextFunction) =>
  fn(req).then((data) => res.json({ ok: true, data })).catch(next);
const n = (v: any) => (v === undefined || v === null || v === "" ? null : Number(v));

app.get("/api/me", h((q) => requireRole(uid(q), "USER")));
app.get("/api/catalog", h(() => listCatalog()));
app.get("/api/search", h((q) => searchAvailableRooms(String(q.query.start), String(q.query.end), Number(q.query.people))));
app.post("/api/reservations", h((q) => createReservation({ ...q.body, userId: uid(q) })));
app.get("/api/my/reservations", h((q) => listMyReservations(uid(q), Number(q.query.page ?? 1))));
app.post("/api/reservations/:id/cancel", h((q) => cancelReservation(uid(q), Number(q.params.id))));
app.get("/api/reservations/:id/history", h((q) => getReservationHistory(uid(q), Number(q.params.id))));
app.get("/api/schedule", h((q) => getDailySchedule(uid(q), String(q.query.date))));

app.post("/api/admin/checkin/:id", h((q) => checkIn(uid(q), Number(q.params.id))));
app.post("/api/admin/close", h((q) => processExpiredReservations(uid(q))));
app.get("/api/admin/reservations", h((q) => searchReservations(uid(q), {
  roomId: n(q.query.roomId), status: (q.query.status as string) || null, userName: (q.query.userName as string) || null,
  from: String(q.query.from), to: String(q.query.to),
}, String(q.query.sort ?? "start"), Number(q.query.page ?? 1), Math.min(100, Number(q.query.size ?? 20)))));
app.post("/api/admin/rooms", h((q) => saveRoom(uid(q), q.body)));
app.post("/api/admin/equipment", h((q) => saveEquipment(uid(q), q.body)));
app.get("/api/admin/stats", h((q) => getStatistics(uid(q), String(q.query.from), String(q.query.to))));
app.get("/api/admin/check", h((q) => requireRole(uid(q), "ADMIN")));

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  const e = err instanceof AppError ? err : fromPgError(err);
  res.status(e.status).json({ ok: false, code: e.code, error: e.message, sqlstate: e.sqlstate });
});

const port = Number(process.env.PORT ?? 60037);
app.listen(port, "0.0.0.0", () => console.log(`JamRoom 웹 서버: http://localhost:${port}`));
