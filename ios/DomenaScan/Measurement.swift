import ARKit
import simd

// Rzutowanie znormalizowanego punktu obrazu (0..1, uklad natywny landscape kamery = ten sam,
// w ktorym strumieniujemy JPEG i w ktorym sa intrinsics oraz depthMap) na punkt 3D w swiecie.
//
// Kluczowa poprawka vs. wczesniej: zamiast brac PIERWSZA poprawna glebie ze spirali (co przy
// waskiej krawedzi/uchyleniu lapie TLO za obiektem i zanizalo wynik ~30 zamiast 40 cm),
// probkujemy OKNO wokol punktu, odrzucamy outliery po osi Z (wyciek tla) i liczymy wazona
// srednia glebi powierzchni klikinietej. Promien rzutu bierzemy z samego klinietego piksela.
// Dystans = pelny euklides 3D (bez rzutowania odcinka na jedna plaszczyzne) -> dziala tez dla
// powierzchni nieplaskich, uchylonych i narozy.
enum Measurement {

    enum Source: String { case depth, depthWindow, raycast, none }

    struct Hit {
        let world: SIMD3<Float>
        let z: Float          // glebia w metrach (os optyczna)
        let confidence: Float // 0..1
        let source: Source
        let spread: Float      // rozrzut glebi w oknie (m) -> wykrywanie krawedzi/nieciaglosci
    }

    private struct Sample { let x: Int; let y: Int; let d: Float; let c: UInt8 }

    /// `raycast` to opcjonalny fallback (dostarcza Coordinator z ARView) uzywany gdy depth zawiedzie.
    static func unproject(frame: ARFrame, nx: Float, ny: Float,
                          windowRadius: Int = 6,
                          raycast: ((Float, Float) -> SIMD3<Float>?)? = nil) -> Hit? {
        guard let depth = frame.sceneDepth else {    // surowa sceneDepth (nie smoothed)
            if let w = raycast?(nx, ny) { return Hit(world: w, z: 0, confidence: 0.4, source: .raycast, spread: 0) }
            return nil
        }
        let depthMap = depth.depthMap
        let dW = CVPixelBufferGetWidth(depthMap)
        let dH = CVPixelBufferGetHeight(depthMap)
        let cx = Int((nx.clamped(0, 1)) * Float(dW - 1))
        let cy = Int((ny.clamped(0, 1)) * Float(dH - 1))

        let samples = gather(depth: depthMap, conf: depth.confidenceMap, cx: cx, cy: cy, r: windowRadius)
        guard !samples.isEmpty else {
            if let w = raycast?(nx, ny) { return Hit(world: w, z: 0, confidence: 0.35, source: .raycast, spread: 0) }
            return nil
        }

        // pula: najpierw high-confidence, potem medium, w ostatecznosci wszystko
        let high = samples.filter { $0.c == 2 }
        let med  = samples.filter { $0.c >= 1 }
        let pool = !high.isEmpty ? high : (!med.isEmpty ? med : samples)

        // baza: glebia samego klinietego piksela (jesli sensowna), inaczej mediana puli
        let center = samples.first { $0.x == cx && $0.y == cy }
        let baseD = (center.map { $0.c >= 1 } == true) ? center!.d : median(pool.map { $0.d })

        // inliery: powierzchnia klinieta; odrzucamy wyciek tla (dalsze/blizsze skupisko)
        let tol = Swift.max(0.03, 0.05 * baseD)        // 3 cm lub 5% glebi
        var inliers = pool.filter { abs($0.d - baseD) <= tol }
        if inliers.isEmpty { inliers = pool }

        // wazona srednia glebi inlierow (waga = pewnosc)
        func w(_ c: UInt8) -> Float { c == 2 ? 1.0 : (c == 1 ? 0.6 : 0.3) }
        var sumW: Float = 0, sumD: Float = 0, sumC: Float = 0
        for s in inliers { let ww = w(s.c); sumW += ww; sumD += ww * s.d; sumC += ww }
        let d = sumW > 0 ? sumD / sumW : baseD

        // rozrzut po wszystkich waznych probkach (krawedz/nieciaglosc)
        let ds = samples.map { $0.d }
        let spread = (ds.max() ?? d) - (ds.min() ?? d)
        // pewnosc: udzial inlierow * srednia waga
        let avgW = inliers.isEmpty ? 0.3 : sumC / Float(inliers.count)
        let conf = Swift.min(1, Float(inliers.count) / Float(Swift.max(1, pool.count))) * avgW

        // intrinsics sa dla rozdzielczosci obrazu kamery -> skalujemy do rozdzielczosci depthMap
        let imgRes = frame.camera.imageResolution
        let K = frame.camera.intrinsics
        let sx = Float(dW) / Float(imgRes.width)
        let sy = Float(dH) / Float(imgRes.height)
        let fx = K[0][0] * sx, fy = K[1][1] * sy
        let ppx = K[2][0] * sx, ppy = K[2][1] * sy

        // promien rzutu z KLINIETEGO piksela, glebia = robust d
        let X = (Float(cx) - ppx) / fx * d
        let Y = (Float(cy) - ppy) / fy * d
        // przestrzen kamery ARKit: x prawo, y gora, z do tylu -> odwracamy y i z
        let cam = SIMD4<Float>(X, -Y, -d, 1)
        let wv = frame.camera.transform * cam
        let world = SIMD3<Float>(wv.x, wv.y, wv.z)

        let src: Source = inliers.count < pool.count ? .depthWindow : .depth
        return Hit(world: world, z: d, confidence: conf, source: src, spread: spread)
    }

    // Zbiera poprawne probki (glebia+pewnosc) w oknie r wokol (cx,cy).
    private static func gather(depth: CVPixelBuffer, conf: CVPixelBuffer?, cx: Int, cy: Int, r: Int) -> [Sample] {
        CVPixelBufferLockBaseAddress(depth, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(depth, .readOnly) }
        guard let dBase = CVPixelBufferGetBaseAddress(depth) else { return [] }
        let w = CVPixelBufferGetWidth(depth), h = CVPixelBufferGetHeight(depth)
        let dStride = CVPixelBufferGetBytesPerRow(depth)

        var cBase: UnsafeMutableRawPointer?
        var cStride = 0, cw = 0, ch = 0
        if let conf = conf {
            CVPixelBufferLockBaseAddress(conf, .readOnly)
            cBase = CVPixelBufferGetBaseAddress(conf)
            cStride = CVPixelBufferGetBytesPerRow(conf)
            cw = CVPixelBufferGetWidth(conf); ch = CVPixelBufferGetHeight(conf)
        }
        defer { if let conf = conf { CVPixelBufferUnlockBaseAddress(conf, .readOnly) } }

        func depthAt(_ x: Int, _ y: Int) -> Float {
            dBase.advanced(by: y * dStride).assumingMemoryBound(to: Float32.self)[x]
        }
        func confAt(_ x: Int, _ y: Int) -> UInt8 {
            guard let b = cBase, x < cw, y < ch else { return 1 }
            return b.advanced(by: y * cStride).assumingMemoryBound(to: UInt8.self)[x]
        }

        var out: [Sample] = []
        for dy in -r...r {
            let y = cy + dy; if y < 0 || y >= h { continue }
            for dx in -r...r {
                let x = cx + dx; if x < 0 || x >= w { continue }
                let v = depthAt(x, y)
                if v.isFinite && v > 0.08 && v < 6 { out.append(Sample(x: x, y: y, d: v, c: confAt(x, y))) }
            }
        }
        return out
    }

    private static func median(_ a: [Float]) -> Float {
        guard !a.isEmpty else { return 0 }
        let s = a.sorted(); let n = s.count
        return n % 2 == 1 ? s[n/2] : (s[n/2 - 1] + s[n/2]) / 2
    }
}

extension Float { func clamped(_ lo: Float, _ hi: Float) -> Float { Swift.min(Swift.max(self, lo), hi) } }
