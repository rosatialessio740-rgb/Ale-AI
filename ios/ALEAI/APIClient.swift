import Foundation

struct APIError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

final class APIClient {
    var baseURL: URL
    var token: String
    var pin: String

    init(baseURL: URL, token: String = "", pin: String = "") {
        self.baseURL = baseURL
        self.token = token
        self.pin = pin
    }

    func request(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> Data {
        var request = URLRequest(url: endpoint(path))
        request.httpMethod = method
        request.timeoutInterval = 12
        if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if !pin.isEmpty { request.setValue(pin, forHTTPHeaderField: "X-Ale-Pin") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status >= 400 {
            if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let error = object["error"] as? [String: Any],
               let message = error["message"] as? String {
                throw APIError(message: message)
            }
            throw APIError(message: "Request failed (\(status)).")
        }
        return data
    }

    func json(_ path: String, method: String = "GET", body: [String: Any]? = nil) async throws -> Any {
        let data = try await request(path, method: method, body: body)
        return try JSONSerialization.jsonObject(with: data)
    }

    func streamChat(text: String, conversationId: String?, onEvent: @escaping ([String: Any]) -> Void) async throws {
        var request = URLRequest(url: endpoint("/api/chat"))
        request.httpMethod = "POST"
        request.timeoutInterval = 120
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if !pin.isEmpty { request.setValue(pin, forHTTPHeaderField: "X-Ale-Pin") }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var payload: [String: Any] = ["text": text]
        if let conversationId { payload["conversationId"] = conversationId }
        request.httpBody = try JSONSerialization.data(withJSONObject: payload)
        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status >= 400 { throw APIError(message: "The chat stream could not start.") }
        var buffer = ""
        for try await line in bytes.lines {
            if line.hasPrefix("data:") {
                let raw = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                if let data = raw.data(using: .utf8),
                   let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    onEvent(object)
                }
            } else if line.isEmpty {
                buffer = ""
            } else {
                buffer += line
            }
        }
        _ = buffer
    }

    func streamDirectModel(base: URL, apiKey: String, model: String, text: String, onToken: @escaping (String) -> Void) async throws {
        var request = URLRequest(url: join(base, path: "/chat/completions"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if !apiKey.isEmpty { request.setValue("Bearer \(apiKey)", forHTTPHeaderField: "Authorization") }
        let body: [String: Any] = [
            "model": model,
            "stream": true,
            "messages": [["role": "user", "content": text]],
        ]
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status >= 400 { throw APIError(message: "The model endpoint did not accept the request.") }
        for try await line in bytes.lines {
            guard line.hasPrefix("data:") else { continue }
            let raw = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            if raw == "[DONE]" { break }
            guard let data = raw.data(using: .utf8),
                  let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let choices = object["choices"] as? [[String: Any]],
                  let delta = choices.first?["delta"] as? [String: Any],
                  let token = delta["content"] as? String else { continue }
            onToken(token)
        }
    }

    private func endpoint(_ path: String) -> URL {
        join(baseURL, path: path)
    }

    private func join(_ base: URL, path: String) -> URL {
        var root = base.absoluteString
        if root.hasSuffix("/") { root.removeLast() }
        let suffix = path.hasPrefix("/") ? path : "/\(path)"
        return URL(string: root + suffix) ?? base
    }
}
