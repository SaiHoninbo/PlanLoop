import Combine
import CoreFoundation
import Darwin
import Foundation

/// PlanLoop's bounded projection of the public Codex App Server account
/// rate-limit read. Timestamps are local receipt times because the protocol
/// does not provide an upstream observation timestamp.
struct DesktopCodexQuotaV2: Equatable, Sendable {
    struct Account: Equatable, Sendable {
        let displayIdentity: String?
        let observedAt: Date
        let plan: String?
    }

    struct Window: Equatable, Sendable {
        let remainingPercent: Int
        let observedAt: Date
        let resetsAt: Date
        let windowDurationMins: Int?
        let displayName: String
    }

    struct ResetCredits: Equatable, Sendable {
        let count: Int
        let observedAt: Date
        let earliestExpiry: Date?
    }

    let availability: PlanLoopCodexQuotaAvailability
    let account: Account?
    let fiveHour: Window?
    let sevenDay: Window?
    let resetCredits: ResetCredits?
    let ordinaryUsageAllowed: Bool?
    let tokenMetrics: [PlanLoopCodexTokenMetric]
    let tokenMetricsObservedAt: Date?
    let trackedSessions: [PlanLoopCodexSessionProjection]
    let observedAt: Date?

    var accountQuotaSnapshot: PlanLoopCodexQuotaSnapshot {
        guard availability == .available, let account else {
            return PlanLoopCodexQuotaSnapshot(availability: availability, observedAt: observedAt)
        }
        let selectedWindow = sevenDay ?? fiveHour
        let remainingDuration = selectedWindow.map { window -> String in
            let seconds = max(0, window.resetsAt.timeIntervalSince(account.observedAt))
            let minutes = Int(seconds / 60)
            let days = minutes / (24 * 60)
            let hours = minutes % (24 * 60) / 60
            if days > 0 { return "\(days) 天 \(hours) 小時" }
            if hours > 0 { return "\(hours) 小時 \(minutes % 60) 分鐘" }
            return "\(minutes) 分鐘"
        }
        return PlanLoopCodexQuotaSnapshot(
            availability: .available,
            observedAt: account.observedAt,
            accountDisplayIdentity: account.displayIdentity,
            plan: account.plan,
            rollingQuotaPercent: selectedWindow?.remainingPercent,
            quotaWindowLabel: selectedWindow?.displayName,
            quotaRemainingDuration: remainingDuration,
            resetAt: selectedWindow?.resetsAt,
            resetCredits: resetCredits?.count,
            resetCreditExpiry: resetCredits?.earliestExpiry,
        )
    }

    var usageProjectionSnapshot: PlanLoopCodexUsageSnapshot {
        let projectionAvailability: PlanLoopCodexUsageAvailability = switch availability {
        case .available: .available
        case .checking: .checking
        case .unavailable, .notProven: .unavailable
        }
        return PlanLoopCodexUsageSnapshot(
            availability: projectionAvailability,
            trackedSessions: trackedSessions,
            lastObservedAt: observedAt,
            tokenRateRetentionSeconds: 180,
            localTokenMetrics: tokenMetrics.isEmpty ? nil : tokenMetrics,
            localTokenMetricsLastObservedAt: tokenMetricsObservedAt,
            accountQuotaSnapshot: accountQuotaSnapshot,
        )
    }
}

enum DesktopCodexQuotaV2Error: Error, Equatable {
    case executableUnavailable
    case processLaunchFailed
    case processExited
    case responseTimedOut
    case responseTooLarge
    case malformedResponse
    case serverRejected
}

enum DesktopCodexQuotaV2Codec {
    static let maximumResponseBytes = 1_048_576

    /// Decodes the public JSON-RPC result envelopes. Unknown fields are ignored;
    /// raw payloads and credential fields are never persisted or projected.
    static func decode(
        rateLimitsResponse: Data,
        usageResponse: Data?,
        threadListResponse: Data?,
        observedAt: Date,
    ) throws -> DesktopCodexQuotaV2 {
        guard let rateLimitsResult = try resultObject(rateLimitsResponse),
              let defaultLimits = rateLimitsResult["rateLimits"] as? [String: Any]
        else { throw DesktopCodexQuotaV2Error.malformedResponse }

        let byLimit = rateLimitsResult["rateLimitsByLimitId"] as? [String: [String: Any]]
        let limits = byLimit?["codex"] ?? defaultLimits
        let primary = try window(limits["primary"], observedAt: observedAt, fallbackName: "主要額度")
        let secondary = try window(limits["secondary"], observedAt: observedAt, fallbackName: "次要額度")
        let windows = [primary, secondary].compactMap { $0 }
        let fiveHour = windows.first(where: { $0.windowDurationMins == 300 })
            ?? (primary?.windowDurationMins == nil ? primary : nil)
        let sevenDay = windows.first(where: { $0.windowDurationMins == 10_080 })
            ?? (secondary?.windowDurationMins == nil ? secondary : nil)

        let credits = try resetCredits(rateLimitsResult["rateLimitResetCredits"], observedAt: observedAt)
        let plan = string(limits["planType"]).map(planName)
        let account = DesktopCodexQuotaV2.Account(displayIdentity: nil, observedAt: observedAt, plan: plan)
        let metrics = tokenMetrics(from: usageResponse, observedAt: observedAt)
        let sessions = sessions(from: threadListResponse, observedAt: observedAt)

        return DesktopCodexQuotaV2(
            availability: .available,
            account: account,
            fiveHour: fiveHour,
            sevenDay: sevenDay,
            resetCredits: credits,
            ordinaryUsageAllowed: boolean(rateLimitsResult["ordinaryUsageAllowed"]),
            tokenMetrics: metrics,
            tokenMetricsObservedAt: metrics.isEmpty ? nil : observedAt,
            trackedSessions: sessions,
            observedAt: observedAt,
        )
    }

    private static func resultObject(_ data: Data?) throws -> [String: Any]? {
        guard let data else { return nil }
        guard data.count <= maximumResponseBytes,
              let envelope = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw DesktopCodexQuotaV2Error.malformedResponse
        }
        if envelope["error"] != nil { return nil }
        guard let result = envelope["result"] as? [String: Any] else {
            throw DesktopCodexQuotaV2Error.malformedResponse
        }
        return result
    }

    private static func window(_ value: Any?, observedAt: Date, fallbackName: String) throws -> DesktopCodexQuotaV2.Window? {
        guard let value, !(value is NSNull) else { return nil }
        guard let object = value as? [String: Any],
              let used = integer(object["usedPercent"]), (0...100).contains(used),
              let resetSeconds = number(object["resetsAt"]),
              let resetsAt = date(seconds: resetSeconds)
        else { throw DesktopCodexQuotaV2Error.malformedResponse }
        let durationValue = object["windowDurationMins"]
        let duration = integer(durationValue).flatMap { Int(exactly: $0) }
        if let durationValue, !(durationValue is NSNull), duration == nil {
            throw DesktopCodexQuotaV2Error.malformedResponse
        }
        let displayName: String
        switch duration {
        case 300: displayName = "5 小時"
        case 10_080: displayName = "7 天"
        case let value? where value >= 1_440: displayName = "\(value / 1_440) 天"
        case let value? where value >= 60: displayName = "\(value / 60) 小時"
        case let value? where value > 0: displayName = "\(value) 分鐘"
        default: displayName = fallbackName
        }
        return DesktopCodexQuotaV2.Window(
            remainingPercent: 100 - Int(used),
            observedAt: observedAt,
            resetsAt: resetsAt,
            windowDurationMins: duration,
            displayName: displayName,
        )
    }

    private static func resetCredits(_ value: Any?, observedAt: Date) throws -> DesktopCodexQuotaV2.ResetCredits? {
        guard let value, !(value is NSNull) else { return nil }
        guard let object = value as? [String: Any],
              let count = integer(object["availableCount"]), count >= 0,
              let safeCount = Int(exactly: count) else {
            throw DesktopCodexQuotaV2Error.malformedResponse
        }
        let details = object["credits"] as? [[String: Any]]
        let expiries = (details ?? []).compactMap { credit -> Date? in
            guard string(credit["status"]) == "available",
                  let seconds = number(credit["expiresAt"]) else { return nil }
            return date(seconds: seconds)
        }
        return DesktopCodexQuotaV2.ResetCredits(count: safeCount, observedAt: observedAt, earliestExpiry: expiries.min())
    }

    private static func tokenMetrics(from data: Data?, observedAt: Date) -> [PlanLoopCodexTokenMetric] {
        guard let data, let result = try? resultObject(data),
              let summary = result["summary"] as? [String: Any] else { return [] }
        var metrics: [PlanLoopCodexTokenMetric] = []
        appendMetric("帳號累計 token", integer(summary["lifetimeTokens"]), to: &metrics)
        appendMetric("帳號單日峰值", integer(summary["peakDailyTokens"]), to: &metrics)
        appendMetric("帳號最長 Turn", integer(summary["longestRunningTurnSec"]).map { "\($0 / 60)m" }, to: &metrics)
        appendMetric("帳號目前連續", integer(summary["currentStreakDays"]).map { "\($0) 天" }, to: &metrics)
        appendMetric("帳號最長連續", integer(summary["longestStreakDays"]).map { "\($0) 天" }, to: &metrics)
        if let buckets = result["dailyUsageBuckets"] as? [[String: Any]] {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.calendar = Calendar(identifier: .gregorian)
            formatter.timeZone = .current
            formatter.dateFormat = "yyyy-MM-dd"
            let today = formatter.string(from: observedAt)
            if let bucket = buckets.first(where: { string($0["startDate"]) == today }),
               let tokens = integer(bucket["tokens"]), tokens >= 0 {
                metrics.append(.init(label: "今日累積 token", value: tokens.formatted()))
            }
        }
        return metrics
    }

    private static func sessions(from data: Data?, observedAt: Date) -> [PlanLoopCodexSessionProjection] {
        guard let data, let result = try? resultObject(data),
              let rows = result["data"] as? [[String: Any]] else { return [] }
        return rows.compactMap { row in
            guard let id = string(row["id"]), !id.isEmpty,
                  let status = row["status"] as? [String: Any],
                  let statusType = string(status["type"]) else { return nil }
            let state: String
            switch statusType {
            case "active": state = "執行中"
            case "idle": state = "閒置"
            case "systemError": state = "狀態錯誤"
            default: state = "待載入"
            }
            let startedAt = number(row["createdAt"]).flatMap(date(seconds:)) ?? observedAt
            let lastObservedAt = number(row["updatedAt"]).flatMap(date(seconds:)) ?? observedAt
            // Preview text can contain a prompt. Only explicit titles are
            // projected into the HUD; raw server responses are never saved.
            return PlanLoopCodexSessionProjection(
                id: id,
                displayName: bounded(string(row["name"]), maximum: 120),
                workspaceName: nil,
                state: state,
                model: nil,
                startedAt: startedAt,
                completedAt: nil,
                lastObservedAt: lastObservedAt,
                currentTurnTokens: nil,
                tokenRate: nil,
                eta: nil,
                etaConfidence: nil,
                modelOutputSpeed: nil,
            )
        }
    }

    private static func appendMetric(_ label: String, _ value: Int64?, to metrics: inout [PlanLoopCodexTokenMetric]) {
        guard let value, value >= 0 else { return }
        metrics.append(.init(label: label, value: value.formatted()))
    }

    private static func appendMetric(_ label: String, _ value: String?, to metrics: inout [PlanLoopCodexTokenMetric]) {
        guard let value else { return }
        metrics.append(.init(label: label, value: value))
    }

    private static func planName(_ value: String) -> String {
        switch value.lowercased() {
        case "plus": "Plus"
        case "pro": "Pro"
        case "team", "business": "Team"
        case "enterprise": "Enterprise"
        case "free": "Free"
        default: value
        }
    }

    private static func string(_ value: Any?) -> String? {
        guard let value = value as? String,
              !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return value
    }

    private static func bounded(_ value: String?, maximum: Int) -> String? {
        guard let value else { return nil }
        let scalars = value.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) }
        let normalized = String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else { return nil }
        return String(normalized.prefix(maximum))
    }

    private static func integer(_ value: Any?) -> Int64? {
        guard let number = value as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let double = number.doubleValue
        guard double.isFinite, double.rounded(.towardZero) == double,
              double >= Double(Int64.min), double < Double(Int64.max) else { return nil }
        return number.int64Value
    }

    private static func number(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let result = number.doubleValue
        return result.isFinite ? result : nil
    }

    private static func boolean(_ value: Any?) -> Bool? {
        guard let number = value as? NSNumber,
              CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
        return number.boolValue
    }

    private static func date(seconds: Double) -> Date? {
        guard seconds.isFinite, seconds > 0 else { return nil }
        let value = Date(timeIntervalSince1970: seconds)
        return value.timeIntervalSince1970.isFinite ? value : nil
    }
}

protocol CodexAppServerQuotaReading: Sendable {
    func read() throws -> DesktopCodexQuotaV2
}

struct PlanLoopCodexAppServerQuotaReader: CodexAppServerQuotaReading {
    let codexExecutableURL: URL?
    let codexHomePath: String?
    let responseTimeout: TimeInterval

    init(codexExecutableURL: URL?, codexHomePath: String? = nil, responseTimeout: TimeInterval = 8) {
        self.codexExecutableURL = codexExecutableURL
        self.codexHomePath = codexHomePath
        self.responseTimeout = min(max(responseTimeout, 1), 30)
    }

    func read() throws -> DesktopCodexQuotaV2 {
        guard let codexExecutableURL, codexExecutableURL.isFileURL,
              FileManager.default.isExecutableFile(atPath: codexExecutableURL.path) else {
            throw DesktopCodexQuotaV2Error.executableUnavailable
        }
        let process = Process()
        process.executableURL = codexExecutableURL
        process.arguments = ["app-server", "--listen", "stdio://"]
        process.environment = Self.safeEnvironment(codexHomePath: codexHomePath)
        let input = Pipe()
        let output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        let processExited = DispatchSemaphore(value: 0)
        process.terminationHandler = { _ in processExited.signal() }
        do {
            try process.run()
        } catch {
            throw DesktopCodexQuotaV2Error.processLaunchFailed
        }
        defer {
            try? input.fileHandleForWriting.close()
            Self.terminateAndReap(process, exited: processExited)
            try? output.fileHandleForReading.close()
        }

        let stdin = input.fileHandleForWriting
        let stdout = output.fileHandleForReading
        try send(["method": "initialize", "id": 1, "params": [
            "clientInfo": ["name": "planloop_desktop", "title": "PlanLoop Desktop", "version": "1"],
        ]], to: stdin)
        _ = try receive(id: 1, from: stdout, process: process)
        try send(["method": "initialized", "params": [:]], to: stdin)
        try send(["method": "account/rateLimits/read", "id": 2], to: stdin)
        let rateLimits = try receive(id: 2, from: stdout, process: process)
        try send(["method": "account/usage/read", "id": 3], to: stdin)
        let usage = try? receive(id: 3, from: stdout, process: process)
        try send(["method": "thread/list", "id": 4, "params": [
            "limit": 25, "sortKey": "updated_at", "sortDirection": "desc",
            "sourceKinds": ["cli", "vscode", "appServer"],
        ]], to: stdin)
        let threads = try? receive(id: 4, from: stdout, process: process)

        let rateData = try JSONSerialization.data(withJSONObject: rateLimits, options: [.sortedKeys, .fragmentsAllowed])
        let usageData = try usage.map { try JSONSerialization.data(withJSONObject: $0, options: [.sortedKeys, .fragmentsAllowed]) }
        let threadData = try threads.map { try JSONSerialization.data(withJSONObject: $0, options: [.sortedKeys, .fragmentsAllowed]) }
        return try DesktopCodexQuotaV2Codec.decode(
            rateLimitsResponse: rateData,
            usageResponse: usageData,
            threadListResponse: threadData,
            observedAt: Date(),
        )
    }

    private static func terminateAndReap(_ process: Process, exited: DispatchSemaphore) {
        guard process.isRunning else { return }
        process.terminate()
        guard exited.wait(timeout: .now() + .milliseconds(500)) == .timedOut else { return }
        _ = Darwin.kill(process.processIdentifier, SIGKILL)
        _ = exited.wait(timeout: .now() + .seconds(1))
    }

    private static func safeEnvironment(codexHomePath: String?) -> [String: String] {
        let inherited = ProcessInfo.processInfo.environment
        var result = [
            "HOME": inherited["HOME"] ?? NSHomeDirectory(),
            "PATH": inherited["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin",
        ]
        let selectedHome = codexHomePath ?? inherited["CODEX_HOME"]
        if let selectedHome, !selectedHome.isEmpty { result["CODEX_HOME"] = selectedHome }
        for key in ["CODEX_SQLITE_HOME", "TMPDIR", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"] {
            if let value = inherited[key], !value.isEmpty { result[key] = value }
        }
        // Do not forward API-key or bearer-token environment variables. The
        // local App Server reads its saved account from CODEX_HOME.
        return result
    }

    private func send(_ message: [String: Any], to handle: FileHandle) throws {
        guard JSONSerialization.isValidJSONObject(message) else {
            throw DesktopCodexQuotaV2Error.malformedResponse
        }
        var data = try JSONSerialization.data(withJSONObject: message, options: [.sortedKeys, .withoutEscapingSlashes])
        data.append(0x0A)
        do { try handle.write(contentsOf: data) }
        catch { throw DesktopCodexQuotaV2Error.processExited }
    }

    private func receive(id expectedID: Int, from handle: FileHandle, process: Process) throws -> [String: Any] {
        let deadline = Date().addingTimeInterval(responseTimeout)
        var buffer = Data()
        let descriptor = handle.fileDescriptor
        while Date() < deadline {
            if !process.isRunning { throw DesktopCodexQuotaV2Error.processExited }
            var pollDescriptor = pollfd(fd: descriptor, events: Int16(POLLIN), revents: 0)
            let remaining = max(1, min(250, Int((deadline.timeIntervalSinceNow * 1_000).rounded(.up))))
            let ready = Darwin.poll(&pollDescriptor, 1, Int32(remaining))
            if ready < 0 {
                if errno == EINTR { continue }
                throw DesktopCodexQuotaV2Error.processExited
            }
            guard ready > 0 else { continue }
            var chunk = [UInt8](repeating: 0, count: 8_192)
            let count = chunk.withUnsafeMutableBytes { bytes -> Int in
                guard let baseAddress = bytes.baseAddress else { return -1 }
                return Darwin.read(descriptor, baseAddress, bytes.count)
            }
            if count <= 0 { throw DesktopCodexQuotaV2Error.processExited }
            buffer.append(contentsOf: chunk.prefix(count))
            guard buffer.count <= DesktopCodexQuotaV2Codec.maximumResponseBytes else {
                throw DesktopCodexQuotaV2Error.responseTooLarge
            }
            while let newline = buffer.firstIndex(of: 0x0A) {
                let line = Data(buffer[..<newline])
                buffer = Data(buffer[buffer.index(after: newline)...])
                guard !line.isEmpty else { continue }
                guard let message = try? JSONSerialization.jsonObject(with: line) as? [String: Any] else {
                    throw DesktopCodexQuotaV2Error.malformedResponse
                }
                guard Self.responseID(message["id"]) == expectedID else { continue }
                if message["error"] != nil { throw DesktopCodexQuotaV2Error.serverRejected }
                guard message["result"] is [String: Any] else {
                    throw DesktopCodexQuotaV2Error.malformedResponse
                }
                return message
            }
        }
        throw DesktopCodexQuotaV2Error.responseTimedOut
    }

    private static func responseID(_ value: Any?) -> Int? {
        guard let number = value as? NSNumber,
              CFGetTypeID(number) != CFBooleanGetTypeID(),
              number.doubleValue.rounded(.towardZero) == number.doubleValue else { return nil }
        return number.intValue
    }
}

@MainActor
final class PlanLoopCodexAppServerClient: ObservableObject, PlanLoopCodexUsageDataSource {
    enum State: Equatable, Sendable {
        case checking
        case received(DesktopCodexQuotaV2)
        case offline
        case invalidResponse
    }

    @Published private(set) var state: State = .checking
    private let reader: any CodexAppServerQuotaReading
    private let refreshInterval: TimeInterval
    private var timer: Timer?
    private var inFlight = false
    private var stopped = false

    var hasReadback: Bool {
        if case .received = state { return true }
        return false
    }

    var snapshotV2: DesktopCodexQuotaV2? {
        guard case let .received(snapshot) = state else { return nil }
        return snapshot
    }

    init(
        codexExecutableURL: URL? = BundleRuntimeLocator(bundle: .main).codexBinaryURL,
        codexHomePath: String? = nil,
        refreshInterval: TimeInterval = 60,
        automaticallyRefresh: Bool = true,
    ) {
        reader = PlanLoopCodexAppServerQuotaReader(codexExecutableURL: codexExecutableURL, codexHomePath: codexHomePath)
        self.refreshInterval = min(max(refreshInterval, 15), 300)
        if automaticallyRefresh { start() }
    }

    init(reader: any CodexAppServerQuotaReading, refreshInterval: TimeInterval = 60, automaticallyRefresh: Bool = true) {
        self.reader = reader
        self.refreshInterval = min(max(refreshInterval, 15), 300)
        if automaticallyRefresh { start() }
    }

    var accountQuotaSnapshot: PlanLoopCodexQuotaSnapshot {
        switch state {
        case .checking: PlanLoopCodexQuotaSnapshot(availability: .checking)
        case let .received(snapshot): snapshot.accountQuotaSnapshot
        case .offline: PlanLoopCodexQuotaSnapshot(availability: .unavailable)
        case .invalidResponse: .notProven
        }
    }

    var usageProjectionSnapshot: PlanLoopCodexUsageSnapshot {
        switch state {
        case .checking:
            PlanLoopCodexUsageSnapshot(availability: .checking, tokenRateRetentionSeconds: 180)
        case let .received(snapshot):
            snapshot.usageProjectionSnapshot
        case .offline, .invalidResponse:
            PlanLoopCodexUsageSnapshot(
                availability: .unavailable,
                tokenRateRetentionSeconds: 180,
                accountQuotaSnapshot: accountQuotaSnapshot,
            )
        }
    }

    func start() {
        guard !stopped, timer == nil else { return }
        Task { @MainActor [weak self] in await self?.refreshNow() }
        let timer = Timer.scheduledTimer(withTimeInterval: refreshInterval, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in await self?.refreshNow() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    func stop() {
        stopped = true
        timer?.invalidate()
        timer = nil
        state = .offline
    }

    func refreshNow() async {
        guard !stopped, !inFlight else { return }
        inFlight = true
        defer { inFlight = false }
        let reader = self.reader
        do {
            let value = try await Task.detached(priority: .utility) { try reader.read() }.value
            guard !stopped else { return }
            state = .received(value)
        } catch DesktopCodexQuotaV2Error.executableUnavailable,
                DesktopCodexQuotaV2Error.processLaunchFailed,
                DesktopCodexQuotaV2Error.processExited,
                DesktopCodexQuotaV2Error.responseTimedOut {
            guard !stopped else { return }
            state = .offline
        } catch {
            guard !stopped else { return }
            state = .invalidResponse
        }
    }
}

enum DesktopQuotaV2Presentation {
    static func fresh(_ observedAt: Date, now: Date) -> Bool {
        let age = now.timeIntervalSince(observedAt)
        return age >= 0 && age <= DesktopQuotaFreshness.maximumObservationAge
    }

    static func account(_ snapshot: DesktopCodexQuotaV2?, now: Date) -> DesktopCodexQuotaV2.Account? {
        guard let snapshot, snapshot.availability == .available,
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
}
