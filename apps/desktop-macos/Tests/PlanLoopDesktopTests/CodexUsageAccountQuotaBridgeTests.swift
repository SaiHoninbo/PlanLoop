import CodexUsageStatusCore
import Foundation
import XCTest
@testable import PlanLoopDesktop

final class CodexUsageAccountQuotaBridgeTests: XCTestCase {
    func testExplicitMalformedStagingProfileCannotFallBackToProduction() throws {
        XCTAssertThrowsError(try CodexUsageAccountQuotaBridgePaths.selected(
            environment: [CodexUsageAccountQuotaBridgePaths.profileEnvironmentKey: "not-a-uuid"],
        )) { error in
            XCTAssertEqual(error as? CodexUsageAccountQuotaBridgePathError, .invalidProfileID)
        }

        let profileID = UUID()
        let temporaryDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        XCTAssertEqual(
            try CodexUsageAccountQuotaBridgePaths.selected(
                environment: [CodexUsageAccountQuotaBridgePaths.profileEnvironmentKey: profileID.uuidString],
                temporaryDirectory: temporaryDirectory,
            ),
            CodexUsageAccountQuotaBridgePaths.staging(
                profileID: profileID,
                temporaryDirectory: temporaryDirectory,
            ),
        )
    }

    @MainActor
    func testMissingProducerWithoutObservationRemainsNotProven() async throws {
        let parent = try makePrivateTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: parent) }

        let client = CodexUsageAccountQuotaBridgeClient(
            socketURL: parent.appendingPathComponent("probe.sock"),
            automaticallyRefresh: false,
        )
        await client.refreshNow()

        XCTAssertEqual(client.accountQuotaSnapshot.availability, .notProven)
        XCTAssertNil(client.accountQuotaSnapshot.observedAt)
    }

    @MainActor
    func testSnapshotRoundTripStopAndReconnectPreservesLastObservation() async throws {
        let profileID = UUID()
        let temporaryDirectory = try makePrivateTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: temporaryDirectory) }
        let stagingSocketURL = CodexUsageAccountQuotaBridgePaths.staging(
            profileID: profileID,
            temporaryDirectory: temporaryDirectory,
        )
        XCTAssertLessThan(stagingSocketURL.path.utf8.count, 104)
        XCTAssertTrue(stagingSocketURL.path.contains(profileID.uuidString.replacingOccurrences(of: "-", with: "").lowercased()))
        let socketURL = temporaryDirectory.appendingPathComponent("quota-bridge.sock", isDirectory: false)
        let firstObservedAt = Date(timeIntervalSince1970: 1_797_000_000)
        let source = MutableAccountQuotaSource(snapshot: CodexUsageAccountQuotaSnapshot(
            availability: .available,
            observedAt: firstObservedAt,
            accountDisplayIdentity: "boss@example.test",
            plan: "Plus",
            appVersion: "1.2.3",
            rollingQuotaPercent: 92,
            quotaWindowLabel: "7 天",
            quotaRemainingDuration: "5 天 3 小時",
            resetAt: firstObservedAt.addingTimeInterval(60),
            resetCredits: 2,
            resetCreditExpiry: firstObservedAt.addingTimeInterval(120)
        ))
        let server = CodexUsageAccountQuotaBridgeServer(socketURL: socketURL, source: source)
        do {
            try server.start()
        } catch {
            XCTFail("Initial account/quota bridge start failed at \(socketURL.path): \(error)")
            return
        }
        let directResponse = try await Task.detached(priority: .userInitiated) {
            try SecureUnixRequestResponseTransport.roundTrip(
                request: CodexUsageAccountQuotaBridgeCodec.snapshotRequest(),
                to: socketURL,
                maximumFrameSize: CodexUsageAccountQuotaBridgeCodec.maximumFrameSize,
            )
        }.value
        XCTAssertEqual(
            try CodexUsageAccountQuotaBridgeCodec.decodeSnapshotResponse(directResponse),
            source.accountQuotaSnapshot,
        )
        let client = CodexUsageAccountQuotaBridgeClient(
            socketURL: socketURL,
            automaticallyRefresh: false
        )
        defer {
            client.stop()
            server.stop()
        }

        await client.refreshNow()
        XCTAssertEqual(client.accountQuotaSnapshot, source.accountQuotaSnapshot)
        let socketAttributes = try FileManager.default.attributesOfItem(atPath: socketURL.path)
        XCTAssertEqual((socketAttributes[.posixPermissions] as? NSNumber)?.intValue, 0o600)
        let parentAttributes = try FileManager.default.attributesOfItem(
            atPath: socketURL.deletingLastPathComponent().path
        )
        XCTAssertEqual((parentAttributes[.posixPermissions] as? NSNumber)?.intValue, 0o700)

        server.stop()
        await client.refreshNow()
        XCTAssertEqual(client.accountQuotaSnapshot.availability, .unavailable)
        XCTAssertEqual(client.accountQuotaSnapshot.observedAt, firstObservedAt)
        XCTAssertEqual(client.accountQuotaSnapshot.rollingQuotaPercent, 92)

        let secondObservedAt = firstObservedAt.addingTimeInterval(30)
        source.accountQuotaSnapshot = CodexUsageAccountQuotaSnapshot(
            availability: .available,
            observedAt: secondObservedAt,
            accountDisplayIdentity: "boss@example.test",
            plan: "Plus",
            appVersion: "1.2.3",
            rollingQuotaPercent: 91,
            quotaWindowLabel: "7 天",
            quotaRemainingDuration: "5 天 2 小時",
            resetAt: secondObservedAt.addingTimeInterval(60),
            resetCredits: 1,
            resetCreditExpiry: secondObservedAt.addingTimeInterval(90)
        )
        let restartedServer = CodexUsageAccountQuotaBridgeServer(socketURL: socketURL, source: source)
        do {
            try restartedServer.start()
        } catch {
            XCTFail("Restarted account/quota bridge start failed: \(error)")
            return
        }
        defer { restartedServer.stop() }
        await client.refreshNow()
        XCTAssertEqual(client.accountQuotaSnapshot.availability, .available)
        XCTAssertEqual(client.accountQuotaSnapshot.observedAt, secondObservedAt)
        XCTAssertEqual(client.accountQuotaSnapshot.rollingQuotaPercent, 91)
    }

    func testCodecEnforcesExactVersionedCredentialFreeSchema() throws {
        let snapshot = CodexUsageAccountQuotaSnapshot(
            availability: .available,
            observedAt: Date(timeIntervalSince1970: 1_797_000_000),
            accountDisplayIdentity: "boss@example.test",
            plan: "Plus",
            rollingQuotaPercent: 0,
            quotaWindowLabel: "7 天",
            quotaRemainingDuration: "已重置",
            resetCredits: 0
        )
        let encoded = try CodexUsageAccountQuotaBridgeCodec.encodeSnapshotResponse(snapshot)
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["protocolVersion", "snapshot"])
        let nested = try XCTUnwrap(object["snapshot"] as? [String: Any])
        XCTAssertEqual(
            Set(nested.keys),
            [
                "availability", "observedAt", "accountDisplayIdentity", "plan", "appVersion",
                "rollingQuotaPercent", "quotaWindowLabel", "quotaRemainingDuration", "resetAt",
                "resetCredits", "resetCreditExpiry",
            ]
        )
        XCTAssertEqual(try CodexUsageAccountQuotaBridgeCodec.decodeSnapshotResponse(encoded), snapshot)

        var hostile = object
        var hostileSnapshot = nested
        hostileSnapshot["accessToken"] = "must-not-cross"
        hostile["snapshot"] = hostileSnapshot
        let hostileData = try JSONSerialization.data(withJSONObject: hostile)
        XCTAssertThrowsError(try CodexUsageAccountQuotaBridgeCodec.decodeSnapshotResponse(hostileData))

        XCTAssertTrue(CodexUsageAccountQuotaBridgeCodec.isSnapshotRequest(
            CodexUsageAccountQuotaBridgeCodec.snapshotRequest()
        ))
        XCTAssertFalse(CodexUsageAccountQuotaBridgeCodec.isSnapshotRequest(
            Data("{\"operation\":\"snapshot\",\"protocolVersion\":1,\"authToken\":\"no\"}".utf8)
        ))
    }

    func testHUDProjectionKeepsObservedZeroAndSourceUnavailableDistinct() {
        let observedAt = Date(timeIntervalSince1970: 1_797_000_000)
        let availableProjection = PlanLoopHUDUsageProjection.project(CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [],
            lastObservedAt: nil,
            tokenRateRetentionSeconds: 30,
            accountQuotaSnapshot: CodexUsageAccountQuotaSnapshot(
                availability: .available,
                observedAt: observedAt,
                rollingQuotaPercent: 0,
                quotaWindowLabel: "7 天",
                quotaRemainingDuration: "已重置",
            ),
        ), now: observedAt)
        guard case .available(let availableValue, _) = availableProjection.rollingQuota else {
            return XCTFail("An observed zero quota must remain available data.")
        }
        XCTAssertEqual(availableValue, "0%")

        let unavailableProjection = PlanLoopHUDUsageProjection.project(CodexUsageProjectionSnapshot(
            availability: .available,
            trackedSessions: [],
            lastObservedAt: nil,
            tokenRateRetentionSeconds: 30,
            accountQuotaSnapshot: CodexUsageAccountQuotaSnapshot(
                availability: .unavailable,
                observedAt: observedAt,
                rollingQuotaPercent: 0,
                quotaWindowLabel: "7 天",
            ),
        ))
        guard case .sourceUnavailable(let lastObservation) = unavailableProjection.rollingQuota else {
            return XCTFail("An unavailable account/quota source must not project a numeric quota.")
        }
        XCTAssertNotNil(lastObservation)
    }

    private func makePrivateTemporaryDirectory() throws -> URL {
        let directory = URL(fileURLWithPath: "/private/tmp", isDirectory: true)
            .appendingPathComponent("planloop-codex-usage-bridge-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: false,
            attributes: [.posixPermissions: NSNumber(value: 0o700)],
        )
        return directory
    }
}

@MainActor
private final class MutableAccountQuotaSource: CodexUsageAccountQuotaProjectionSource {
    var accountQuotaSnapshot: CodexUsageAccountQuotaSnapshot

    init(snapshot: CodexUsageAccountQuotaSnapshot) {
        accountQuotaSnapshot = snapshot
    }
}
