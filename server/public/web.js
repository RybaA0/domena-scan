// Pulpit pomiarowy (bez LiDAR): obraz z kamery + wzorzec o znanym rozmiarze (np. A4).
// Homografia z 4 rogow wzorca mapuje piksele na plaszczyzne w cm; mierzony odcinek musi lezec
// w tej samej plaszczyznie co wzorzec (przyloz kartke do sciany/oscieznicy).

const $ = (id) => document.getElementById(id);
const canvas = $("view"), ctx = canvas.getContext("2d");

const state = {
  ws: null, room: "default", sensorOn: false, frozen: false,
  frame: null, frameW: 0, frameH: 0, drawRect: { x: 0, y: 0, w: 0, h: 0 },
  mode: "measure",          // "ref" | "measure"
  refPts: [],               // 4 rogi wzorca (znormalizowane)
  measPts: [],              // 2 punkty pomiaru (znormalizowane)
  H: null,                  // homografia obraz->cm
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
  if (state.frozen) return; // zamrozone: nie aktualizuj obrazu
  const img = new Image();
  img.onload = () => { state.frame = img; state.frameW = m.w; state.frameH = m.h; draw(); };
  img.src = "data:image/jpeg;base64," + m.jpeg;
}
function fitCanvas() {
  const r = canvas.getBoundingClientRect(), dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
}
function draw() {
  fitCanvas();
  const cw = canvas.width, ch = canvas.height;
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, cw, ch);
  if (!state.frame) { state.drawRect = { x: 0, y: 0, w: cw, h: ch }; return; }
  const s = Math.min(cw / state.frameW, ch / state.frameH);
  const w = state.frameW * s, h = state.frameH * s, x = (cw - w) / 2, y = (ch - h) / 2;
  state.drawRect = { x, y, w, h };
  ctx.drawImage(state.frame, x, y, w, h);
  overlay();
}
function toPx(p) { const d = state.drawRect; return { x: d.x + p.x * d.w, y: d.y + p.y * d.h }; }

function overlay() {
  // wzorzec
  if (state.refPts.length) {
    const q = state.refPts.map(toPx);
    ctx.strokeStyle = "#36d07f"; ctx.fillStyle = "#36d07f"; ctx.lineWidth = 2;
    if (q.length >= 2) { ctx.beginPath(); ctx.moveTo(q[0].x, q[0].y); for (let i = 1; i < q.length; i++) ctx.lineTo(q[i].x, q[i].y); if (q.length === 4) ctx.closePath(); ctx.stroke(); }
    q.forEach((p) => { ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, 7); ctx.fill(); });
  }
  // punkty pomiaru
  const mp = state.measPts.map(toPx);
  ctx.strokeStyle = "#5b9dff"; ctx.fillStyle = "#5b9dff"; ctx.lineWidth = 2;
  if (mp.length === 2) { ctx.beginPath(); ctx.moveTo(mp[0].x, mp[0].y); ctx.lineTo(mp[1].x, mp[1].y); ctx.stroke(); }
  mp.forEach((p, i) => {
    ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, 7); ctx.fill();
    ctx.fillStyle = "#061021"; ctx.font = "bold 11px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(i === 0 ? "A" : "B", p.x, p.y); ctx.fillStyle = "#5b9dff";
  });
}

// ---------- klikanie ----------
function canvasPoint(ev) {
  const r = canvas.getBoundingClientRect();
  const cx = (ev.clientX - r.left) * (canvas.width / r.width);
  const cy = (ev.clientY - r.top) * (canvas.height / r.height);
  const d = state.drawRect;
  if (cx < d.x || cx > d.x + d.w || cy < d.y || cy > d.y + d.h) return null;
  return { x: (cx - d.x) / d.w, y: (cy - d.y) / d.h };
}
canvas.addEventListener("pointerdown", (ev) => {
  const p = canvasPoint(ev); if (!p) return;
  if (state.mode === "ref") {
    state.refPts.push(p);
    if (state.refPts.length >= 4) { state.refPts = state.refPts.slice(0, 4); computeH(); state.mode = "measure"; }
    else flashHint("Kliknij róg: " + CORNER_LABELS[state.refPts.length]);
    refState();
  } else {
    if (state.measPts.length >= 2) state.measPts = [];
    state.measPts.push(p);
  }
  draw();
});

// ---------- homografia (DLT 4 punkty) ----------
function computeH() {
  const W = parseFloat($("refW").value) || 21.0, Hh = parseFloat($("refH").value) || 29.7;
  const world = [[0, 0], [W, 0], [W, Hh], [0, Hh]];
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = [state.refPts[i].x, state.refPts[i].y];
    const [X, Y] = world[i];
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
  }
  const h = solve(A, b);
  state.H = h ? [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]] : null;
  flashHint(state.H ? "Wzorzec ustawiony. Kliknij 2 punkty i wybierz bok." : "Nie udało się policzyć wzorca, kliknij rogi ponownie.");
}
function mapToCm(p) {
  const H = state.H;
  const den = H[2][0] * p.x + H[2][1] * p.y + 1;
  return { X: (H[0][0] * p.x + H[0][1] * p.y + H[0][2]) / den, Y: (H[1][0] * p.x + H[1][1] * p.y + H[1][2]) / den };
}
// Rozwiazanie ukladu A h = b (eliminacja Gaussa z czesciowym piwotowaniem)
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
$("setRef").addEventListener("click", () => { state.mode = "ref"; state.refPts = []; state.H = null; refState(); flashHint("Kliknij róg: " + CORNER_LABELS[0]); draw(); });
document.querySelectorAll(".btn.measure[data-side]").forEach((btn) => btn.addEventListener("click", () => {
  if (!state.H) { flashHint("Najpierw ustaw wzorzec (4 rogi A4)."); return; }
  if (state.measPts.length < 2) { flashHint("Kliknij dwa punkty A i B."); return; }
  const a = mapToCm(state.measPts[0]), c = mapToCm(state.measPts[1]);
  const cm = Math.hypot(a.X - c.X, a.Y - c.Y);
  showResult(btn.dataset.side, cm);
}));
$("freeze").addEventListener("click", () => { state.frozen = !state.frozen; $("freeze").classList.toggle("on", state.frozen); flashHint(state.frozen ? "Obraz zamrożony." : "Obraz na żywo."); });
$("reset").addEventListener("click", () => { state.measPts = []; draw(); });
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
function refState() { $("refState").textContent = state.H ? "Wzorzec ustawiony ✓" : `Rogi: ${state.refPts.length}/4`; }
let pingTimer = null; function startPing() { clearInterval(pingTimer); pingTimer = setInterval(() => send({ type: "PING", t: performance.now() }), 2000); }
let hintTimer = null;
function flashHint(t) { const h = $("hint"); h.textContent = t; clearTimeout(hintTimer); hintTimer = setTimeout(() => { h.textContent = "1) Ustaw wzorzec: kliknij 4 rogi kartki A4. 2) Kliknij 2 punkty i wybierz bok."; }, 4000); }

window.addEventListener("resize", draw);
state.room = $("room").value || "default";
draw(); connect();
