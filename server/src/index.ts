// Serwer parowania + przekaznik WebSocket + statyczny hosting HUD (MatePad).
// Uruchom: npm run dev  (albo npm run build && npm start)
// iPhone i MatePad lacza sie po ws://<ip-serwera>:8080/ws , MatePad otwiera http://<ip-serwera>:8080

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import type { Role, ServerMsg } from "./protocol.js";

const PORT = Number(process.env.PORT ?? 8080);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "..", "public");

// ---- prosty serwer plikow statycznych (HUD) ----
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
};
function serveStatic(req: http.IncomingMessage, res: http.ServerResponse) {
  let urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
  if (urlPath === "/") urlPath = "/index.html";
  const filePath = path.join(PUBLIC_DIR, path.normalize(urlPath));
  if (!filePath.startsWith(PUBLIC_DIR)) { res.writeHead(403).end("forbidden"); return; }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, {
      "content-type": MIME[path.extname(filePath)] ?? "application/octet-stream",
      "cache-control": "no-store, no-cache, must-revalidate",
    });
    res.end(data);
  });
}

const server = http.createServer(serveStatic);
const wss = new WebSocketServer({ server, path: "/ws" });

// ---- pokoje: w kazdym po jednym sensorze i jednym hud ----
interface Client { ws: WebSocket; role: Role; room: string }
const rooms = new Map<string, { sensor?: Client; hud?: Client }>();

function peerOf(c: Client): Client | undefined {
  const r = rooms.get(c.room);
  if (!r) return undefined;
  return c.role === "sensor" ? r.hud : r.sensor;
}
function send(ws: WebSocket | undefined, msg: ServerMsg) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

wss.on("connection", (ws) => {
  let me: Client | null = null;

  ws.on("message", (raw) => {
    let msg: any;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    // pierwsza wiadomosc musi byc HELLO (parowanie do pokoju)
    if (!me) {
      if (msg.type !== "HELLO" || (msg.role !== "sensor" && msg.role !== "hud")) return;
      const room = String(msg.room || "default");
      me = { ws, role: msg.role, room };
      const r = rooms.get(room) ?? {};
      // jesli ktos juz zajmuje te role w pokoju, odlaczamy go (ostatni wygrywa)
      const prev = r[me.role];
      if (prev && prev.ws !== ws) try { prev.ws.close(4001, "replaced"); } catch {}
      r[me.role] = me;
      rooms.set(room, r);
      // powiadom obie strony o stanie pary
      const peer = peerOf(me);
      send(ws, { type: "PEER", role: me.role === "sensor" ? "hud" : "sensor", connected: !!peer });
      send(peer?.ws, { type: "PEER", role: me.role, connected: true });
      console.log(`[${room}] ${me.role} dolaczyl (para: ${!!peer})`);
      return;
    }

    // PING lokalny (pomiar latencji) odbijamy od razu
    if (msg.type === "PING") { send(ws, { type: "PONG", t: msg.t }); return; }
    if (msg.type === "PONG") return;

    // reszta: przekaz do drugiej strony w pokoju
    const peer = peerOf(me);
    if (peer) send(peer.ws, msg);
  });

  ws.on("close", () => {
    if (!me) return;
    const r = rooms.get(me.room);
    if (r && r[me.role]?.ws === ws) {
      delete r[me.role];
      send(peerOf(me)?.ws, { type: "PEER", role: me.role, connected: false });
      if (!r.sensor && !r.hud) rooms.delete(me.room);
    }
    console.log(`[${me.room}] ${me.role} rozlaczony`);
  });

  ws.on("error", () => {});
});

server.listen(PORT, () => {
  console.log(`Domena Scan serwer: http://0.0.0.0:${PORT}  (HUD)   ws://0.0.0.0:${PORT}/ws  (sensor+hud)`);
  console.log(`MatePad: otworz http://<ip-serwera>:${PORT}  |  iPhone: wpisz ip:${PORT} w aplikacji`);
});
