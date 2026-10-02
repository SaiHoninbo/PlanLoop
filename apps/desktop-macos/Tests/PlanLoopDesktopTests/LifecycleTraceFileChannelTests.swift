import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct LifecycleTraceFileChannelTests {
    private func makeTemporaryDirectory() throws -> URL {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-lifecycle-trace-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        return directory
    }

    @Test
    func writesOnlyAllowlistedStagesWithRestrictedPermissions() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }

        let channel = try LifecycleTraceFileChannel(directoryURL: directory)
        channel.append(stage: "lifecycleTask.enter")
        channel.append(stage: "planLoopHumanAuth.ready")
        // The removed vendor-specific userinfo probe is intentionally no
        // longer part of the lifecycle allowlist.
        channel.append(stage: "legacyUserInfoProbe.started")
        channel.append(stage: "legacyUserInfoProbe.completed")
        channel.append(stage: "planLoopHumanAuth.ready requestId=forbidden")

        let directoryAttributes = try FileManager.default.attributesOfItem(atPath: channel.directoryURL.path)
        let fileAttributes = try FileManager.default.attributesOfItem(atPath: channel.fileURL.path)
        #expect((directoryAttributes[.posixPermissions] as? NSNumber)?.intValue == 0o700)
        #expect((fileAttributes[.posixPermissions] as? NSNumber)?.intValue == 0o600)
        let lines = try String(contentsOf: channel.fileURL, encoding: .utf8)
            .split(separator: "\n")
            .map { try JSONDecoder().decode(StageRecord.self, from: Data($0.utf8)) }
        #expect(lines.map(\.stage) == ["lifecycleTask.enter", "planLoopHumanAuth.ready"])
        #expect(lines.map(\.sequence) == [1, 2])
        #expect(lines.allSatisfy { $0.schemaVersion == 1 && !$0.timestamp.isEmpty })
        #expect(lines.allSatisfy { $0.keys == ["schemaVersion", "sequence", "timestamp", "stage"] })
    }

    @Test
    func initializationTruncatesPreviousStages() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }

        let first = try LifecycleTraceFileChannel(directoryURL: directory)
        first.append(stage: "run.enter")
        let second = try LifecycleTraceFileChannel(directoryURL: directory)

        #expect(try String(contentsOf: second.fileURL, encoding: .utf8) == "")
    }

    @Test
    func persistsOnlyBoundedOAuthAndFreshSessionStagesAndStageOnlyRecords() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }

        let channel = try LifecycleTraceFileChannel(directoryURL: directory)
        let allowedStages = [
            "oauth.authenticationSession.created",
            "oauth.authenticationSession.start.called",
            "oauth.authenticationSession.start.returned_true",
            "oauth.authenticationSession.start.returned_false",
            "oauth.callback.received",
            "oauth.callback.failed",
            "oauth.session.cancelled",
            "freshSessionWorkContext.request.started",
            "freshSessionWorkContext.response.received",
            "freshSessionWorkContext.decode.failed",
            "freshSessionWorkContext.request.failed",
            "cloud.request.rejected",
            "freshSessionWorkContext.failed",
            "freshSessionWorkContext.readback.received",
            "freshSessionWorkContext.selection.failed",
            "freshSessionWorkContext.intent.missing",
            "freshSessionWorkContext.configuration.ready",
        ]
        for stage in allowedStages {
            channel.append(stage: stage)
        }
        channel.append(stage: "freshSessionWorkContext.request.started token=forbidden")
        channel.append(stage: "freshSessionWorkContext.selection.failed workspaceId=forbidden")
        channel.append(stage: "freshSessionWorkContext.arbitrary")

        let records = try String(contentsOf: channel.fileURL, encoding: .utf8)
            .split(separator: "\n")
            .map { try JSONDecoder().decode(StageRecord.self, from: Data($0.utf8)) }
        #expect(records.map(\.stage) == allowedStages)
        #expect(records.map(\.sequence) == Array(1...allowedStages.count))
        #expect(records.allSatisfy { $0.keys == ["schemaVersion", "sequence", "timestamp", "stage"] })
        #expect(records.allSatisfy { $0.schemaVersion == 1 && !$0.timestamp.isEmpty })
    }

    @Test
    func persistsOnlyBoundedPostFreshSessionOperationStagesAndStageOnlyRecords() throws {
        let directory = try makeTemporaryDirectory()
        defer { try? FileManager.default.removeItem(at: directory) }

        let channel = try LifecycleTraceFileChannel(directoryURL: directory)
        let allowedStages = [
            "deviceEnrollment.challenge.started",
            "deviceEnrollment.challenge.rejected",
            "deviceEnrollment.challenge.accepted",
            "deviceEnrollment.activeDeviceRecovery.started",
            "deviceEnrollment.submission.started",
            "deviceEnrollment.submission.rejected",
            "deviceEnrollment.submission.accepted",
            "deviceEnrollment.status.started",
            "deviceEnrollment.status.rejected",
            "deviceEnrollment.status.accepted",
            "desktopLease.acquire.started",
            "desktopLease.acquire.rejected",
            "desktopLease.acquire.accepted",
            "desktopLease.acquire.skipped",
            "desktopLease.acquire.unavailable",
            "controlAuthority.establish.started",
            "controlAuthority.establish.rejected",
            "controlAuthority.establish.accepted",
        ]
        for stage in allowedStages {
            channel.append(stage: stage)
        }
        channel.append(stage: "deviceEnrollment.challenge.started detail=private")
        channel.append(stage: "deviceEnrollment.arbitrary")

        let records = try String(contentsOf: channel.fileURL, encoding: .utf8)
            .split(separator: "\n")
            .map { try JSONDecoder().decode(StageRecord.self, from: Data($0.utf8)) }
        #expect(records.map(\.stage) == allowedStages)
        #expect(records.map(\.sequence) == Array(1...allowedStages.count))
        #expect(records.allSatisfy { $0.keys == ["schemaVersion", "sequence", "timestamp", "stage"] })
        #expect(records.allSatisfy { $0.schemaVersion == 1 && !$0.timestamp.isEmpty })
    }

    private struct StageRecord: Decodable {
        let schemaVersion: Int
        let sequence: Int
        let timestamp: String
        let stage: String
        let keys: Set<String>

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: AnyCodingKey.self)
            schemaVersion = try container.decode(Int.self, forKey: AnyCodingKey("schemaVersion"))
            sequence = try container.decode(Int.self, forKey: AnyCodingKey("sequence"))
            timestamp = try container.decode(String.self, forKey: AnyCodingKey("timestamp"))
            stage = try container.decode(String.self, forKey: AnyCodingKey("stage"))
            keys = Set(container.allKeys.map(\.stringValue))
        }
    }

    private struct AnyCodingKey: CodingKey {
        let stringValue: String
        let intValue: Int? = nil

        init(_ string: String) { stringValue = string }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { return nil }
    }
}
