import CodexUsageStatusCore
import Foundation
import XCTest
@testable import PlanLoopDesktop

final class DesktopCodexQuotaV2Tests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func snapshot(profile: UUID = UUID()) -> DesktopCodexQuotaV2 {
        .init(availability: .available, sourceProfileID: profile,
              account: .init(displayIdentity: "source@example.test", observedAt: now, plan: "Plus"),
              fiveHour: .init(remainingPercent: 75, observedAt: now.addingTimeInterval(-10), resetsAt: now.addingTimeInterval(3600)),
              sevenDay: .init(remainingPercent: 10, observedAt: now.addingTimeInterval(-121), resetsAt: now.addingTimeInterval(7200)),
              resetCredits: .init(count: 3, observedAt: now.addingTimeInterval(-30), earliestExpiry: now.addingTimeInterval(1000)))
    }

    private func response(_ snapshot: DesktopCodexQuotaV2) throws -> Data {
        struct Envelope: Encodable { let protocolVersion = 2; let snapshot: DesktopCodexQuotaV2 }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        return try encoder.encode(Envelope(snapshot: snapshot))
    }

    func testEachWindowAndCreditsUseItsOwnTimeAndReset() throws {
        let snapshot = snapshot()
        let decoded = try DesktopCodexQuotaV2Codec.decode(response(snapshot))
        XCTAssertEqual(decoded, snapshot)
        XCTAssertEqual(DesktopQuotaV2Presentation.window(decoded.fiveHour, in: decoded, now: now)?.remainingPercent, 75)
        XCTAssertNil(DesktopQuotaV2Presentation.window(decoded.sevenDay, in: decoded, now: now))
        XCTAssertEqual(DesktopQuotaV2Presentation.credits(decoded, now: now)?.count, 3)
        let projected = DesktopQuotaV2Presentation.legacyProjection(decoded, now: now)
        XCTAssertEqual(projected.rollingQuotaPercent, 75)
        XCTAssertEqual(projected.quotaWindowLabel, "5 小時")
        XCTAssertEqual(projected.resetCredits, 3)
        XCTAssertEqual(DesktopUsagePresentation(snapshot: projected, now: now).accountHeading, "Codex 來源帳號（未核對）")
    }

    func testOldOrFutureIdentityInvalidatesEveryNumber() {
        let snapshot = snapshot()
        XCTAssertNil(DesktopQuotaV2Presentation.window(snapshot.fiveHour, in: snapshot, now: now.addingTimeInterval(121)))
        XCTAssertNil(DesktopQuotaV2Presentation.credits(snapshot, now: now.addingTimeInterval(-1)))
        XCTAssertEqual(DesktopQuotaV2Presentation.legacyProjection(snapshot, now: now.addingTimeInterval(-1)), .notProven)
    }

    func testExpiredWindowsAndCreditsCannotRemainCurrent() {
        let snapshot = snapshot()
        let resetTime = snapshot.fiveHour!.resetsAt
        let renewedIdentity = DesktopCodexQuotaV2(availability: .available, sourceProfileID: snapshot.sourceProfileID,
            account: .init(displayIdentity: "source@example.test", observedAt: resetTime, plan: nil),
            fiveHour: .init(remainingPercent: 75, observedAt: resetTime, resetsAt: resetTime),
            sevenDay: nil, resetCredits: .init(count: 1, observedAt: resetTime, earliestExpiry: resetTime))
        XCTAssertNil(DesktopQuotaV2Presentation.window(renewedIdentity.fiveHour, in: renewedIdentity, now: resetTime))
        XCTAssertNil(DesktopQuotaV2Presentation.credits(renewedIdentity, now: resetTime))
        let hud = PlanLoopHUDQuotaPresentation(.received(renewedIdentity), now: resetTime)
        XCTAssertEqual(hud.fiveHour.status, .expired)
        XCTAssertEqual(hud.sevenDay.status, .missing)
        XCTAssertNil(hud.credits.value)
        XCTAssertEqual(hud.credits.status, .expired)
    }

    func testHUDReportsFreshnessPerFieldAndUsesRealDeadlineForCountdown() {
        let hud = PlanLoopHUDQuotaPresentation(.received(snapshot()), now: now)
        XCTAssertEqual(hud.account.value?.plan, "Plus")
        XCTAssertEqual(hud.fiveHour.value?.remainingPercent, 75)
        XCTAssertEqual(hud.sevenDay.status, .stale)
        XCTAssertNil(hud.sevenDay.value)
        XCTAssertEqual(hud.credits.value?.count, 3)
        XCTAssertEqual(PlanLoopHUDQuotaPresentation.countdown(to: now.addingTimeInterval(1000), now: now), "16 分 40 秒")
        XCTAssertNil(PlanLoopHUDQuotaPresentation.countdown(to: now, now: now))
        XCTAssertEqual(PlanLoopHUDQuotaPresentation(.offline, now: now).fiveHour.status, .offline)
        XCTAssertEqual(PlanLoopHUDQuotaPresentation(.invalidResponse, now: now).credits.status, .invalid)
    }

    func testRejectsUnexpectedFieldsAndDataWithoutProfileIdentity() throws {
        let data = try response(snapshot())
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        var nested = try XCTUnwrap(object["snapshot"] as? [String: Any])
        nested["accessToken"] = "must-not-cross"
        object["snapshot"] = nested
        XCTAssertThrowsError(try DesktopCodexQuotaV2Codec.decode(JSONSerialization.data(withJSONObject: object)))
        let unbound = DesktopCodexQuotaV2(availability: .available, sourceProfileID: nil,
            account: snapshot().account, fiveHour: snapshot().fiveHour, sevenDay: nil, resetCredits: nil)
        XCTAssertThrowsError(try DesktopCodexQuotaV2Codec.decode(response(unbound)))
    }

    func testDecodesFixtureProducedByCodexUsageStatusV2Encoder() throws {
        // Encoded by the donor's V2 codec from a synthetic account; no
        // real account, credential, or live quota appears in this fixture.
        let json = #"{"protocolVersion":2,"snapshot":{"account":{"displayIdentity":"source@example.test","observedAt":1800000000000,"plan":"Plus"},"availability":"available","fiveHour":{"observedAt":1799999990000,"remainingPercent":75,"resetsAt":1800003600000},"resetCredits":{"count":3,"earliestExpiry":1800001000000,"observedAt":1799999970000},"sevenDay":{"observedAt":1799999980000,"remainingPercent":10,"resetsAt":1800007200000},"sourceProfileID":"11111111-1111-4111-8111-111111111111"}}"#
        let result = try DesktopCodexQuotaV2Codec.decode(Data(json.utf8))
        XCTAssertEqual(result.fiveHour?.remainingPercent, 75)
        XCTAssertEqual(result.sevenDay?.remainingPercent, 10)
        XCTAssertEqual(result.resetCredits?.count, 3)
        XCTAssertEqual(result.account?.plan, "Plus")
        XCTAssertEqual(result.sourceProfileID, UUID(uuidString: "11111111-1111-4111-8111-111111111111"))
    }

    @MainActor
    func testClientReadsOnlyV2AndDropsDisconnectedOrPreviousProfileData() async throws {
        let parent = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("pl-dq-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: NSNumber(value: 0o700)])
        defer { try? FileManager.default.removeItem(at: parent) }
        let socket = parent.appendingPathComponent("quota.sock")
        let first = snapshot()
        let firstResponse = try response(first)
        let server = CodexUsageStatusCore.SecureUnixRequestResponseTransport(path: socket)
        try server.start(handler: { request in
            request == DesktopCodexQuotaV2Codec.request ? firstResponse : Data()
        }, failureResponse: { _ in Data() })
        let client = DesktopCodexQuotaBridgeClient(socketURL: socket, automaticallyRefresh: false)
        defer { client.stop(); server.stop() }
        await client.refreshNow()
        XCTAssertEqual(client.snapshotV2?.sourceProfileID, first.sourceProfileID)
        server.stop()
        await client.refreshNow()
        XCTAssertNil(client.snapshotV2)
        XCTAssertEqual(client.state, .offline)
        XCTAssertEqual(client.accountQuotaSnapshot, .notProven)

        let second = snapshot()
        let secondResponse = try response(second)
        let secondServer = CodexUsageStatusCore.SecureUnixRequestResponseTransport(path: socket)
        try secondServer.start(handler: { _ in secondResponse }, failureResponse: { _ in Data() })
        defer { secondServer.stop() }
        await client.refreshNow()
        XCTAssertEqual(client.snapshotV2?.sourceProfileID, second.sourceProfileID)
        XCTAssertNotEqual(client.snapshotV2?.sourceProfileID, first.sourceProfileID)
    }

    @MainActor
    func testLegacyOnlyResponseCannotPromoteUnverifiedNumbers() async throws {
        let parent = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("pl-dq-v1-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: NSNumber(value: 0o700)])
        defer { try? FileManager.default.removeItem(at: parent) }
        let response = try CodexUsageAccountQuotaBridgeCodec.encodeSnapshotResponse(.init(
            availability: .available, observedAt: Date(), accountDisplayIdentity: "old@example.test", rollingQuotaPercent: 61
        ))
        let socket = parent.appendingPathComponent("quota.sock")
        let server = CodexUsageStatusCore.SecureUnixRequestResponseTransport(path: socket)
        try server.start(handler: { _ in response }, failureResponse: { _ in Data() })
        let client = DesktopCodexQuotaBridgeClient(socketURL: socket, automaticallyRefresh: false)
        defer { client.stop(); server.stop() }
        await client.refreshNow()
        XCTAssertNil(client.snapshotV2)
        XCTAssertEqual(client.state, .invalidResponse)
        XCTAssertEqual(client.accountQuotaSnapshot, .notProven)
    }

    @MainActor
    func testExternalDonorV2InteroperabilityWhenFixtureIsProvided() async throws {
        guard let socketPath = ProcessInfo.processInfo.environment["PLANLOOP_TEST_QUOTA_V2_SOCKET"] else {
            throw XCTSkip("A separately started synthetic CodexUsageStatus V2 fixture is required.")
        }
        let client = DesktopCodexQuotaBridgeClient(socketURL: URL(fileURLWithPath: socketPath), automaticallyRefresh: false)
        defer { client.stop() }
        await client.refreshNow()
        let snapshot = try XCTUnwrap(client.snapshotV2)
        XCTAssertEqual(snapshot.sourceProfileID, UUID(uuidString: "11111111-1111-4111-8111-111111111111"))
        XCTAssertEqual(snapshot.account?.displayIdentity, "source@example.test")
        XCTAssertEqual(DesktopQuotaV2Presentation.window(snapshot.fiveHour, in: snapshot, now: Date())?.remainingPercent, 75)
        XCTAssertEqual(DesktopQuotaV2Presentation.window(snapshot.sevenDay, in: snapshot, now: Date())?.remainingPercent, 10)
        XCTAssertEqual(DesktopQuotaV2Presentation.credits(snapshot, now: Date())?.count, 3)
    }
}
