import Foundation

/// PlanLoop-owned storage locations for future Codex observation state.
/// This namespace is intentionally distinct from CodexUsageStatus' defaults
/// suite and files; the observer must never create a second writer for donor
/// cursors or history.
struct CodexObservabilityStorage: Equatable, Sendable {
    let root: URL

    init(applicationSupportDirectory: URL) {
        root = applicationSupportDirectory
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            .appendingPathComponent("codex-observability", isDirectory: true)
    }

    var cursors: URL { root.appendingPathComponent("cursors", isDirectory: true) }
    var history: URL { root.appendingPathComponent("history", isDirectory: true) }
    var tokenLedger: URL { root.appendingPathComponent("token-ledger", isDirectory: true) }
    var recovery: URL { root.appendingPathComponent("recovery", isDirectory: true) }
}

enum CodexObservationRootKind: String, Equatable, Sendable {
    case personal
    case planLoopManaged
}

/// A physical CODEX_HOME has independent identity even if both roots belong to
/// the same signed-in account. Paths stay local and are not presentation data.
struct CodexObservationRoot: Equatable, Sendable, Identifiable {
    let kind: CodexObservationRootKind
    let profileID: UUID?
    let url: URL

    var id: String {
        "\(kind.rawValue):\(profileID?.uuidString ?? "default"):" + url.standardizedFileURL.resolvingSymlinksInPath().path
    }
}
