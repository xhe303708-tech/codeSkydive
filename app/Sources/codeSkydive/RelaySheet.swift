// The sheet behind "Add a relay" and Edit on a relay card (RelayCardsSection): name, base URL, API format (auto-detect, OpenAI or Anthropic), API key, model and a fallback,
// Fetch models (the names the endpoint lists for the current base URL, key and format; no chat request),
// Test connection (one tiny request through the service, so the result is what the service will see), and
// Save or Save and use. The key goes to the service, which keeps it for codeSkydive only, never in config.json;
// an existing key is never shown, and an empty field keeps it.
import SwiftUI

struct RelayEdit: Identifiable {
    let id = UUID()
    var existing: String?
    var name = ""
    var baseUrl = ""
    var model = ""
    var convention = "pixels"
    var hasKey = false
    var format = "auto"
    var fallbacks: [String] = []
    var fallback = ""
    /// The other providers, for the fallback picker.
    var others: [String] = []

    init(others: [String] = []) { self.others = others }
    init(_ p: RelayProvider, others: [String]) {
        self.others = others.filter { $0 != p.name }
        format = p.format ?? "openai"
        fallbacks = p.fallbacks ?? []
        fallback = fallbacks.first ?? ""
        existing = p.name
        name = p.name
        baseUrl = p.base_url ?? ""
        model = p.model ?? ""
        convention = p.convention ?? "pixels"
        hasKey = p.key != "none"
    }
}

struct RelaySheet: View {
    @State var edit: RelayEdit
    let base: URL
    @Environment(\.dismiss) private var dismiss
    @State private var key = ""
    @State private var busy = false
    @State private var test: RelayTest?
    @State private var listedModels: [String] = []
    @State private var fetching = false
    @State private var fetchFailure: RelayModels?
    @State private var showModelPicker = false
    @State private var error: String?

    private var trimmedKey: String { key.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var ready: Bool { !edit.name.isEmpty && !edit.baseUrl.isEmpty && !edit.model.isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 12) {
                MonogramTile(letters: "", colors: (.teal, .indigo), symbol: "arrow.triangle.branch")
                VStack(alignment: .leading, spacing: 3) {
                    Text(edit.existing == nil ? "Add a relay" : "Edit \(edit.existing ?? "")").font(.title2.weight(.semibold))
                    Text("Any OpenAI- or Anthropic-format API: a relay (中转站), a gateway or your own server.").foregroundStyle(.secondary)
                }
            }
            Form {
                TextField("Name", text: $edit.name, prompt: Text(verbatim: "my-relay")).disabled(edit.existing != nil)
                TextField("Base URL", text: $edit.baseUrl, prompt: Text(verbatim: "https://relay.example.com/v1"))
                Picker("API format", selection: $edit.format) {
                    Text("Detect automatically").tag("auto")
                    Text("OpenAI (Chat Completions)").tag("openai")
                    Text("Anthropic (Messages)").tag("anthropic")
                }
                SecureField("API key", text: $key, prompt: edit.hasKey ? Text("Saved · paste to replace") : Text("Paste a key"))
                HStack(spacing: 6) {
                    TextField("Model", text: $edit.model, prompt: Text(verbatim: "gpt-4o"))
                    Button {
                        Task { await fetchModels() }
                    } label: {
                        if fetching { ProgressView().controlSize(.small) }
                        else { Label("Fetch models", systemImage: "arrow.down.circle") }
                    }
                    .disabled(edit.baseUrl.trimmingCharacters(in: .whitespaces).isEmpty || busy || fetching)
                    if !listedModels.isEmpty { Button("Pick") { showModelPicker = true } }
                }
                .popover(isPresented: $showModelPicker, arrowEdge: .bottom) {
                    RelayModelPicker(models: listedModels, current: edit.model) { id in
                        edit.model = id
                        showModelPicker = false
                    }
                }
                Picker("Coordinates", selection: $edit.convention) {
                    ForEach(ConfigFile.conventions, id: \.self) { Text(verbatim: $0).tag($0) }
                }
                Picker("If it fails, use", selection: $edit.fallback) {
                    Text("Nothing else").tag("")
                    ForEach(edit.others, id: \.self) { Text(verbatim: $0).tag($0) }
                }
            }
            .formStyle(.grouped)
            .frame(height: 340)
            if let f = fetchFailure {
                VStack(alignment: .leading, spacing: 2) {
                    if let e = f.error { Text(verbatim: e).foregroundStyle(.red) }
                    if let h = f.hint { Text(verbatim: h).foregroundStyle(.secondary) }
                }
                .font(.caption).fixedSize(horizontal: false, vertical: true)
            }
            Text("The key is kept on this Mac for codeSkydive only, never in config.json or a log. Coordinates: pixels suits most hosted models; Qwen models answer in norm1000.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button { Task { await runTest() } } label: { Label("Test connection", systemImage: "bolt.horizontal.circle") }
                    .disabled(!ready || busy || fetching)
                if busy { ProgressView().controlSize(.small) }
                if let test, test.ok == true {
                    Label("Connected in \(test.ms ?? 0) ms", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                    if let f = test.format { Text(f == "anthropic" ? "Anthropic format" : "OpenAI format").foregroundStyle(.secondary) }
                }
            }
            if let test, test.ok != true { RelayTestNote(test: test, model: edit.model) }
            if let error { Text(verbatim: error).font(.caption).foregroundStyle(.red) }
            Spacer(minLength: 0)
            HStack {
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                Button("Save") { Task { await save(use: false) } }.disabled(!ready || busy || fetching)
                Button("Save and use") { Task { await save(use: true) } }.buttonStyle(.borderedProminent).keyboardShortcut(.defaultAction)
                    .disabled(!ready || busy || fetching)
            }
        }
        .padding(22)
        .frame(width: 560, height: 650)
        .onChange(of: edit.baseUrl) { _, _ in
            listedModels = []
            fetchFailure = nil
            showModelPicker = false
        }
    }

    private var body_: [String: Any] {
        var b: [String: Any] = ["name": edit.name.trimmingCharacters(in: .whitespaces), "base_url": edit.baseUrl, "model": edit.model.trimmingCharacters(in: .whitespaces),
                                "convention": edit.convention, "format": edit.format,
                                "fallbacks": edit.fallback.isEmpty ? [] : [edit.fallback] + edit.fallbacks.filter { $0 != edit.fallback && $0 != edit.name }]
        if !trimmedKey.isEmpty { b["api_key"] = trimmedKey }
        return b
    }

    /// Ask the endpoint for its model names with the form's current base URL, key and format;
    /// nothing is saved and no chat request is made. Candidates open in a searchable picker.
    private func fetchModels() async {
        guard !busy, !fetching else { return }
        fetching = true
        error = nil
        fetchFailure = nil
        let r = await RelayClient.models(base, body_)
        fetching = false
        guard let r else { error = String(ui: "The codeSkydive service did not answer."); return }
        if r.ok == true, let ids = r.models, !ids.isEmpty {
            listedModels = ids
            showModelPicker = true
        } else {
            fetchFailure = r
            if r.ok == true, (r.models?.isEmpty ?? true) { error = String(ui: "The endpoint listed no models.") }
        }
    }

    private func runTest() async {
        guard !fetching else { return }
        busy = true
        error = nil
        fetchFailure = nil
        test = await RelayClient.test(base, body_)
        if let ids = test?.models, !ids.isEmpty { listedModels = ids }
        // Detected: show the format that answered, and save that one.
        if edit.format == "auto", test?.ok == true, let f = test?.format { edit.format = f }
        if test == nil { error = String(ui: "The codeSkydive service did not answer.") }
        busy = false
    }

    /// Save and use switches only when the service's test passes; a failed test keeps the sheet open with the reason.
    private func save(use: Bool) async {
        guard !fetching else { return }
        busy = true
        error = nil
        var b = body_
        if use { b["use"] = true }
        let r = await RelayClient.set(base, b)
        busy = false
        guard let r else { error = String(ui: "The codeSkydive service did not answer."); return }
        if let e = r.error { error = e; return }
        // A key typed here replaces one pasted under Provider earlier, as the service now uses this one.
        if !trimmedKey.isEmpty { ModelKeys.delete(edit.name) }
        if use, r.switched == nil {
            // Saved, not switched: the test failed. Keep the sheet open on what went wrong.
            test = r.test
            if let ids = r.test?.models, !ids.isEmpty { listedModels = ids }
            edit.hasKey = edit.hasKey || !trimmedKey.isEmpty
            edit.existing = edit.name
            key = ""
            return
        }
        dismiss()
    }
}
