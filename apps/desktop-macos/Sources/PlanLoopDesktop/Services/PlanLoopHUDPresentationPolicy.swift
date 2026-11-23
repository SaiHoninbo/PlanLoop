import CoreGraphics
import CodexUsageStatusCore
import Foundation

enum PlanLoopHUDFocus: Equatable {
    case codex
    case otherApplication
    case unknown
}

enum PlanLoopHUDPosition: Equatable {
    case positioned
    case retainedExistingPosition
    case unavailable
}

enum PlanLoopHUDVisibilityDecision: Equatable {
    case hideImmediately
    case show
    case retainPanel
    case keepHidden
    case pendingHide
}

struct PlanLoopHUDWindowCandidate {
    let ownerPID: Int32
    let layer: Int
    let alpha: Double
    let frame: CGRect
}

enum PlanLoopHUDWindowSelection {
    /// Quartz supplies on-screen windows in front-to-back order. Only use a
    /// normal, visible window owned by the already-focused Codex process;
    /// this geometry alone never identifies an individual chat.
    static func frontmostCodexWindow(
        in windows: [PlanLoopHUDWindowCandidate],
        ownerPID: Int32,
    ) -> CGRect? {
        windows.first { window in
            let frame = window.frame
            return window.ownerPID == ownerPID
                && window.layer == 0
                && window.alpha.isFinite && window.alpha > 0
                && frame.origin.x.isFinite && frame.origin.y.isFinite
                && frame.width.isFinite && frame.height.isFinite
                && frame.width >= PlanLoopHUDLayout.minimumFollowWidth
                && frame.height >= PlanLoopHUDLayout.minimumFollowHeight
        }?.frame
    }
}

enum DesktopHUDPosition: String, CaseIterable, Sendable {
    case bottomRight
    case bottomLeft
    case topRight
    case topLeft

    var title: String {
        switch self {
        case .bottomRight: return "右下角"
        case .bottomLeft: return "左下角"
        case .topRight: return "右上角"
        case .topLeft: return "左上角"
        }
    }
}

enum PlanLoopHUDScale: Int, CaseIterable {
    case smallest = 64
    case extraSmall = 72
    case small = 80
    case compact = 90
    case standard = 100
    case large = 115
    case largest = 130

    var factor: CGFloat { CGFloat(rawValue) / 100 }
    var title: String { "\(rawValue)%" }
}

struct PlanLoopHUDLayout: Equatable {
    static let standardWidth: CGFloat = 416
    static let inset: CGFloat = 18
    static let minimumFollowWidth = standardWidth * PlanLoopHUDScale.smallest.factor + inset * 2
    static let minimumFollowHeight: CGFloat = 300
    static let initial = Self(width: standardWidth, maximumHeight: 640, followsWindow: false)

    let width: CGFloat
    let maximumHeight: CGFloat
    let followsWindow: Bool

    var factor: CGFloat { width / Self.standardWidth }

    static func resolve(scale: PlanLoopHUDScale, screen: CGRect, window: CGRect?) -> Self? {
        let visibleWindow = window?.intersection(screen)
        let followsWindow = visibleWindow.map {
            !$0.isNull && $0.width >= minimumFollowWidth && $0.height >= minimumFollowHeight
        } ?? false
        let bounds = followsWindow ? (visibleWindow ?? screen) : screen
        let width = min(standardWidth * scale.factor, bounds.width - inset * 2)
        let height = bounds.height - inset * 2
        guard width >= 200, height >= 160 else { return nil }
        return Self(width: width, maximumHeight: height, followsWindow: followsWindow)
    }
}

enum PlanLoopHUDVisibilityPolicy {
    static let nativeCodexBundleIdentifier = "com.openai.codex"

    static func focus(bundleIdentifier: String?) -> PlanLoopHUDFocus {
        guard let bundleIdentifier = bundleIdentifier?.trimmingCharacters(in: .whitespacesAndNewlines),
              !bundleIdentifier.isEmpty else {
            return .unknown
        }
        return bundleIdentifier.caseInsensitiveCompare(nativeCodexBundleIdentifier) == .orderedSame
            ? .codex
            : .otherApplication
    }

    static func visibilityDecision(
        enabled: Bool,
        focus: PlanLoopHUDFocus,
        panelIsVisible: Bool,
        position: PlanLoopHUDPosition
    ) -> PlanLoopHUDVisibilityDecision {
        guard enabled else { return .hideImmediately }

        switch focus {
        case .unknown:
            return panelIsVisible ? .hideImmediately : .keepHidden
        case .otherApplication:
            return panelIsVisible ? .pendingHide : .keepHidden
        case .codex:
            switch position {
            case .positioned:
                return .show
            case .retainedExistingPosition:
                return .retainPanel
            case .unavailable:
                return panelIsVisible ? .hideImmediately : .keepHidden
            }
        }
    }

    static func focusLossDecision(
        focus: PlanLoopHUDFocus,
        panelIsVisible: Bool,
        elapsedFocusLoss: TimeInterval,
        grace: TimeInterval
    ) -> PlanLoopHUDVisibilityDecision {
        switch focus {
        case .codex:
            return panelIsVisible ? .retainPanel : .keepHidden
        case .unknown:
            return panelIsVisible ? .hideImmediately : .keepHidden
        case .otherApplication:
            guard panelIsVisible else { return .keepHidden }
            return elapsedFocusLoss >= grace ? .hideImmediately : .pendingHide
        }
    }

    static func shouldApplyScheduledHide(
        scheduledGeneration: UInt64,
        currentGeneration: UInt64
    ) -> Bool {
        scheduledGeneration == currentGeneration
    }
}

enum PlanLoopHUDGeometryPolicy {
    static func initialOrigin(
        panelSize: CGSize,
        visibleFrame: CGRect,
        placement: DesktopHUDPosition = .bottomRight,
        codexWindowFrame: CGRect? = nil,
        inset: CGFloat = 18
    ) -> CGPoint? {
        guard panelSize.width > 0,
              panelSize.height > 0,
              visibleFrame.width >= panelSize.width + inset * 2,
              visibleFrame.height >= panelSize.height + inset * 2 else {
            return nil
        }

        // Prefer the visible part of the actual focused Codex window when it
        // can contain the panel. Otherwise use the screen's visible frame.
        // Never associate this geometry with a particular Chat or session.
        let intersection = codexWindowFrame.map { $0.intersection(visibleFrame) }
        let anchor: CGRect
        if let intersection,
           !intersection.isNull,
           intersection.width >= panelSize.width + inset * 2,
           intersection.height >= panelSize.height + inset * 2 {
            anchor = intersection
        } else {
            anchor = visibleFrame
        }
        let x = placement == .bottomRight || placement == .topRight
            ? anchor.maxX - panelSize.width - inset
            : anchor.minX + inset
        let y = placement == .topRight || placement == .topLeft
            ? anchor.maxY - panelSize.height - inset
            : anchor.minY + inset
        return CGPoint(x: x, y: y)
    }

    /// Preserve the selected horizontal and vertical anchor when content grows
    /// or the user resizes the panel.
    static func resizedOrigin(
        previousFrame: CGRect,
        newSize: CGSize,
        placement: DesktopHUDPosition = .bottomRight
    ) -> CGPoint? {
        guard previousFrame.width > 0,
              previousFrame.height > 0,
              newSize.width > 0,
              newSize.height > 0 else {
            return nil
        }

        let x = placement == .bottomRight || placement == .topRight
            ? previousFrame.maxX - newSize.width : previousFrame.minX
        let y = placement == .topRight || placement == .topLeft
            ? previousFrame.maxY - newSize.height : previousFrame.minY
        return CGPoint(x: x, y: y)
    }

    static func clampedOrigin(_ origin: CGPoint, panelSize: CGSize, visibleFrame: CGRect) -> CGPoint {
        CGPoint(
            x: min(max(origin.x, visibleFrame.minX), max(visibleFrame.minX, visibleFrame.maxX - panelSize.width)),
            y: min(max(origin.y, visibleFrame.minY), max(visibleFrame.minY, visibleFrame.maxY - panelSize.height))
        )
    }

    /// Accessibility window positions use Quartz's top-down coordinates;
    /// AppKit panel positions use the primary screen's bottom-up coordinates.
    static func appKitFrame(quartzFrame: CGRect, primaryScreenFrame: CGRect) -> CGRect? {
        guard quartzFrame.width > 0, quartzFrame.height > 0,
              primaryScreenFrame.width > 0, primaryScreenFrame.height > 0,
              [quartzFrame.minX, quartzFrame.minY, quartzFrame.width, quartzFrame.height,
               primaryScreenFrame.minY, primaryScreenFrame.height].allSatisfy(\.isFinite) else {
            return nil
        }
        return CGRect(
            x: quartzFrame.minX,
            y: primaryScreenFrame.maxY - quartzFrame.maxY,
            width: quartzFrame.width,
            height: quartzFrame.height,
        )
    }
}

enum PlanLoopHUDEvidence<Value: Equatable & Sendable>: Equatable, Sendable {
    case available(value: Value, observedAt: Date?)
    case sourceUnavailable(lastObservation: String?)
    case notProven

    var displayText: String {
        switch self {
        case .available(let value, _):
            return String(describing: value)
        case .sourceUnavailable(let lastObservation):
            guard let lastObservation, !lastObservation.isEmpty else { return "Unavailable" }
            return "Unavailable · Last observed: \(lastObservation)"
        case .notProven:
            return "Not proven"
        }
    }
}

struct PlanLoopHUDSessionCardProjection: Equatable, Identifiable, Sendable {
    let id: String
    let observedAt: Date
    let completedAt: Date?
    let workspace: PlanLoopHUDEvidence<String>
    let title: PlanLoopHUDEvidence<String>
    let state: PlanLoopHUDEvidence<String>
    let model: PlanLoopHUDEvidence<String>
    let elapsed: PlanLoopHUDEvidence<String>
    let currentTurnTokens: PlanLoopHUDEvidence<String>
    let tokenRate: PlanLoopHUDEvidence<String>
    let eta: PlanLoopHUDEvidence<String>
    let etaConfidence: PlanLoopHUDEvidence<String>
    let outputSpeed: PlanLoopHUDEvidence<String>

    init(_ session: CodexUsageSessionProjection, now: Date) {
        let observedAt = session.lastObservedAt
        id = session.id
        self.observedAt = observedAt
        completedAt = session.completedAt
        workspace = Self.evidence(session.workspaceName, observedAt: observedAt)
        title = Self.evidence(session.displayName, observedAt: observedAt)
        state = Self.evidence(session.state, observedAt: observedAt)
        model = Self.evidence(session.model, observedAt: observedAt)
        elapsed = .available(
            value: PlanLoopHUDUsageProjection.elapsedText(from: session.startedAt, to: session.completedAt ?? now),
            observedAt: observedAt,
        )
        currentTurnTokens = session.currentTurnTokens.map {
            .available(value: String($0), observedAt: observedAt)
        } ?? .notProven
        tokenRate = Self.evidence(session.tokenRate, observedAt: observedAt)
        eta = Self.evidence(session.eta, observedAt: observedAt)
        etaConfidence = Self.evidence(session.etaConfidence, observedAt: observedAt)
        outputSpeed = Self.evidence(session.modelOutputSpeed, observedAt: observedAt)
    }

    func hasCurrentEstimate(source: CodexUsageProjectionAvailability, retention: Int, now: Date) -> Bool {
        let age = now.timeIntervalSince(observedAt)
        return source == .available && completedAt == nil && age >= 0 && age <= Double(retention)
    }

    private static func evidence(_ value: String?, observedAt: Date) -> PlanLoopHUDEvidence<String> {
        guard let value, !value.isEmpty else { return .notProven }
        return .available(value: value, observedAt: observedAt)
    }
}

struct PlanLoopHUDSessionDiagnosticsPresentation: Equatable, Sendable {
    let tokenRateText: String
    let etaText: String
    let outputSpeedText: String

    static func resolve(
        session: PlanLoopHUDSessionCardProjection,
        source: CodexUsageProjectionAvailability,
        retention: Int,
        now: Date
    ) -> Self {
        let age = now.timeIntervalSince(session.observedAt)
        let observationIsCurrent = source == .available && age >= 0 && age <= Double(retention)
        let tokenRate = observationIsCurrent ? value(session.tokenRate) ?? "—" : "—"
        let outputSpeed = observationIsCurrent ? value(session.outputSpeed) ?? "—" : "—"

        let eta: String
        if session.completedAt != nil {
            eta = "ETA —"
        } else if session.hasCurrentEstimate(source: source, retention: retention, now: now) {
            let remaining = value(session.eta).flatMap(Self.remainingEstimate)
            let confidence = value(session.etaConfidence) ?? "信心：—"
            eta = "\(remaining ?? "ETA —") · \(confidence)"
        } else {
            eta = "ETA — · 信心：—"
        }

        return Self(tokenRateText: tokenRate, etaText: eta, outputSpeedText: outputSpeed)
    }

    private static func value(_ evidence: PlanLoopHUDEvidence<String>) -> String? {
        guard case .available(let value, _) = evidence else { return nil }
        return value
    }

    private static func remainingEstimate(_ accessibilitySummary: String) -> String? {
        accessibilitySummary
            .components(separatedBy: "；")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first(where: { $0.hasPrefix("預估剩餘 ") || $0.hasPrefix("剩餘時間：") })
    }
}

struct PlanLoopHUDUsageProjection: Equatable, Sendable {
    let sourceAvailability: CodexUsageProjectionAvailability
    let sessions: [PlanLoopHUDSessionCardProjection]
    let lastObservedAt: Date?
    let tokenRateRetentionSeconds: Int
    let account: PlanLoopHUDEvidence<String>
    let plan: PlanLoopHUDEvidence<String>
    let appVersion: PlanLoopHUDEvidence<String>
    let rollingQuota: PlanLoopHUDEvidence<String>
    let quotaWindowLabel: PlanLoopHUDEvidence<String>
    let quotaRemaining: PlanLoopHUDEvidence<String>
    let quotaReset: PlanLoopHUDEvidence<String>
    let resetTickets: PlanLoopHUDEvidence<String>
    let resetCreditExpiry: PlanLoopHUDEvidence<String>
    let accountQuotaAvailability: CodexUsageAccountQuotaAvailability
    let accountQuotaObservedAt: Date?
    let activeSessions: PlanLoopHUDEvidence<String>
    let model: PlanLoopHUDEvidence<String>
    let elapsed: PlanLoopHUDEvidence<String>
    let currentTurnTokens: PlanLoopHUDEvidence<String>
    let tokenRate: PlanLoopHUDEvidence<String>
    let eta: PlanLoopHUDEvidence<String>
    let dailyObservedTokens: PlanLoopHUDEvidence<String>
    let dailyPeakTokens: PlanLoopHUDEvidence<String>
    let longestTurn: PlanLoopHUDEvidence<String>
    let currentStreak: PlanLoopHUDEvidence<String>
    let longestStreak: PlanLoopHUDEvidence<String>
    let tokenRateRetention: PlanLoopHUDEvidence<String>

    static func project(
        _ snapshot: CodexUsageProjectionSnapshot,
        now: Date = Date()
    ) -> PlanLoopHUDUsageProjection {
        let sessionCards = snapshot.trackedSessions.map {
            PlanLoopHUDSessionCardProjection($0, now: now)
        }
        let lastObservation = snapshot.lastObservedAt.map {
            ISO8601DateFormatter().string(from: $0)
        }
        let notProven: PlanLoopHUDEvidence<String> = .notProven
        let unavailable: PlanLoopHUDEvidence<String> = .sourceUnavailable(lastObservation: lastObservation)
        let sessions = snapshot.trackedSessions
        let observedAt = snapshot.lastObservedAt
        let accountQuota = snapshot.accountQuotaSnapshot
        let accountQuotaObservedAt = accountQuota.observedAt
        let accountQuotaLastObservation = accountQuotaObservedAt.map {
            ISO8601DateFormatter().string(from: $0)
        }
        let accountQuotaUnavailable: PlanLoopHUDEvidence<String> = .sourceUnavailable(
            lastObservation: accountQuotaLastObservation
        )
        let quotaFresh = DesktopQuotaFreshness.isFresh(accountQuota, now: now)
        func projectAccountQuotaValue(_ value: String?) -> PlanLoopHUDEvidence<String> {
            switch accountQuota.availability {
            case .available:
                guard quotaFresh else { return accountQuotaUnavailable }
                guard let value, !value.isEmpty else { return .notProven }
                return .available(value: value, observedAt: accountQuotaObservedAt)
            case .unavailable:
                return accountQuotaUnavailable
            case .checking, .notProven:
                return .notProven
            }
        }
        func dateValue(_ date: Date?) -> String? {
            date.map { ISO8601DateFormatter().string(from: $0) }
        }
        let resetCreditSummary: String? = accountQuota.resetCredits.map { count in
            let countText = "\(count)"
            guard let expiry = dateValue(accountQuota.resetCreditExpiry) else { return countText }
            return "\(countText) · \(expiry)"
        }
        let quotaBeforeReset = accountQuota.resetAt.map { $0 > now } ?? true
        let creditsBeforeExpiry = accountQuota.resetCreditExpiry.map { $0 > now } ?? true
        let sessionNames = sessions.map(sessionName)
        let sessionSummary = sessions.isEmpty ? "0" : "\(sessions.count) · \(sessionNames.joined(separator: ", "))"
        let sessionSetEvidence: PlanLoopHUDEvidence<String> = switch snapshot.availability {
        case .checking: .notProven
        case .unavailable: unavailable
        case .available: .available(value: sessionSummary, observedAt: observedAt)
        }
        let models = Array(Set(sessions.compactMap(\.model))).sorted()
        let knownTokens = sessions.compactMap { session -> String? in
            guard let tokens = session.currentTurnTokens else { return nil }
            return "\(sessionName(session)): \(tokens)"
        }
        let unknownTokenCount = sessions.count - knownTokens.count
        let tokenSummary: PlanLoopHUDEvidence<String>
        if knownTokens.isEmpty {
            tokenSummary = snapshot.availability == .unavailable ? unavailable : notProven
        } else {
            let missing = unknownTokenCount > 0 ? " · \(unknownTokenCount) not proven" : ""
            tokenSummary = .available(value: knownTokens.joined(separator: ", ") + missing, observedAt: observedAt)
        }
        let rateValues = sessions.compactMap { session in session.tokenRate.map { "\(sessionName(session)): \($0)" } }
        let etaValues = sessions.compactMap { session in
            session.eta.map { eta in
                let confidence = session.etaConfidence.map { " · \($0)" } ?? ""
                return "\(sessionName(session)): \(eta)\(confidence)"
            }
        }
        let elapsedValues = sessions.map { session in
            "\(sessionName(session)): \(elapsedText(from: session.startedAt, to: session.completedAt ?? now))"
        }
        let localMetricsObservedAt = snapshot.localTokenMetricsLastObservedAt
        let localMetricsLastObservation = (localMetricsObservedAt ?? snapshot.lastObservedAt)
            .map { ISO8601DateFormatter().string(from: $0) }
        let tokenRateRetention = snapshot.availability == .unavailable
            ? unavailable
            : .available(value: "\(snapshot.tokenRateRetentionSeconds)s", observedAt: observedAt)

        return PlanLoopHUDUsageProjection(
            sourceAvailability: snapshot.availability,
            sessions: sessionCards,
            lastObservedAt: snapshot.lastObservedAt,
            tokenRateRetentionSeconds: snapshot.tokenRateRetentionSeconds,
            account: projectAccountQuotaValue(accountQuota.accountDisplayIdentity),
            plan: projectAccountQuotaValue(accountQuota.plan),
            appVersion: projectAccountQuotaValue(accountQuota.appVersion),
            rollingQuota: quotaBeforeReset ? projectAccountQuotaValue(accountQuota.rollingQuotaPercent.map { "\($0)%" }) : accountQuotaUnavailable,
            quotaWindowLabel: projectAccountQuotaValue(accountQuota.quotaWindowLabel),
            quotaRemaining: quotaBeforeReset ? projectAccountQuotaValue(accountQuota.quotaRemainingDuration) : accountQuotaUnavailable,
            quotaReset: quotaBeforeReset ? projectAccountQuotaValue(dateValue(accountQuota.resetAt)) : accountQuotaUnavailable,
            resetTickets: creditsBeforeExpiry ? projectAccountQuotaValue(resetCreditSummary) : accountQuotaUnavailable,
            resetCreditExpiry: creditsBeforeExpiry ? projectAccountQuotaValue(dateValue(accountQuota.resetCreditExpiry)) : accountQuotaUnavailable,
            accountQuotaAvailability: accountQuota.availability == .available && !quotaFresh ? .unavailable : accountQuota.availability,
            accountQuotaObservedAt: accountQuotaObservedAt,
            activeSessions: sessionSetEvidence,
            model: models.isEmpty ? (snapshot.availability == .unavailable ? unavailable : notProven)
                : .available(value: models.joined(separator: ", "), observedAt: observedAt),
            elapsed: elapsedValues.isEmpty ? (snapshot.availability == .unavailable ? unavailable : notProven)
                : .available(value: elapsedValues.joined(separator: " · "), observedAt: observedAt),
            currentTurnTokens: tokenSummary,
            tokenRate: rateValues.isEmpty ? (snapshot.availability == .unavailable ? unavailable : notProven)
                : .available(value: rateValues.joined(separator: " · "), observedAt: observedAt),
            eta: etaValues.isEmpty ? (snapshot.availability == .unavailable ? unavailable : notProven)
                : .available(value: etaValues.joined(separator: " · "), observedAt: observedAt),
            dailyObservedTokens: localMetric("今日累積 token", snapshot: snapshot, lastObservation: localMetricsLastObservation),
            dailyPeakTokens: localMetric("本機單日峰值", snapshot: snapshot, lastObservation: localMetricsLastObservation),
            longestTurn: localMetric("本機最長 Turn", snapshot: snapshot, lastObservation: localMetricsLastObservation),
            currentStreak: localMetric("本機目前連續", snapshot: snapshot, lastObservation: localMetricsLastObservation),
            longestStreak: localMetric("本機最長連續", snapshot: snapshot, lastObservation: localMetricsLastObservation),
            tokenRateRetention: tokenRateRetention,
        )
    }

    private static func sessionName(_ session: CodexUsageSessionProjection) -> String {
        session.displayName ?? session.workspaceName ?? "Chat"
    }

    private static func localMetric(
        _ label: String,
        snapshot: CodexUsageProjectionSnapshot,
        lastObservation: String?
    ) -> PlanLoopHUDEvidence<String> {
        guard let metric = snapshot.localTokenMetrics?.first(where: { $0.label == label }) else {
            return snapshot.availability == .unavailable
                ? .sourceUnavailable(lastObservation: lastObservation)
                : .notProven
        }
        guard metric.value != "—" else {
            return .sourceUnavailable(lastObservation: lastObservation)
        }
        return .available(value: metric.value, observedAt: snapshot.localTokenMetricsLastObservedAt)
    }

    fileprivate static func elapsedText(from start: Date, to now: Date) -> String {
        let seconds = max(0, Int64(now.timeIntervalSince(start)))
        let minutes = seconds / 60
        let remainder = seconds % 60
        return minutes > 0 ? "\(minutes)m \(remainder)s" : "\(remainder)s"
    }
}
