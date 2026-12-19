import SwiftUI
import ARKit

final class AppModel: ObservableObject {
    // Domyslnie serwer w chmurze (ten sam, co tablet na domena.kingops.eu).
    // Dla sieci lokalnej mozna wpisac np. ws://192.168.0.100:8080/ws
    @Published var serverURL: String = "wss://domena.kingops.eu/ws"
    @Published var room: String = "default"
    @Published var connected = false
    @Published var peer = false
    @Published var hasLidar = true
    @Published var tracking = "—"
    @Published var offsetCm: Float = 0
    @Published var scaleFactor: Float = 1   // korekta skali z pomiaru kontrolnego (osobno od offsetu)
    @Published var lastResult = "—"
    @Published var running = false

    let ws = WSClient()
    var onCommand: (([String: Any]) -> Void)?

    static var deviceHasLidar: Bool { ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) }

    func start() {
        running = true
        ws.onOpen = { [weak self] in
            guard let self = self else { return }
            DispatchQueue.main.async { self.connected = true }
            self.ws.send(Outgoing.hello(role: "sensor", room: self.room))
            self.ws.send(Outgoing.sensorStatus(lidar: self.hasLidar, tracking: self.tracking, offsetCm: self.offsetCm, scaleFactor: self.scaleFactor))
        }
        ws.onClose = { [weak self] in DispatchQueue.main.async { self?.connected = false; self?.peer = false } }
        ws.onMessage = { [weak self] msg in self?.route(msg) }
        ws.connect(urlString: serverURL)
    }

    func stop() {
        running = false
        ws.disconnect()
        connected = false
        peer = false
    }

    private func route(_ msg: [String: Any]) {
        guard let type = msg["type"] as? String else { return }
        switch type {
        case "PEER":
            if (msg["role"] as? String) == "hud" { peer = (msg["connected"] as? Bool) ?? false }
        case "PING":
            ws.send(Outgoing.pong(t: (msg["t"] as? Double) ?? 0))
        case "MEASURE", "FREEZE", "CLEAR_POINTS", "CALIBRATE_OFFSET", "CALIBRATE_SCALE":
            onCommand?(msg)
        default:
            break
        }
    }
}
