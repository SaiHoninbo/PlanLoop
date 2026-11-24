import Foundation

/// Core projects the daily and peak metrics from this ledger. The pinned
/// version keeps the lifetime total internal, so read that persisted field
/// and keep it paired with the ledger observation displayed by Core.
struct PlanLoopHUDLedgerTotal: Decodable, Equatable, Sendable {
    let totalObservedTokens: Int64
    let lastObservedAt: Date

    static func productionURL(fileManager: FileManager = .default) -> URL {
        let support = fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support")
        return support.appendingPathComponent("com.openai.codex-usage-status/local-token-usage-ledger.json")
    }

    static func read(_ url: URL, matching observedAt: Date) -> Self? {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        guard let data = try? Data(contentsOf: url),
              let total = try? decoder.decode(Self.self, from: data),
              total.totalObservedTokens >= 0, total.lastObservedAt == observedAt else { return nil }
        return total
    }
}
