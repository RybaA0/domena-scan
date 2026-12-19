// Pulpit pomiarowy (bez LiDAR). Dwie metody skali:
//  A) wzorzec A4: 4 rogi -> homografia obraz->cm (koryguje perspektywe),
//  B) 2 punkty o znanej dlugosci na mierzonej plaszczyznie -> prosta skala cm/piksel (zawsze wspolplaszczyznowa).
// Mierzony odcinek i wzorzec musza lezec w tej samej plaszczyznie. Zoom (szczypanie/kolko) + przesuwanie.

const $ = (id) => document.getElementById(id);
const canvas = $("view"), ctx = canvas.getContext("2d");

const state = {
  ws: null, room: "default", sensorOn: false, frozen: false,
  frame: null, frameW: 0, frameH: 0,
  base: { x: 0, y: 0, w: 0, h: 0 },
  view: { scale: 1, tx: 0, ty: 0 },
  mode: "measure",          // "ref" (4 rogi) | "cal2" (2 pkt) | "measure"
  refPts: [], calPts: [], measPts: [],
  H: null, scale2: null,    // skala A) homografia, B) cm na piksel obrazu
  results: {},
};
const CORNER_LABELS = ["lewy-górny", "prawy-górny", "prawy-dolny", "lewy-dolny"];

// ---------- WebSocket ----------
function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  state.ws = ws;
  ws.onopen = () => { setDot("dotWs", true); send({ type: "HELLO", role: "hud", room: state.room }); startPing(); };
  ws.onclose = () => { setDot("dotWs", false); setDot("dotSensor", false); state.sensorOn = false; setTimeout(connect, 1000); };
  ws.onerror = () => ws.close();
  ws.onmessage = (ev) => handle(JSON.parse(ev.data));
}
function send(m) { const ws = state.ws; if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); }
function handle(m) {
  switch (m.type) {
    case "PEER": if (m.role === "sensor") { state.sensorOn = m.connected; setDot("dotSensor", m.connected); } break;
    case "FRAME": onFrame(m); break;
    case "PONG": $("lat").textContent = Math.max(0, Math.round(performance.now() - m.t)) + " ms"; break;
  }
}

// ---------- klatki + rysowanie ----------
function onFrame(m) {
  setDot("dotSensor", true); state.sensorOn = true;
  if (state.frozen) return;
  const img = new Image();
  img.onload = () => { state.frame = img; state.frameW = m.w; state.frameH = m.h; draw(); };
  img.src = "data:image/jpeg;base64," + m.jpeg;
}
function fitCanvas() {
  const r = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
}
function dispRect() {
  const b = state.base, v = state.view;
  return { x: v.tx + b.x * v.scale, y: v.ty + b.y * v.scale, w: b.w * v.scale, h: b.h * v.scale };
}
function draw() {
  fitCanvas();
  const cw = canvas.width, ch = canvas.height;
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, cw, ch);
  if (!state.frame) { state.base = { x: 0, y: 0, w: cw, h: ch }; return; }
  const s = Math.min(cw / state.frameW, ch / state.frameH);
  state.base = { x: (cw - state.frameW * s) / 2, y: (ch - state.frameH * s) / 2, w: state.frameW * s, h: state.frameH * s };
  const d = dispRect();
  ctx.drawImage(state.frame, d.x, d.y, d.w, d.h);
  overlay();
}
function toPx(p) { const d = dispRect(); return { x: d.x + p.x * d.w, y: d.y + p.y * d.h }; }
function toNorm(cx, cy) { const d = dispRect(); return { x: (cx - d.x) / d.w, y: (cy - d.y) / d.h }; }

function dots(pts, color, labels) {
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2;
  const q = pts.map(toPx);
  if (q.length === 2) { ctx.beginPath(); ctx.moveTo(q[0].x, q[0].y); ctx.lineTo(q[1].x, q[1].y); ctx.stroke(); }
  if (q.length === 4) { ctx.beginPath(); ctx.moveTo(q[0].x, q[0].y); for (let i = 1; i < 4; i++) ctx.lineTo(q[i].x, q[i].y); ctx.closePath(); ctx.stroke(); }
  q.forEach((p, i) => {
    ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, 7); ctx.fill();
    if (labels) { ctx.fillStyle = "#061021"; ctx.font = "bold 12px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText(labels[i], p.x, p.y); ctx.fillStyle = color; }
  });
}
function overlay() {
  if (state.refPts.length) dots(state.refPts, "#36d07f");
  if (state.calPts.length) dots(state.calPts, "#ffb020", ["1", "2"]);
  if (state.measPts.length) dots(state.measPts, "#5b9dff", ["A", "B"]);
}

// ---------- gesty: tap (punkt), pan, pinch (zoom) ----------
function toCanvas(clientX, clientY) {
  const r = canvas.getBoundingClientRect();
  return { x: (clientX - r.left) * (canvas.width / r.width), y: (clientY - r.top) * (canvas.height / r.height) };
}
const pointers = new Map();
let pinch = null, downInfo = null, lastTapT = 0;
canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, toCanvas(e.clientX, e.clientY));
  if (pointers.size === 1) { const p = pointers.get(e.pointerId); downInfo = { x: p.x, y: p.y, moved: false, t: Date.now() }; }
  else if (pointers.size === 2) { downInfo = null; const [a, b] = [...pointers.values()]; pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y), s0: state.view.scale, tx0: state.view.tx, ty0: state.view.ty }; }
});
canvas.addEventListener("pointermove", (e) => {
  if (!pointers.has(e.pointerId)) return;
  const prev = pointers.get(e.pointerId), cur = toCanvas(e.clientX, e.clientY);
  pointers.set(e.pointerId, cur);
  if (pointers.size === 2 && pinch) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), f = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const s = Math.min(8, Math.max(1, pinch.s0 * d / (pinch.d0 || 1)));
    const baseX = (f.x - pinch.tx0) / pinch.s0, baseY = (f.y - pinch.ty0) / pinch.s0;
    state.view.scale = s; state.view.tx = f.x - s * baseX; state.view.ty = f.y - s * baseY; draw();
  } else if (pointers.size === 1 && downInfo) {
    const dx = cur.x - downInfo.x, dy = cur.y - downInfo.y;
    if (downInfo.moved || Math.hypot(dx, dy) > 6) { downInfo.moved = true; state.view.tx += cur.x - prev.x; state.view.ty += cur.y - prev.y; draw(); }
  }
});
function endPointer(e) {
  const single = pointers.size === 1, info = downInfo;
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (single && info && !info.moved && Date.now() - info.t < 500) {
    const now = Date.now();
    if (now - lastTapT < 300) { resetView(); lastTapT = 0; return; }
    lastTapT = now; placePoint({ x: info.x, y: info.y });
  }
}
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", (e) => { pointers.delete(e.pointerId); if (pointers.size < 2) pinch = null; });
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const c = toCanvas(e.clientX, e.clientY);
  const s = Math.min(8, Math.max(1, state.view.scale * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
  const baseX = (c.x - state.view.tx) / state.view.scale, baseY = (c.y - state.view.ty) / state.view.scale;
  state.view.scale = s; state.view.tx = c.x - s * baseX; state.view.ty = c.y - s * baseY; draw();
}, { passive: false });

function placePoint(cpt) {
  const p = toNorm(cpt.x, cpt.y);
  if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return;
  if (state.mode === "ref") {
    state.refPts.push(p);
    if (state.refPts.length >= 4) { state.refPts = state.refPts.slice(0, 4); computeH(); state.mode = "measure"; }
    else flashHint("Kliknij róg: " + CORNER_LABELS[state.refPts.length]);
  } else if (state.mode === "cal2") {
    state.calPts.push(p);
    if (state.calPts.length >= 2) { state.calPts = state.calPts.slice(0, 2); computeScale2(); state.mode = "measure"; }
    else flashHint("Kliknij drugi koniec znanej długości.");
  } else {
    if (state.measPts.length >= 2) state.measPts = [];
    state.measPts.push(p);
    if (state.measPts.length === 2) flashHint("Masz 2 punkty. Wybierz bok do policzenia.");
  }
  steps(); draw();
}
function resetView() { state.view = { scale: 1, tx: 0, ty: 0 }; draw(); }

// ---------- skale ----------
function pxDist(a, b) { const dx = (a.x - b.x) * state.frameW, dy = (a.y - b.y) * state.frameH; return Math.hypot(dx, dy); }
function computeH() {
  const W = parseFloat($("refW").value) || 21.0, Hh = parseFloat($("refH").value) || 29.7;
  const world = [[0, 0], [W, 0], [W, Hh], [0, Hh]];
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = [state.refPts[i].x, state.refPts[i].y], [X, Y] = world[i];
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
  }
  const h = solve(A, b);
  state.H = h ? [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]] : null;
  if (state.H) state.scale2 = null;
  flashHint(state.H ? "Wzorzec A4 ustawiony. Kliknij 2 punkty i wybierz bok." : "Nie policzono wzorca, kliknij 4 rogi ponownie.");
}
function computeScale2() {
  const cm = parseFloat($("calCm").value) || 0;
  const d = pxDist(state.calPts[0], state.calPts[1]);
  if (cm > 0 && d > 1) { state.scale2 = cm / d; state.H = null; flashHint("Kalibracja 2 pkt gotowa (" + cm + " cm). Kliknij 2 punkty i wybierz bok."); }
  else { state.scale2 = null; flashHint("Podaj długość w cm i kliknij 2 wyraźnie oddalone punkty."); }
}
function mapToCm(p) { const H = state.H, den = H[2][0] * p.x + H[2][1] * p.y + 1; return { X: (H[0][0] * p.x + H[0][1] * p.y + H[0][2]) / den, Y: (H[1][0] * p.x + H[1][1] * p.y + H[1][2]) / den }; }
function lengthCm(p0, p1) {
  if (state.H) { const a = mapToCm(p0), c = mapToCm(p1); return Math.hypot(a.X - c.X, a.Y - c.Y); }
  if (state.scale2) return pxDist(p0, p1) * state.scale2;
  return null;
}
function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col; for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = 0; r < n; r++) { if (r === col) continue; const f = M[r][col] / M[col][col]; for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}

// ---------- akcje ----------
$("setRef").addEventListener("click", () => { state.mode = "ref"; state.refPts = []; state.H = null; steps(); flashHint("Kliknij róg A4: " + CORNER_LABELS[0]); draw(); });
$("cal2").addEventListener("click", () => { state.mode = "cal2"; state.calPts = []; state.scale2 = null; steps(); flashHint("Kliknij 2 końce znanej długości (" + ($("calCm").value || "?") + " cm)."); draw(); });
document.querySelectorAll(".btn.measure[data-side]").forEach((btn) => btn.addEventListener("click", () => {
  if (!state.H && !state.scale2) { flashHint("Najpierw kalibracja: wzorzec A4 (4 rogi) ALBO 2 pkt o znanej długości."); return; }
  if (state.measPts.length < 2) { flashHint("Kliknij 2 punkty na obrazie (A i B), potem wybierz bok."); return; }
  const cm = lengthCm(state.measPts[0], state.measPts[1]);
  if (cm != null) showResult(btn.dataset.side, cm);
}));
$("freeze").addEventListener("click", () => { state.frozen = !state.frozen; $("freeze").classList.toggle("on", state.frozen); flashHint(state.frozen ? "Obraz zamrożony." : "Obraz na żywo."); });
$("reset").addEventListener("click", () => { state.measPts = []; steps(); draw(); });
$("resetView").addEventListener("click", resetView);
$("room").addEventListener("change", (e) => { state.room = (e.target.value || "default").trim() || "default"; if (state.ws) state.ws.close(); });

// ---------- wyniki ----------
function showResult(side, cm) {
  state.results[side] = cm;
  const card = document.querySelector(`.card[data-side="${side}"]`);
  if (card) card.querySelector(".val").textContent = cm.toFixed(1) + " cm";
  const li = document.createElement("li");
  li.innerHTML = `<span>${new Date().toLocaleTimeString("pl-PL")} · ${sidePl(side)}</span><b>${cm.toFixed(1)} cm</b>`;
  $("history").prepend(li);
  flashHint(sidePl(side) + ": " + cm.toFixed(1) + " cm");
}

// ---------- drobiazgi ----------
function setDot(id, on) { $(id).classList.toggle("on", !!on); }
function sidePl(s) { return s === "left" ? "lewy bok" : s === "right" ? "prawy bok" : "góra"; }
function steps() {
  const cal = state.H ? "wzorzec A4 ✓" : state.scale2 ? "2 pkt ✓" : (state.mode === "ref" ? `rogi ${state.refPts.length}/4` : state.mode === "cal2" ? `pkt ${state.calPts.length}/2` : "brak");
  $("steps").textContent = `Kalibracja: ${cal} · punkty: ${state.measPts.length}/2`;
  $("refState").textContent = state.H ? "Skala: wzorzec A4 ✓" : state.scale2 ? "Skala: 2 pkt ✓" : "Brak kalibracji.";
  const ready = (state.H || state.scale2) && state.measPts.length === 2;
  document.querySelectorAll(".btn.measure[data-side]").forEach((b) => b.classList.toggle("off", !ready));
  $("setRef").classList.toggle("on", !state.H && !state.scale2);
  $("cal2").classList.toggle("on", !state.H && !state.scale2);
}
let pingTimer = null; function startPing() { clearInterval(pingTimer); pingTimer = setInterval(() => send({ type: "PING", t: performance.now() }), 2000); }
let hintTimer = null;
function flashHint(t) { const h = $("hint"); h.textContent = t; clearTimeout(hintTimer); hintTimer = setTimeout(() => { h.textContent = "Skala: wzorzec A4 (4 rogi) albo 2 pkt znanej długości. Potem 2 punkty i wybierz bok. Szczypanie = zoom."; }, 4500); }

window.addEventListener("resize", draw);
state.room = $("room").value || "default";
steps(); draw(); connect();
