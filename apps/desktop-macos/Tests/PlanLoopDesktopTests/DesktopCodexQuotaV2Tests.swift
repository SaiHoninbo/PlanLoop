import Foundation
import XCTest
@testable import PlanLoopDesktop

final class DesktopCodexQuotaV2Tests: XCTestCase {
    private let observedAt = Date(timeIntervalSince1970: 1_800_000_000)

    private func json(_ value: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    }

    private func rateLimits(
        primaryUsed: Int = 25,
        secondaryUsed: Int = 60,
        resetCredits: [String: Any] = [
            "availableCount": 2,
            "credits": [
                ["status": "available", "expiresAt": 1_800_001_000],
                ["status": "redeemed", "expiresAt": 1_800_000_100],
            ],
        ],
    ) throws -> Data {
        try json([
            "id": 2,
            "result": [
                "ordinaryUsageAllowed": true,
                "accountId": "opaque-account-id-must-not-be-displayed",
                "rateLimits": [
                    "limitId": "codex",
                    "planType": "plus",
                    "primary": ["usedPercent": primaryUsed, "windowDurationMins": 300, "resetsAt": 1_800_000_300],
                    "secondary": ["usedPercent": secondaryUsed, "windowDurationMins": 10_080, "resetsAt": 1_800_100_000],
                ],
                "rateLimitsByLimitId": [
                    "codex": [
                        "limitId": "codex",
                        "planType": "plus",
                        "primary": ["usedPercent": primaryUsed, "windowDurationMins": 300, "resetsAt": 1_800_000_300],
                        "secondary": ["usedPercent": secondaryUsed, "windowDurationMins": 10_080, "resetsAt": 1_800_100_000],
                    ],
                ],
                "rateLimitResetCredits": resetCredits,
            ],
        ])
    }

    private func usage() throws -> Data {
        try json([
            "id": 3,
            "result": [
                "summary": [
                    "lifetimeTokens": 1_234_567,
                    "peakDailyTokens": 45_678,
                    "longestRunningTurnSec": 540,
                    "currentStreakDays": 8,
                    "longestStreakDays": 14,
                ],
                "dailyUsageBuckets": [
                    ["startDate": String(ISO8601DateFormatter().string(from: observedAt).prefix(10)), "tokens": 12_345],
                ],
            ],
        ])
    }

    private func threadList() throws -> Data {
        try json([
            "id": 4,
            "result": [
                "data": [
                    [
                        "id": "thread-active",
                        "name": "PlanLoop task",
                        "preview": "private prompt must not be projected",
                        "createdAt": 1_799_999_000,
                        "updatedAt": 1_799_999_990,
                        "status": ["type": "active", "activeFlags": []],
                    ],
                    [
                        "id": "thread-idle",
                        "preview": "private prompt also stays hidden",
                        "createdAt": 1_799_990_000,
                        "updatedAt": 1_799_999_000,
                        "status": ["type": "idle"],
                    ],
                ],
                "nextCursor": NSNull(),
            ],
        ])
    }

    func testDecodesPublicRateLimitUsageAndThreadReadbacksWithoutPrivateAccountData() throws {
        let result = try DesktopCodexQuotaV2Codec.decode(
            rateLimitsResponse: rateLimits(),
            usageResponse: usage(),
            threadListResponse: threadList(),
            observedAt: observedAt,
        )
        XCTAssertEqual(result.availability, .available)
        XCTAssertNil(result.account?.displayIdentity)
        XCTAssertEqual(result.account?.plan, "Plus")
        XCTAssertEqual(result.fiveHour?.remainingPercent, 75)
        XCTAssertEqual(result.fiveHour?.displayName, "5 小時")
        XCTAssertEqual(result.sevenDay?.remainingPercent, 40)
        XCTAssertEqual(result.sevenDay?.displayName, "7 天")
        XCTAssertEqual(result.resetCredits?.count, 2)
        XCTAssertEqual(result.resetCredits?.earliestExpiry, Date(timeIntervalSince1970: 1_800_001_000))
        XCTAssertEqual(result.accountQuotaSnapshot.rollingQuotaPercent, 40)
        XCTAssertEqual(result.accountQuotaSnapshot.resetAt, result.sevenDay?.resetsAt)
        XCTAssertTrue(result.tokenMetrics.contains(.init(label: "帳號累計 token", value: "1,234,567")))
        XCTAssertTrue(result.tokenMetrics.contains(.init(label: "今日累積 token", value: "12,345")))
        XCTAssertEqual(result.trackedSessions.count, 2)
        XCTAssertEqual(result.trackedSessions.first?.displayName, "PlanLoop task")
        XCTAssertFalse(result.trackedSessions.contains { $0.displayName?.contains("private prompt") == true })
    }

    func testInvalidPercentAndFutureOrInvalidTimestampsFailClosed() throws {
        XCTAssertThrowsError(try DesktopCodexQuotaV2Codec.decode(
            rateLimitsResponse: rateLimits(primaryUsed: 101),
            usageResponse: nil,
            threadListResponse: nil,
            observedAt: observedAt,
        ))
        let malformed = try json(["id": 2, "result": ["rateLimits": ["primary": ["usedPercent": 25]]]])
        XCTAssertThrowsError(try DesktopCodexQuotaV2Codec.decode(
            rateLimitsResponse: malformed,
            usageResponse: nil,
            threadListResponse: nil,
            observedAt: observedAt,
        ))
    }

    func testAppServerReaderInitializesAndUsesOnlyReadMethods() throws {
        let parent = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-app-server-fixture-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: NSNumber(value: 0o700)])
        defer { try? FileManager.default.removeItem(at: parent) }
        let log = parent.appendingPathComponent("requests.jsonl")
        let executable = parent.appendingPathComponent("codex-fixture")
        let rateJSON = try String(data: rateLimits(), encoding: .utf8)!
        let usageJSON = try String(data: usage(), encoding: .utf8)!
        let threadsJSON = try String(data: threadList(), encoding: .utf8)!
        let script = """
        #!/bin/sh
        while IFS= read -r line; do
          printf '%s\\n' "$line" >> '\(log.path)'
          case "$line" in
            *'"method":"initialize"'*) printf '%s\\n' '{"id":1,"result":{}}' ;;
            *'"method":"account/rateLimits/read"'*) printf '%s\\n' '\(rateJSON)' ;;
            *'"method":"account/usage/read"'*) printf '%s\\n' '\(usageJSON)' ;;
            *'"method":"thread/list"'*) printf '%s\\n' '\(threadsJSON)' ;;
          esac
        done
        """
        try Data(script.utf8).write(to: executable)
        try FileManager.default.setAttributes([.posixPermissions: NSNumber(value: 0o700)], ofItemAtPath: executable.path)

        let reader = PlanLoopCodexAppServerQuotaReader(codexExecutableURL: executable)
        let result = try reader.read()
        XCTAssertEqual(result.availability, .available)
        let requests = try String(contentsOf: log, encoding: .utf8)
        XCTAssertTrue(requests.contains("\"method\":\"initialize\""))
        XCTAssertTrue(requests.contains("\"method\":\"initialized\""))
        XCTAssertTrue(requests.contains("\"method\":\"account/rateLimits/read\""))
        XCTAssertTrue(requests.contains("\"method\":\"account/usage/read\""))
        XCTAssertTrue(requests.contains("\"method\":\"thread/list\""))
        XCTAssertFalse(requests.contains("threadId"))
        XCTAssertFalse(requests.contains("rateLimitResetCredit/consume"))
    }

    func testReaderBoundsShutdownWhenAppServerIgnoresTermination() throws {
        let parent = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-app-server-stuck-fixture-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: false,
                                                attributes: [.posixPermissions: NSNumber(value: 0o700)])
        defer { try? FileManager.default.removeItem(at: parent) }
        let executable = parent.appendingPathComponent("codex-fixture")
        let rateBase64 = try rateLimits().base64EncodedString()
        let usageBase64 = try usage().base64EncodedString()
        let threadsBase64 = try threadList().base64EncodedString()
        let script = """
        #!/usr/bin/python3
        import base64
        import json
        import signal
        import sys
        import time

        for line in sys.stdin:
            method = json.loads(line).get("method")
            if method == "initialize":
                print('{"id":1,"result":{}}', flush=True)
            elif method == "account/rateLimits/read":
                print(base64.b64decode("\(rateBase64)").decode(), flush=True)
            elif method == "account/usage/read":
                print(base64.b64decode("\(usageBase64)").decode(), flush=True)
            elif method == "thread/list":
                signal.signal(signal.SIGTERM, signal.SIG_IGN)
                print(base64.b64decode("\(threadsBase64)").decode(), flush=True)
                while True:
                    time.sleep(60)
        """
        try Data(script.utf8).write(to: executable)
        try FileManager.default.setAttributes([.posixPermissions: NSNumber(value: 0o700)], ofItemAtPath: executable.path)

        let reader = PlanLoopCodexAppServerQuotaReader(codexExecutableURL: executable)
        let startedAt = Date()
        let result = try reader.read()

        XCTAssertEqual(result.availability, .available)
        XCTAssertLessThan(Date().timeIntervalSince(startedAt), 2.5)
    }

    @MainActor
    func testNativeClientPublishesAReadOnlySnapshotAndStopsCleanly() async {
        let expected = try! DesktopCodexQuotaV2Codec.decode(
            rateLimitsResponse: rateLimits(),
            usageResponse: usage(),
            threadListResponse: threadList(),
            observedAt: observedAt,
        )
        let client = PlanLoopCodexAppServerClient(
            reader: StaticCodexAppServerQuotaReader(result: expected),
            automaticallyRefresh: false,
        )
        XCTAssertEqual(client.accountQuotaSnapshot.availability, .checking)
        await client.refreshNow()
        XCTAssertEqual(client.state, .received(expected))
        XCTAssertEqual(client.accountQuotaSnapshot.rollingQuotaPercent, 40)
        XCTAssertEqual(client.usageProjectionSnapshot.trackedSessions.count, 2)
        client.stop()
        XCTAssertEqual(client.accountQuotaSnapshot.availability, .unavailable)
    }
}

private struct StaticCodexAppServerQuotaReader: CodexAppServerQuotaReading {
    let result: DesktopCodexQuotaV2
    func read() throws -> DesktopCodexQuotaV2 { result }
}
