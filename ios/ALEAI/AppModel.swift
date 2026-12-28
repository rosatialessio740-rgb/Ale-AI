import AVFoundation
import Foundation
import Speech
import SwiftUI

@MainActor
final class AppModel: ObservableObject {
    @Published var mascot: MascotState = .idle
    @Published var mouthOpen: Double = 0
    @Published var status = "Not connected"
    @Published var messages: [ChatLine] = []
    @Published var draft = ""
    @Published var approvals: [ApprovalItem] = []
    @Published var goals: [GoalItem] = []
    @Published var spaces: [SpaceItem] = []
    @Published var runs: [RunItem] = []
    @Published var notifications: [NoticeItem] = []
    @Published var error = ""
    @Published var host = UserDefaults.standard.string(forKey: "ale.host") ?? ""
    @Published var port = UserDefaults.standard.string(forKey: "ale.port") ?? "47321"
    @Published var pairCode = ""
    @Published var scanning = false
    @Published var pin = ""
    @Published var directBase = UserDefaults.standard.string(forKey: "ale.directBase") ?? ""
    @Published var directModel = UserDefaults.standard.string(forKey: "ale.directModel") ?? "qwen2.5:7b"
    @Published var directKey = ""
    @Published var useDirect = UserDefaults.standard.bool(forKey: "ale.useDirect")

    private var client: APIClient?
    private var conversationId: String?
    private let speech = AVSpeechSynthesizer()
    private var poll: Task<Void, Never>?

    var paired: Bool { !(UserDefaults.standard.string(forKey: "ale.token") ?? "").isEmpty }

    func bootstrap() async {
        if useDirect {
            status = directBase.isEmpty ? "Add a model endpoint" : "Direct model"
            mascot = .idle
            return
        }
        guard let token = UserDefaults.standard.string(forKey: "ale.token"), !token.isEmpty else {
            status = "Pair with the desktop app"
            return
        }
        client = APIClient(baseURL: (try? desktopURL()) ?? URL(string: "http://127.0.0.1:47321")!, token: token, pin: pin)
        status = "Connected"
        await refresh()
        poll?.cancel()
        poll = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                await self?.refresh()
            }
        }
    }

    func applyScannedCode(_ value: String) {
        scanning = false
        do {
            let endpoint = try PairingInput.normalize(host: value, port: port, code: pairCode)
            host = endpoint.host
            port = endpoint.port
            if let code = endpoint.code { pairCode = code }
            error = ""
        } catch {
            self.error = PairingInput.message(for: error)
        }
    }

    func pair() async {
        error = ""
        do {
            let endpoint = try PairingInput.normalize(host: host, port: port, code: pairCode)
            guard let code = endpoint.code else { throw APIError(message: "Enter the pairing code from the desktop app.") }
            host = endpoint.host
            port = endpoint.port
            pairCode = code
            let client = APIClient(baseURL: endpoint.baseURL)
            _ = try await client.request("/api/health")
            let data = try await client.request("/api/pair/redeem", method: "POST", body: [
                "code": code,
                "label": "iPhone",
            ])
            let object = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            guard let token = (object?["token"] as? String) ?? (object?["deviceToken"] as? String) else {
                throw APIError(message: "Pairing did not return a token.")
            }
            UserDefaults.standard.set(token, forKey: "ale.token")
            UserDefaults.standard.set(endpoint.host, forKey: "ale.host")
            UserDefaults.standard.set(endpoint.port, forKey: "ale.port")
            await bootstrap()
        } catch {
            self.error = PairingInput.message(for: error)
            mascot = .error
        }
    }

    func send() async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        draft = ""
        messages.append(ChatLine(role: "user", text: text))
        mascot = .thinking
        error = ""
        do {
            if useDirect {
                guard let url = URL(string: directBase), !directBase.isEmpty else {
                    throw APIError(message: "Add an Ollama or OpenAI-compatible endpoint first.")
                }
                var reply = ""
                messages.append(ChatLine(role: "assistant", text: ""))
                let index = messages.count - 1
                try await APIClient(baseURL: url).streamDirectModel(base: url, apiKey: directKey, model: directModel, text: text) { token in
                    reply += token
                    Task { @MainActor in
                        self.messages[index].text = reply
                        self.mascot = .talking
                        self.mouthOpen = min(1, 0.2 + Double(token.filter { "aeiou".contains($0.lowercased()) }.count) * 0.15)
                    }
                }
                speak(reply)
            } else {
                guard let client else { throw APIError(message: "Pair this iPhone with the desktop app first.") }
                var reply = ""
                messages.append(ChatLine(role: "assistant", text: ""))
                let index = messages.count - 1
                try await client.streamChat(text: text, conversationId: conversationId) { event in
                    Task { @MainActor in
                        if event["type"] as? String == "conversation", let id = event["id"] as? String {
                            self.conversationId = id
                        }
                        if event["type"] as? String == "token", let token = event["text"] as? String {
                            reply += token
                            self.messages[index].text = reply
                            self.mascot = .talking
                            self.mouthOpen = 0.45
                        }
                        if event["type"] as? String == "run" { self.mascot = .typing }
                        if event["type"] as? String == "error", let message = event["message"] as? String {
                            self.error = message
                            self.mascot = .error
                        }
                    }
                }
                speak(reply)
            }
        } catch {
            self.error = PairingInput.message(for: error)
            mascot = .error
        }
        mouthOpen = 0
        if mascot != .error { mascot = .idle }
    }

    func listen() {
        mascot = .listening
        SFSpeechRecognizer.requestAuthorization { status in
            guard status == .authorized else {
                Task { @MainActor in
                    self.error = "Speech recognition is not allowed."
                    self.mascot = .confused
                }
                return
            }
            Task { @MainActor in self.captureSpeech() }
        }
    }

    func resolve(_ id: String, decision: String) async {
        guard let client else { return }
        client.pin = pin
        do {
            _ = try await client.request("/api/permissions/\(id)/resolve", method: "POST", body: ["decision": decision])
            await refresh()
        } catch {
            self.error = error.localizedDescription
        }
    }

    func stopAll() async {
        guard let client else { return }
        _ = try? await client.request("/api/stop", method: "POST")
        mascot = .idle
        await refresh()
    }

    func refresh() async {
        guard let client, !useDirect else { return }
        client.pin = pin
        do {
            if let meta = try await client.json("/api/meta") as? [String: Any],
               let mascot = meta["mascot"] as? [String: Any],
               let state = mascot["state"] as? String {
                self.mascot = MascotState(rawValue: state) ?? self.mascot
                self.mouthOpen = mascot["mouthOpen"] as? Double ?? 0
            }
            if let permissions = try await client.json("/api/permissions") as? [String: Any],
               let pending = permissions["pending"] as? [[String: Any]] {
                approvals = pending.compactMap(ApprovalItem.init)
                if !approvals.isEmpty { mascot = .waitingPermission }
            }
            if let goals = try await client.json("/api/goals") as? [[String: Any]] {
                self.goals = goals.compactMap(GoalItem.init)
            }
            if let spaces = try await client.json("/api/spaces") as? [[String: Any]] {
                self.spaces = spaces.compactMap(SpaceItem.init)
            }
            if let runs = try await client.json("/api/runs") as? [[String: Any]] {
                self.runs = runs.compactMap(RunItem.init)
            }
            if let notes = try await client.json("/api/notifications") as? [[String: Any]] {
                notifications = notes.compactMap(NoticeItem.init)
            }
            status = "Connected"
        } catch {
            status = "Desktop unreachable"
        }
    }

    private func desktopURL() throws -> URL {
        try PairingInput.normalize(host: host, port: port, code: pairCode).baseURL
    }

    private func speak(_ text: String) {
        guard !text.isEmpty else { return }
        let utterance = AVSpeechUtterance(string: text)
        mascot = .talking
        speech.speak(utterance)
    }

    private func captureSpeech() {
        let recognizer = SFSpeechRecognizer()
        let request = SFSpeechAudioBufferRecognitionRequest()
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
            request.append(buffer)
        }
        do {
            try AVAudioSession.sharedInstance().setCategory(.record, mode: .measurement)
            try AVAudioSession.sharedInstance().setActive(true)
            engine.prepare()
            try engine.start()
        } catch {
            self.error = "The microphone could not start."
            mascot = .error
            return
        }
        recognizer?.recognitionTask(with: request) { result, error in
            if let text = result?.bestTranscription.formattedString {
                Task { @MainActor in self.draft = text }
            }
            if error != nil || result?.isFinal == true {
                engine.stop()
                input.removeTap(onBus: 0)
                Task { @MainActor in self.mascot = .idle }
            }
        }
    }
}

struct ChatLine: Identifiable {
    let id = UUID()
    var role: String
    var text: String
}

struct ApprovalItem: Identifiable {
    let id: String
    let description: String
    let reason: String
    let target: String
    let preview: String
    let consequences: String

    init?(_ object: [String: Any]) {
        guard let id = object["id"] as? String else { return nil }
        self.id = id
        description = object["description"] as? String ?? ""
        reason = object["reason"] as? String ?? ""
        target = object["target"] as? String ?? ""
        preview = object["preview"] as? String ?? ""
        consequences = object["consequences"] as? String ?? ""
    }
}

struct GoalItem: Identifiable {
    let id: String
    let title: String
    let progress: Double
    init?(_ object: [String: Any]) {
        guard let id = object["id"] as? String else { return nil }
        self.id = id
        title = object["title"] as? String ?? ""
        progress = object["progress"] as? Double ?? 0
    }
}

struct SpaceItem: Identifiable {
    let id: String
    let name: String
    let subtitle: String
    init?(_ object: [String: Any]) {
        guard let id = object["id"] as? String else { return nil }
        self.id = id
        name = object["name"] as? String ?? ""
        subtitle = object["description"] as? String ?? ""
    }
}

struct RunItem: Identifiable {
    let id: String
    let goal: String
    let status: String
    init?(_ object: [String: Any]) {
        guard let id = object["id"] as? String else { return nil }
        self.id = id
        goal = object["goal"] as? String ?? ""
        status = object["status"] as? String ?? ""
    }
}

struct NoticeItem: Identifiable {
    let id: String
    let title: String
    let body: String
    init?(_ object: [String: Any]) {
        guard let id = object["id"] as? String else { return nil }
        self.id = id
        title = object["title"] as? String ?? ""
        body = object["body"] as? String ?? ""
    }
}
