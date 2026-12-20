// JamRoom 웹 화면. 모든 데이터는 /api/* (서버의 서비스 함수)로 처리한다.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const STATUS = { RESERVED: "예약", CHECKED_IN: "입실", COMPLETED: "이용완료", CANCELLED: "취소" };
const won = (n) => `${Math.round(Number(n)).toLocaleString("ko-KR")}원`;
const kstDate = (offsetDays = 0) => new Date(Date.now() + 9 * 3600e3 + offsetDays * 86400e3).toISOString().slice(0, 10);
const fmt = (d) => { const k = new Date(new Date(d).getTime() + 9 * 3600e3).toISOString(); return `${k.slice(0, 10)} ${k.slice(11, 16)}`; };
const hm = (d) => fmt(d).slice(11);
const addDays = (d, n) => new Date(new Date(d + "T00:00:00Z").getTime() + n * 86400e3).toISOString().slice(0, 10);
const nextDay = (d) => addDays(d, 1);
const DOW = ["일", "월", "화", "수", "목", "금", "토"];
const korDate = (d) => { const x = new Date(d + "T00:00:00Z"); return `${x.getUTCMonth() + 1}월 ${x.getUTCDate()}일 (${DOW[x.getUTCDay()]})`; };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const badge = (s) => `<span class="st ${s}">${STATUS[s] ?? s}</span>`;
const ICON = {
  won: '<svg viewBox="0 0 24 24"><path d="M3 6l4 12 5-12 5 12 4-12M2 10h20M2 14h20"/></svg>',
  cal: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  warn: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5v.5"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
};

let me = null; // { user_id, name, role }

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await res.json();
  if (res.status === 401 && path !== "/api/login") { showLogin(); throw new Error(j.error); }
  if (!j.ok) throw new Error(j.error + (j.sqlstate ? ` (${j.sqlstate})` : ""));
  return j.data;
}
function toast(msg, ok = true) {
  const t = $("#toast"); t.textContent = msg; t.className = `show ${ok ? "ok" : "err"}`;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = ""), 3800);
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, false); } };

// ---------- 탭 / 사용자 ----------
const PAGES = {
  reserve: ["합주실 예약", "날짜와 시간을 고르면 비어 있는 합주실을 보여드려요."],
  mine: ["내 예약", "결제·환불 내역을 확인하고, 시작 3시간 전까지 취소할 수 있어요."],
  schedule: ["예약 현황", "합주실별로 하루 예약이 어떻게 잡혀 있는지 봐요."],
  stats: ["대시보드", "기간별 매출, 취소·환불, 이용률을 한눈에 봐요."],
  desk: ["입실 관리", "도착한 이용자의 입실을 확인하고, 이용 시간이 끝난 예약을 마감해요."],
  find: ["예약 검색", "상태, 이용자, 합주실, 기간으로 예약을 찾아요."],
  manage: ["합주실·장비", "합주실 점검 상태와 장비 보유 수량을 관리해요."],
};
$$("#tabs button").forEach((b) => b.addEventListener("click", () => openTab(b.dataset.tab)));
function openTab(id) {
  $$("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === id));
  $$(".tab").forEach((t) => t.classList.toggle("on", t.id === id));
  $("#pageTitle").textContent = PAGES[id][0]; $("#pageSub").textContent = PAGES[id][1];
  const loaders = { mine: loadMine, schedule: loadSchedule, desk: loadDesk, find: doFind, manage: loadManage, stats: loadStats };
  if (loaders[id]) guard(loaders[id])();
}
// ---------- 로그인 ----------
function showLogin(msg = "") {
  me = null; document.body.classList.add("logged-out"); document.body.classList.remove("is-admin");
  $("#loginErr").textContent = msg; $("#loginPw").value = ""; $("#loginEmail").focus();
}
function setMe(u) {
  me = u;
  document.body.classList.remove("logged-out");
  document.body.classList.toggle("is-admin", me.role === "ADMIN");
  $("#meName").textContent = me.name; $("#meRole").textContent = me.role === "ADMIN" ? "관리자" : "이용자";
  $("#avatar").textContent = me.role === "ADMIN" ? "관" : me.name.replace(/\D/g, "").slice(-2) || me.name[0];
  openTab(me.role === "ADMIN" ? "stats" : "reserve");
}
$("#loginForm").onsubmit = async (ev) => {
  ev.preventDefault();
  try { setMe(await api("/api/login", { method: "POST", body: { email: $("#loginEmail").value, password: $("#loginPw").value } })); }
  catch (e) { $("#loginErr").textContent = e.message; }
};
$("#btnLogout").onclick = async () => { try { await api("/api/logout", { method: "POST" }); } catch {} showLogin(); };
async function initAuth() {
  try { setMe(await api("/api/me")); } catch { showLogin(); }
}
$("#today").textContent = `오늘 ${korDate(kstDate(0))}`;

// ---------- 예약하기: 달력 ----------
let calMonth = kstDate(1).slice(0, 7); // YYYY-MM
$("#rDate").value = kstDate(1);
function renderCal() {
  const [y, m] = calMonth.split("-").map(Number);
  $("#calTitle").textContent = `${y}년 ${m}월`;
  const first = new Date(Date.UTC(y, m - 1, 1)), days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const today = kstDate(0);
  let html = DOW.map((d) => `<span class="dow">${d}</span>`).join("");
  html += "<span></span>".repeat(first.getUTCDay());
  for (let d = 1; d <= days; d++) {
    const ds = `${calMonth}-${String(d).padStart(2, "0")}`;
    html += `<button type="button" class="day${ds === today ? " today" : ""}${ds === $("#rDate").value ? " sel" : ""}" data-d="${ds}" ${ds < today ? "disabled" : ""}>${d}</button>`;
  }
  $("#calGrid").innerHTML = html;
  $$("#calGrid .day").forEach((b) => b.onclick = () => { $("#rDate").value = b.dataset.d; renderCal(); });
  $("#calPrev").disabled = calMonth <= kstDate(0).slice(0, 7);
}
const shiftMonth = (n) => { const [y, m] = calMonth.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); calMonth = d.toISOString().slice(0, 7); renderCal(); };
$("#calPrev").onclick = () => shiftMonth(-1); $("#calNext").onclick = () => shiftMonth(1);
renderCal();

const times = []; for (let h = 9; h <= 24; h++) for (const m of [0, 30]) if (!(h === 24 && m)) times.push(`${String(h).padStart(2, "0")}:${m ? "30" : "00"}`);
$("#rStart").innerHTML = times.slice(0, -2).map((t) => `<option>${t}</option>`).join("");
$("#rEnd").innerHTML = times.slice(2).map((t) => `<option>${t}</option>`).join("");
$("#rStart").value = "19:00"; $("#rEnd").value = "21:00";
$$(".stepper button").forEach((b) => b.onclick = () => { const i = $("#rPeople"); i.value = Math.max(1, Math.min(10, Number(i.value) + Number(b.dataset.step))); });

let pick = { room: null, rooms: [], gear: [], limits: [], start: null, end: null };
const endTs = (date, t) => t === "24:00" ? `${nextDay(date)} 00:00` : `${date} ${t}`;
const hoursOf = () => (new Date(pick.end.replace(" ", "T") + ":00+09:00") - new Date(pick.start.replace(" ", "T") + ":00+09:00")) / 3600e3;

$("#btnSearch").onclick = guard(async () => {
  const date = $("#rDate").value;
  const start = `${date} ${$("#rStart").value}`, end = endTs(date, $("#rEnd").value);
  const mins = (new Date(end.replace(" ", "T") + ":00+09:00") - new Date(start.replace(" ", "T") + ":00+09:00")) / 60e3;
  if (mins <= 0 || mins > 240) {
    $("#searchResult").classList.add("hidden"); $("#emptyResult").classList.remove("hidden");
    throw new Error(mins <= 0 ? "끝나는 시간이 시작 시간보다 뒤여야 해요." : "한 번에 최대 4시간까지 예약할 수 있어요. 끝나는 시간을 당겨 보세요.");
  }
  const r = await api(`/api/search?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}&people=${$("#rPeople").value}`);
  const prev = pick.room;
  pick = { room: r.rooms.some((x) => x.room_id === prev) ? prev : null, rooms: r.rooms, gear: r.equipment, limits: r.limits, start, end };
  $("#emptyResult").classList.add("hidden"); $("#searchResult").classList.remove("hidden");
  $("#slotText").textContent = `${korDate(date)} ${$("#rStart").value}–${$("#rEnd").value}, ${$("#rPeople").value}명`;
  const catalog = await api("/api/catalog");
  const descOf = (id) => (catalog.rooms.find((x) => x.room_id === id) || {}).description || "";
  $("#roomList").innerHTML = r.rooms.length ? r.rooms.map((x) =>
    `<button type="button" class="room${x.room_id === pick.room ? " sel" : ""}" data-id="${x.room_id}">
       <span class="rn">${esc(x.name)}<small>최대 ${x.capacity}명</small></span>
       <span class="kit">${descOf(x.room_id).split(/\n/).filter(Boolean).map((t) => `<i>${esc(t)}</i>`).join("")}</span>
       <span class="rp">${won(x.hourly_rate)} <small>/ 시간</small></span></button>`).join("")
    : `<p class="muted rooms-empty">이 시간에 예약할 수 있는 합주실이 없어요. 시간이나 인원을 바꿔 보세요.</p>`;
  $$(".room").forEach((el) => el.onclick = () => {
    $$(".room").forEach((e) => e.classList.remove("sel")); el.classList.add("sel");
    pick.room = Number(el.dataset.id); applyLimits(); updateFee();
  });
  $("#gearTable").innerHTML = r.equipment.map((e) => {
    const none = e.available_qty !== null && e.available_qty <= 0;
    return `<div class="gear-row" data-row="${e.equipment_id}">
      <div><b>${esc(e.name)}</b><span class="sub"> · ${e.hourly_fee ? `시간당 ${won(e.hourly_fee)}` : "무료"}</span>${e.description ? `<p class="gdesc">${esc(e.description)}</p>` : ""}</div>
      <span class="avail ${none ? "none" : ""}" data-avail="${e.equipment_id}"></span>
      <span class="qty"><button type="button" data-d="-1">−</button><input type="number" min="0" value="0" data-eq="${e.equipment_id}"><button type="button" data-d="1">+</button></span>
    </div>`;
  }).join("");
  $$(".qty").forEach((q) => {
    const i = q.querySelector("input");
    q.querySelectorAll("button").forEach((b) => b.onclick = () => { i.value = Math.max(0, Math.min(Number(i.max), Number(i.value) + Number(b.dataset.d))); updateFee(); });
    i.oninput = () => { i.value = Math.max(0, Math.min(Number(i.max), Number(i.value) || 0)); updateFee(); };
  });
  applyLimits();
  updateFee();
});
// 고를 수 있는 최대값 = min(이 시간대 남은 수량, 선택한 방의 최대 수량). 실제 강제는 서버의 재고 검사와 DB 트리거.
function applyLimits() {
  for (const e of pick.gear) {
    const lim = pick.room ? pick.limits.find((l) => l.room_id === pick.room && l.equipment_id === e.equipment_id) : null;
    const stock = e.available_qty === null ? 99 : Math.max(0, e.available_qty);
    const max = Math.min(stock, lim ? lim.max_qty : 99);
    const i = $(`#gearTable input[data-eq="${e.equipment_id}"]`);
    i.max = max; if (Number(i.value) > max) i.value = max;
    i.disabled = max === 0; i.parentElement.querySelectorAll("button").forEach((b) => (b.disabled = max === 0));
    const parts = [e.available_qty === null ? "수량 제한 없음" : stock ? `${stock}개 남음` : "모두 대여 중"];
    if (lim) parts.push(lim.max_qty ? `이 방 최대 ${lim.max_qty}` : "이 방은 추가 불가");
    const a = $(`[data-avail="${e.equipment_id}"]`); a.textContent = parts.join(" · "); a.classList.toggle("none", max === 0);
  }
}
function gearItems() {
  return $$("#gearTable input").map((i) => ({ equipmentId: Number(i.dataset.eq), qty: Number(i.value) })).filter((x) => x.qty > 0);
}
function updateFee() {
  const room = pick.rooms.find((r) => r.room_id === pick.room);
  $("#btnReserve").disabled = !room;
  if (!room) { $("#feeBox").innerHTML = `<p class="muted">합주실을 선택하면 요금이 계산돼요.</p>`; return; }
  const h = hoursOf();
  const lines = gearItems().map((it) => { const g = pick.gear.find((x) => x.equipment_id === it.equipmentId); return { name: g.name, qty: it.qty, sum: it.qty * g.hourly_fee * h, free: !g.hourly_fee }; });
  const total = room.hourly_rate * h + lines.reduce((s, l) => s + l.sum, 0);
  $("#feeBox").innerHTML = `<div class="lines">
      <span><b>${esc(room.name)}</b><span>${korDate(pick.start.slice(0, 10))} ${pick.start.slice(11)}–${pick.end.slice(11)} · ${h}시간</span></span>
      <span>합주실 ${won(room.hourly_rate)} × ${h}시간<span>${won(room.hourly_rate * h)}</span></span>
      ${lines.map((l) => `<span>${esc(l.name)} × ${l.qty}<span>${l.free ? "무료" : won(l.sum)}</span></span>`).join("")}
      <span class="total">결제 금액<b>${won(total)}</b></span></div>
      <p class="refund-note">취소하면 이용 24시간 전까지 전액, 3시간 전까지 50% 환불돼요. 그 뒤에는 취소할 수 없어요.</p>`;
}
$("#btnReserve").onclick = guard(async () => {
  const r = await api("/api/reservations", { method: "POST", body: {
    roomId: pick.room, start: pick.start, end: pick.end, headcount: Number($("#rPeople").value), items: gearItems(), payMethod: $("#rPay").value } });
  toast(`${won(r.totalFee)} 결제하고 예약했어요. 예약번호 ${r.reservationId}`);
  pick.room = null; $("#btnSearch").click();
});

// ---------- 내 예약 ----------
let minePage = 1;
async function loadMine() {
  const rows = await api(`/api/my/reservations?page=${minePage}`);
  $("#mineInfo").textContent = `${me.name}님의 예약`;
  $("#minePage").textContent = minePage;
  $("#mineTable").innerHTML = `<tr><th>예약번호</th><th>합주실</th><th>날짜 · 시간</th><th>상태</th><th class="num">결제</th><th></th></tr>` +
    (rows.map((r) => `<tr><td>#${r.reservation_id}</td><td><b>${esc(r.room_name)}</b></td><td>${korDate(fmt(r.start_at).slice(0, 10))}<span class="sub">${hm(r.start_at)}–${hm(r.end_at)}</span></td><td>${badge(r.status)}</td>
      <td class="num">${r.paid_amount == null ? "-" : won(r.paid_amount)}${r.refund_amount ? `<span class="sub">환불 ${won(r.refund_amount)}</span>` : ""}</td><td class="num">
      ${r.status === "RESERVED" && new Date(r.start_at) - Date.now() >= 3 * 3600_000 ? `<button class="btn-line garnet" data-cancel="${r.reservation_id}">취소</button>` : ""}
      <button class="btn-line" data-hist="${r.reservation_id}">이력</button></td></tr>`).join("") || `<tr><td colspan="6" class="muted">아직 예약이 없어요. ‘예약하기’에서 첫 예약을 잡아 보세요.</td></tr>`);
  $$("[data-cancel]").forEach((b) => b.onclick = guard(async () => {
    const r = rows.find((x) => String(x.reservation_id) === b.dataset.cancel);
    const left = (new Date(r.start_at) - Date.now()) / 3600_000;
    const rule = left >= 24 ? "전액 환불돼요" : left >= 3 ? "결제 금액의 50%가 환불돼요" : "시작 3시간 전이 지나 취소할 수 없어요";
    if (!confirm(`예약 #${r.reservation_id}을 취소할까요? 지금 취소하면 ${rule}.`)) return;
    const res = await api(`/api/reservations/${r.reservation_id}/cancel`, { method: "POST" });
    toast(`예약 #${r.reservation_id}을 취소했어요. ${won(res.refund)} 환불`); loadMine();
  }));
  bindHistory();
}
$("#minePrev").onclick = () => { if (minePage > 1) { minePage--; guard(loadMine)(); } };
$("#mineNext").onclick = () => { minePage++; guard(loadMine)(); };
function bindHistory() {
  $$("[data-hist]").forEach((b) => b.onclick = guard(async () => {
    const rows = await api(`/api/reservations/${b.dataset.hist}/history`);
    $("#histTable").innerHTML = `<tr><th>시각</th><th>이전</th><th>이후</th><th>사유</th><th>처리자</th></tr>` +
      rows.map((h) => `<tr><td>${fmt(h.changed_at)}</td><td>${h.from_status ? badge(h.from_status) : "-"}</td><td>${badge(h.to_status)}</td><td>${esc(h.reason)}</td><td>${esc(h.changed_by_name)}</td></tr>`).join("");
    $("#modal").classList.remove("hidden");
  }));
}
$("#modalClose").onclick = () => $("#modal").classList.add("hidden");
$("#modal").onclick = (e) => { if (e.target.id === "modal") $("#modal").classList.add("hidden"); };

// ---------- 예약 현황표 ----------
$("#sDate").value = kstDate(0);
$("#sDate").onchange = guard(loadSchedule);
$("#sPrev").onclick = () => { $("#sDate").value = addDays($("#sDate").value, -1); guard(loadSchedule)(); };
$("#sNext").onclick = () => { $("#sDate").value = addDays($("#sDate").value, 1); guard(loadSchedule)(); };
async function loadSchedule() {
  const date = $("#sDate").value;
  const rows = await api(`/api/schedule?date=${date}`);
  const isAdmin = me && me.role === "ADMIN";
  const open = new Date(`${date}T09:00:00+09:00`).getTime(), span = 15 * 3600e3;
  const byRoom = new Map();
  for (const r of rows) { if (!byRoom.has(r.room_name)) byRoom.set(r.room_name, []); if (r.reservation_id) byRoom.get(r.room_name).push(r); }
  let html = `<div class="tl">`;
  for (const [name, list] of byRoom) {
    html += `<div class="name">${esc(name)}</div><div class="track">` + list.map((r) => {
      const s = Math.max(0, (new Date(r.start_at) - open) / span * 100), e = Math.min(100, (new Date(r.end_at) - open) / span * 100);
      const who = isAdmin ? esc(r.user_name) : r.mine ? "내 예약" : "예약됨";   // 이용자는 남의 이름을 받지 않는다
      return `<div class="bar ${r.status}${r.mine && !isAdmin ? " mine" : ""}" style="left:${s}%;width:${e - s}%" title="${hm(r.start_at)}–${hm(r.end_at)} ${who}">${hm(r.start_at)}–${hm(r.end_at)} ${who}</div>`;
    }).join("") + `</div>`;
  }
  html += `<div></div><div class="hours">${Array.from({ length: 16 }, (_, i) => `<span>${9 + i}</span>`).join("")}</div></div>`;
  $("#timeline").innerHTML = html;
}

// ---------- 입실 관리 (관리자) ----------
$("#dDate").value = kstDate(0);
$("#dDate").onchange = guard(loadDesk);
$("#dPrev").onclick = () => { $("#dDate").value = addDays($("#dDate").value, -1); guard(loadDesk)(); };
$("#dNext").onclick = () => { $("#dDate").value = addDays($("#dDate").value, 1); guard(loadDesk)(); };
const kpi = (icon, cls, v, k) => `<div class="kpi"><span class="ic ${cls}">${ICON[icon]}</span><div><div class="v">${v}</div><div class="k">${k}</div></div></div>`;
async function loadDesk() {
  const rows = await api(`/api/admin/reservations?from=${$("#dDate").value}&to=${nextDay($("#dDate").value)}&sort=start&size=100`);
  rows.sort((a, b) => new Date(a.start_at) - new Date(b.start_at) || a.room_name.localeCompare(b.room_name));
  const c = (s) => rows.filter((r) => r.status === s).length;
  $("#deskKpis").innerHTML = kpi("cal", "g", rows.filter((r) => r.status !== "CANCELLED").length, "이 날 예약") + kpi("clock", "i", c("RESERVED"), "입실 대기")
    + kpi("check", "c", c("CHECKED_IN") + c("COMPLETED"), "입실·이용 완료") + kpi("warn", "l", c("CANCELLED"), "취소");
  $("#deskTable").innerHTML = `<tr><th>예약번호</th><th>시간</th><th>합주실</th><th>이용자</th><th>상태</th><th></th></tr>` +
    (rows.map((r) => `<tr><td>#${r.reservation_id}</td><td>${hm(r.start_at)}–${hm(r.end_at)}</td><td><b>${esc(r.room_name)}</b></td><td>${esc(r.user_name)}</td><td>${badge(r.status)}</td>
      <td class="num">${r.status === "RESERVED" ? `<button class="btn-garnet small" data-in="${r.reservation_id}">입실 확인</button>` : ""}
      <button class="btn-line" data-hist="${r.reservation_id}">이력</button></td></tr>`).join("") || `<tr><td colspan="6" class="muted">이 날은 예약이 없어요.</td></tr>`);
  $$("[data-in]").forEach((b) => b.onclick = guard(async () => {
    await api(`/api/admin/checkin/${b.dataset.in}`, { method: "POST" });
    toast(`예약 #${b.dataset.in} 입실을 확인했어요.`); loadDesk();
  }));
  bindHistory();
}
$("#btnClose").onclick = guard(async () => {
  const r = await api("/api/admin/close", { method: "POST" });
  $("#closeResult").innerHTML = `이용 완료로 마감 <b>${r.completed}건</b> (그중 입실하지 않은 예약 <b>${r.notCheckedIn}건</b>, 선결제라 환불 없음).`;
  toast(`이용 완료 ${r.completed}건을 마감했어요.`); loadDesk();
});

// ---------- 예약 검색 (관리자) ----------
$("#fFrom").value = kstDate(-30); $("#fTo").value = kstDate(15);
let findPage = 1, findStatus = "";
$$("#fChips button").forEach((b) => b.onclick = () => {
  $$("#fChips button").forEach((x) => x.classList.toggle("on", x === b)); findStatus = b.dataset.status; findPage = 1; guard(doFind)();
});
async function doFind() {
  if ($("#fRoom").options.length <= 1) {
    const { rooms } = await api("/api/catalog");
    $("#fRoom").innerHTML = `<option value="">모든 합주실</option>` + rooms.map((r) => `<option value="${r.room_id}">${esc(r.name)}</option>`).join("");
  }
  const p = new URLSearchParams({ roomId: $("#fRoom").value, status: findStatus, userName: $("#fName").value,
    from: $("#fFrom").value, to: $("#fTo").value, sort: $("#fSort").value, page: findPage });
  const rows = await api(`/api/admin/reservations?${p}`);
  $("#findPage").textContent = findPage;
  $("#findTable").innerHTML = `<tr><th>예약번호</th><th>이용자</th><th>합주실</th><th>날짜 · 시간</th><th>상태</th><th></th></tr>` +
    (rows.map((r) => `<tr><td>#${r.reservation_id}</td><td>${esc(r.user_name)}</td><td><b>${esc(r.room_name)}</b></td><td>${korDate(fmt(r.start_at).slice(0, 10))}<span class="sub">${hm(r.start_at)}–${hm(r.end_at)}</span></td><td>${badge(r.status)}</td>
      <td class="num"><button class="btn-line" data-hist="${r.reservation_id}">이력</button></td></tr>`).join("") || `<tr><td colspan="6" class="muted">조건에 맞는 예약이 없어요. 기간이나 상태를 바꿔 보세요.</td></tr>`);
  bindHistory();
}
$("#btnFind").onclick = () => { findPage = 1; guard(doFind)(); };
$("#fName").onkeydown = (e) => { if (e.key === "Enter") $("#btnFind").click(); };
$("#findPrev").onclick = () => { if (findPage > 1) { findPage--; guard(doFind)(); } };
$("#findNext").onclick = () => { findPage++; guard(doFind)(); };

// ---------- 합주실·장비 관리 ----------
async function loadManage() {
  const { rooms, equipment } = await api("/api/catalog");
  $("#roomAdmin").innerHTML = `<tr><th>합주실</th><th class="num">수용</th><th class="num">시간당</th><th>상태</th><th></th></tr>` +
    rooms.map((r) => `<tr><td><b>${esc(r.name)}</b><span class="sub">${esc((r.description || "").split(/\n/).filter(Boolean).join(", "))}</span></td><td class="num"><input type="number" min="1" value="${r.capacity}" data-cap="${r.room_id}" style="width:70px"></td><td class="num"><input type="number" min="0" step="1000" value="${r.hourly_rate}" data-rate="${r.room_id}" style="width:100px"></td>
      <td><select data-room="${r.room_id}"><option value="AVAILABLE" ${r.status === "AVAILABLE" ? "selected" : ""}>사용 가능</option><option value="MAINTENANCE" ${r.status === "MAINTENANCE" ? "selected" : ""}>점검 중</option></select></td>
      <td class="num"><button class="btn-line" data-saveroom="${r.room_id}">저장</button></td></tr>`).join("");
  $("#eqAdmin").innerHTML = `<tr><th>장비</th><th class="num">보유</th><th class="num">시간당</th><th>상태</th><th></th></tr>` +
    equipment.map((e) => `<tr><td><b>${esc(e.name)}</b><input class="sub-input" value="${esc(e.description || "")}" placeholder="설명" data-eqdesc="${e.equipment_id}"></td><td class="num"><input type="number" min="0" value="${e.total_qty ?? ""}" placeholder="제한 없음" data-qty="${e.equipment_id}" style="width:92px"></td>
      <td class="num"><input type="number" min="0" step="500" value="${e.hourly_fee}" title="0이면 무료" data-fee="${e.equipment_id}" style="width:90px"></td>
      <td><select data-eqst="${e.equipment_id}"><option value="ACTIVE" ${e.status === "ACTIVE" ? "selected" : ""}>대여 가능</option><option value="INACTIVE" ${e.status === "INACTIVE" ? "selected" : ""}>사용 중지</option></select></td>
      <td class="num"><button class="btn-line" data-saveeq="${e.equipment_id}">저장</button></td></tr>`).join("");
  $$("[data-saveroom]").forEach((b) => b.onclick = guard(async () => {
    const r = rooms.find((x) => x.room_id === Number(b.dataset.saveroom));
    await api("/api/admin/rooms", { method: "POST", body: { roomId: r.room_id, name: r.name, capacity: Number($(`[data-cap="${r.room_id}"]`).value), hourlyRate: Number($(`[data-rate="${r.room_id}"]`).value),
      status: $(`[data-room="${r.room_id}"]`).value, description: r.description } });
    toast(`${r.name} 저장 완료`); loadManage();
  }));
  $$("[data-saveeq]").forEach((b) => b.onclick = guard(async () => {
    const e = equipment.find((x) => x.equipment_id === Number(b.dataset.saveeq));
    await api("/api/admin/equipment", { method: "POST", body: { equipmentId: e.equipment_id, name: e.name, category: e.category,
      totalQty: $(`[data-qty="${e.equipment_id}"]`).value === "" ? null : Number($(`[data-qty="${e.equipment_id}"]`).value),
      hourlyFee: Number($(`[data-fee="${e.equipment_id}"]`).value), status: $(`[data-eqst="${e.equipment_id}"]`).value,
      description: $(`[data-eqdesc="${e.equipment_id}"]`).value.trim() || null } });
    toast(`${e.name} 저장 완료`); loadManage();
  }));
}
$("#btnAddEq").onclick = guard(async () => {
  const q = $("#neQty").value;
  const id = await api("/api/admin/equipment", { method: "POST", body: { name: $("#neName").value.trim(), category: $("#neCat").value,
    totalQty: q === "" ? null : Number(q), hourlyFee: Number($("#neFee").value || 0), status: "ACTIVE",
    description: $("#neDesc").value.trim() || null } });
  toast(`장비를 추가했어요 (ID ${id}).`); loadManage();
});
$("#btnAddRoom").onclick = guard(async () => {
  const id = await api("/api/admin/rooms", { method: "POST", body: { name: $("#nrName").value, capacity: Number($("#nrCap").value),
    hourlyRate: Number($("#nrRate").value), status: "AVAILABLE" } });
  toast(`합주실을 추가했어요 (ID ${id}).`); loadManage();
});

// ---------- 대시보드 ----------
$("#stFrom").value = kstDate(-180); $("#stTo").value = kstDate(1);
$$("#statRange button").forEach((b) => b.onclick = () => {
  $$("#statRange button").forEach((x) => x.classList.toggle("on", x === b));
  $("#stFrom").value = kstDate(-Number(b.dataset.days)); $("#stTo").value = kstDate(1); guard(loadStats)();
});
$("#btnStats").onclick = guard(loadStats);
function hbars(el, items, cls = "") {
  const max = Math.max(1, ...items.map((i) => i.v));
  $(el).innerHTML = `<div class="hbars">` + items.map((i) =>
    `<div class="hb"><div class="t">${esc(i.k)}<span>${i.label ?? i.v}</span></div><div class="track"><div class="fill ${cls}" style="width:${(i.v / max) * 100}%"></div></div></div>`).join("") + `</div>`;
}
function cols(el, items, fmtTop) {
  const max = Math.max(1, ...items.map((i) => i.v));
  $(el).innerHTML = items.map((i) => `<div class="c"><div class="bar ${i.hi ? "hi" : ""}" style="height:${(i.v / max) * 100}%"><span>${fmtTop(i.v)}</span></div><span class="lab">${esc(i.k)}</span></div>`).join("");
}
async function loadStats() {
  const s = await api(`/api/admin/stats?from=${$("#stFrom").value}&to=${$("#stTo").value}`);
  const revenue = s.monthly.reduce((a, m) => a + (m.revenue || 0), 0);
  const refunded = s.monthly.reduce((a, m) => a + (m.refunded || 0), 0);
  const cancels = s.hourly.reduce((a, h) => a + h.cancels, 0);
  const bookings = s.hourly.reduce((a, h) => a + h.reservations, 0);
  const avgUtil = s.utilization.length ? s.utilization.reduce((a, u) => a + u.utilization_pct, 0) / s.utilization.length : 0;
  $("#kpis").innerHTML = kpi("won", "g", won(revenue), "기간 매출") + kpi("cal", "c", bookings.toLocaleString("ko-KR") + "건", "예약 (취소 제외)")
    + kpi("warn", "l", won(refunded), `환불 (취소 ${cancels}건, ${bookings + cancels ? (cancels / (bookings + cancels) * 100).toFixed(1) : 0}%)`) + kpi("clock", "i", `${avgUtil.toFixed(1)}%`, "평균 이용률");
  cols("#chMonthly", s.monthly.map((m) => ({ k: `${Number(fmt(m.month).slice(5, 7))}월`, v: m.revenue || 0 })), (v) => `${Math.round(v / 10000).toLocaleString("ko-KR")}만`);
  hbars("#chEquip", s.equipment.map((e) => ({ k: e.name, v: e.rental_count, label: `${e.rental_count}회` })));
  hbars("#chNoShow", s.monthly.map((m) => ({ k: fmt(m.month).slice(0, 7), v: m.cancel_rate ?? 0,
    label: `취소 ${Number(m.cancel_rate ?? 0).toFixed(1)}% · 미입실 ${Number(m.no_checkin_rate ?? 0).toFixed(1)}%` })), "g");
  const top = Math.max(...s.hourly.map((h) => h.reservations));
  cols("#chHourly", s.hourly.map((h) => ({ k: `${h.start_hour}시`, v: h.reservations, hi: h.reservations === top })), (v) => v);
  const by = new Map(); for (const u of s.utilization) { if (!by.has(u.room_name)) by.set(u.room_name, {}); by.get(u.room_name)[u.dow] = u.utilization_pct; }
  const days = ["월", "화", "수", "목", "금", "토", "일"];
  $("#utilTable").innerHTML = `<tr><th>합주실</th>${days.map((d) => `<th>${d}</th>`).join("")}</tr>` +
    [...by].map(([name, d]) => `<tr><td><b>${esc(name)}</b></td>${days.map((_, i) => {
      const v = d[i + 1] ?? 0, a = Math.min(1, v / 70);
      return `<td class="cell" style="background:rgba(93,10,49,${(0.06 + a * 0.8).toFixed(2)});color:${a > .5 ? "#fff" : "inherit"}">${v}%</td>`;
    }).join("")}</tr>`).join("");
}

initAuth();
