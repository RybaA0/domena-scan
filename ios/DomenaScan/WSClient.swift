import Foundation

// Klient WebSocket na URLSessionWebSocketTask z prawdziwymi callbackami open/close
// (delegate), zeby status "Serwer" odzwierciedlal faktyczne polaczenie. Auto-wznawianie.
final class WSClient: NSObject, URLSessionWebSocketDelegate {
    private var task: URLSessionWebSocketTask?
    private var session: URLSession!
    private(set) var url: URL?
    private var alive = false
    private var reconnecting = false

    var onOpen: (() -> Void)?
    var onClose: (() -> Void)?
    var onMessage: (([String: Any]) -> Void)?

    override init() {
        super.init()
        session = URLSession(configuration: .default, delegate: self, delegateQueue: nil)
    }

    // Pelny adres, np. "wss://domena.kingops.eu/ws" albo "ws://192.168.0.100:8080/ws".
    func connect(urlString: String) {
        let s = urlString.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let u = URL(string: s) else { return }
        url = u
        alive = true
        open()
    }

    // Zgodnosc wsteczna (host + port => ws://).
    func connect(host: String, port: Int) {
        connect(urlString: "ws://\(host):\(port)/ws")
    }

    private func open() {
        guard alive, let u = url else { return }
        let t = session.webSocketTask(with: u)
        task = t
        t.resume()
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
        guard alive, !reconnecting else { return }
        reconnecting = true
        onClose?()
        task = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            self?.reconnecting = false
            self?.open()
        }
    }

    // MARK: - URLSessionWebSocketDelegate (prawdziwy stan polaczenia)
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        onOpen?()
    }
    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        retry()
    }
}
