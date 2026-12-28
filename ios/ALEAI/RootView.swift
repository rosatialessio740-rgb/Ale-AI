import SwiftUI

struct RootView: View {
    @EnvironmentObject private var model: AppModel
    @State private var tab = 0

    var body: some View {
        TabView(selection: $tab) {
            ChatScreen().tabItem { Label("Chat", systemImage: "bubble.left") }.tag(0)
            ActivityScreen().tabItem { Label("Activity", systemImage: "checklist") }.tag(1)
            ApprovalsScreen().tabItem { Label("Approvals", systemImage: "hand.raised") }.tag(2)
            MoreScreen().tabItem { Label("More", systemImage: "ellipsis") }.tag(3)
        }
        .tint(AleTheme.blue)
        .task { await model.bootstrap() }
    }
}

struct ChatScreen: View {
    @EnvironmentObject private var model: AppModel

    var body: some View {
        NavigationStack {
            VStack(spacing: 12) {
                MascotView(state: model.mascot, mouthOpen: model.mouthOpen)
                    .frame(height: 220)
                Text(model.status).font(.footnote).foregroundStyle(.secondary)
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 8) {
                        ForEach(model.messages) { line in
                            Text(line.text)
                                .padding(12)
                                .background(line.role == "user" ? AleTheme.blueSoft : Color.white)
                                .clipShape(RoundedRectangle(cornerRadius: 16))
                                .frame(maxWidth: .infinity, alignment: line.role == "user" ? .trailing : .leading)
                        }
                    }
                    .padding(.horizontal)
                }
                if !model.error.isEmpty {
                    Text(model.error).font(.footnote).foregroundStyle(.red).padding(.horizontal)
                }
                HStack {
                    Button("Voice") { model.listen() }
                    TextField("Ask ALE…", text: $model.draft, axis: .vertical)
                        .textFieldStyle(.roundedBorder)
                    Button("Send") { Task { await model.send() } }
                        .buttonStyle(.borderedProminent)
                }
                .padding()
            }
            .background(Color(red: 0.96, green: 0.95, blue: 0.93))
            .navigationTitle("ALE AI")
            .toolbar {
                Button("Stop") { Task { await model.stopAll() } }
            }
        }
    }
}

struct ActivityScreen: View {
    @EnvironmentObject private var model: AppModel
    var body: some View {
        NavigationStack {
            List {
                Section("Runs") {
                    if model.runs.isEmpty { Text("No agent runs yet.") }
                    ForEach(model.runs) { run in
                        VStack(alignment: .leading) {
                            Text(run.goal)
                            Text(run.status).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
                Section("Goals") {
                    ForEach(model.goals) { goal in
                        VStack(alignment: .leading) {
                            Text(goal.title)
                            ProgressView(value: goal.progress, total: 100)
                        }
                    }
                }
                Section("Notifications") {
                    ForEach(model.notifications) { note in
                        VStack(alignment: .leading) {
                            Text(note.title)
                            Text(note.body).font(.caption)
                        }
                    }
                }
            }
            .navigationTitle("Activity")
        }
    }
}

struct ApprovalsScreen: View {
    @EnvironmentObject private var model: AppModel
    var body: some View {
        NavigationStack {
            List {
                if model.approvals.isEmpty { Text("No approvals are waiting.") }
                ForEach(model.approvals) { item in
                    VStack(alignment: .leading, spacing: 8) {
                        MascotView(state: .waitingPermission).frame(height: 120)
                        Text(item.description).font(.headline)
                        Text(item.reason)
                        Text(item.target).font(.caption)
                        Text(item.preview).font(.caption.monospaced())
                        Text(item.consequences).font(.caption)
                        SecureField("Guardian PIN if required", text: $model.pin)
                        HStack {
                            Button("Reject") { Task { await model.resolve(item.id, decision: "rejected") } }
                            Button("Stop") { Task { await model.resolve(item.id, decision: "stopped") } }
                            Button("Approve") { Task { await model.resolve(item.id, decision: "approved") } }
                                .buttonStyle(.borderedProminent)
                        }
                    }
                    .padding(.vertical, 6)
                }
            }
            .navigationTitle("Approvals")
        }
    }
}

struct MoreScreen: View {
    @EnvironmentObject private var model: AppModel
    var body: some View {
        NavigationStack {
            Form {
                Section("Pair with the desktop") {
                    TextField("Computer address, URL, or QR payload", text: $model.host)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    TextField("Port", text: $model.port)
                        .keyboardType(.numberPad)
                    TextField("Pairing code", text: $model.pairCode)
                        .textInputAutocapitalization(.characters)
                    Button("Scan QR code") { model.scanning = true }
                    Button("Pair") { Task { await model.pair() } }
                    if !model.error.isEmpty {
                        Text(model.error).font(.footnote).foregroundStyle(.red)
                    }
                    Text("On Windows, create a pairing code in ALE AI Settings. Enter the LAN address shown there, such as 192.168.1.50, or scan the QR code. Allow Local Network access if iOS asks.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .sheet(isPresented: $model.scanning) {
                    NavigationStack {
                        QRScannerView(
                            onCode: { model.applyScannedCode($0) },
                            onError: { message in
                                model.error = message
                                model.scanning = false
                            }
                        )
                        .ignoresSafeArea()
                        .navigationTitle("Scan pairing code")
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) {
                                Button("Close") { model.scanning = false }
                            }
                        }
                    }
                }
                Section("Direct model") {
                    Toggle("Use a direct endpoint", isOn: $model.useDirect)
                    TextField("Ollama or OpenAI-compatible URL", text: $model.directBase)
                    TextField("Model", text: $model.directModel)
                    SecureField("API key, if the endpoint needs one", text: $model.directKey)
                    Button("Save direct settings") {
                        UserDefaults.standard.set(model.useDirect, forKey: "ale.useDirect")
                        UserDefaults.standard.set(model.directBase, forKey: "ale.directBase")
                        UserDefaults.standard.set(model.directModel, forKey: "ale.directModel")
                        Task { await model.bootstrap() }
                    }
                }
                Section("Spaces") {
                    if model.spaces.isEmpty { Text("No spaces yet. Create them on the desktop.") }
                    ForEach(model.spaces) { space in
                        VStack(alignment: .leading) {
                            Text(space.name)
                            Text(space.subtitle).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
                Section("Guardian") {
                    SecureField("Guardian PIN", text: $model.pin)
                    Text("Approvals that need a guardian PIN use the PIN entered here. ALE AI cannot change guardian settings from the phone.")
                        .font(.footnote)
                }
                Section("Mascot") {
                    ForEach(MascotState.allCases) { state in
                        HStack {
                            MascotView(state: state).frame(width: 72, height: 84)
                            Text(state.rawValue)
                        }
                    }
                }
            }
            .navigationTitle("ALE AI")
        }
    }
}
