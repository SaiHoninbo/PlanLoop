import CoreGraphics
@_spi(CodexUsageStatusPlanLoopIntegration) import CodexUsageStatusCore
import Foundation
import XCTest
@testable import PlanLoopDesktop

final class PlanLoopHUDPresentationPolicyTests: XCTestCase {
    func testFocusUsesNativeCodexBundleIdentifierOnly() {
        XCTAssertEqual(
            PlanLoopHUDVisibilityPolicy.focus(bundleIdentifier: "com.openai.codex"),
            .codex,
        )
        XCTAssertEqual(
            PlanLoopHUDVisibilityPolicy.focus(bundleIdentifier: "Codex"),
            .otherApplication,
        )
        XCTAssertEqual(
            PlanLoopHUDVisibilityPolicy.focus(bundleIdentifier: nil),
            .unknown,
        )
    }

    func testVisibilityRequiresEnabledTrackingAndSafePosition() {
        XCTAssertEqual(
            PlanLoopHUDVisibilityPolicy.visibilityDecision(
                enabled: false,
                focus: .codex,
                panelIsVisible: true,
                position: .positioned,
            ),
            .hideImmediately,
        )
        XCTAssertEqual(
            PlanLoopHUDVisibilityPolicy.visibilityDecision(
                enabled: true,
                focus: .codex,
                panelIsVisible: false,
                position: .positioned,
            ),
            .show,
        )
        XCTAssertEqual(
            PlanLoopHUDVisibilityPolicy.visibilityDecision(
                enabled: true,
                focus: .codex,
                panelIsVisible: false,
                position: .unavailable,
            ),
            .keepHidden,
        )
    }

    func testFocusLossWaitsGraceAndUnknownFocusHidesImmediately() {
        XCTAssertEqual(
            PlanLoopHUDVisibilityPolicy.focusLossDecision(
                focus: .otherApplication,
                panelIsVisible: true,
                elapsedFocusLoss: 0.5,
                grace: 1.5,
            ),
            .pendingHide,
        )
        XCTAssertEqual(
            PlanLoopHUDVisibilityPolicy.focusLossDecision(
                focus: .otherApplication,
                panelIsVisible: true,
                elapsedFocusLoss: 1.5,
                grace: 1.5,
            ),
            .hideImmediately,
        )
        XCTAssertEqual(
            PlanLoopHUDVisibilityPolicy.focusLossDecision(
                focus: .unknown,
                panelIsVisible: true,
                elapsedFocusLoss: 0,
                grace: 1.5,
            ),
            .hideImmediately,
        )
    }

    func testStaleFocusLossTimerCannotHideAfterNewFocusEvent() {
        XCTAssertFalse(
            PlanLoopHUDVisibilityPolicy.shouldApplyScheduledHide(
                scheduledGeneration: 4,
                currentGeneration: 5,
            ),
        )
        XCTAssertTrue(
            PlanLoopHUDVisibilityPolicy.shouldApplyScheduledHide(
                scheduledGeneration: 5,
                currentGeneration: 5,
            ),
        )
    }

    func testInitialHUDPositionUsesVisibleFrameBottomRightInset() {
        let visibleFrame = CGRect(x: 20, y: 40, width: 1440, height: 900)
        let origin = PlanLoopHUDGeometryPolicy.initialOrigin(
            panelSize: CGSize(width: 400, height: 500),
            visibleFrame: visibleFrame,
            inset: 20,
        )

        XCTAssertEqual(origin, CGPoint(x: 1040, y: 60))
        XCTAssertNil(
            PlanLoopHUDGeometryPolicy.initialOrigin(
                panelSize: CGSize(width: 800, height: 700),
                visibleFrame: CGRect(x: 0, y: 0, width: 700, height: 600),
            ),
        )
    }

    func testHUDGrowthKeepsRightAndBottomEdgesAnchored() {
        let oldFrame = CGRect(x: 800, y: 40, width: 400, height: 500)
        let newSize = CGSize(width: 460, height: 620)
        let origin = PlanLoopHUDGeometryPolicy.resizedOrigin(previousFrame: oldFrame, newSize: newSize)

        XCTAssertEqual(origin, CGPoint(x: 740, y: 40))
        if let origin {
            XCTAssertEqual(origin.x + newSize.width, oldFrame.maxX)
            XCTAssertEqual(origin.y, oldFrame.minY)
        }
    }

    func testHUDAnchorTracksCodexWindowAndPreservesTopPlacementAcrossDisplays() {
        let firstWindow = CGRect(x: 80, y: 120, width: 920, height: 700)
        let firstHUD = CGRect(x: 690, y: 650, width: 280, height: 150)
        let placement = PlanLoopHUDGeometryPolicy.placement(
            targetFrame: firstWindow,
            hudFrame: firstHUD,
            previous: nil,
        )
        XCTAssertEqual(placement, .topRight)

        let anchor = PlanLoopHUDGeometryPolicy.anchor(
            origin: firstHUD.origin,
            targetFrame: firstWindow,
            panelSize: firstHUD.size,
            placement: placement,
        )
        let movedWindow = CGRect(x: 1260, y: 280, width: 1_000, height: 760)
        let movedOrigin = PlanLoopHUDGeometryPolicy.origin(
            for: anchor,
            targetFrame: movedWindow,
            panelSize: firstHUD.size,
        )

        XCTAssertEqual(movedOrigin.x + firstHUD.width, movedWindow.maxX - CGFloat(anchor.rightInset), accuracy: 0.001)
        XCTAssertEqual(movedOrigin.y + firstHUD.height, movedWindow.maxY - CGFloat(anchor.verticalInset), accuracy: 0.001)
    }

    func testHUDAnchorTracksBottomPlacementAndResize() {
        let target = CGRect(x: 100, y: 200, width: 900, height: 650)
        let oldFrame = CGRect(x: 650, y: 225, width: 320, height: 180)
        let anchor = PlanLoopHUDGeometryPolicy.anchor(
            origin: oldFrame.origin,
            targetFrame: target,
            panelSize: oldFrame.size,
            placement: .bottomRight,
        )
        let newSize = CGSize(width: 400, height: 240)
        let resizedOrigin = PlanLoopHUDGeometryPolicy.resizedOrigin(
            origin: oldFrame.origin,
            targetFrame: target,
            oldPanelSize: oldFrame.size,
            newPanelSize: newSize,
            placement: anchor.placement,
        )

        XCTAssertEqual(resizedOrigin.x + newSize.width, target.maxX - CGFloat(anchor.rightInset), accuracy: 0.001)
        XCTAssertEqual(resizedOrigin.y, target.minY + CGFloat(anchor.verticalInset), accuracy: 0.001)
    }

    func testHUDOriginClampsToVisibleDisplayWithoutGuessingWhenPanelCannotFit() {
        let visibleFrame = CGRect(x: -900, y: 80, width: 900, height: 700)
        let origin = PlanLoopHUDGeometryPolicy.clampedOrigin(
            CGPoint(x: -1_500, y: -200),
            panelSize: CGSize(width: 400, height: 500),
            visibleFrame: visibleFrame,
            inset: 12,
        )

        XCTAssertEqual(origin, CGPoint(x: -888, y: 92))
        XCTAssertNil(
            PlanLoopHUDGeometryPolicy.clampedOrigin(
                CGPoint.zero,
                panelSize: CGSize(width: 900, height: 800),
                visibleFrame: visibleFrame,
            ),
        )
    }

    func testHUDPositionPreferenceRoundTripsAnchorAndFallbackOrigin() throws {
        let preference = PlanLoopHUDPositionPreference(
            fallbackOrigin: CGPoint(x: 420, y: 180),
            anchor: PlanLoopHUDAnchor(rightInset: 18, verticalInset: 24, placement: .topRight),
        )
        let data = try JSONEncoder().encode(preference)
        let decoded = try JSONDecoder().decode(PlanLoopHUDPositionPreference.self, from: data)

        XCTAssertEqual(decoded, preference)
        XCTAssertEqual(decoded.fallbackOrigin, CGPoint(x: 420, y: 180))
    }

    func testAvailableUsageProjectionPreservesObservedZero() {
        let now = Date(timeIntervalSince1970: 1_792_118_400)
        let session = CodexUsageSessionProjection(
            displayName: "PlanLoop task",
            workspaceName: "PlanLoop",
            state: "Running",
            model: "Codex model",
            startedAt: now.addingTimeInterval(-75),
            lastObservedAt: now,
            currentTurnTokens: 0,
            tokenRate: "0 tok/s",
            eta: "0s"
        )
        let snapshot = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [session],
            lastObservedAt: now,
            tokenRateRetentionSeconds: 60
        )

        let projection = PlanLoopHUDUsageProjection.project(snapshot, now: now)

        XCTAssertEqual(projection.activeSessions.displayText, "1 · PlanLoop task")
        XCTAssertEqual(projection.model.displayText, "Codex model")
        XCTAssertEqual(projection.elapsed.displayText, "PlanLoop task: 1m 15s")
        XCTAssertEqual(projection.currentTurnTokens.displayText, "PlanLoop task: 0")
        XCTAssertEqual(projection.sessions.count, 1)
        XCTAssertEqual(projection.sessions[0].workspace.displayText, "PlanLoop")
        XCTAssertEqual(projection.sessions[0].title.displayText, "PlanLoop task")
        XCTAssertEqual(projection.sessions[0].currentTurnTokens.displayText, "0")
        XCTAssertEqual(projection.tokenRate.displayText, "PlanLoop task: 0 tok/s")
        XCTAssertEqual(projection.eta.displayText, "PlanLoop task: 0s")
        XCTAssertEqual(projection.tokenRateRetention.displayText, "60s")

        let emptySnapshot = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [],
            lastObservedAt: now,
            tokenRateRetentionSeconds: 60
        )
        let emptyProjection = PlanLoopHUDUsageProjection.project(emptySnapshot)
        XCTAssertEqual(emptyProjection.activeSessions.displayText, "0")
        XCTAssertEqual(emptyProjection.sessions.count, 0)
        XCTAssertEqual(emptyProjection.currentTurnTokens.displayText, "Not proven")
    }

    func testSessionCardsProjectZeroOneAndTwoSessions() {
        let now = Date(timeIntervalSince1970: 1_792_118_400)
        let emptySnapshot = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [],
            lastObservedAt: now,
            tokenRateRetentionSeconds: 60
        )
        XCTAssertTrue(PlanLoopHUDUsageProjection.project(emptySnapshot, now: now).sessions.isEmpty)

        let first = makeSession(name: "First task", startedAt: now.addingTimeInterval(-30), lastObservedAt: now)
        let oneSession = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [first],
            lastObservedAt: now,
            tokenRateRetentionSeconds: 60
        )
        let oneProjection = PlanLoopHUDUsageProjection.project(oneSession, now: now)
        XCTAssertEqual(oneProjection.sessions.count, 1)
        XCTAssertEqual(oneProjection.sessions[0].title.displayText, "First task")

        let second = makeSession(name: "Second task", startedAt: now.addingTimeInterval(-60), lastObservedAt: now)
        let twoSessions = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [first, second],
            lastObservedAt: now,
            tokenRateRetentionSeconds: 60
        )
        let twoProjection = PlanLoopHUDUsageProjection.project(twoSessions, now: now)
        XCTAssertEqual(twoProjection.sessions.count, 2)
        XCTAssertEqual(Set(twoProjection.sessions.map(\.id)).count, 2)

        let completedAt = now.addingTimeInterval(-5)
        let completed = CodexUsageSessionProjection(
            displayName: "Completed task",
            workspaceName: "PlanLoop",
            state: "Completed",
            model: "Codex model",
            startedAt: now.addingTimeInterval(-125),
            completedAt: completedAt,
            lastObservedAt: completedAt,
            currentTurnTokens: 900,
            tokenRate: "12 tok/s",
            eta: nil,
            etaConfidence: nil
        )
        let completedSnapshot = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [completed],
            lastObservedAt: completedAt,
            tokenRateRetentionSeconds: 60
        )
        let completedProjection = PlanLoopHUDUsageProjection.project(completedSnapshot, now: now)
        XCTAssertEqual(completedProjection.sessions.count, 1)
        XCTAssertEqual(completedProjection.sessions[0].state.displayText, "Completed")
        XCTAssertEqual(completedProjection.sessions[0].elapsed.displayText, "2m 0s")
    }

    func testSessionCardPreservesLongTitleAndLargeTokenCount() {
        let now = Date(timeIntervalSince1970: 1_792_118_400)
        let title = String(repeating: "A very long Codex execution title ", count: 12)
        let session = CodexUsageSessionProjection(
            displayName: title,
            workspaceName: "PlanLoop",
            state: "Running",
            model: "Codex model",
            startedAt: now.addingTimeInterval(-3_600),
            lastObservedAt: now,
            currentTurnTokens: Int64.max,
            tokenRate: "120 tok/s",
            eta: "12m"
        )
        let snapshot = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [session],
            lastObservedAt: now,
            tokenRateRetentionSeconds: 60
        )

        let card = try! XCTUnwrap(PlanLoopHUDUsageProjection.project(snapshot, now: now).sessions.first)
        XCTAssertEqual(card.title.displayText, title)
        XCTAssertEqual(card.currentTurnTokens.displayText, String(Int64.max))
        XCTAssertEqual(card.elapsed.displayText, "60m 0s")
    }

    func testUnavailableSessionCardsKeepLastObservationSemantics() {
        let lastObservedAt = Date(timeIntervalSince1970: 1_792_118_400)
        let session = makeSession(
            name: "Last observed task",
            startedAt: lastObservedAt.addingTimeInterval(-45),
            lastObservedAt: lastObservedAt
        )
        let snapshot = CodexUsageProjectionSnapshot(
            availability: .unavailable,
            trackedSessions: [session],
            lastObservedAt: lastObservedAt,
            tokenRateRetentionSeconds: 60
        )

        let projection = PlanLoopHUDUsageProjection.project(snapshot, now: lastObservedAt)

        XCTAssertEqual(projection.sourceAvailability, .unavailable)
        XCTAssertEqual(projection.lastObservedAt, lastObservedAt)
        XCTAssertEqual(projection.sessions.count, 1)
        XCTAssertEqual(projection.sessions[0].state.displayText, "Running")
        XCTAssertEqual(projection.activeSessions.displayText, "Unavailable · Last observed: \(ISO8601DateFormatter().string(from: lastObservedAt))")
    }

    func testMissingSessionAndAccountQuotaFieldsRemainNotProven() {
        let now = Date(timeIntervalSince1970: 1_792_118_400)
        let session = CodexUsageSessionProjection(
            displayName: "Task with partial observation",
            workspaceName: nil,
            state: "Running",
            model: nil,
            startedAt: now.addingTimeInterval(-10),
            lastObservedAt: now,
            currentTurnTokens: nil,
            tokenRate: nil,
            eta: nil
        )
        let snapshot = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [session],
            lastObservedAt: now,
            tokenRateRetentionSeconds: 60
        )

        let projection = PlanLoopHUDUsageProjection.project(snapshot, now: now)
        let card = try! XCTUnwrap(projection.sessions.first)

        XCTAssertEqual(card.workspace.displayText, "Not proven")
        XCTAssertEqual(card.model.displayText, "Not proven")
        XCTAssertEqual(card.currentTurnTokens.displayText, "Not proven")
        XCTAssertEqual(card.tokenRate.displayText, "Not proven")
        XCTAssertEqual(card.eta.displayText, "Not proven")
        XCTAssertEqual(card.etaConfidence.displayText, "Not proven")
        XCTAssertEqual(projection.account.displayText, "Not proven")
        XCTAssertEqual(projection.plan.displayText, "Not proven")
        XCTAssertEqual(projection.rollingQuota.displayText, "Not proven")
        XCTAssertEqual(projection.quotaRemaining.displayText, "Not proven")
        XCTAssertEqual(projection.quotaReset.displayText, "Not proven")
        XCTAssertEqual(projection.resetTickets.displayText, "Not proven")
        XCTAssertEqual(projection.dailyObservedTokens.displayText, "Not proven")
        XCTAssertEqual(projection.dailyPeakTokens.displayText, "Not proven")
    }

    func testAccountQuotaProjectionPreservesZeroAndResetCreditDetails() {
        let now = Date(timeIntervalSince1970: 1_792_118_400)
        let resetAt = now.addingTimeInterval(6 * 24 * 60 * 60)
        let resetCreditExpiry = now.addingTimeInterval(2 * 24 * 60 * 60)
        let accountQuota = CodexUsageAccountQuotaSnapshot(
            availability: .available,
            observedAt: now,
            accountDisplayIdentity: "boss@example.com",
            plan: "Plus",
            appVersion: "2.1.0",
            rollingQuotaPercent: 0,
            quotaWindowLabel: "7 天",
            quotaRemainingDuration: "6 天",
            resetAt: resetAt,
            resetCredits: 2,
            resetCreditExpiry: resetCreditExpiry
        )
        let snapshot = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [],
            lastObservedAt: now,
            tokenRateRetentionSeconds: 60,
            accountQuotaSnapshot: accountQuota
        )

        let projection = PlanLoopHUDUsageProjection.project(snapshot, now: now)

        XCTAssertEqual(projection.account.displayText, "boss@example.com")
        XCTAssertEqual(projection.plan.displayText, "Plus")
        XCTAssertEqual(projection.appVersion.displayText, "2.1.0")
        XCTAssertEqual(projection.rollingQuota.displayText, "0%")
        XCTAssertEqual(projection.quotaWindowLabel.displayText, "7 天")
        XCTAssertEqual(projection.quotaRemaining.displayText, "6 天")
        XCTAssertEqual(projection.quotaReset.displayText, ISO8601DateFormatter().string(from: resetAt))
        XCTAssertEqual(projection.resetTickets.displayText, "2 · \(ISO8601DateFormatter().string(from: resetCreditExpiry))")
        XCTAssertEqual(projection.resetCreditExpiry.displayText, ISO8601DateFormatter().string(from: resetCreditExpiry))
        XCTAssertEqual(projection.accountQuotaAvailability, .available)
        XCTAssertEqual(projection.accountQuotaObservedAt, now)
    }

    func testAccountQuotaUnavailablePreservesLastObservationAndNeverRendersZero() {
        let lastObservedAt = Date(timeIntervalSince1970: 1_792_118_400)
        let accountQuota = CodexUsageAccountQuotaSnapshot(
            availability: .unavailable,
            observedAt: lastObservedAt,
            accountDisplayIdentity: "stale@example.com",
            plan: "Plus",
            rollingQuotaPercent: 0,
            quotaWindowLabel: "7 天",
            quotaRemainingDuration: "6 天"
        )
        let snapshot = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [],
            lastObservedAt: nil,
            tokenRateRetentionSeconds: 60,
            accountQuotaSnapshot: accountQuota
        )

        let projection = PlanLoopHUDUsageProjection.project(snapshot)
        let expectedUnavailable = "Unavailable · Last observed: \(ISO8601DateFormatter().string(from: lastObservedAt))"

        XCTAssertEqual(projection.account.displayText, expectedUnavailable)
        XCTAssertEqual(projection.plan.displayText, expectedUnavailable)
        XCTAssertEqual(projection.rollingQuota.displayText, expectedUnavailable)
        XCTAssertEqual(projection.quotaRemaining.displayText, expectedUnavailable)
        XCTAssertEqual(projection.accountQuotaAvailability, .unavailable)
        XCTAssertEqual(projection.accountQuotaObservedAt, lastObservedAt)
        XCTAssertNotEqual(projection.rollingQuota.displayText, "0%")
    }

    func testAccountQuotaResetCreditAbsentStaysNotProvenAndSnapshotHasNoCredentialFields() {
        let accountQuota = CodexUsageAccountQuotaSnapshot(
            availability: .available,
            observedAt: Date(timeIntervalSince1970: 1_792_118_400),
            rollingQuotaPercent: 0,
            resetCredits: nil,
            resetCreditExpiry: nil
        )
        let snapshot = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [],
            lastObservedAt: nil,
            tokenRateRetentionSeconds: 60,
            accountQuotaSnapshot: accountQuota
        )
        let projection = PlanLoopHUDUsageProjection.project(snapshot)

        XCTAssertEqual(projection.rollingQuota.displayText, "0%")
        XCTAssertEqual(projection.resetTickets.displayText, "Not proven")
        XCTAssertEqual(projection.resetCreditExpiry.displayText, "Not proven")

        let fieldNames = Set(Mirror(reflecting: accountQuota).children.compactMap(\.label))
        XCTAssertEqual(fieldNames, [
            "availability",
            "observedAt",
            "accountDisplayIdentity",
            "plan",
            "appVersion",
            "rollingQuotaPercent",
            "quotaWindowLabel",
            "quotaRemainingDuration",
            "resetAt",
            "resetCredits",
            "resetCreditExpiry",
        ])
        XCTAssertFalse(fieldNames.contains { name in
            ["token", "cookie", "secret", "auth", "keychain", "header"].contains { name.localizedCaseInsensitiveContains($0) }
        })
    }

    func testDonorLocalMetricsAreProjectedAndObservedZeroRemainsZero() {
        let now = Date(timeIntervalSince1970: 1_792_118_400)
        let observedAt = now.addingTimeInterval(-12)
        let snapshot = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [],
            lastObservedAt: now,
            tokenRateRetentionSeconds: 60,
            localTokenMetrics: [
                .init(label: "今日累積 token", value: "0"),
                .init(label: "本機單日峰值", value: "24,000"),
                .init(label: "本機最長 Turn", value: "18m"),
                .init(label: "本機目前連續", value: "3 天"),
                .init(label: "本機最長連續", value: "8 天"),
            ],
            localTokenMetricsLastObservedAt: observedAt
        )

        let projection = PlanLoopHUDUsageProjection.project(snapshot, now: now)

        XCTAssertEqual(projection.dailyObservedTokens.displayText, "0")
        XCTAssertEqual(projection.dailyPeakTokens.displayText, "24,000")
        XCTAssertEqual(projection.longestTurn.displayText, "18m")
        XCTAssertEqual(projection.currentStreak.displayText, "3 天")
        XCTAssertEqual(projection.longestStreak.displayText, "8 天")
        XCTAssertEqual(projection.account.displayText, "Not proven")
        XCTAssertEqual(projection.rollingQuota.displayText, "Not proven")
    }

    func testUnavailableUsagePreservesTimestampAndNeverRendersZero() {
        let lastObservedAt = Date(timeIntervalSince1970: 1_792_118_400)
        let snapshot = CodexUsageProjectionSnapshot(
            availability: .unavailable,
            trackedSessions: [],
            lastObservedAt: lastObservedAt,
            tokenRateRetentionSeconds: 60
        )
        let projection = PlanLoopHUDUsageProjection.project(snapshot)
        let expectedTimestamp = ISO8601DateFormatter().string(from: lastObservedAt)

        for evidence in [
            projection.activeSessions,
            projection.model,
            projection.elapsed,
            projection.currentTurnTokens,
            projection.tokenRate,
            projection.eta,
            projection.tokenRateRetention,
            projection.dailyObservedTokens,
            projection.dailyPeakTokens,
        ] {
            XCTAssertEqual(
                evidence.displayText,
                "Unavailable · Last observed: \(expectedTimestamp)"
            )
            XCTAssertNotEqual(evidence.displayText, "0")
        }

        XCTAssertEqual(
            PlanLoopHUDEvidence<String>.available(value: "0", observedAt: nil).displayText,
            "0",
        )
        XCTAssertEqual(
            PlanLoopHUDEvidence<String>.sourceUnavailable(lastObservation: nil).displayText,
            "Unavailable",
        )
        XCTAssertEqual(
            PlanLoopHUDEvidence<String>.sourceUnavailable(lastObservation: "2 min ago").displayText,
            "Unavailable · Last observed: 2 min ago",
        )
        XCTAssertEqual(PlanLoopHUDEvidence<String>.notProven.displayText, "Not proven")
    }

    func testActionGridRequiresCodexFocusAndSerializesActions() {
        XCTAssertEqual(PlanLoopHUDActionGridPolicy.reusableActions.count, 5)
        XCTAssertFalse(PlanLoopHUDActionGridPolicy.isEnabled(codexFocused: false, actionInFlight: false))
        XCTAssertFalse(PlanLoopHUDActionGridPolicy.isEnabled(codexFocused: true, actionInFlight: true))
        XCTAssertTrue(PlanLoopHUDActionGridPolicy.isEnabled(codexFocused: true, actionInFlight: false))
    }

    @MainActor
    func testSharedObserverProjectsMultipleChatSessionsAndDismissesOneCard() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-hud-session-source-\(UUID().uuidString)", isDirectory: true)
        let sessionsDirectory = root.appendingPathComponent("sessions", isDirectory: true)
        let cursorURL = root.appendingPathComponent("state/observer-cursor.json")
        let ledgerURL = root.appendingPathComponent("state/local-token-usage-ledger.json")
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: sessionsDirectory, withIntermediateDirectories: true)

        let now = Date()
        for threadID in ["first-chat", "second-chat"] {
            try makeActiveTurnFixture(threadID: threadID, now: now)
                .write(to: sessionsDirectory.appendingPathComponent("rollout-\(threadID).jsonl"))
        }

        let accountQuota = CodexUsageAccountQuotaSnapshot(
            availability: .available,
            observedAt: now,
            accountDisplayIdentity: "boss@example.com",
            plan: "Plus",
            rollingQuotaPercent: 92,
            quotaWindowLabel: "7 天",
            quotaRemainingDuration: "5 天",
            resetCredits: 1
        )
        let accountQuotaSource = FixedCodexUsageAccountQuotaProjectionSource(accountQuota)
        let provider = CodexUsageProjectionProvider(
            rootURL: root,
            cursorURL: cursorURL,
            localLedgerURL: ledgerURL,
            accountQuotaSource: accountQuotaSource,
        )
        defer { provider.stop() }
        let deadline = Date().addingTimeInterval(5)
        while provider.snapshot.trackedSessions.count < 2 && Date() < deadline {
            try await Task.sleep(nanoseconds: 20_000_000)
        }

        XCTAssertEqual(provider.snapshot.availability, .available)
        XCTAssertEqual(provider.snapshot.trackedSessions.count, 2)
        XCTAssertEqual(provider.snapshot.accountQuotaSnapshot, accountQuota)
        XCTAssertEqual(Set(provider.snapshot.trackedSessions.map(\.id)).count, 2)
        XCTAssertTrue(provider.snapshot.trackedSessions.allSatisfy { $0.currentTurnTokens == 6_000 })
        XCTAssertTrue(provider.snapshot.trackedSessions.allSatisfy { $0.modelOutputSpeed == "—" })
        let projection = PlanLoopHUDUsageProjection.project(provider.snapshot)
        XCTAssertEqual(projection.account.displayText, "boss@example.com")
        XCTAssertEqual(projection.rollingQuota.displayText, "92%")
        XCTAssertTrue(projection.activeSessions.displayText.hasPrefix("2 · "))
        XCTAssertTrue(projection.sessions.allSatisfy { $0.outputSpeed.displayText == "—" })

        let dismissedID = try XCTUnwrap(provider.snapshot.trackedSessions.first?.id)
        provider.dismissTrackedSession(id: dismissedID)
        XCTAssertEqual(provider.snapshot.trackedSessions.count, 1)
        XCTAssertFalse(provider.snapshot.trackedSessions.contains { $0.id == dismissedID })
    }

    func testCheckingUsageIsNotProvenAndReconnectRestoresLiveValues() {
        let now = Date(timeIntervalSince1970: 1_792_118_400)
        let checking = CodexUsageProjectionSnapshot(
            availability: .checking,
            trackedSessions: [],
            lastObservedAt: nil,
            tokenRateRetentionSeconds: 60
        )
        XCTAssertEqual(PlanLoopHUDUsageProjection.project(checking).activeSessions.displayText, "Not proven")

        let offline = CodexUsageProjectionSnapshot(
            availability: .unavailable,
            trackedSessions: [],
            lastObservedAt: now.addingTimeInterval(-30),
            tokenRateRetentionSeconds: 60
        )
        XCTAssertTrue(PlanLoopHUDUsageProjection.project(offline).activeSessions.displayText.hasPrefix("Unavailable"))

        let reconnectedSession = CodexUsageSessionProjection(
            displayName: "Recovered task",
            workspaceName: "PlanLoop",
            state: "Running",
            model: "Codex model",
            startedAt: now.addingTimeInterval(-15),
            lastObservedAt: now,
            currentTurnTokens: 12,
            tokenRate: "4 tok/s",
            eta: "3m"
        )
        let reconnected = CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [reconnectedSession],
            lastObservedAt: now,
            tokenRateRetentionSeconds: 60
        )
        let liveProjection = PlanLoopHUDUsageProjection.project(reconnected, now: now)

        XCTAssertEqual(liveProjection.activeSessions.displayText, "1 · Recovered task")
        XCTAssertEqual(liveProjection.currentTurnTokens.displayText, "Recovered task: 12")
        XCTAssertEqual(liveProjection.tokenRate.displayText, "Recovered task: 4 tok/s")
    }

    @MainActor
    func testObservationRootSupportsDefaultCustomAndSymlinkPaths() throws {
        let defaultRoot = CodexUsageProjectionProvider.resolvedObservationRoot(environment: [:])
        let expectedDefaultRoot = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
            .appendingPathComponent(".codex", isDirectory: true)
            .standardizedFileURL
            .resolvingSymlinksInPath()
        XCTAssertEqual(defaultRoot, expectedDefaultRoot)

        let temporaryDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-usage-root-\(UUID().uuidString)", isDirectory: true)
        let customRoot = temporaryDirectory.appendingPathComponent("custom-codex", isDirectory: true)
        let symlinkRoot = temporaryDirectory.appendingPathComponent("codex-alias", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: temporaryDirectory) }

        try FileManager.default.createDirectory(at: customRoot, withIntermediateDirectories: true)
        XCTAssertEqual(
            CodexUsageProjectionProvider.resolvedObservationRoot(customRootURL: customRoot),
            customRoot.standardizedFileURL.resolvingSymlinksInPath()
        )
        XCTAssertEqual(
            CodexUsageProjectionProvider.resolvedObservationRoot(environment: ["CODEX_HOME": customRoot.path]),
            customRoot.standardizedFileURL.resolvingSymlinksInPath()
        )

        try FileManager.default.createSymbolicLink(at: symlinkRoot, withDestinationURL: customRoot)
        XCTAssertEqual(
            CodexUsageProjectionProvider.resolvedObservationRoot(customRootURL: symlinkRoot),
            customRoot.standardizedFileURL.resolvingSymlinksInPath()
        )
    }

    private func makeSession(
        name: String,
        startedAt: Date,
        lastObservedAt: Date
    ) -> CodexUsageSessionProjection {
        CodexUsageSessionProjection(
            displayName: name,
            workspaceName: "PlanLoop",
            state: "Running",
            model: "Codex model",
            startedAt: startedAt,
            lastObservedAt: lastObservedAt,
            currentTurnTokens: 42,
            tokenRate: "4 tok/s",
            eta: "3m"
        )
    }

    private func makeActiveTurnFixture(threadID: String, now: Date) throws -> Data {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let turnID = "turn-\(threadID)"
        let lines: [[String: Any]] = [
            ["type": "session_meta", "payload": [
                "id": threadID,
                "cwd": "/tmp/planloop-parity-project",
                "thread_source": "user",
            ]],
            ["timestamp": formatter.string(from: now.addingTimeInterval(-240)), "type": "event_msg", "payload": [
                "type": "task_started",
                "turn_id": turnID,
            ]],
            ["timestamp": formatter.string(from: now.addingTimeInterval(-239)), "type": "turn_context", "payload": [
                "turn_id": turnID,
                "model": "gpt-6.1-sol",
                "effort": "max",
            ]],
            ["timestamp": formatter.string(from: now.addingTimeInterval(-5)), "type": "token_usage_record", "payload": [
                "thread_id": threadID,
                "turn_id": turnID,
                "turn_token_usage": ["total_tokens": 6_000],
            ]],
        ]
        var data = Data()
        for line in lines {
            data.append(try JSONSerialization.data(withJSONObject: line, options: [.sortedKeys]))
            data.append(0x0A)
        }
        return data
    }
}

@MainActor
private final class FixedCodexUsageAccountQuotaProjectionSource: CodexUsageAccountQuotaProjectionSource {
    let accountQuotaSnapshot: CodexUsageAccountQuotaSnapshot

    init(_ accountQuotaSnapshot: CodexUsageAccountQuotaSnapshot) {
        self.accountQuotaSnapshot = accountQuotaSnapshot
    }
}
