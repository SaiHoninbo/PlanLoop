import AppKit
import ApplicationServices
import Combine
import CoreGraphics
import Foundation

// PlanLoop-owned projections. These types intentionally contain only display
// data and locally observed timestamps; they never carry account credentials.
enum PlanLoopCodexQuotaAvailability: String, Codable, Equatable, Sendable {
    case available
    case checking
    case unavailable
    case notProven
}

struct PlanLoopCodexQuotaSnapshot: Equatable, Sendable {
    let availability: PlanLoopCodexQuotaAvailability
    let observedAt: Date?
    let accountDisplayIdentity: String?
    let plan: String?
    let appVersion: String?
    let rollingQuotaPercent: Int?
    let quotaWindowLabel: String?
    let quotaRemainingDuration: String?
    let resetAt: Date?
    let resetCredits: Int?
    let resetCreditExpiry: Date?

    init(
        availability: PlanLoopCodexQuotaAvailability,
        observedAt: Date? = nil,
        accountDisplayIdentity: String? = nil,
        plan: String? = nil,
        appVersion: String? = nil,
        rollingQuotaPercent: Int? = nil,
        quotaWindowLabel: String? = nil,
        quotaRemainingDuration: String? = nil,
        resetAt: Date? = nil,
        resetCredits: Int? = nil,
        resetCreditExpiry: Date? = nil,
    ) {
        self.availability = availability
        self.observedAt = observedAt
        self.accountDisplayIdentity = accountDisplayIdentity
        self.plan = plan
        self.appVersion = appVersion
        self.rollingQuotaPercent = rollingQuotaPercent
        self.quotaWindowLabel = quotaWindowLabel
        self.quotaRemainingDuration = quotaRemainingDuration
        self.resetAt = resetAt
        self.resetCredits = resetCredits
        self.resetCreditExpiry = resetCreditExpiry
    }

    static let notProven = Self(availability: .notProven)
}

@MainActor
protocol PlanLoopCodexQuotaProjectionSource: AnyObject {
    var accountQuotaSnapshot: PlanLoopCodexQuotaSnapshot { get }
}

@MainActor
protocol PlanLoopCodexQuotaProjectionLifecycle: AnyObject {
    func start()
    func stop()
}

/// The single PlanLoop-owned read surface for the native App Server adapter.
/// Token metrics, session projections and quota share one observation epoch.
@MainActor
protocol PlanLoopCodexUsageDataSource: PlanLoopCodexQuotaProjectionSource,
    PlanLoopCodexQuotaProjectionLifecycle {
    var usageProjectionSnapshot: PlanLoopCodexUsageSnapshot { get }
}

enum PlanLoopCodexUsageAvailability: Equatable, Sendable {
    case checking
    case available
    case unavailable
}

struct PlanLoopCodexTokenMetric: Equatable, Sendable {
    let label: String
    let value: String
}

struct PlanLoopCodexSessionProjection: Equatable, Identifiable, Sendable {
    let id: String
    let displayName: String?
    let workspaceName: String?
    let state: String
    let model: String?
    let startedAt: Date
    let completedAt: Date?
    let lastObservedAt: Date
    let currentTurnTokens: Int64?
    let tokenRate: String?
    let eta: String?
    let etaConfidence: String?
    let modelOutputSpeed: String?

    init(
        id: String = UUID().uuidString.lowercased(),
        displayName: String?,
        workspaceName: String?,
        state: String,
        model: String?,
        startedAt: Date,
        completedAt: Date? = nil,
        lastObservedAt: Date,
        currentTurnTokens: Int64?,
        tokenRate: String?,
        eta: String?,
        etaConfidence: String? = nil,
        modelOutputSpeed: String? = nil,
    ) {
        self.id = id
        self.displayName = displayName
        self.workspaceName = workspaceName
        self.state = state
        self.model = model
        self.startedAt = startedAt
        self.completedAt = completedAt
        self.lastObservedAt = lastObservedAt
        self.currentTurnTokens = currentTurnTokens
        self.tokenRate = tokenRate
        self.eta = eta
        self.etaConfidence = etaConfidence
        self.modelOutputSpeed = modelOutputSpeed
    }
}

struct PlanLoopCodexUsageSnapshot: Equatable, Sendable {
    let availability: PlanLoopCodexUsageAvailability
    let trackedSessions: [PlanLoopCodexSessionProjection]
    let lastObservedAt: Date?
    let tokenRateRetentionSeconds: Int
    let localTokenMetrics: [PlanLoopCodexTokenMetric]?
    let localTokenMetricsLastObservedAt: Date?
    let accountQuotaSnapshot: PlanLoopCodexQuotaSnapshot

    init(
        availability: PlanLoopCodexUsageAvailability,
        trackedSessions: [PlanLoopCodexSessionProjection] = [],
        lastObservedAt: Date? = nil,
        tokenRateRetentionSeconds: Int,
        localTokenMetrics: [PlanLoopCodexTokenMetric]? = nil,
        localTokenMetricsLastObservedAt: Date? = nil,
        accountQuotaSnapshot: PlanLoopCodexQuotaSnapshot = .notProven,
    ) {
        self.availability = availability
        self.trackedSessions = trackedSessions
        self.lastObservedAt = lastObservedAt
        self.tokenRateRetentionSeconds = max(0, tokenRateRetentionSeconds)
        self.localTokenMetrics = localTokenMetrics
        self.localTokenMetricsLastObservedAt = localTokenMetricsLastObservedAt
        self.accountQuotaSnapshot = accountQuotaSnapshot
    }
}

/// PlanLoop's presentation owner for data supplied by its native Codex App
/// Server adapter. It contains no App Server credentials and does not launch a
/// second product process.
@MainActor
final class PlanLoopCodexUsageProjectionProvider: ObservableObject {
    @Published private(set) var snapshot = PlanLoopCodexUsageSnapshot(
        availability: .checking,
        tokenRateRetentionSeconds: 180,
    )

    private let source: (any PlanLoopCodexUsageDataSource)?
    private let quotaSource: (any PlanLoopCodexQuotaProjectionSource)?
    private let pollInterval: TimeInterval
    private var timer: Timer?
    private var isStopped = false
    private var dismissedSessionIDs = Set<String>()

    init(
        source: any PlanLoopCodexUsageDataSource,
        refreshInterval: TimeInterval = 3,
        startsAutomatically: Bool = true,
    ) {
        self.source = source
        self.quotaSource = source
        self.pollInterval = min(max(refreshInterval, 1), 60)
        if startsAutomatically { start() }
    }

    func start() {
        guard !isStopped, timer == nil else { return }
        source?.start()
        if source == nil, let lifecycle = quotaSource as? any PlanLoopCodexQuotaProjectionLifecycle {
            lifecycle.start()
        }
        refreshNow()
        let timer = Timer.scheduledTimer(withTimeInterval: pollInterval, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in self?.refreshNow() }
        }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    func stop() {
        isStopped = true
        timer?.invalidate()
        timer = nil
        source?.stop()
        if source == nil, let lifecycle = quotaSource as? any PlanLoopCodexQuotaProjectionLifecycle {
            lifecycle.stop()
        }
    }

    func dismissTrackedSession(id: String) {
        guard !id.isEmpty else { return }
        dismissedSessionIDs.insert(id)
        snapshot = PlanLoopCodexUsageSnapshot(
            availability: snapshot.availability,
            trackedSessions: snapshot.trackedSessions.filter { $0.id != id },
            lastObservedAt: snapshot.lastObservedAt,
            tokenRateRetentionSeconds: snapshot.tokenRateRetentionSeconds,
            localTokenMetrics: snapshot.localTokenMetrics,
            localTokenMetricsLastObservedAt: snapshot.localTokenMetricsLastObservedAt,
            accountQuotaSnapshot: quotaSource?.accountQuotaSnapshot ?? snapshot.accountQuotaSnapshot,
        )
    }

    private func refreshNow() {
        guard !isStopped else { return }
        if let source {
            var next = source.usageProjectionSnapshot
            if !dismissedSessionIDs.isEmpty {
                next = PlanLoopCodexUsageSnapshot(
                    availability: next.availability,
                    trackedSessions: next.trackedSessions.filter { !dismissedSessionIDs.contains($0.id) },
                    lastObservedAt: next.lastObservedAt,
                    tokenRateRetentionSeconds: next.tokenRateRetentionSeconds,
                    localTokenMetrics: next.localTokenMetrics,
                    localTokenMetricsLastObservedAt: next.localTokenMetricsLastObservedAt,
                    accountQuotaSnapshot: next.accountQuotaSnapshot,
                )
            }
            if next != snapshot { snapshot = next }
            return
        }

        let quota = quotaSource?.accountQuotaSnapshot ?? .notProven
        let availability: PlanLoopCodexUsageAvailability = switch quota.availability {
        case .checking: .checking
        case .available: .available
        case .unavailable, .notProven: .unavailable
        }
        let next = PlanLoopCodexUsageSnapshot(
            availability: availability,
            trackedSessions: [],
            lastObservedAt: quota.observedAt,
            tokenRateRetentionSeconds: 180,
            accountQuotaSnapshot: quota,
        )
        if next != snapshot { snapshot = next }
    }

    static func resolvedObservationRoot(
        fileManager: FileManager = .default,
        environment: [String: String] = ProcessInfo.processInfo.environment,
        customRootURL: URL? = nil,
    ) -> URL {
        let candidate: URL
        if let customRootURL {
            candidate = customRootURL
        } else if let configured = environment["CODEX_HOME"], !configured.isEmpty {
            candidate = URL(fileURLWithPath: configured, isDirectory: true)
        } else {
            candidate = fileManager.homeDirectoryForCurrentUser.appendingPathComponent(".codex", isDirectory: true)
        }
        return candidate.standardizedFileURL.resolvingSymlinksInPath()
    }
}

enum PlanLoopHUDKeyAction: String, CaseIterable {
    case paste
    case pasteAndSubmit

    var title: String {
        switch self {
        case .paste: "Paste clipboard"
        case .pasteAndSubmit: "Paste and submit"
        }
    }

    var systemImage: String {
        switch self {
        case .paste: "doc.on.clipboard"
        case .pasteAndSubmit: "paperplane.fill"
        }
    }
}

/// Minimal native accessibility-gated key routing for PlanLoop's existing
/// HUD composer. It only targets the caller-specified Codex process and never
/// places credentials or hidden prompt content in the event stream.
@MainActor
enum PlanLoopHUDKeyRouter {
    static func perform(_ action: PlanLoopHUDKeyAction, processID: pid_t, completion: @escaping (Bool) -> Void) {
        guard isTrustedForegroundCodex(processID: processID) else {
            completion(false)
            return
        }
        let pasteCompleted = postKey(virtualKey: 9, command: true, processID: processID)
        guard pasteCompleted else { completion(false); return }
        guard action == .pasteAndSubmit else { completion(true); return }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 50_000_000)
            guard isTrustedForegroundCodex(processID: processID) else { completion(false); return }
            completion(postKey(virtualKey: 36, command: false, processID: processID))
        }
    }

    private static func isTrustedForegroundCodex(processID: pid_t) -> Bool {
        processID > 0 && AXIsProcessTrusted()
            && NSRunningApplication(processIdentifier: processID)?.bundleIdentifier
                == PlanLoopHUDVisibilityPolicy.nativeCodexBundleIdentifier
            && NSWorkspace.shared.frontmostApplication?.processIdentifier == processID
    }

    private static func postKey(virtualKey: CGKeyCode, command: Bool, processID: pid_t) -> Bool {
        guard let source = CGEventSource(stateID: .hidSystemState),
              let down = CGEvent(keyboardEventSource: source, virtualKey: virtualKey, keyDown: true),
              let up = CGEvent(keyboardEventSource: source, virtualKey: virtualKey, keyDown: false) else { return false }
        if command {
            down.flags = .maskCommand
            up.flags = .maskCommand
        }
        down.postToPid(processID)
        up.postToPid(processID)
        return true
    }
}
