import SwiftUI
import ARKit
import RealityKit
import CoreImage

// Widok AR: strumieniuje klatki do MatePada, obsluguje FREEZE/MEASURE/CLEAR/CALIBRATE,
// liczy dlugosc z mapy glebi LiDAR i rysuje odcinek w AR.
struct ARMeasureView: UIViewRepresentable {
    @ObservedObject var model: AppModel

    func makeCoordinator() -> Coordinator { Coordinator(model: model) }

    func makeUIView(context: Context) -> ARView {
        let arView = ARView(frame: .zero)
        arView.automaticallyConfigureSession = false
        let cfg = ARWorldTrackingConfiguration()
        if ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) {
            cfg.frameSemantics.insert(.sceneDepth)
        }
        cfg.planeDetection = [.horizontal, .vertical]   // dla fallbacku raycast (estimated/existing plane)
        arView.session.delegate = context.coordinator
        arView.session.run(cfg)
        context.coordinator.arView = arView
        model.hasLidar = ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth)
        // komendy z MatePada trafiaja tu
        model.onCommand = { [weak coordinator = context.coordinator] msg in coordinator?.handle(command: msg) }
        return arView
    }

    func updateUIView(_ uiView: ARView, context: Context) {}

    // MARK: - Coordinator
    final class Coordinator: NSObject, ARSessionDelegate {
        let model: AppModel
        weak var arView: ARView?
        private let ciContext = CIContext()
        private var latest: ARFrame?
        private var frozen = false
        private var frozenFrame: ARFrame?
        private var frozenJpeg: (b64: String, w: Int, h: Int)?
        private var lastSend: CFTimeInterval = 0
        private let sendInterval: CFTimeInterval = 0.08 // ~12 fps
        private var measureAnchor: AnchorEntity?

        init(model: AppModel) { self.model = model }

        func session(_ session: ARSession, didUpdate frame: ARFrame) {
            latest = frame
            let now = CACurrentMediaTime()
            guard now - lastSend >= sendInterval else { return }
            lastSend = now

            let tracking: String
            switch frame.camera.trackingState { case .normal: tracking = "normal"; case .limited: tracking = "limited"; default: tracking = "notAvailable" }
            model.tracking = tracking

            if frozen, let f = frozenJpeg {
                model.ws.send(Outgoing.frame(w: f.w, h: f.h, frozen: true, jpegBase64: f.b64, ts: now * 1000))
            } else if let j = jpeg(from: frame) {
                model.ws.send(Outgoing.frame(w: j.w, h: j.h, frozen: false, jpegBase64: j.b64, ts: now * 1000))
            }
        }

        // MARK: komendy
        func handle(command msg: [String: Any]) {
            guard let type = msg["type"] as? String else { return }
            switch type {
            case "FREEZE":
                let on = (msg["enabled"] as? Bool) ?? false
                setFrozen(on)
            case "CLEAR_POINTS":
                clearVisualization()
            case "CALIBRATE_OFFSET":
                model.offsetCm = Float((msg["offsetCm"] as? Double) ?? 0)
                model.ws.send(Outgoing.sensorStatus(lidar: model.hasLidar, tracking: model.tracking, offsetCm: model.offsetCm, scaleFactor: model.scaleFactor))
            case "CALIBRATE_SCALE":
                calibrateScale(msg)
            case "MEASURE":
                measure(msg)
            default: break
            }
        }

        private func setFrozen(_ on: Bool) {
            frozen = on
            if on {
                frozenFrame = latest
                if let f = latest, let j = jpeg(from: f) { frozenJpeg = j }
            } else {
                frozenFrame = nil; frozenJpeg = nil
            }
        }

        // Rzutuje liste klikinietych punktow (>=2) na 3D. Dlugosc = suma odcinkow euklidesowych 3D
        // (obsluguje lamana/luk oraz powierzchnie nieplaskie). Klasyfikuje geometrie i loguje debug.
        private func measure(_ msg: [String: Any]) {
            let side = (msg["side"] as? String) ?? "left"
            let requestId = (msg["requestId"] as? String) ?? ""
            guard let ptsRaw = msg["points"] as? [[String: Any]], ptsRaw.count >= 2,
                  let frame = frozenFrame ?? latest else {
                model.ws.send(Outgoing.measureResult(requestId: requestId, side: side, ok: false, lengthCm: 0, confidence: 0, points: [], error: "brak klatki/punktow"))
                return
            }
            let rc: (Float, Float) -> SIMD3<Float>? = { [weak self] x, y in self?.raycastWorld(nx: x, ny: y) }
            var hits: [Measurement.Hit] = []
            for p in ptsRaw {
                let nx = Float((p["x"] as? Double) ?? 0), ny = Float((p["y"] as? Double) ?? 0)
                guard let h = Measurement.unproject(frame: frame, nx: nx, ny: ny, raycast: rc) else {
                    model.ws.send(Outgoing.measureResult(requestId: requestId, side: side, ok: false, lengthCm: 0, confidence: 0, points: [], error: "brak trafienia w powierzchnie (gladka/odblaskowa/krawedz?)"))
                    return
                }
                hits.append(h)
            }

            var meters: Float = 0
            for i in 1..<hits.count { meters += simd_distance(hits[i-1].world, hits[i].world) }
            let lengthCm = meters * 100 * model.scaleFactor + model.offsetCm

            let zs = hits.map { $0.z }
            let deltaZ = (zs.max() ?? 0) - (zs.min() ?? 0)
            let maxSpread = hits.map { $0.spread }.max() ?? 0
            let usedRaycast = hits.contains { $0.source == .raycast }
            let geometryMode: String
            var warning: String? = nil
            if usedRaycast { geometryMode = "fallback_mesh"; warning = "czesc punktow z fallbacku (plaszczyzna/mesh)" }
            else if maxSpread > 0.08 { geometryMode = "hinged_edge"; warning = "krawedz/nieciaglosc glebi - mozliwe zasloniecie tla" }
            else if deltaZ > 0.05 { geometryMode = "non_planar" }
            else { geometryMode = "planar" }

            let conf = hits.map { $0.confidence }.min() ?? 0
            let sources = hits.map { $0.source.rawValue }

            for (i, h) in hits.enumerated() {
                print(String(format: "[MEASURE] P%d world=(%.3f,%.3f,%.3f) z=%.3f conf=%.2f src=%@ spread=%.3f",
                             i, h.world.x, h.world.y, h.world.z, h.z, h.confidence, h.source.rawValue, h.spread))
            }
            print(String(format: "[MEASURE] %@ len=%.1fcm deltaZ=%.3f mode=%@ scale=%.3f off=%.1f conf=%.2f",
                         side, lengthCm, deltaZ, geometryMode, model.scaleFactor, model.offsetCm, conf))

            DispatchQueue.main.async {
                self.model.lastResult = String(format: "%@: %.1f cm [%@]", side, lengthCm, geometryMode)
                self.visualizePath(hits.map { $0.world })
            }
            model.ws.send(Outgoing.measureResult(requestId: requestId, side: side, ok: true,
                                                 lengthCm: lengthCm, confidence: conf,
                                                 points: hits.map { $0.world },
                                                 geometryMode: geometryMode, deltaZ: deltaZ,
                                                 sources: sources, warning: warning))
        }

        // Pomiar kontrolny: odcinek o znanej dlugosci -> wspolczynnik korekty skali (osobno od offsetu).
        private func calibrateScale(_ msg: [String: Any]) {
            guard let pts = msg["points"] as? [[String: Any]], pts.count >= 2,
                  let known = (msg["knownCm"] as? Double), known > 0,
                  let frame = frozenFrame ?? latest else { return }
            let rc: (Float, Float) -> SIMD3<Float>? = { [weak self] x, y in self?.raycastWorld(nx: x, ny: y) }
            var hits: [Measurement.Hit] = []
            for p in pts {
                let nx = Float((p["x"] as? Double) ?? 0), ny = Float((p["y"] as? Double) ?? 0)
                guard let h = Measurement.unproject(frame: frame, nx: nx, ny: ny, raycast: rc) else { return }
                hits.append(h)
            }
            var meters: Float = 0
            for i in 1..<hits.count { meters += simd_distance(hits[i-1].world, hits[i].world) }
            let measuredCm = meters * 100
            guard measuredCm > 1 else { return }
            let factor = Float(known) / measuredCm
            print(String(format: "[CALIBRATE_SCALE] known=%.1f measured=%.1f factor=%.3f", known, measuredCm, factor))
            DispatchQueue.main.async {
                self.model.scaleFactor = factor
                self.model.lastResult = String(format: "skala x%.3f", factor)
            }
            model.ws.send(Outgoing.sensorStatus(lidar: model.hasLidar, tracking: model.tracking, offsetCm: model.offsetCm, scaleFactor: factor))
        }

        // Fallback 3D: raycast po plaszczyznie/meshu LiDAR, gdy depth zawiedzie (krawedz/odblysk).
        // Mapowanie znormalizowanych wsp. obrazu -> wsp. widoku ARView przez displayTransform (przyblizone).
        private func raycastWorld(nx: Float, ny: Float) -> SIMD3<Float>? {
            guard let arView = arView, let frame = frozenFrame ?? latest else { return nil }
            let vp = arView.bounds.size
            guard vp.width > 1, vp.height > 1 else { return nil }
            let orient = arView.window?.windowScene?.interfaceOrientation ?? .portrait
            let t = frame.displayTransform(for: orient, viewportSize: vp)
            let imgPt = CGPoint(x: CGFloat(nx.clamped(0, 1)), y: CGFloat(ny.clamped(0, 1)))
            let viewNorm = imgPt.applying(t)
            let viewPt = CGPoint(x: viewNorm.x * vp.width, y: viewNorm.y * vp.height)
            let r = arView.raycast(from: viewPt, allowing: .existingPlaneGeometry, alignment: .any).first
                ?? arView.raycast(from: viewPt, allowing: .estimatedPlane, alignment: .any).first
            guard let hit = r else { return nil }
            let c = hit.worldTransform.columns.3
            return SIMD3<Float>(c.x, c.y, c.z)
        }

        // MARK: wizualizacja lamanej w AR (kulki + odcinki miedzy kolejnymi punktami)
        private func visualizePath(_ pts: [SIMD3<Float>]) {
            clearVisualization()
            guard let arView = arView, pts.count >= 2 else { return }
            let anchor = AnchorEntity(world: .zero)
            let mat = SimpleMaterial(color: .systemBlue, isMetallic: false)
            for p in pts {
                let s = ModelEntity(mesh: .generateSphere(radius: 0.012), materials: [mat])
                s.position = p
                anchor.addChild(s)
            }
            for i in 1..<pts.count {
                let a = pts[i-1], b = pts[i]
                let dir = b - a, len = simd_length(dir)
                if len > 1e-4 {
                    let box = ModelEntity(mesh: .generateBox(size: SIMD3<Float>(len, 0.004, 0.004)), materials: [mat])
                    box.position = (a + b) / 2
                    box.orientation = simd_quatf(from: SIMD3<Float>(1, 0, 0), to: dir / len)
                    anchor.addChild(box)
                }
            }
            arView.scene.addAnchor(anchor)
            measureAnchor = anchor
        }
        private func clearVisualization() {
            if let a = measureAnchor { arView?.scene.removeAnchor(a); measureAnchor = nil }
        }

        // MARK: klatka -> JPEG base64 (natywny landscape, zgodny z intrinsics/glebia)
        private func jpeg(from frame: ARFrame, maxW: CGFloat = 900, q: CGFloat = 0.5) -> (b64: String, w: Int, h: Int)? {
            var ci = CIImage(cvPixelBuffer: frame.capturedImage)
            let ext = ci.extent
            let scale = min(1, maxW / ext.width)
            if scale < 1 { ci = ci.transformed(by: CGAffineTransform(scaleX: scale, y: scale)) }
            let w = Int(ext.width * scale), h = Int(ext.height * scale)
            let opts: [CIImageRepresentationOption: Any] = [
                CIImageRepresentationOption(rawValue: kCGImageDestinationLossyCompressionQuality as String): q
            ]
            guard let data = ciContext.jpegRepresentation(of: ci, colorSpace: CGColorSpaceCreateDeviceRGB(), options: opts) else { return nil }
            return (data.base64EncodedString(), w, h)
        }
    }
}
