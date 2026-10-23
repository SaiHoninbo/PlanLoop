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
    private static let rightOverlapTolerance: CGFloat = 40
    private static let rightEdgeTolerance: CGFloat = 160
    private static let centerHysteresis: CGFloat = 48

    static func initialOrigin(
        panelSize: CGSize,
        visibleFrame: CGRect,
        inset: CGFloat = 18
    ) -> CGPoint? {
        guard panelSize.width > 0,
              panelSize.height > 0,
              visibleFrame.width >= panelSize.width + inset * 2,
              visibleFrame.height >= panelSize.height + inset * 2 else {
            return nil
        }

        return CGPoint(
            x: visibleFrame.maxX - panelSize.width - inset,
            y: visibleFrame.minY + inset,
        )
    }

    static func placement(
        targetFrame: CGRect,
        hudFrame: CGRect,
        previous: PlanLoopHUDPlacement?
    ) -> PlanLoopHUDPlacement {
        let rightInset = targetFrame.maxX - hudFrame.maxX
        guard rightInset >= -rightOverlapTolerance,
              rightInset <= rightEdgeTolerance else {
            return .bottomRight
        }

        let centerDelta = hudFrame.midY - targetFrame.midY
        if centerDelta > centerHysteresis { return .topRight }
        if centerDelta < -centerHysteresis { return .bottomRight }
        return previous ?? .bottomRight
    }

    static func anchor(
        origin: CGPoint,
        targetFrame: CGRect,
        panelSize: CGSize,
        placement: PlanLoopHUDPlacement
    ) -> PlanLoopHUDAnchor {
        let verticalInset: CGFloat
        switch placement {
        case .topRight:
            verticalInset = targetFrame.maxY - (origin.y + panelSize.height)
        case .bottomRight:
            verticalInset = origin.y - targetFrame.minY
        }
        return PlanLoopHUDAnchor(
            rightInset: Double(targetFrame.maxX - (origin.x + panelSize.width)),
            verticalInset: Double(verticalInset),
            placement: placement,
        )
    }

    static func origin(
        for anchor: PlanLoopHUDAnchor,
        targetFrame: CGRect,
        panelSize: CGSize
    ) -> CGPoint {
        let y: CGFloat
        switch anchor.placement {
        case .topRight:
            y = targetFrame.maxY - CGFloat(anchor.verticalInset) - panelSize.height
        case .bottomRight:
            y = targetFrame.minY + CGFloat(anchor.verticalInset)
        }
        return CGPoint(
            x: targetFrame.maxX - CGFloat(anchor.rightInset) - panelSize.width,
            y: y,
        )
    }

    static func resizedOrigin(
        origin: CGPoint,
        targetFrame: CGRect,
        oldPanelSize: CGSize,
        newPanelSize: CGSize,
        placement: PlanLoopHUDPlacement
    ) -> CGPoint {
        self.origin(
            for: anchor(
                origin: origin,
                targetFrame: targetFrame,
                panelSize: oldPanelSize,
                placement: placement,
            ),
            targetFrame: targetFrame,
            panelSize: newPanelSize,
        )
    }

    static func clampedOrigin(
        _ origin: CGPoint,
        panelSize: CGSize,
        visibleFrame: CGRect,
        inset: CGFloat = 8
    ) -> CGPoint? {
        guard panelSize.width > 0,
              panelSize.height > 0,
              visibleFrame.width >= panelSize.width + inset * 2,
              visibleFrame.height >= panelSize.height + inset * 2 else {
            return nil
        }

        return CGPoint(
            x: min(max(origin.x, visibleFrame.minX + inset), visibleFrame.maxX - panelSize.width - inset),
            y: min(max(origin.y, visibleFrame.minY + inset), visibleFrame.maxY - panelSize.height - inset),
        )
    }

    /// Preserve the panel's right and bottom edges when its content grows or
    /// the user resizes it. This keeps the HUD attached to the same screen
    /// corner rather than jumping with the window's origin.
    static func resizedOrigin(previousFrame: CGRect, newSize: CGSize) -> CGPoint? {
        guard previousFrame.width > 0,
              previousFrame.height > 0,
              newSize.width > 0,
              newSize.height > 0 else {
            return nil
        }

        return CGPoint(
            x: previousFrame.maxX - newSize.width,
            y: previousFrame.minY,
        )
    }
}

enum PlanLoopHUDPlacement: String, Codable, Equatable, Sendable {
    case topRight
    case bottomRight
}

struct PlanLoopHUDAnchor: Codable, Equatable, Sendable {
    let rightInset: Double
    let verticalInset: Double
    let placement: PlanLoopHUDPlacement
}

struct PlanLoopHUDPositionPreference: Codable, Equatable, Sendable {
    static let currentVersion = 1

    let version: Int
    let fallbackOriginX: Double
    let fallbackOriginY: Double
    let anchor: PlanLoopHUDAnchor?

    init(fallbackOrigin: CGPoint, anchor: PlanLoopHUDAnchor?) {
        version = Self.currentVersion
        fallbackOriginX = Double(fallbackOrigin.x)
        fallbackOriginY = Double(fallbackOrigin.y)
        self.anchor = anchor
    }

    var fallbackOrigin: CGPoint {
        CGPoint(x: fallbackOriginX, y: fallbackOriginY)
    }
}

enum PlanLoopHUDActionGridPolicy {
    static let reusableActions = CodexUsageHUDAction.allCases

    static func isEnabled(codexFocused: Bool, actionInFlight: Bool) -> Bool {
        codexFocused && !actionInFlight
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

    private static func evidence(_ value: String?, observedAt: Date) -> PlanLoopHUDEvidence<String> {
        guard let value, !value.isEmpty else { return .notProven }
        return .available(value: value, observedAt: observedAt)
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
        func projectAccountQuotaValue(_ value: String?) -> PlanLoopHUDEvidence<String> {
            switch accountQuota.availability {
            case .available:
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
            rollingQuota: projectAccountQuotaValue(accountQuota.rollingQuotaPercent.map { "\($0)%" }),
            quotaWindowLabel: projectAccountQuotaValue(accountQuota.quotaWindowLabel),
            quotaRemaining: projectAccountQuotaValue(accountQuota.quotaRemainingDuration),
            quotaReset: projectAccountQuotaValue(dateValue(accountQuota.resetAt)),
            resetTickets: projectAccountQuotaValue(resetCreditSummary),
            resetCreditExpiry: projectAccountQuotaValue(dateValue(accountQuota.resetCreditExpiry)),
            accountQuotaAvailability: accountQuota.availability,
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
