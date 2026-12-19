import Foundation

// Prosty klient WebSocket na URLSessionWebSocketTask. Automatyczne wznawianie polaczenia.
final class WSClient: NSObject {
    private var task: URLSessionWebSocketTask?
    private var session: URLSession!
    private(set) var url: URL?
    private var alive = false

    var onOpen: (() -> Void)?
    var onClose: (() -> Void)?
    var onMessage: (([String: Any]) -> Void)?

    override init() {
        super.init()
        session = URLSession(configuration: .default)
    }

    func connect(host: String, port: Int) {
        guard let u = URL(string: "ws://\(host):\(port)/ws") else { return }
        url = u
        alive = true
        open()
    }

    private func open() {
        guard alive, let u = url else { return }
        let t = session.webSocketTask(with: u)
        task = t
        t.resume()
        onOpen?()
        receive()
    }

    func disconnect() {
        alive = false
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
    }

    func send(_ dict: [String: Any]) {
        guard let t = task,
              let data = try? JSONSerialization.data(withJSONObject: dict),
              let str = String(data: data, encoding: .utf8) else { return }
        t.send(.string(str)) { [weak self] err in
            if err != nil { self?.retry() }
        }
    }

    private func receive() {
        task?.receive { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .failure:
                self.retry()
            case .success(let msg):
                if case .string(let s) = msg,
                   let d = s.data(using: .utf8),
                   let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any] {
                    DispatchQueue.main.async { self.onMessage?(obj) }
                }
                self.receive()
            }
        }
    }

    private func retry() {
        guard alive else { return }
        onClose?()
        task = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.open() }
    }
}
