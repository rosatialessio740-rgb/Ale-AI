import Foundation

struct DesktopEndpoint {
    var host: String
    var port: String
    var code: String?

    var baseURL: URL {
        URL(string: "http://\(host):\(port)") ?? URL(string: "http://127.0.0.1:47321")!
    }
}

enum PairingInput {
    static func normalize(host rawHost: String, port rawPort: String, code rawCode: String) throws -> DesktopEndpoint {
        var hostText = rawHost.trimmingCharacters(in: .whitespacesAndNewlines)
        var portText = rawPort.trimmingCharacters(in: .whitespacesAndNewlines)
        var codeText = rawCode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if hostText.isEmpty { throw APIError(message: "Enter the computer address shown in ALE AI on Windows.") }

        if hostText.lowercased().hasPrefix("aleai://") {
            guard let url = URL(string: hostText), let parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
                throw APIError(message: "The pairing QR code could not be read.")
            }
            let items = Dictionary(uniqueKeysWithValues: (parts.queryItems ?? []).map { ($0.name, $0.value ?? "") })
            hostText = items["host"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if let qrPort = items["port"], !qrPort.isEmpty { portText = qrPort }
            if let qrCode = items["code"], !qrCode.isEmpty { codeText = qrCode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() }
            if hostText.isEmpty { throw APIError(message: "The pairing QR code is missing the computer address.") }
        } else {
            hostText = hostText.replacingOccurrences(of: " ", with: "")
            if !hostText.contains("://") { hostText = "http://\(hostText)" }
            guard let url = URL(string: hostText), let parsedHost = url.host, !parsedHost.isEmpty else {
                throw APIError(message: "Enter a valid computer address, such as 192.168.1.50.")
            }
            hostText = parsedHost
            if let parsedPort = url.port { portText = String(parsedPort) }
        }

        if portText.isEmpty { portText = "47321" }
        guard Int(portText) != nil else { throw APIError(message: "Enter a valid port. The default is 47321.") }
        return DesktopEndpoint(host: hostText, port: portText, code: codeText.isEmpty ? nil : codeText)
    }

    static func message(for error: Error) -> String {
        if let api = error as? APIError { return api.message }
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain {
            switch nsError.code {
            case NSURLErrorTimedOut:
                return "The computer did not answer in time. Check that ALE AI is open, both devices are on the same Wi-Fi, and Windows Firewall allows port 47321."
            case NSURLErrorCannotFindHost, NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost, NSURLErrorNotConnectedToInternet:
                return "The iPhone could not reach the computer. Use the LAN address shown in ALE AI, keep both devices on the same Wi-Fi, and allow local network access if iOS asks."
            case NSURLErrorAppTransportSecurityRequiresSecureConnection:
                return "iOS blocked the local HTTP connection. Install the updated ALE AI iPhone app."
            case NSURLErrorSecureConnectionFailed:
                return "The connection failed. ALE AI pairing uses local HTTP on port 47321."
            default:
                return "Could not reach the desktop app (\(nsError.localizedDescription))."
            }
        }
        return error.localizedDescription
    }
}
