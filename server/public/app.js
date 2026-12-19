// HUD MatePada: odbiera klatki z iPhone'a, pozwala kliknac 2 punkty i zlecic pomiar boku.
// Tylko wyswietla obraz (brak kamery w przegladarce), wiec dziala po http:// bez certyfikatow.

const $ = (id) => document.getElementById(id);
const canvas = $("view");
const ctx = canvas.getContext("2d");

const state = {
  ws: null,
  room: "default",
  sensorOn: false,
  frozen: false,
  frame: null,          // Image z ostatniej klatki
  frameW: 0, frameH: 0,
  drawRect: { x: 0, y: 0, w: 0, h: 0 },
  points: [],           // znormalizowane {x,y} w ukladzie obrazu, max 2
  results: {},          // side -> {lengthCm, confidence, points}
  pending: null,        // {requestId, side}
};

// ---------- WebSocket ----------
function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  state.ws = ws;
  ws.onopen = () => {
    setDot("dotWs", true);
    send({ type: "HELLO", role: "hud", room: state.room });
    startPing();
  };
  ws.onclose = () => { setDot("dotWs", false); setDot("dotSensor", false); state.sensorOn = false; setTimeout(connect, 1000); };
  ws.onerror = () => ws.close();
  ws.onmessage = (ev) => handle(JSON.parse(ev.data));
}
function send(msg) { const ws = state.ws; if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

function handle(msg) {
  switch (msg.type) {
    case "PEER": if (msg.role === "sensor") { state.sensorOn = msg.connected; setDot("dotSensor", msg.connected); } break;
    case "SENSOR_STATUS": setDot("dotSensor", true); state.sensorOn = true; break;
    case "FRAME": onFrame(msg); break;
    case "MEASURE_RESULT": onResult(msg); break;
    case "PONG": onPong(msg); break;
  }
}

// ---------- klatki ----------
function onFrame(msg) {
  state.frozen = msg.frozen;
  $("freeze").classList.toggle("on", msg.frozen);
  const img = new Image();
  img.onload = () => { state.frame = img; state.frameW = msg.w; state.frameH = msg.h; draw(); };
  img.src = "data:image/jpeg;base64," + msg.jpeg;
}

function fitCanvas() {
  const r = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
}
function draw() {
  fitCanvas();
  const cw = canvas.width, ch = canvas.height;
  ctx.fillStyle = "#000"; ctx.fillRect(0, 0, cw, ch);
  if (!state.frame) { state.drawRect = { x: 0, y: 0, w: cw, h: ch }; return; }
  // letterbox obrazu w canvas z zachowaniem proporcji
  const fw = state.frameW, fh = state.frameH;
  const s = Math.min(cw / fw, ch / fh);
  const w = fw * s, h = fh * s, x = (cw - w) / 2, y = (ch - h) / 2;
  state.drawRect = { x, y, w, h };
  ctx.drawImage(state.frame, x, y, w, h);
  drawOverlay();
}
function toPx(p) { const d = state.drawRect; return { x: d.x + p.x * d.w, y: d.y + p.y * d.h }; }

function drawOverlay() {
  const pts = state.points.map(toPx);
  ctx.lineWidth = 2; ctx.strokeStyle = "#5b9dff"; ctx.fillStyle = "#5b9dff";
  if (pts.length === 2) {
    ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y); ctx.stroke();
  }
  pts.forEach((p, i) => {
    ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, 7); ctx.fill();
    ctx.fillStyle = "#061021"; ctx.font = "bold 11px system-ui"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(i === 0 ? "A" : "B", p.x, p.y);
    ctx.fillStyle = "#5b9dff";
  });
}

// ---------- klikanie punktow ----------
function canvasPoint(ev) {
  const r = canvas.getBoundingClientRect();
  const cx = (ev.clientX - r.left) * (canvas.width / r.width);
  const cy = (ev.clientY - r.top) * (canvas.height / r.height);
  const d = state.drawRect;
  if (cx < d.x || cx > d.x + d.w || cy < d.y || cy > d.y + d.h) return null;
  return { x: (cx - d.x) / d.w, y: (cy - d.y) / d.h };
}
canvas.addEventListener("pointerdown", (ev) => {
  const p = canvasPoint(ev);
  if (!p) return;
  if (state.points.length >= 2) state.points = [];
  state.points.push(p);
  draw();
});

// ---------- akcje ----------
document.querySelectorAll(".btn.measure").forEach((b) => b.addEventListener("click", () => {
  if (state.points.length < 2) { flashHint("Najpierw kliknij dwa punkty A i B."); return; }
  if (!state.sensorOn) { flashHint("iPhone nie jest podlaczony."); return; }
  const side = b.dataset.side;
  const requestId = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
  state.pending = { requestId, side };
  send({ type: "MEASURE", side, requestId, points: [state.points[0], state.points[1]] });
  flashHint("Mierzę " + sidePl(side) + "…");
}));

$("freeze").addEventListener("click", () => { const next = !state.frozen; send({ type: "FREEZE", enabled: next }); });
$("reset").addEventListener("click", () => { state.points = []; send({ type: "CLEAR_POINTS", side: "all" }); draw(); });
$("calib").addEventListener("click", () => {
  const v = parseFloat($("offset").value || "0") || 0;
  send({ type: "CALIBRATE_OFFSET", offsetCm: v });
  flashHint("Offset ustawiony na " + v.toFixed(1) + " cm.");
});
$("room").addEventListener("change", (e) => {
  state.room = (e.target.value || "default").trim() || "default";
  if (state.ws) state.ws.close();
});

// ---------- wyniki ----------
function onResult(msg) {
  if (state.pending && msg.requestId !== state.pending.requestId) { /* stary wynik, ignoruj overlay */ }
  if (!msg.ok) { flashHint("Brak pomiaru: " + (msg.error || "nie trafiono w powierzchnie")); return; }
  state.results[msg.side] = msg;
  const card = document.querySelector(`.card[data-side="${msg.side}"]`);
  if (card) {
    card.querySelector(".val").textContent = msg.lengthCm.toFixed(1) + " cm";
    card.classList.toggle("low", msg.confidence < 0.5);
  }
  const li = document.createElement("li");
  const t = new Date().toLocaleTimeString("pl-PL");
  li.innerHTML = `<span>${t} · ${sidePl(msg.side)}</span><b>${msg.lengthCm.toFixed(1)} cm · ${Math.round(msg.confidence * 100)}%</b>`;
  $("history").prepend(li);
  flashHint(sidePl(msg.side) + ": " + msg.lengthCm.toFixed(1) + " cm (pewność " + Math.round(msg.confidence * 100) + "%)");
}

// ---------- latencja ----------
let pingTimer = null;
function startPing() { clearInterval(pingTimer); pingTimer = setInterval(() => send({ type: "PING", t: performance.now() }), 2000); }
function onPong(msg) { $("lat").textContent = Math.max(0, Math.round(performance.now() - msg.t)) + " ms"; }

// ---------- drobiazgi ----------
function setDot(id, on) { $(id).classList.toggle("on", !!on); }
function sidePl(s) { return s === "left" ? "lewy bok" : s === "right" ? "prawy bok" : "góra"; }
let hintTimer = null;
function flashHint(t) { const h = $("hint"); h.textContent = t; clearTimeout(hintTimer); hintTimer = setTimeout(() => { h.textContent = "Kliknij dwa punkty na obrazie (A i B), potem wybierz bok do pomiaru."; }, 3500); }

window.addEventListener("resize", draw);
state.room = $("room").value || "default";
draw();
connect();
