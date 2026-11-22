import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct PlanLoopRuntimeServiceTests {
    @Test
    func managedReadinessRequiresTheFormal8888Port() {
        #expect(PlanLoopRuntimeService.isFormalManagedPort(DesktopConfiguration.managedMCPPort))
        #expect(!PlanLoopRuntimeService.isFormalManagedPort(8787))
        #expect(!PlanLoopRuntimeService.isFormalManagedPort(18787))
    }

    @Test
    @MainActor
    func companionEnvironmentIsAnExplicitNonCredentialAllowlist() {
        let environment = PlanLoopRuntimeService.companionChildEnvironment(
            codexHomeDirectory: "/private/PlanLoop Desktop/Managed Companion/codex-home",
            temporaryDirectory: "/tmp/planloop",
        )

        #expect(environment == [
            "HOME": "/private/PlanLoop Desktop/Managed Companion/codex-home",
            "CODEX_HOME": "/private/PlanLoop Desktop/Managed Companion/codex-home",
            "LANG": "en_US.UTF-8",
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "TMPDIR": "/tmp/planloop",
        ])
        #expect(!environment.keys.contains("OPENAI_API_KEY"))
        #expect(!environment.keys.contains("CLOUD_ACCESS_TOKEN"))
    }

    @Test
    @MainActor
    func launchesConstructionOnlyCompanionFromDesktopManagedWorkspaceRoot() throws {
        let fixture = URL(fileURLWithPath: "/tmp", isDirectory: true)
            .appendingPathComponent("PlanLoopCompanionLifecycleFixture-\(UUID().uuidString).bundle", isDirectory: true)
        let runtime = fixture.appendingPathComponent("Contents/Resources/Runtime", isDirectory: true)
        let companion = runtime.appendingPathComponent("codex-companion/dist/src", isDirectory: true)
        let appSupport = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCompanionApplicationSupport-\(UUID().uuidString)", isDirectory: true)
        let workingDirectoryReadback = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCompanionWorkingDirectory-\(UUID().uuidString).txt")
        let environmentReadback = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCompanionEnvironment-\(UUID().uuidString).txt")
        let bridgeReadback = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCompanionBridge-\(UUID().uuidString).jsonl")

        try FileManager.default.createDirectory(at: companion, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: fixture.appendingPathComponent("Contents/Info.plist"))
        try Data().write(to: companion.appendingPathComponent("companionProcess.js"))
        let node = runtime.appendingPathComponent("node")
        let script = """
        #!/bin/sh
        pwd > '\(workingDirectoryReadback.path)'
        printf '%s\\n' "$HOME" "$CODEX_HOME" "${CLOUD_ACCESS_TOKEN-unset}" "$1" "$PLANLOOP_RUNTIME_DIRECTORY" > '\(environmentReadback.path)'
        printf '%s\\n' '{"contractVersion":1,"messageType":"capability.hello"}'
        cat > '\(bridgeReadback.path)'
        """
        try script.write(to: node, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: node.path)

        let workspaceRoot = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: appSupport)
        let service = PlanLoopRuntimeService(
            bundle: try #require(Bundle(url: fixture)),
            companionWorkspaceRoot: workspaceRoot,
        )
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: fixture)
            try? FileManager.default.removeItem(at: appSupport)
            try? FileManager.default.removeItem(at: workingDirectoryReadback)
            try? FileManager.default.removeItem(at: environmentReadback)
            try? FileManager.default.removeItem(at: bridgeReadback)
        }

        #expect(service.startCompanion())
        for _ in 0..<100 where !FileManager.default.fileExists(atPath: workingDirectoryReadback.path) {
            RunLoop.current.run(until: Date().addingTimeInterval(0.01))
        }

        let actualWorkingDirectory = try String(contentsOf: workingDirectoryReadback, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        #expect(actualWorkingDirectory.contains(appSupport.lastPathComponent))
        #expect(actualWorkingDirectory.hasSuffix("/PlanLoop Desktop/Managed Companion/workspaces"))

        for _ in 0..<100 where !FileManager.default.fileExists(atPath: environmentReadback.path) {
            RunLoop.current.run(until: Date().addingTimeInterval(0.01))
        }
        let childEnvironment = try String(contentsOf: environmentReadback, encoding: .utf8)
            .split(whereSeparator: \.isNewline)
            .map(String.init)
        let codexHomeURL = try #require(workspaceRoot.codexHomeURL)
        let codexHomePath = try #require(BundleRuntimeLocator.canonicalFilesystemPath(codexHomeURL.path))
        let entrypointPath = try #require(BundleRuntimeLocator.canonicalFilesystemPath(companion.appendingPathComponent("companionProcess.js").path))
        let runtimePath = try #require(BundleRuntimeLocator.canonicalFilesystemPath(runtime.path))
        #expect(childEnvironment == [codexHomePath, codexHomePath, "unset", entrypointPath, runtimePath])

        let now = Date()
        let authority = DesktopExecutionAdmissionBindingTests.authorityForTrustedIntent()
        let jobId = "12121212-1212-4212-8212-121212121212"
        let path = "Tests/FeatureTests.swift"
        let receipt = try DesktopExecutionAdmissionBindingTests.admissionReadback(
            now: now, leaseRepositoryBindingId: try #require(authority.goalRepoBindingId),
            leaseOwnerId: authority.deviceId, engineeringExecutionJobId: jobId, allowedRelativePaths: [path],
        )
        let timestamp = ISO8601DateFormatter().string(from: now)
        let job = EngineeringExecutionJobClaim(
            jobId: jobId, intentId: try #require(authority.projectRef), intentRevisionId: "revision-2",
            goalId: try #require(authority.goalId), goalVersionId: try #require(authority.goalVersionId),
            repositoryId: try #require(authority.repositoryId), repositoryBindingId: try #require(authority.goalRepoBindingId),
            deviceId: authority.deviceId, executionRunId: receipt.executionRunId, requestedPaths: [path],
            status: "RUNNING", createdAt: timestamp, claimedAt: timestamp, successorRootIntentId: nil,
            unstartedRecoveryLeaseId: "13131313-1313-4313-8313-131313131313",
        )
        let owner = try #require(DesktopCompanionOwnerBinding(authority: authority, admitted: receipt, job: job, now: now))
        let admission = try #require(DesktopExecutionAdmissionBinding(ownerBinding: owner, readback: receipt, now: now))
        #expect(service.bindCompanionOwner(owner))
        #expect(service.bindCompanionExecutionAdmission(admission, refreshBridgeCapabilities: true))

        var lines: [Substring] = []
        for _ in 0..<100 {
            let data = try? String(contentsOf: bridgeReadback, encoding: .utf8)
            lines = data?.split(whereSeparator: \.isNewline) ?? []
            if lines.count == 4 { break }
            RunLoop.current.run(until: Date().addingTimeInterval(0.01))
        }
        let frames = try lines.map { line in
            try #require(JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any])
        }
        #expect(frames.compactMap { $0["messageType"] as? String } == [
            "capability.hello", "owner.binding", "capability.hello", "execution.admission.binding",
        ])
        let admissionFrame = try #require(frames.last)
        let leaseFrame = try #require(admissionFrame["writerLease"] as? [String: Any])
        #expect(admissionFrame["requestId"] as? String == receipt.requestId)
        #expect(leaseFrame["leaseId"] as? String == receipt.writerLease.leaseId)
        #expect(leaseFrame["expiresAt"] as? String == receipt.writerLease.expiresAt)

        service.stop()
        let entrypoint = companion.appendingPathComponent("companionProcess.js")
        let alternateEntrypoint = runtime.appendingPathComponent("alternate-entrypoint.js")
        try FileManager.default.moveItem(at: entrypoint, to: alternateEntrypoint)
        try FileManager.default.createSymbolicLink(at: entrypoint, withDestinationURL: alternateEntrypoint)
        #expect(!service.startCompanion())
    }

    @Test
    @MainActor
    func dispatchedRunObservationUsesOnlyTheReviewCommandAndExistingPrivateRoots() async throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDispatchedRun-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let fixture = directory.appendingPathComponent("Fixture.bundle", isDirectory: true)
        let runtime = fixture.appendingPathComponent("Contents/Resources/Runtime", isDirectory: true)
        let companion = runtime.appendingPathComponent("codex-companion/dist/src", isDirectory: true)
        try FileManager.default.createDirectory(at: companion, withIntermediateDirectories: true)
        try Data("{}".utf8).write(to: fixture.appendingPathComponent("Contents/Info.plist"))
        try Data().write(to: companion.appendingPathComponent("companionProcess.js"))

        let roots = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: directory)
        _ = try roots.prepare()
        _ = try roots.prepareCodexHome()
        _ = try roots.prepareCandidateBytesRoot()
        let existing = try roots.existingReconciliationDirectories()
        let node = runtime.appendingPathComponent("node")
        let script = """
        #!/bin/sh
        set -eu
        [ "$2" = --observe-dispatched-run ]
        [ "$PWD" = "\(existing.workspace.path)" ]
        [ "$CODEX_HOME" = "\(existing.codexHome)" ]
        [ "$PLANLOOP_CANDIDATE_BYTES_ROOT" = "\(existing.candidateBytes)" ]
        [ "$PLANLOOP_CANONICAL_REPOSITORY_PATH" = "/private/tmp/planloop-approved-repo" ]
        [ -z "${CLOUD_ACCESS_TOKEN-}" ] && [ -z "${PLANLOOP_OWNER_CAPABILITY_SOCKET-}" ]
        review=$(/bin/cat)
        case "$review" in *'"recoveryId":null'*) ;; *) exit 3 ;; esac
        exec /bin/cat "\(companion.path)/review-reply.json"
        """
        try script.write(to: node, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: node.path)

        let readback = DesktopDispatchedRunReconciliationReadback(
            contractVersion: 1, messageType: "execution.run.dispatched-reconciliation.readback",
            observedAt: "2026-11-22T02:00:00.000Z", jobId: "job-1", executionRunId: "run-1",
            goalId: "goal-1", goalVersionId: "version-1", repositoryId: "repo-1", repositoryBindingId: "binding-1",
            deviceId: "device-1", sessionId: "session-1", authorityRevision: 4,
            leaseId: "lease-1", leaseEpoch: 5, leaseFencingToken: 5,
            approvedRelativePath: "Tests/Original.test.ts", expectedHead: String(repeating: "a", count: 40),
            scopeDigest: String(repeating: "b", count: 64),
            custody: .init(status: .fenceRequired, currentEpoch: 5, currentFencingToken: 5, recoveryId: nil),
            executionAuthority: false,
        )
        var reply = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(readback)) as? [String: Any])
        reply["messageType"] = "execution.run.dispatched-reconciliation.observation"
        reply["checkpointDigest"] = String(repeating: "c", count: 64)
        reply["rolloutDigest"] = String(repeating: "d", count: 64)
        reply["toolAttempts"] = 2
        reply["localOutcome"] = "NO_SOURCE_CHANGES_OBSERVED"
        let replyPath = companion.appendingPathComponent("review-reply.json")
        try JSONSerialization.data(withJSONObject: reply).write(to: replyPath)

        let service = PlanLoopRuntimeService(bundle: try #require(Bundle(url: fixture)), companionWorkspaceRoot: roots)
        let result = try await service.observeDispatchedRun(readback, canonicalRepositoryPath: "/private/tmp/planloop-approved-repo")
        #expect(result.executionRunId == readback.executionRunId)
        #expect(!result.executionAuthority)
        #expect(!service.isCompanionRunning)

        reply["approvedRelativePath"] = "Tests/Other.test.ts"
        try JSONSerialization.data(withJSONObject: reply).write(to: replyPath)
        do {
            _ = try await service.observeDispatchedRun(readback, canonicalRepositoryPath: "/private/tmp/planloop-approved-repo")
            Issue.record("Companion response with a different approved path was accepted")
        } catch DesktopCodexGoalAdoptionError.invalidReadback {
            #expect(!service.isCompanionRunning)
        }
    }

    @Test
    func selectsPlanLoopBootstrapRootFromMultiRootConfiguration() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopBootstrapFixture-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let roots = [
            RepoRoot(alias: "idin_pm", path: "/tmp/idin_pm"),
            RepoRoot(alias: "planloop", path: root.path),
            RepoRoot(alias: "desktop_control", path: "/tmp/desktop_control"),
        ]

        let selected = PlanLoopRuntimeService.managedBootstrapRoot(from: roots)

        #expect(selected?.alias == "planloop")
        #expect(selected?.path == root.path)
    }

    @Test
    func rejectsMissingOrAmbiguousPlanLoopBootstrapRoot() throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopBootstrapFixture-\(UUID().uuidString)", isDirectory: true)
        let secondRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopBootstrapFixture-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: secondRoot, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: root)
            try? FileManager.default.removeItem(at: secondRoot)
        }

        #expect(
            PlanLoopRuntimeService.managedBootstrapRoot(from: [
                RepoRoot(alias: "idin_pm", path: root.path),
            ]) == nil
        )
        #expect(
            PlanLoopRuntimeService.managedBootstrapRoot(from: [
                RepoRoot(alias: "planloop", path: root.appendingPathComponent("missing").path),
            ]) == nil
        )
        #expect(
            PlanLoopRuntimeService.managedBootstrapRoot(from: [
                RepoRoot(alias: "planloop", path: root.path),
                RepoRoot(alias: "planloop", path: secondRoot.path),
            ]) == nil
        )
    }

    @Test
    func decodesManagedStatusPayloadWithSnakeCaseActiveProfile() throws {
        let payload = Data("""
        {
          "status": "ok",
          "mode": "controlled_readonly",
          "server": { "name": "readonly-filesystem-mcp", "version": "0.1.0" },
          "active_profile": { "name": "default", "root_label": "BOUND_REPOSITORY", "root_count": 1 },
          "transport": { "host": "127.0.0.1", "port": 8888, "mcp_path": "/mcp" }
        }
        """.utf8)

        let decoded = try JSONDecoder().decode(ManagedRuntimeStatusResponse.self, from: payload)

        #expect(decoded.status == "ok")
        #expect(decoded.mode == "controlled_readonly")
        #expect(decoded.activeProfile.rootLabel == "BOUND_REPOSITORY")
        #expect(decoded.activeProfile.rootCount == 1)
        #expect(decoded.transport.port == DesktopConfiguration.managedMCPPort)
        #expect(decoded.transport.host == "127.0.0.1")
        #expect(decoded.transport.mcpPath == "/mcp")
    }
}
