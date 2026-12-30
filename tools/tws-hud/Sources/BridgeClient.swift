import Foundation

/// Loopback-only HTTP client for local `tools/tws-bridge` (`127.0.0.1`).
/// Sends `X-Bridge-Token` exclusively to loopback hosts and never follows redirects.
final class BridgeClient: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    private lazy var session: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.waitsForConnectivity = false
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    }()

    // Never follow redirects so the token can never be forwarded off loopback.
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    private func send<T: Decodable>(
        conn: BridgeConnection,
        method: String,
        path: String,
        body: [String: Any]? = nil,
        timeout: TimeInterval
    ) async throws -> T {
        guard let host = conn.baseURL.host, host == "127.0.0.1" || host == "localhost" else {
            throw BridgeApiError(message: "bridge URL must be loopback (127.0.0.1)", code: "bad_url", status: 0)
        }
        guard let url = URL(string: path, relativeTo: conn.baseURL) else {
            throw BridgeApiError(message: "invalid bridge path \(path)", code: "bad_url", status: 0)
        }
        var req = URLRequest(url: url, timeoutInterval: timeout)
        req.httpMethod = method
        req.setValue(conn.token, forHTTPHeaderField: "X-Bridge-Token")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: req)
        } catch let err as URLError where err.code == .timedOut {
            throw BridgeApiError(message: "no answer from tws-bridge within \(Int(timeout))s", code: "timeout", status: 0)
        } catch {
            throw BridgeApiError(message: "tws-bridge not running on \(conn.baseURL.absoluteString)", code: "unreachable", status: 0)
        }

        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if (200..<300).contains(status) {
            do {
                let env = try JSONDecoder().decode(BridgeEnvelope<T>.self, from: data)
                return env.data
            } catch {
                throw BridgeApiError(message: "unexpected answer from \(path)", code: "bad_answer", status: status)
            }
        }
        if let errEnv = try? JSONDecoder().decode(BridgeErrorEnvelope.self, from: data), let msg = errEnv.error {
            throw BridgeApiError(message: msg, code: errEnv.code ?? "error", status: status)
        }
        throw BridgeApiError(message: "tws-bridge returned HTTP \(status)", code: "http_error", status: status)
    }

    func status(conn: BridgeConnection) async throws -> BridgeStatus {
        try await send(conn: conn, method: "GET", path: "/status", timeout: 2.5)
    }

    func orders(conn: BridgeConnection) async throws -> [BridgeOrderRecord] {
        try await send(conn: conn, method: "GET", path: "/orders", timeout: 2.5)
    }

    func preview(conn: BridgeConnection, body: [String: Any]) async throws -> BridgePreview {
        let timeout: TimeInterval = body["ema_len"] != nil ? 15.0 : 3.5
        return try await send(conn: conn, method: "POST", path: "/preview", body: body, timeout: timeout)
    }

    func order(conn: BridgeConnection, body: [String: Any]) async throws -> BridgeOrderResponse {
        let timeout: TimeInterval = body["ema_len"] != nil ? 15.0 : 6.0
        return try await send(conn: conn, method: "POST", path: "/order", body: body, timeout: timeout)
    }

    func arm(conn: BridgeConnection, body: [String: Any]) async throws -> BridgeArmedBounce {
        let timeout: TimeInterval = body["ema_len"] != nil ? 15.0 : 6.0
        return try await send(conn: conn, method: "POST", path: "/arm", body: body, timeout: timeout)
    }

    func disarm(conn: BridgeConnection, armId: String) async throws -> BridgeArmedBounce {
        try await send(conn: conn, method: "POST", path: "/disarm", body: ["arm_id": armId], timeout: 3.0)
    }

    func cancel(conn: BridgeConnection, orderId: Int) async throws {
        struct Ack: Decodable { let order_id: Int }
        let _: Ack = try await send(conn: conn, method: "POST", path: "/cancel", body: ["order_id": orderId], timeout: 3.5)
    }

    func chase(conn: BridgeConnection, orderId: Int) async throws {
        struct Ack: Decodable { let order_id: Int }
        let _: Ack = try await send(conn: conn, method: "POST", path: "/chase", body: ["order_id": orderId], timeout: 6.0)
    }

    func sell(conn: BridgeConnection, orderId: Int, pct: Double? = nil, limitPrice: Double? = nil) async throws {
        struct Ack: Decodable { let order_id: Int }
        var body: [String: Any] = ["order_id": orderId]
        if let pct, pct > 0, pct < 100 {
            body["pct"] = pct
        }
        if let limitPrice, limitPrice > 0 {
            body["limit_price"] = limitPrice
        }
        let _: Ack = try await send(conn: conn, method: "POST", path: "/sell", body: body, timeout: 8.0)
    }

    func stop(conn: BridgeConnection, body: [String: Any]) async throws {
        struct Ack: Decodable { let order_id: Int }
        let timeout: TimeInterval = body["ema_len"] != nil ? 15.0 : 8.0
        let _: Ack = try await send(conn: conn, method: "POST", path: "/stop", body: body, timeout: timeout)
    }

    func target(conn: BridgeConnection, body: [String: Any]) async throws {
        struct Ack: Decodable { let order_id: Int }
        let _: Ack = try await send(conn: conn, method: "POST", path: "/target", body: body, timeout: 8.0)
    }

    func setEod(conn: BridgeConnection, orderId: Int, eodExit: String?) async throws {
        struct Ack: Decodable { let order_id: Int }
        let body: [String: Any] = ["order_id": orderId, "eod_exit": eodExit ?? NSNull()]
        let _: Ack = try await send(conn: conn, method: "POST", path: "/eod", body: body, timeout: 3.5)
    }

    func halt(conn: BridgeConnection, halted: Bool) async throws -> Bool {
        let res: BridgeHaltResponse = try await send(conn: conn, method: "POST", path: "/halt", body: ["halted": halted], timeout: 3.0)
        return res.halted
    }
}
