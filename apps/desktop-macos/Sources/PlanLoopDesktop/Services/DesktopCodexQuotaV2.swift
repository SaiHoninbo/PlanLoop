import CodexUsageStatusCore
import Combine
import Darwin
import CoreFoundation
import Foundation

/// V2 observations are supplied by the existing CodexUsageStatus process.
/// The profile ID identifies its selected source profile, not this app's
/// independently authenticated Codex account.
struct DesktopCodexQuotaV2: Codable, Equatable, Sendable {
    struct Account: Codable, Equatable, Sendable {
        let displayIdentity: String
        let observedAt: Date
        let plan: String?
    }
    struct Window: Codable, Equatable, Sendable {
        let remainingPercent: Int
        let observedAt: Date
        let resetsAt: Date
    }
    struct ResetCredits: Codable, Equatable, Sendable {
        let count: Int
        let observedAt: Date
        let earliestExpiry: Date?
    }
    let availability: CodexUsageAccountQuotaAvailability
    let sourceProfileID: UUID?
    let account: Account?
    let fiveHour: Window?
    let sevenDay: Window?
    let resetCredits: ResetCredits?
}

enum DesktopCodexQuotaV2Codec {
    private struct Response: Decodable {
        let protocolVersion: Int
        let snapshot: DesktopCodexQuotaV2
    }
    static let request = Data("{\"operation\":\"snapshot\",\"protocolVersion\":2}".utf8)

    static func decode(_ data: Data) throws -> DesktopCodexQuotaV2 {
        guard data.count <= CodexUsageAccountQuotaBridgeCodec.maximumFrameSize,
              let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(value.keys) == ["protocolVersion", "snapshot"],
              let version = value["protocolVersion"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(),
              version.intValue == 2,
              let snapshot = value["snapshot"] as? [String: Any],
              Set(snapshot.keys).isSubset(of: ["availability", "sourceProfileID", "account", "fiveHour", "sevenDay", "resetCredits"]),
              snapshot["availability"] is String,
              validObject(snapshot["account"], keys: ["displayIdentity", "observedAt", "plan"], required: ["displayIdentity", "observedAt"]),
              validObject(snapshot["fiveHour"], keys: ["remainingPercent", "observedAt", "resetsAt"], required: ["remainingPercent", "observedAt", "resetsAt"]),
              validObject(snapshot["sevenDay"], keys: ["remainingPercent", "observedAt", "resetsAt"], required: ["remainingPercent", "observedAt", "resetsAt"]),
              validObject(snapshot["resetCredits"], keys: ["count", "observedAt", "earliestExpiry"], required: ["count", "observedAt"])
        else { throw CodexUsageAccountQuotaBridgeError.invalidResponse }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        let result = try decoder.decode(Response.self, from: data).snapshot
        let hasData = result.account != nil || result.fiveHour != nil || result.sevenDay != nil || result.resetCredits != nil
        if hasData && (result.availability != .available || result.account == nil || result.sourceProfileID == nil) {
            throw CodexUsageAccountQuotaBridgeError.unsafeProjection
        }
        if let account = result.account,
           account.displayIdentity.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || account.displayIdentity.utf8.count > 320
            || !account.observedAt.timeIntervalSince1970.isFinite {
            throw CodexUsageAccountQuotaBridgeError.unsafeProjection
        }
        if let plan = result.account?.plan, plan.utf8.count > 128 { throw CodexUsageAccountQuotaBridgeError.unsafeProjection }
        for window in [result.fiveHour, result.sevenDay].compactMap({ $0 }) {
            if !(0...100).contains(window.remainingPercent) || !window.observedAt.timeIntervalSince1970.isFinite
                || !window.resetsAt.timeIntervalSince1970.isFinite { throw CodexUsageAccountQuotaBridgeError.unsafeProjection }
        }
        if let credits = result.resetCredits,
           credits.count < 0 || !credits.observedAt.timeIntervalSince1970.isFinite
            || !(credits.earliestExpiry?.timeIntervalSince1970.isFinite ?? true) {
            throw CodexUsageAccountQuotaBridgeError.unsafeProjection
        }
        return result
    }

    private static func validObject(_ value: Any?, keys: Set<String>, required: Set<String>) -> Bool {
        guard let value else { return true }
        if value is NSNull { return true }
        guard let object = value as? [String: Any] else { return false }
        let actual = Set(object.keys)
        return actual.isSubset(of: keys) && required.isSubset(of: actual)
    }
}

enum DesktopQuotaV2Presentation {
    static func fresh(_ observedAt: Date, now: Date) -> Bool {
        let age = now.timeIntervalSince(observedAt)
        return age >= 0 && age <= DesktopQuotaFreshness.maximumObservationAge
    }

    static func account(_ snapshot: DesktopCodexQuotaV2?, now: Date) -> DesktopCodexQuotaV2.Account? {
        guard let snapshot, snapshot.availability == .available, snapshot.sourceProfileID != nil,
              let account = snapshot.account, fresh(account.observedAt, now: now) else { return nil }
        return account
    }

    static func window(_ window: DesktopCodexQuotaV2.Window?, in snapshot: DesktopCodexQuotaV2?, now: Date)
        -> DesktopCodexQuotaV2.Window? {
        guard account(snapshot, now: now) != nil, let window, fresh(window.observedAt, now: now),
              window.resetsAt > now else { return nil }
        return window
    }

    static func credits(_ snapshot: DesktopCodexQuotaV2?, now: Date) -> DesktopCodexQuotaV2.ResetCredits? {
        guard account(snapshot, now: now) != nil, let credits = snapshot?.resetCredits,
              fresh(credits.observedAt, now: now), credits.earliestExpiry.map({ $0 > now }) ?? true else { return nil }
        return credits
    }

    static func legacyProjection(_ snapshot: DesktopCodexQuotaV2?, now: Date) -> CodexUsageAccountQuotaSnapshot {
        guard let account = account(snapshot, now: now) else { return .notProven }
        let weekly = window(snapshot?.sevenDay, in: snapshot, now: now)
        let hourly = window(snapshot?.fiveHour, in: snapshot, now: now)
        let selected = weekly ?? hourly
        let credits = credits(snapshot, now: now)
        let observation = [account.observedAt, selected?.observedAt, credits?.observedAt].compactMap { $0 }.min()
        let duration = selected.map { window -> String in
            let seconds = min(max(0, window.resetsAt.timeIntervalSince(now)), 10 * 365 * 24 * 60 * 60)
            let minutes = Int(seconds / 60)
            let days = minutes / (24 * 60)
            let hours = (minutes % (24 * 60)) / 60
            return days > 0 ? "\(days) 天 \(hours) 小時" : "\(hours) 小時 \(minutes % 60) 分鐘"
        }
        return .init(availability: .available, observedAt: observation, accountDisplayIdentity: account.displayIdentity,
                     plan: account.plan, rollingQuotaPercent: selected?.remainingPercent,
                     quotaWindowLabel: weekly != nil ? "7 天" : hourly != nil ? "5 小時" : nil,
                     quotaRemainingDuration: duration, resetAt: selected?.resetsAt,
                     resetCredits: credits?.count, resetCreditExpiry: credits?.earliestExpiry)
    }
}

/// The producer owns the account; this client sends only a read-only request.
@MainActor
final class DesktopCodexQuotaBridgeClient: ObservableObject, CodexUsageAccountQuotaProjectionSource,
    CodexUsageAccountQuotaProjectionLifecycle {
    enum State: Equatable, Sendable {
        case checking
        case received(DesktopCodexQuotaV2)
        case offline
        case invalidResponse
    }

    @Published private(set) var state: State = .checking
    var snapshotV2: DesktopCodexQuotaV2? {
        if case let .received(snapshot) = state { return snapshot }
        return nil
    }
    private let socketURL: URL
    private var timer: Timer?
    private var inFlight = false
    private var stopped = false

    init(socketURL: URL, automaticallyRefresh: Bool = true) {
        self.socketURL = socketURL
        if automaticallyRefresh { start() }
    }

    var accountQuotaSnapshot: CodexUsageAccountQuotaSnapshot {
        // V1's aggregate timestamp cannot establish field freshness or avoid
        // carrying values across accounts. Keep V1 support at the producer
        // for older consumers, but never promote V1 numbers as V2 evidence.
        return DesktopQuotaV2Presentation.legacyProjection(snapshotV2, now: Date())
    }

    func start() {
        guard !stopped, timer == nil else { return }
        timer = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in await self?.refreshNow() }
        }
        if let timer { RunLoop.main.add(timer, forMode: .common) }
        Task { @MainActor [weak self] in await self?.refreshNow() }
    }

    func refreshNow() async {
        guard !stopped, !inFlight else { return }
        inFlight = true
        let socket = socketURL
        let result = await Task.detached(priority: .utility) { () -> State in
            do {
                let response = try CodexUsageStatusCore.SecureUnixRequestResponseTransport.roundTrip(
                    request: DesktopCodexQuotaV2Codec.request, to: socket,
                    maximumFrameSize: CodexUsageAccountQuotaBridgeCodec.maximumFrameSize, timeout: 1
                )
                return .received(try DesktopCodexQuotaV2Codec.decode(response))
            } catch CodexUsageStatusCore.SecureUnixRequestResponseTransportError.system(let code)
                where code == ENOENT || code == ECONNREFUSED || code == ECONNRESET {
                return .offline
            } catch CodexUsageStatusCore.SecureUnixRequestResponseTransportError.timedOut {
                return .offline
            } catch {
                return .invalidResponse
            }
        }.value
        inFlight = false
        guard !stopped else { return }
        if state != result { state = result }
    }

    func stop() {
        stopped = true
        timer?.invalidate()
        timer = nil
        state = .offline
    }
}
