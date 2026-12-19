import ARKit
import simd

// Przelicza znormalizowany punkt obrazu (0..1, uklad landscape kamery) na punkt 3D w swiecie,
// korzystajac z mapy glebi LiDAR i wewnetrznych parametrow kamery (intrinsics).
// Dlugosc liczymy jako dystans euklidesowy dwoch takich punktow => odporne na orientacje.
enum Measurement {

    struct Hit { let world: SIMD3<Float>; let confidence: Float }

    static func unproject(frame: ARFrame, nx: Float, ny: Float) -> Hit? {
        guard let depth = frame.sceneDepth else { return nil }
        let depthMap = depth.depthMap
        let dW = CVPixelBufferGetWidth(depthMap)
        let dH = CVPixelBufferGetHeight(depthMap)

        let cx0 = Int((nx.clamped(0, 1)) * Float(dW - 1))
        let cy0 = Int((ny.clamped(0, 1)) * Float(dH - 1))

        guard let s = sampleDepth(depthMap, cx: cx0, cy: cy0, maxR: 8) else { return nil }
        let d = s.depth, px = s.x, py = s.y

        // intrinsics sa dla rozdzielczosci obrazu kamery -> skalujemy do rozdzielczosci mapy glebi
        let imgRes = frame.camera.imageResolution
        let K = frame.camera.intrinsics
        let sx = Float(dW) / Float(imgRes.width)
        let sy = Float(dH) / Float(imgRes.height)
        let fx = K[0][0] * sx, fy = K[1][1] * sy
        let ppx = K[2][0] * sx, ppy = K[2][1] * sy

        // promien w przestrzeni obrazu (x w prawo, y w dol, z w przod) * glebia
        let X = (Float(px) - ppx) / fx * d
        let Y = (Float(py) - ppy) / fy * d
        let Z = d
        // przestrzen kamery ARKit: x w prawo, y w gore, z do tylu -> odwracamy y i z
        let cam = SIMD4<Float>(X, -Y, -Z, 1)
        let w = frame.camera.transform * cam
        let world = SIMD3<Float>(w.x, w.y, w.z)

        let conf = confidenceAt(depth.confidenceMap, x: px, y: py)
        return Hit(world: world, confidence: conf)
    }

    // Czyta glebie w metrach; gdy piksel pusty (0/NaN), szuka najblizszego poprawnego w okregu.
    private static func sampleDepth(_ buf: CVPixelBuffer, cx: Int, cy: Int, maxR: Int) -> (depth: Float, x: Int, y: Int)? {
        CVPixelBufferLockBaseAddress(buf, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(buf, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(buf) else { return nil }
        let w = CVPixelBufferGetWidth(buf), h = CVPixelBufferGetHeight(buf)
        let stride = CVPixelBufferGetBytesPerRow(buf)
        func at(_ x: Int, _ y: Int) -> Float {
            if x < 0 || y < 0 || x >= w || y >= h { return 0 }
            let row = base.advanced(by: y * stride)
            return row.assumingMemoryBound(to: Float32.self)[x]
        }
        for r in 0...maxR {
            if r == 0 {
                let v = at(cx, cy); if v.isFinite && v > 0.05 && v < 8 { return (v, cx, cy) }
                continue
            }
            for dy in -r...r {
                for dx in -r...r where abs(dx) == r || abs(dy) == r {
                    let v = at(cx + dx, cy + dy)
                    if v.isFinite && v > 0.05 && v < 8 { return (v, cx + dx, cy + dy) }
                }
            }
        }
        return nil
    }

    private static func confidenceAt(_ map: CVPixelBuffer?, x: Int, y: Int) -> Float {
        guard let map = map else { return 0.7 }
        CVPixelBufferLockBaseAddress(map, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(map, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(map) else { return 0.7 }
        let w = CVPixelBufferGetWidth(map), h = CVPixelBufferGetHeight(map)
        guard x >= 0, y >= 0, x < w, y < h else { return 0.5 }
        let stride = CVPixelBufferGetBytesPerRow(map)
        let level = base.advanced(by: y * stride).assumingMemoryBound(to: UInt8.self)[x]
        switch level { // ARConfidenceLevel: 0 low, 1 medium, 2 high
        case 2: return 1.0
        case 1: return 0.66
        default: return 0.34
        }
    }
}

extension Float { func clamped(_ lo: Float, _ hi: Float) -> Float { Swift.min(Swift.max(self, lo), hi) } }
