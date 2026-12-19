import Foundation

// Odwzorowanie protokolu z server/src/protocol.ts.
// Wiadomosci przychodzace (sterowanie) czytamy jako slownik; wychodzace budujemy jako slownik -> JSON.

enum Side: String { case left, right, top }

struct Pt2 { let x: Float; let y: Float }

enum Outgoing {
    static func hello(role: String, room: String) -> [String: Any] {
        ["type": "HELLO", "role": role, "room": room]
    }
    static func frame(w: Int, h: Int, frozen: Bool, jpegBase64: String, ts: Double) -> [String: Any] {
        ["type": "FRAME", "w": w, "h": h, "frozen": frozen, "jpeg": jpegBase64, "ts": ts]
    }
    static func measureResult(requestId: String, side: String, ok: Bool,
                              lengthCm: Float, confidence: Float,
                              points: [SIMD3<Float>], error: String? = nil) -> [String: Any] {
        var m: [String: Any] = [
            "type": "MEASURE_RESULT", "requestId": requestId, "side": side, "ok": ok,
            "lengthCm": Double(lengthCm), "confidence": Double(confidence),
            "points": points.map { ["x": Double($0.x), "y": Double($0.y), "z": Double($0.z)] }
        ]
        if let e = error { m["error"] = e }
        return m
    }
    static func sensorStatus(lidar: Bool, tracking: String, offsetCm: Float) -> [String: Any] {
        ["type": "SENSOR_STATUS", "lidar": lidar, "tracking": tracking, "offsetCm": Double(offsetCm)]
    }
    static func pong(t: Double) -> [String: Any] { ["type": "PONG", "t": t] }
    static func ping(t: Double) -> [String: Any] { ["type": "PING", "t": t] }
}
