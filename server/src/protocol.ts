// Wspolny protokol WebSocket dla iPhone (sensor) i MatePada (hud).
// Ten sam ksztalt wiadomosci jest odwzorowany w ios/DomenaScan/Protocol.swift oraz public/app.js.

export type Side = "left" | "right" | "top";
export type Role = "sensor" | "hud";

export interface Point2 { x: number; y: number } // znormalizowane 0..1 w ukladzie obrazu kamery (landscape)
export interface Point3 { x: number; y: number; z: number } // metry, przestrzen kamery

// HUD -> serwer -> sensor
export interface MeasureMsg {
  type: "MEASURE";
  side: Side;
  requestId: string;
  points: [Point2, Point2]; // dwa punkty A i B klikniete na MatePadzie
}
export interface FreezeMsg { type: "FREEZE"; enabled: boolean }
export interface ClearPointsMsg { type: "CLEAR_POINTS"; side: Side | "all" }
export interface CalibrateOffsetMsg { type: "CALIBRATE_OFFSET"; offsetCm: number }

// sensor -> serwer -> HUD
export interface MeasureResultMsg {
  type: "MEASURE_RESULT";
  requestId: string;
  side: Side;
  ok: boolean;
  lengthCm: number;
  confidence: number; // 0..1
  points: Point3[];    // dwa punkty 3D w metrach (do wizualizacji/kontroli)
  error?: string;      // gdy ok=false
}
export interface FrameMsg {
  type: "FRAME";
  w: number; h: number;      // rozmiar obrazu w pikselach (landscape)
  frozen: boolean;           // czy to zamrozona klatka
  jpeg: string;              // base64 JPEG (bez prefiksu data:)
  ts: number;                // znacznik czasu z iPhone'a (ms)
}
export interface SensorStatusMsg {
  type: "SENSOR_STATUS";
  lidar: boolean;
  tracking: "normal" | "limited" | "notAvailable";
  offsetCm: number;
}

// obie strony <-> serwer (sterowanie polaczeniem)
export interface HelloMsg { type: "HELLO"; role: Role; room: string }
export interface PeerMsg { type: "PEER"; role: Role; connected: boolean } // serwer informuje o drugiej stronie
export interface PingMsg { type: "PING"; t: number }
export interface PongMsg { type: "PONG"; t: number }

export type ClientMsg =
  | HelloMsg | MeasureMsg | FreezeMsg | ClearPointsMsg | CalibrateOffsetMsg
  | MeasureResultMsg | FrameMsg | SensorStatusMsg | PingMsg | PongMsg;

export type ServerMsg = ClientMsg | PeerMsg;
