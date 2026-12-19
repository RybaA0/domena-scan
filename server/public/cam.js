// iPhone w przegladarce: kamera tylna -> strumien klatek JPEG po WebSocket (rola "sensor").
// Wymaga bezpiecznego kontekstu (https:// albo localhost) do getUserMedia.

const $ = (id) => document.getElementById(id);
const v = $("v"), c = $("c"), ctx = c.getContext("2d");
let ws = null, room = "default", streaming = false, sendTimer = null;

function setDot(on) { $("dot").classList.toggle("on", !!on); }
function msg(t) { $("msg").textContent = t; }

function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => { setDot(true); ws.send(JSON.stringify({ type: "HELLO", role: "sensor", room })); };
  ws.onclose = () => { setDot(false); setTimeout(connect, 1000); };
  ws.onerror = () => ws.close();
  ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.type === "PING") ws.send(JSON.stringify({ type: "PONG", t: m.t })); };
}

async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    msg("Kamera niedostępna. Otwórz stronę po HTTPS (nie po gołym IP)."); return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    v.srcObject = stream;
    await v.play();
    streaming = true;
    msg("Nadaję obraz. Skieruj kamerę na ościeżnicę. Pomiar robisz na drugim urządzeniu.");
    loop();
  } catch (e) {
    msg("Brak zgody na kamerę albo HTTPS wymagany. (" + (e && e.name ? e.name : "błąd") + ")");
  }
}

function loop() {
  if (sendTimer) return;
  sendTimer = setInterval(() => {
    if (!streaming || !ws || ws.readyState !== 1 || !v.videoWidth) return;
    const maxW = 900;
    const scale = Math.min(1, maxW / v.videoWidth);
    const w = Math.round(v.videoWidth * scale), h = Math.round(v.videoHeight * scale);
    c.width = w; c.height = h;
    ctx.drawImage(v, 0, 0, w, h);
    const jpeg = c.toDataURL("image/jpeg", 0.5).split(",")[1];
    ws.send(JSON.stringify({ type: "FRAME", w, h, frozen: false, jpeg, ts: Date.now() }));
  }, 90); // ~11 fps
}

$("start").addEventListener("click", startCamera);
$("room").addEventListener("change", (e) => { room = (e.target.value || "default").trim() || "default"; if (ws) ws.close(); });
room = $("room").value || "default";
connect();
