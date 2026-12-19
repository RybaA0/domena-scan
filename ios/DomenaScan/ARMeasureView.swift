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
        cfg.planeDetection = []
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
                model.ws.send(Outgoing.sensorStatus(lidar: model.hasLidar, tracking: model.tracking, offsetCm: model.offsetCm))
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

        private func measure(_ msg: [String: Any]) {
            let side = (msg["side"] as? String) ?? "left"
            let requestId = (msg["requestId"] as? String) ?? ""
            guard let pts = msg["points"] as? [[String: Any]], pts.count == 2,
                  let frame = frozenFrame ?? latest else {
                model.ws.send(Outgoing.measureResult(requestId: requestId, side: side, ok: false, lengthCm: 0, confidence: 0, points: [], error: "brak klatki/punktow"))
                return
            }
            func norm(_ i: Int) -> (Float, Float) {
                let x = Float((pts[i]["x"] as? Double) ?? 0)
                let y = Float((pts[i]["y"] as? Double) ?? 0)
                return (x, y)
            }
            let (ax, ay) = norm(0); let (bx, by) = norm(1)
            guard let hA = Measurement.unproject(frame: frame, nx: ax, ny: ay),
                  let hB = Measurement.unproject(frame: frame, nx: bx, ny: by) else {
                model.ws.send(Outgoing.measureResult(requestId: requestId, side: side, ok: false, lengthCm: 0, confidence: 0, points: [], error: "brak trafienia w powierzchnie (gladka/odblaskowa?)"))
                return
            }
            let meters = simd_distance(hA.world, hB.world)
            let lengthCm = meters * 100 + model.offsetCm
            let conf = min(hA.confidence, hB.confidence)
            DispatchQueue.main.async {
                self.model.lastResult = "\(side): \(String(format: "%.1f", lengthCm)) cm"
                self.visualize(a: hA.world, b: hB.world)
            }
            model.ws.send(Outgoing.measureResult(requestId: requestId, side: side, ok: true,
                                                 lengthCm: lengthCm, confidence: conf,
                                                 points: [hA.world, hB.world]))
        }

        // MARK: wizualizacja odcinka w AR
        private func visualize(a: SIMD3<Float>, b: SIMD3<Float>) {
            clearVisualization()
            guard let arView = arView else { return }
            let anchor = AnchorEntity(world: .zero)
            let mat = SimpleMaterial(color: .systemBlue, isMetallic: false)
            for p in [a, b] {
                let s = ModelEntity(mesh: .generateSphere(radius: 0.012), materials: [mat])
                s.position = p
                anchor.addChild(s)
            }
            let dir = b - a
            let len = simd_length(dir)
            if len > 1e-4 {
                let box = ModelEntity(mesh: .generateBox(size: SIMD3<Float>(len, 0.004, 0.004)), materials: [mat])
                box.position = (a + b) / 2
                box.orientation = simd_quatf(from: SIMD3<Float>(1, 0, 0), to: dir / len)
                anchor.addChild(box)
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
