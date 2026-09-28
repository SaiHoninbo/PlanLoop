import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct AuthorityBrokerServiceTests {
    @Test
    func malformedEncodedRequestReturnsBoundedInvalidRequestEnvelope() async throws {
        let fetcher = RecordingAuthorityFetcher()
        let socketPath = try temporarySocketPath()
        let service = AuthorityBrokerService(snapshotFetcher: fetcher, socketPath: socketPath)
        service.start(configuration: configuration(activeSessionId: "session-1"))
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        let response = try await Task.detached {
            try AuthorityBrokerUnixSocketTestClient.roundTrip(Data("not-json\n".utf8), to: socketPath)
        }.value
        let error = try JSONDecoder().decode(AuthorityBrokerErrorResponse.self, from: response)
        #expect(error == AuthorityBrokerErrorResponse(requestId: "invalid-request", errorCode: .invalidRequest))
        #expect(response.count < 256)
        #expect(fetcher.inputs.isEmpty)
    }

    @Test
    func stoppedAuthorityBrokerReturnsBoundedBrokerNotReady() async throws {
        let fetcher = RecordingAuthorityFetcher()
        let socketPath = try temporarySocketPath()
        let service = AuthorityBrokerService(snapshotFetcher: fetcher, socketPath: socketPath)
        service.start(configuration: configuration(activeSessionId: "session-1"))
        service.stop()
        defer { try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent()) }

        let result = await service.handle(AuthorityBrokerRequest(
            requestId: "request-after-stop",
            runId: "run-1",
            purpose: .planIdentityVerify,
            expectedSessionId: "session-1",
            expectedAuthorityRevision: nil,
        ))
        #expect(result == .rejected(AuthorityBrokerErrorResponse(
            requestId: "request-after-stop",
            errorCode: .brokerNotReady,
        )))
        #expect(fetcher.inputs.isEmpty)
    }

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
    func ownerCapabilitySnapshotFetcherReusesBrokerPathAndRejectsOtherSession() async throws {
        let recorder = RecordingAuthorityFetcher()
        let socketPath = try temporarySocketPath()
        let service = AuthorityBrokerService(snapshotFetcher: recorder, socketPath: socketPath)
        service.start(configuration: configuration(activeSessionId: "session-1"))
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        let fetcher = try #require(service.ownerCapabilitySnapshotFetcher())
        let input = AuthoritySnapshotFetchInput(
            deviceId: "device-1",
            sessionId: "session-1",
            requestId: "owner-request-1",
            runId: "owner-run-1",
            purpose: .executionGate,
            expectedAuthorityRevision: 7,
        )
        let snapshot = try await fetcher.fetch(input)
        #expect(snapshot.requestId == input.requestId)
        #expect(snapshot.runId == input.runId)
        #expect(recorder.inputs == [input])

        do {
            _ = try await fetcher.fetch(AuthoritySnapshotFetchInput(
                deviceId: "device-1",
                sessionId: "session-2",
                requestId: "owner-request-2",
                runId: "owner-run-2",
                purpose: .executionGate,
                expectedAuthorityRevision: 7,
            ))
            Issue.record("Broker-bound authority fetch must reject a non-current session")
        } catch {
            #expect(error is AuthoritySnapshotCloudClientError)
        }
        #expect(recorder.inputs == [input])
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
            localPort: DesktopConfiguration.managedMCPPort,
            cloudBaseURL: "https://cloud.example",
            enrolledDeviceId: "device-1",
            activeSessionId: activeSessionId,
        )
    }

    private func temporarySocketPath() throws -> URL {
        let cacheDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .resolvingSymlinksInPath()
        let parent = cacheDirectory
            // Keep the fixture well below Darwin's sockaddr_un.sun_path
            // limit. The production socket keeps its invalidPath guard; this
            // test must only avoid manufacturing an overlong path.
            .appendingPathComponent("pl-\(UUID().uuidString.prefix(8))", isDirectory: true)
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

    func fetch(_ input: AuthoritySnapshotFetchInput) async throws -> SessionAuthoritySnapshot {
        inputs.append(input)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let now = Date()
        return .active(ActiveAuthoritySnapshot(
            snapshotVersion: 1,
            snapshotKind: .activeAuthority,
            requestId: input.requestId,
            runId: input.runId,
            purpose: input.purpose,
            sessionId: input.sessionId,
            workspaceId: "workspace-1",
            deviceId: input.deviceId,
            projectId: "project_ref-01",
            repositoryId: "repo-1",
            activeGoalRef: "PL_CONTROL_PLANE_G1",
            authorityRevision: returnedAuthorityRevision ?? input.expectedAuthorityRevision ?? 1,
            expectedAuthorityRevision: input.expectedAuthorityRevision,
            sessionStatus: .active,
            deviceStatus: .active,
            observedAt: formatter.string(from: now),
            expiresAt: formatter.string(from: now.addingTimeInterval(60)),
            classificationReasons: [],
        ))
    }
}
