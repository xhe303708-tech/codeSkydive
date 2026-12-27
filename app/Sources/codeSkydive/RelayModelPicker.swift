// The searchable model list behind "Fetch models" and Pick in RelaySheet. A fetched endpoint can
// list hundreds of names, so it opens as a filterable popover instead of a Menu; choosing a row
// fills the model field and never saves by itself.
import SwiftUI

struct RelayModelPicker: View {
    let models: [String]
    let current: String
    let choose: (String) -> Void
    @State private var query = ""

    init(models: [String], current: String, choose: @escaping (String) -> Void) {
        self.models = models
        self.current = current
        self.choose = choose
    }

    private var matches: [String] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return q.isEmpty ? models : models.filter { $0.lowercased().contains(q) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Choose a model").font(.headline)
            TextField("Search models", text: $query).textFieldStyle(.roundedBorder)
            if matches.isEmpty {
                Text("No matching models.").font(.callout).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 20)
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 1) {
                        ForEach(matches, id: \.self) { id in
                            Button {
                                choose(id)
                            } label: {
                                HStack(spacing: 8) {
                                    Text(verbatim: id).lineLimit(1).truncationMode(.middle)
                                    Spacer(minLength: 8)
                                    if id == current { Image(systemName: "checkmark").foregroundStyle(.secondary) }
                                }
                                .padding(.vertical, 5).padding(.horizontal, 6)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .frame(maxHeight: .infinity)
            }
        }
        .padding(12)
        .frame(width: 340, height: 320)
    }
}
