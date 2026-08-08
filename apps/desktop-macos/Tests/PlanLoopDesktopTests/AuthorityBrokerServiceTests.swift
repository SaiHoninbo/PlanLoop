import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct AuthorityBrokerServiceTests {
    @Test
    func expectedSessionIsAnAssertionAndCannotSelectAnotherSession() async throws {
        let fetcher = RecordingAuthorityFetcher()
        let socketPath = try temporarySocketPath()
        let service = AuthorityBrokerService(snapshotFetcher: fetcher, socketPath: socketPath)
        service.start(configuration: configuration(activeSessionId: "session-1"))
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        let request = AuthorityBrokerRequest(
            requestId: "request-1",
            runId: "run-1",
            purpose: .planIdentityVerify,
            expectedSessionId: "session-2",
            expectedAuthorityRevision: nil,
        )
        let result = await service.handle(request)

        #expect(result == .rejected(AuthorityBrokerErrorResponse(requestId: "request-1", errorCode: .sessionMismatch)))
        #expect(fetcher.inputs.isEmpty)
    }

    @Test
    func matchingSessionForwardsOnlyBoundIdentityInputsAndReturnsSnapshot() async throws {
        let fetcher = RecordingAuthorityFetcher()
        let socketPath = try temporarySocketPath()
        let service = AuthorityBrokerService(snapshotFetcher: fetcher, socketPath: socketPath)
        service.start(configuration: configuration(activeSessionId: "session-1"))
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        let result = await service.handle(AuthorityBrokerRequest(
            requestId: "request-1",
            runId: "run-1",
            purpose: .handoffCompile,
            expectedSessionId: "session-1",
            expectedAuthorityRevision: 7,
        ))

        guard case .snapshot(let snapshot) = result else {
            Issue.record("Expected active authority snapshot")
            return
        }
        #expect(snapshot.sessionId == "session-1")
        #expect(fetcher.inputs.count == 1)
        #expect(fetcher.inputs[0].deviceId == "device-1")
        #expect(fetcher.inputs[0].sessionId == "session-1")
        #expect(fetcher.inputs[0].requestId == "request-1")
        #expect(fetcher.inputs[0].runId == "run-1")
        #expect(fetcher.inputs[0].purpose == .handoffCompile)
        #expect(fetcher.inputs[0].expectedAuthorityRevision == 7)
    }

    @Test
    func mismatchingReturnedAuthorityRevisionFailsClosed() async throws {
        let fetcher = RecordingAuthorityFetcher()
        fetcher.returnedAuthorityRevision = 8
        let socketPath = try temporarySocketPath()
        let service = AuthorityBrokerService(snapshotFetcher: fetcher, socketPath: socketPath)
        service.start(configuration: configuration(activeSessionId: "session-1"))
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        let result = await service.handle(AuthorityBrokerRequest(
            requestId: "request-revision-mismatch",
            runId: "run-1",
            purpose: .handoffCompile,
            expectedSessionId: "session-1",
            expectedAuthorityRevision: 7,
        ))

        #expect(result == .rejected(AuthorityBrokerErrorResponse(
            requestId: "request-revision-mismatch",
            errorCode: .cloudResponseInvalid,
        )))
        #expect(fetcher.inputs.count == 1)
    }

    @Test
    func mismatchingReturnedWorkspaceFailsClosed() async throws {
        let fetcher = RecordingAuthorityFetcher()
        fetcher.returnedWorkspaceId = "workspace-2"
        let socketPath = try temporarySocketPath()
        let service = AuthorityBrokerService(snapshotFetcher: fetcher, socketPath: socketPath)
        service.start(configuration: configuration(activeSessionId: "session-1"))
        defer { service.stop(); try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent()) }
        let result = await service.handle(AuthorityBrokerRequest(requestId: "request-workspace-mismatch", runId: "run-1", purpose: .handoffCompile, expectedSessionId: "session-1", expectedAuthorityRevision: 7))
        #expect(result == .rejected(AuthorityBrokerErrorResponse(requestId: "request-workspace-mismatch", errorCode: .cloudResponseInvalid)))
        #expect(fetcher.inputs.count == 1)
    }

    @Test
    func nilExpectedAuthorityRevisionDoesNotRejectActualRevision() async throws {
        let fetcher = RecordingAuthorityFetcher()
        fetcher.returnedAuthorityRevision = 8
        let socketPath = try temporarySocketPath()
        let service = AuthorityBrokerService(snapshotFetcher: fetcher, socketPath: socketPath)
        service.start(configuration: configuration(activeSessionId: "session-1"))
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        let result = await service.handle(AuthorityBrokerRequest(
            requestId: "request-revision-optional",
            runId: "run-1",
            purpose: .handoffCompile,
            expectedSessionId: "session-1",
            expectedAuthorityRevision: nil,
        ))

        guard case .snapshot(let snapshot) = result else {
            if case .rejected(let error) = result {
                Issue.record("A nil expectedAuthorityRevision must preserve the existing valid flow: \(error.errorCode.rawValue)")
            } else {
                Issue.record("A nil expectedAuthorityRevision must preserve the existing valid flow")
            }
            return
        }
        switch snapshot {
        case .active(let active):
            #expect(active.authorityRevision == 8)
            #expect(active.expectedAuthorityRevision == nil)
        case .tombstone:
            Issue.record("Expected an active authority snapshot")
        }
    }

    @Test
    func configurationChangeInvalidatesPreviousSessionAssertion() async throws {
        let fetcher = RecordingAuthorityFetcher()
        let socketPath = try temporarySocketPath()
        let service = AuthorityBrokerService(snapshotFetcher: fetcher, socketPath: socketPath)
        service.start(configuration: configuration(activeSessionId: "session-1"))
        service.reconfigure(configuration(activeSessionId: "session-2"))
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        let result = await service.handle(AuthorityBrokerRequest(
            requestId: "request-1",
            runId: "run-1",
            purpose: .executionGate,
            expectedSessionId: "session-1",
            expectedAuthorityRevision: nil,
        ))

        #expect(result == .rejected(AuthorityBrokerErrorResponse(requestId: "request-1", errorCode: .sessionMismatch)))
        #expect(fetcher.inputs.isEmpty)
    }

    private func configuration(activeSessionId: String) -> DesktopConfiguration {
        DesktopConfiguration(
            roots: [],
            tunnelHostname: "mcp.example.com",
            localPort: 8787,
            cloudflareAccessExpected: true,
            cloudBaseURL: "https://cloud.example",
            workspaceId: "workspace-1",
            enrolledDeviceId: "device-1",
            activeSessionId: activeSessionId,
        )
    }

    private func temporarySocketPath() throws -> URL {
        let cacheDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .resolvingSymlinksInPath()
        let parent = cacheDirectory
            .appendingPathComponent("planloop-authority-parent-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(
            at: parent,
            withIntermediateDirectories: false,
            attributes: [.posixPermissions: NSNumber(value: 0o700)],
        )
        return parent.appendingPathComponent("authority.sock", isDirectory: false)
    }
}

private final class RecordingAuthorityFetcher: AuthoritySnapshotFetching, @unchecked Sendable {
    var inputs: [AuthoritySnapshotFetchInput] = []
    var returnedAuthorityRevision: Int?
    var returnedWorkspaceId = "workspace-1"

    func fetch(_ input: AuthoritySnapshotFetchInput) async throws -> SessionAuthoritySnapshot {
        inputs.append(input)
        return .active(ActiveAuthoritySnapshot(
            snapshotVersion: 1,
            snapshotKind: .activeAuthority,
            requestId: input.requestId,
            runId: input.runId,
            purpose: input.purpose,
            sessionId: input.sessionId,
            workspaceId: returnedWorkspaceId,
            deviceId: input.deviceId,
            projectId: "project_ref-01",
            repositoryId: "repo-1",
            activeGoalRef: "PL_CONTROL_PLANE_G1",
            authorityRevision: returnedAuthorityRevision ?? input.expectedAuthorityRevision ?? 1,
            expectedAuthorityRevision: input.expectedAuthorityRevision,
            sessionStatus: .active,
            deviceStatus: .active,
            observedAt: "2026-07-20T00:00:00.000Z",
            expiresAt: "2026-07-20T00:01:00.000Z",
            classificationReasons: [],
        ))
    }
}
