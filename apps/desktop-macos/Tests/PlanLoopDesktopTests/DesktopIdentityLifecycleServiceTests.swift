import CryptoKit
import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct DesktopIdentityLifecycleServiceTests {
    private func makeFreshSessionTraceChannel() throws -> (directory: URL, channel: LifecycleTraceFileChannel) {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-fresh-session-trace-\(UUID().uuidString)", isDirectory: true)
        return (directory, try LifecycleTraceFileChannel(directoryURL: directory))
    }

    private func persistedStages(from channel: LifecycleTraceFileChannel) throws -> [String] {
        try String(contentsOf: channel.fileURL, encoding: .utf8)
            .split(separator: "\n")
            .compactMap { line in
                let record = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
                return record?["stage"] as? String
            }
    }

    @Test
    func desktopOwnerCapabilityActivationUsesMemoryCustodyAndBindingDelivery() async throws {
        let cloud = MockLifecycleCloud()
        let configuration = Self.configuration()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let tokens = OAuthTokens(
            accessToken: "stored-owner-access-token",
            tokenType: "Bearer",
            expiresIn: 3_600,
            refreshToken: "stored-owner-refresh-token",
        )
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: tokens,
            savedAt: Date(),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: configuration.organizationId,
        )

        let identityService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 30_000_000_000,
        )
        let authoritySocketPath = try temporaryOwnerCapabilitySocketPath(name: "authority")
        let ownerSocketPath = try temporaryOwnerCapabilitySocketPath(name: "owner")
        let authorityBroker = AuthorityBrokerService(
            snapshotFetcher: UnusedOwnerCapabilityAuthorityFetcher(),
            socketPath: authoritySocketPath,
        )
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopOwnerActivation-\(UUID().uuidString).json")
        try JSONEncoder().encode(configuration).write(to: configurationURL)
        let store = DesktopStore(
            authorityBrokerService: authorityBroker,
            identityLifecycleService: identityService,
            configurationURL: configurationURL,
            ownerCapabilitySocketPath: ownerSocketPath,
        )
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: configurationURL)
            try? FileManager.default.removeItem(at: authoritySocketPath.deletingLastPathComponent())
            try? FileManager.default.removeItem(at: ownerSocketPath.deletingLastPathComponent())
        }

        identityService.start(configuration: configuration)
        try await waitUntil {
            identityService.snapshot.state == .active
                && identityService.currentReadonlyCapabilityGrant() != nil
                && authorityBroker.snapshot.state == .ready
        }

        let grant = try #require(identityService.currentReadonlyCapabilityGrant())
        #expect(cloud.readonlyCapabilityIssueCount == 1)
        #expect(cloud.lastReadonlyCapabilitySessionId == MockLifecycleCloud.session)
        #expect(cloud.lastReadonlyCapabilityAccessToken == tokens.accessToken)
        #expect(grant.sessionId == MockLifecycleCloud.session)
        #expect(grant.token == "opaque.readonly-capability-token")
        #expect(FileManager.default.fileExists(atPath: ownerSocketPath.path) == false)

        let authority = try #require(identityService.currentAuthority)
        let binding = try makeOwnerBinding(authority: authority)
        store.recordCompanionOwnerBindingDelivery(binding, succeeded: false)
        #expect(store.activeCompanionOwnerBinding == nil)
        #expect(FileManager.default.fileExists(atPath: ownerSocketPath.path) == false)

        store.recordCompanionOwnerBindingDelivery(binding, succeeded: true)
        #expect(store.activeCompanionOwnerBinding == binding)
        #expect(FileManager.default.fileExists(atPath: ownerSocketPath.path))

        store.companionProcessDidExit()
        #expect(store.activeCompanionOwnerBinding == nil)
        #expect(FileManager.default.fileExists(atPath: ownerSocketPath.path) == false)
        identityService.stop()
        #expect(identityService.currentReadonlyCapabilityGrant() == nil)
    }

    @Test
    func dispatchedRunReconciliationReadsSameExpiredRunAndRejectsMidReviewSignout() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let (service, directory) = try await startGenesisAuthorizedLifecycle(cloud: cloud, includeFilesystemIdentity: true)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: directory)
        }
        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first)
        let jobId = UUID().uuidString.lowercased()
        let runId = UUID().uuidString.lowercased()
        let leaseId = UUID().uuidString.lowercased()
        let head = String(repeating: "b", count: 40)
        let scopeDigest = String(repeating: "a", count: 64)
        let now = Date()
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        var status = makeEngineeringWorkStatusReadback(
            authority: authority, now: now,
            writer: EngineeringWorkStatusCloudWriter(
                status: "EXPIRED", writerAuthority: "UNPROVEN", leaseId: leaseId,
                epoch: 5, fencingToken: 5, expiresAt: formatter.string(from: now.addingTimeInterval(-60)),
                reason: "fixture",
            ),
        )
        let bindingId = try #require(status.repository.repositoryBindingId)
        status.executionJob = EngineeringWorkStatusCloudExecutionJob(
            jobId: jobId, status: "RUNNING", executionRunId: runId, deviceId: authority.deviceId,
            repositoryId: repository.repositoryId, repositoryBindingId: bindingId,
            repositoryObservation: .init(head: head, branch: "main"), writerLeaseId: leaseId, terminalAt: nil,
        )
        cloud.engineeringWorkStatusReadback = status
        let custody = DesktopDispatchedRunReconciliationReadback.Custody(
            status: .fenceRequired, currentEpoch: 5, currentFencingToken: 5, recoveryId: nil,
        )
        let readback = DesktopDispatchedRunReconciliationReadback(
            contractVersion: 1, messageType: "execution.run.dispatched-reconciliation.readback",
            observedAt: formatter.string(from: now), jobId: jobId, executionRunId: runId,
            goalId: try #require(status.goal.goalId), goalVersionId: try #require(status.goal.goalVersionId),
            repositoryId: repository.repositoryId, repositoryBindingId: bindingId,
            deviceId: authority.deviceId, sessionId: authority.sessionId, authorityRevision: authority.authorityRevision,
            leaseId: leaseId, leaseEpoch: 5, leaseFencingToken: 5, approvedRelativePath: "Tests/Original.test.ts",
            expectedHead: head, scopeDigest: scopeDigest, custody: custody, executionAuthority: false,
        )
        cloud.dispatchedRunReadback = readback
        let local = EngineeringRepositoryObservation(
            root: repository.root, currentBranch: "main", currentHead: head, currentStatusDigest: scopeDigest,
            status: .fresh, reason: "fixture",
        )
        _ = try await service.fetchAuthoritativeEngineeringWorkStatus(
            currentBranch: local.currentBranch, currentHead: local.currentHead, currentStatusDigest: local.currentStatusDigest,
        )
        #expect(service.dispatchedRunReviewRepository == repository.root)
        #expect(DesktopCompanionOwnerBinding(authority: authority, readback: status) == nil)

        let observation = DesktopDispatchedRunObservation(
            contractVersion: 1, messageType: "execution.run.dispatched-reconciliation.observation",
            jobId: jobId, executionRunId: runId, leaseId: leaseId,
            approvedRelativePath: readback.approvedRelativePath, expectedHead: head, scopeDigest: scopeDigest,
            checkpointDigest: String(repeating: "c", count: 64), rolloutDigest: String(repeating: "d", count: 64),
            toolAttempts: 2, localOutcome: "NO_SOURCE_CHANGES_OBSERVED", custody: custody, executionAuthority: false,
        )
        let returned = try await service.reviewDispatchedRun(localObservation: local) { requested, repositoryPath in
            #expect(requested == readback)
            #expect(repositoryPath == BundleRuntimeLocator.canonicalFilesystemPath(repository.root.path))
            return observation
        }
        #expect(returned == observation)
        #expect(cloud.dispatchedRunRequestCount == 1)
        #expect(cloud.submittedAdmissionBodies.isEmpty)
        await #expect(throws: DesktopIdentityLifecycleError.authoritativeReadbackUnavailable) {
            try await service.reviewDispatchedRun(localObservation: local) { _, _ in
                service.stop()
                return observation
            }
        }
        #expect(cloud.dispatchedRunRequestCount == 2)
        #expect(cloud.submittedAdmissionBodies.isEmpty)
        #expect(service.dispatchedRunReviewRepository == nil)
    }

    @Test
    func writerLeaseCustodyReadbackUsesDesktopCredentialAndFailsClosedOnDriftOrExpiry() async throws {
        let cloud = MockLifecycleCloud()
        cloud.requireCompleteEngineeringWorkStatusObservation = true
        let configuration = Self.configuration()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let tokens = OAuthTokens(
            accessToken: "stored-owner-access-token",
            tokenType: "Bearer",
            expiresIn: 3_600,
            refreshToken: "stored-owner-refresh-token",
        )
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: tokens,
            savedAt: Date(),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: configuration.organizationId,
        )

        let identityService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 30_000_000_000,
        )
        identityService.start(configuration: configuration)
        defer { identityService.stop() }
        try await waitUntil { identityService.snapshot.state == .active }

        let authority = try #require(identityService.currentAuthority)
        let now = Date()
        let workStatus = makeEngineeringWorkStatusReadback(authority: authority, now: now)
        let ownerBinding = try #require(DesktopCompanionOwnerBinding(
            authority: authority,
            readback: workStatus,
            now: now,
        ))
        cloud.engineeringWorkStatusReadback = workStatus
        cloud.writerLeaseCustodyReadback = try makeWriterLeaseReadback(for: ownerBinding)
        let localObservation = EngineeringRepositoryObservation(
            root: RepoRoot(
                alias: "repo",
                path: "/tmp/planloop-writer-lease-readback",
                filesystemDeviceId: "device-1",
                filesystemInode: "inode-1",
            ),
            currentBranch: "main",
            currentHead: ownerBinding.expectedHead,
            currentStatusDigest: String(repeating: "a", count: 64),
            status: .fresh,
            reason: "fresh local observation fixture",
        )
        let invalidObservations = [
            EngineeringRepositoryObservation(
                root: localObservation.root,
                currentBranch: localObservation.currentBranch,
                currentHead: localObservation.currentHead,
                currentStatusDigest: localObservation.currentStatusDigest,
                status: .stale,
                reason: "stale local observation fixture",
            ),
            EngineeringRepositoryObservation(
                root: localObservation.root,
                currentBranch: localObservation.currentBranch,
                currentHead: nil,
                currentStatusDigest: localObservation.currentStatusDigest,
                status: .fresh,
                reason: "missing HEAD fixture",
            ),
            EngineeringRepositoryObservation(
                root: localObservation.root,
                currentBranch: localObservation.currentBranch,
                currentHead: String(repeating: "c", count: 40),
                currentStatusDigest: localObservation.currentStatusDigest,
                status: .fresh,
                reason: "mismatched HEAD fixture",
            ),
        ]
        for invalidObservation in invalidObservations {
            do {
                _ = try await identityService.fetchWriterLeaseCustodyReadback(
                    for: ownerBinding,
                    localObservation: invalidObservation,
                )
                Issue.record("stale, incomplete, or mismatched local observation unexpectedly passed")
            } catch DesktopIdentityLifecycleError.authoritativeReadbackUnavailable {
                #expect(cloud.writerLeaseReadbackRequestCount == 0)
            } catch {
                Issue.record("invalid local observation returned an unexpected error")
            }
        }
        #expect(cloud.lastEngineeringWorkStatusBranch == nil)
        #expect(cloud.lastEngineeringWorkStatusHead == nil)
        #expect(cloud.lastEngineeringWorkStatusDigest == nil)

        let readback = try await identityService.fetchWriterLeaseCustodyReadback(
            for: ownerBinding,
            localObservation: localObservation,
        )
        #expect(cloud.lastEngineeringWorkStatusBranch == "main")
        #expect(cloud.lastEngineeringWorkStatusHead == ownerBinding.expectedHead)
        #expect(cloud.lastEngineeringWorkStatusDigest == String(repeating: "a", count: 64))
        #expect(cloud.writerLeaseReadbackAccessToken == tokens.accessToken)
        #expect(cloud.writerLeaseReadbackWorkspaceId == ownerBinding.workspaceId)
        #expect(cloud.writerLeaseReadbackRepositoryBindingId == ownerBinding.goalRepoBindingId)
        #expect(readback.authorityScope == "CUSTODY_LEDGER_ONLY")
        #expect(readback.lease?.executionRunId == "execution-run-01")

        cloud.writerLeaseCustodyReadback = try makeWriterLeaseReadback(
            for: ownerBinding,
            leaseId: "different-writer-lease",
        )
        do {
            _ = try await identityService.fetchWriterLeaseCustodyReadback(
                for: ownerBinding,
                localObservation: localObservation,
            )
            Issue.record("a readback for a different lease unexpectedly passed owner binding checks")
        } catch DesktopIdentityLifecycleError.authoritativeReadbackUnavailable {
            #expect(cloud.writerLeaseReadbackRequestCount == 2)
        } catch {
            Issue.record("lease mismatch returned an unexpected error")
        }

        cloud.writerLeaseCustodyReadback = try makeWriterLeaseReadback(for: ownerBinding, expiresAfter: -5)
        do {
            _ = try await identityService.fetchWriterLeaseCustodyReadback(
                for: ownerBinding,
                localObservation: localObservation,
            )
            Issue.record("an expired active custody record unexpectedly passed owner binding checks")
        } catch DesktopIdentityLifecycleError.authoritativeReadbackUnavailable {
            #expect(cloud.writerLeaseReadbackRequestCount == 3)
        } catch {
            Issue.record("expired lease returned an unexpected error")
        }
    }

    @Test
    func terminalContextBuilderRequiresCompletedProofAndExactExpectedHead() async throws {
        let cloud = MockLifecycleCloud()
        let (service, rootURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: rootURL)
        }
        let configuration = Self.configuration()

        let now = Date()
        let authority = try #require(service.currentAuthority)
        let owner = try makeOwnerBinding(authority: authority, now: now)
        let runId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let readback = try makeTerminalContextAdmission(
            ownerBinding: owner,
            jobId: jobId,
            runId: runId,
            leaseId: owner.writerLeaseId,
            scopeDigest: String(repeating: "a", count: 64),
            now: now,
        )
        let admission = try #require(DesktopExecutionAdmissionBinding(
            ownerBinding: owner,
            readback: readback,
            intentId: configuration.projectRef,
            now: now,
        ))
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCustodyBuilder-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        let configURL = directory.appendingPathComponent("configuration.json")
        let store = DesktopStore(identityLifecycleService: service, configurationURL: configURL)
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: directory)
        }

        let proof = DesktopExecutionOwnerProtocolV2.TerminalProof(
            threadId: "thread-01",
            turnId: "turn-01",
            status: "COMPLETED",
            expectedLeaseDigest: String(repeating: "c", count: 64),
            terminalProofDigest: String(repeating: "d", count: 64),
            canonicalHead: admission.writerLease.expectedHead,
            changedPathsDigest: String(repeating: "e", count: 64),
            testSummary: nil,
            buildSummary: nil,
            candidateContentDigest: String(repeating: "f", count: 64),
        )
        let context = store.makeVerifiedTerminalExecutionContext(
            ownerBinding: owner,
            admission: admission,
            terminalProof: proof,
            now: now,
        )
        #expect(context?.terminalStatus == "COMPLETED")
        #expect(context?.engineeringExecutionJobId == jobId)
        #expect(context?.executionRunId == runId)
        #expect(context?.candidateContentDigest == String(repeating: "f", count: 64))

        let incompleteProof = DesktopExecutionOwnerProtocolV2.TerminalProof(
            threadId: proof.threadId,
            turnId: proof.turnId,
            status: "FAILED",
            expectedLeaseDigest: proof.expectedLeaseDigest,
            terminalProofDigest: proof.terminalProofDigest,
            canonicalHead: proof.canonicalHead,
            changedPathsDigest: proof.changedPathsDigest,
            testSummary: nil,
            buildSummary: nil,
        )
        #expect(store.makeVerifiedTerminalExecutionContext(
            ownerBinding: owner,
            admission: admission,
            terminalProof: incompleteProof,
            now: now,
        ) == nil)

        let wrongHeadProof = DesktopExecutionOwnerProtocolV2.TerminalProof(
            threadId: proof.threadId,
            turnId: proof.turnId,
            status: proof.status,
            expectedLeaseDigest: proof.expectedLeaseDigest,
            terminalProofDigest: proof.terminalProofDigest,
            canonicalHead: String(repeating: "f", count: 40),
            changedPathsDigest: proof.changedPathsDigest,
            testSummary: nil,
            buildSummary: nil,
        )
        #expect(store.makeVerifiedTerminalExecutionContext(
            ownerBinding: owner,
            admission: admission,
            terminalProof: wrongHeadProof,
            now: now,
        ) == nil)
    }

    @Test
    func unprovenMCPWriterIdentityBlocksNewV2EvidenceWithoutEnteringLegacyV1Queue() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let (service, rootURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: rootURL)
        }
        let authority = try #require(service.currentAuthority)
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopV2AnchorBlock-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        let store = DesktopStore(
            identityLifecycleService: service,
            configurationURL: directory.appendingPathComponent("configuration.json"),
        )
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: directory)
        }

        var context = makeTerminalContext(authority: authority)
        let writerPathDigest = context.workspaceObservation?.workspaceIdentity?.pathDigest ?? String(repeating: "4", count: 64)
        context.companionInventoryStatus = .pass
        context.companionInventory = DesktopGoalGitCustodyObservationV2CompanionInventory(
            contractVersion: 2,
            repositoryPathDigest: context.repositoryObservation!.worktreeIdentity.pathDigest,
            observedAt: "2026-12-15T00:00:00.000Z",
            status: "PASS",
            completeness: "COMPLETE",
            worktrees: [DesktopGoalGitCustodyObservationV2Worktree(
                head: context.canonicalHead,
                branchRef: context.workspaceObservation?.branchRef,
                detached: false,
                bare: false,
                locked: false,
                prunable: false,
                statusCompleteness: "COMPLETE",
                cleanliness: "DIRTY",
                stagedPaths: [],
                unstagedPaths: ["src/file.ts"],
                untrackedPaths: [],
                changedPaths: ["src/file.ts"],
                changedPathDigest: String(repeating: "5", count: 64),
                owner: "CURRENT_GOAL",
                bindingStatus: "MATCHED",
                goalId: context.goalId,
                goalState: "ACTIVE",
                writerCustody: "ACTIVE",
                overlap: "NONE",
                retirement: "BLOCKED_DIRTY",
                canonicalPathDigest: writerPathDigest,
                device: "1",
                inode: "3",
                rawStatusDigest: String(repeating: "6", count: 64),
                identityStatus: "PROVEN",
                binding: nil,
            )],
        )
        context.readObservationAnchors = DesktopMCPReadObservationAnchorsV2(
            observedAt: "2026-12-15T00:00:00.000Z",
            headAnchor: nil,
            statusDigest: nil,
            observationId: nil,
            observationCoherence: "NOT_PROVEN",
            gitProbeStatus: "FAILED",
            worktreeIdentity: .init(status: "NOT_PROVEN", pathDigest: nil, device: nil, inode: nil),
        )

        #expect(context.hasV2CompanionEvidence)
        #expect(context.v2ObservationBlocker(now: Date(timeIntervalSince1970: Date.now.timeIntervalSince1970 + 1)) == "MCP_WRITER_IDENTITY_NOT_PROVEN")
        store.retainVerifiedTerminalExecutionContext(context)
        await store.refreshPendingGoalGitCustodyPmReadbacks()
        #expect(cloud.pmAcceptanceReadbackRequestCount == 0)
    }

    @Test
    func terminalRetryRecoversAnAlreadyCommittedNoChangeClosureWithoutReopeningLease() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let configuration = Self.configuration()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 30_000_000_000,
        )
        service.start(configuration: configuration)
        defer { service.stop() }
        try await waitUntil { service.snapshot.state == .active }

        let now = Date()
        let authority = try #require(service.currentAuthority)
        let owner = try makeOwnerBinding(authority: authority, now: now)
        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let runId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        let admissionReadback = try makeTerminalContextAdmission(
            ownerBinding: owner,
            jobId: jobId,
            runId: runId,
            leaseId: owner.writerLeaseId,
            scopeDigest: String(repeating: "a", count: 64),
            now: now,
        )
        let localRootURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopNoChangeReplay-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: localRootURL, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: localRootURL) }
        let localRoot = RepoRoot(alias: "planloop", path: localRootURL.path, filesystemDeviceId: "88", filesystemInode: "99")
        let localPathDigest = repositoryPathHash(URL(fileURLWithPath: localRoot.path))
        let repositoryObservation = DesktopExecutionAdmissionRepositoryObservation(
            branch: "main",
            head: owner.expectedHead,
            statusDigest: String(repeating: "5", count: 64),
            worktreeIdentity: ExecutionAdmissionObservationV1WorktreeIdentity(
                pathDigest: localPathDigest,
                device: "1",
                inode: "2",
                locationRevision: 1,
            ),
        )
        let admission = try #require(DesktopExecutionAdmissionBinding(
            ownerBinding: owner,
            readback: admissionReadback,
            repositoryObservation: repositoryObservation,
            intentId: configuration.projectRef,
            now: now,
        ))
        let terminalDigest = String(repeating: "d", count: 64)
        let closureEventId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
        let requestId = "99999999-9999-4999-8999-999999999999"
        cloud.writerLeaseCustodyReadback = try makeWriterLeaseReadback(
            for: owner,
            leaseId: owner.writerLeaseId,
            ownerId: owner.deviceId,
            executionRunId: runId,
            scopeDigest: String(repeating: "a", count: 64),
            resolutionStatus: "FENCED",
            writerAuthority: "RELEASED",
            currentEpoch: owner.writerEpoch + 1,
            currentFencingToken: owner.writerFencingToken + 1,
            noChangeClosure: [
                "eventId": closureEventId,
                "closureDigest": String(repeating: "1", count: 64),
                "requestId": requestId,
                "requestDigest": String(repeating: "2", count: 64),
                "terminalAuditEventId": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                "terminalEventDigest": String(repeating: "3", count: 64),
                "terminalProofDigest": terminalDigest,
                "observationDigest": String(repeating: "4", count: 64),
                "occurredAt": {
                    let formatter = ISO8601DateFormatter()
                    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
                    return formatter.string(from: now)
                }(),
            ],
        )
        let proof = DesktopExecutionOwnerProtocolV2.TerminalProof(
            threadId: "thread-no-change",
            turnId: "turn-no-change",
            status: "completed",
            expectedLeaseDigest: String(repeating: "b", count: 64),
            terminalProofDigest: terminalDigest,
            canonicalHead: owner.expectedHead,
            changedPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"changedPaths\":[]}"),
            testSummary: nil,
            buildSummary: nil,
            candidateContentDigest: nil,
            workspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation(
                branchRef: "main",
                worktreeStatusDigest: String(repeating: "6", count: 64),
                worktreeState: "CLEAN",
                indexState: "EMPTY",
                currentHead: owner.expectedHead,
                workspaceIdentity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity(
                    pathDigest: localPathDigest,
                    device: "44",
                    inode: "55",
                ),
            ),
        )
        let emptyChangedPathsDigest = ProviderContractV11.payloadDigest(canonicalJSON: "{\"changedPaths\":[]}")
        let sourceStatus = WriterLeaseNoChangeSourceStatusV1(
            policyVersion: "PLANLOOP_WRITER_LEASE_NO_CHANGE_SOURCE_STATUS_V1",
            gitStatusOutputDigest: String(repeating: "a", count: 64),
            indexState: "EMPTY",
            worktreeState: "CLEAN",
            changedPaths: [],
            changedPathsDigest: emptyChangedPathsDigest,
            generatedMetadataPaths: [],
            generatedMetadataPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"generatedMetadataPaths\":[]}"),
            untrackedState: "NONE",
            untrackedPaths: [],
            untrackedPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"untrackedPaths\":[]}"),
            ignoredPaths: [],
            ignoredPathsDigest: ProviderContractV11.payloadDigest(canonicalJSON: "{\"ignoredPaths\":[]}"),
            submoduleState: "CLEAN",
            submoduleStatusDigest: String(repeating: "b", count: 64),
        )
        let issuedFormatter = ISO8601DateFormatter()
        issuedFormatter.timeZone = TimeZone(secondsFromGMT: 0)
        issuedFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let pendingFacts = WriterLeaseNoChangeObservationFactsV1(
            organizationId: owner.organizationId,
            workspaceId: owner.workspaceId,
            sessionId: owner.sessionId,
            deviceId: owner.deviceId,
            intentId: configuration.projectRef,
            repositoryId: owner.repositoryId,
            goalId: owner.goalId,
            goalVersionId: owner.goalVersionId,
            repositoryBindingId: owner.goalRepoBindingId,
            branch: "main",
            head: owner.expectedHead,
            statusDigest: try WriterLeaseNoChangeObservationV1Producer.statusDigest(sourceStatus),
            worktreeIdentity: WriterLeaseNoChangeWorktreeIdentityV1(
                pathDigest: localPathDigest,
                device: "1",
                inode: "2",
                locationRevision: 1,
            ),
            requestId: requestId,
            nonce: "nonce-nochange-123456",
            issuedAt: issuedFormatter.string(from: now),
            engineeringExecutionJobId: jobId,
            executionRunId: runId,
            writerLeaseId: owner.writerLeaseId,
            writerEpoch: owner.writerEpoch,
            writerFencingToken: owner.writerFencingToken,
            writerLeaseDigest: proof.expectedLeaseDigest,
            expectedHead: owner.expectedHead,
            terminalProofDigest: terminalDigest,
            terminalStatus: "completed",
            terminalChangedPathsDigest: emptyChangedPathsDigest,
            terminalWorkspaceObservationDigest: try WriterLeaseNoChangeObservationV1Producer.terminalWorkspaceObservationDigest(try #require(proof.workspaceObservation)),
            sourceStatus: sourceStatus,
        )
        service.pendingNoChangeClosureFacts[DesktopIdentityLifecycleService.noChangeClosureRetryKey(jobId: jobId, terminalProofDigest: terminalDigest)] = pendingFacts

        let replay = try await service.recordVerifiedTerminalResultWhileLeaseActive(
            for: owner,
            admission: admission,
            localObservation: EngineeringRepositoryObservation(
                root: localRoot,
                currentBranch: "main",
                currentHead: owner.expectedHead,
                currentStatusDigest: String(repeating: "5", count: 64),
                status: .fresh,
                reason: "no-change closure replay fixture",
            ),
            terminalProof: proof,
            now: now,
        )

        #expect(replay.reason == .noChangeClosed)
        #expect(replay.noChangeClosure?.eventId == closureEventId)
        #expect(replay.currentEpoch == owner.writerEpoch + 1)
        #expect(replay.currentFencingToken == owner.writerFencingToken + 1)
        #expect(cloud.writerLeaseTerminalRecordCount == 0)
        #expect(cloud.terminalJobResultRequestCount == 0)
        #expect(cloud.noChangeClosureRequestCount == 1)
        #expect(cloud.lastNoChangeClosureFacts == pendingFacts)
    }

    @Test
    func noChangeWorktreeIdentityBindsRegisteredPathAndAllowsIsolatedWorkspaceOnRemount() throws {
        let rootURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopNoChangeIdentity-\(UUID().uuidString)", isDirectory: true)
        let registeredURL = rootURL.appendingPathComponent("registered", isDirectory: true)
        let remountedURL = rootURL.appendingPathComponent("remounted", isDirectory: true)
        let otherURL = rootURL.appendingPathComponent("other", isDirectory: true)
        try FileManager.default.createDirectory(at: registeredURL, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: remountedURL, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: otherURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: rootURL) }
        let path = registeredURL.path
        let pathDigest = repositoryPathHash(URL(fileURLWithPath: path))
        let admitted = ExecutionAdmissionObservationV1WorktreeIdentity(
            pathDigest: pathDigest,
            device: "1",
            inode: "2",
            locationRevision: 7,
        )
        let currentRoot = RepoRoot(alias: "planloop", path: path, filesystemDeviceId: "88", filesystemInode: "99")
        let remountedWorkspace = DesktopExecutionOwnerProtocolV2.WorkspaceIdentity(
            pathDigest: repositoryPathHash(remountedURL),
            device: "100",
            inode: "200",
        )

        #expect(DesktopIdentityLifecycleService.noChangeWorktreeIdentityMatches(
            root: currentRoot,
            admitted: admitted,
            workspace: remountedWorkspace,
        ))

        let otherWorkspace = DesktopExecutionOwnerProtocolV2.WorkspaceIdentity(
            pathDigest: repositoryPathHash(otherURL),
            device: "88",
            inode: "99",
        )
        #expect(DesktopIdentityLifecycleService.noChangeWorktreeIdentityMatches(
            root: currentRoot,
            admitted: admitted,
            workspace: otherWorkspace,
        ))
        #expect(!DesktopIdentityLifecycleService.noChangeWorktreeIdentityMatches(
            root: RepoRoot(alias: "planloop", path: otherURL.path, filesystemDeviceId: "88", filesystemInode: "99"),
            admitted: admitted,
            workspace: remountedWorkspace,
        ))
    }

    @Test
    func terminalResultPersistsWhileExactWriterLeaseRemainsActive() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let configuration = Self.configuration()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 30_000_000_000,
        )
        service.start(configuration: configuration)
        defer { service.stop() }
        try await waitUntil { service.snapshot.state == .active }

        let statusDateFormatter = ISO8601DateFormatter()
        statusDateFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let now = try #require(statusDateFormatter.date(from: statusDateFormatter.string(from: Date())))
        let authority = try #require(service.currentAuthority)
        let owner = try makeOwnerBinding(authority: authority, now: now)
        let workStatus = makeEngineeringWorkStatusReadback(
            authority: authority,
            now: now,
            writerLeaseId: owner.writerLeaseId,
            writerEpoch: owner.writerEpoch,
            writerFencingToken: owner.writerFencingToken,
        )
        cloud.engineeringWorkStatusReadback = workStatus
        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let runId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        let scopeDigest = String(repeating: "a", count: 64)
        let leaseId = owner.writerLeaseId
        let admissionReadback = try makeTerminalContextAdmission(
            ownerBinding: owner,
            jobId: jobId,
            runId: runId,
            leaseId: leaseId,
            scopeDigest: scopeDigest,
            now: now,
        )
        let admission = try #require(DesktopExecutionAdmissionBinding(
            ownerBinding: owner,
            readback: admissionReadback,
            intentId: configuration.projectRef,
            now: now,
        ))
        cloud.writerLeaseCustodyReadback = try makeWriterLeaseReadback(
            for: owner,
            leaseId: leaseId,
            ownerId: owner.deviceId,
            executionRunId: runId,
            scopeDigest: scopeDigest,
        )
        let terminalAt = ISO8601DateFormatter().string(from: now)
        cloud.terminalJobResultReadback = EngineeringExecutionJobResultReadback(
            jobId: jobId,
            executionRunId: runId,
            status: "COMPLETED",
            terminalAt: terminalAt,
        )
        let localObservation = EngineeringRepositoryObservation(
            root: RepoRoot(
                alias: "planloop",
                path: "/tmp/planloop-terminal-release-test",
                filesystemDeviceId: "device-1",
                filesystemInode: "inode-1",
            ),
            currentBranch: "main",
            currentHead: owner.expectedHead,
            currentStatusDigest: String(repeating: "a", count: 64),
            status: .fresh,
            reason: "terminal release test fixture",
        )
        let proof = DesktopExecutionOwnerProtocolV2.TerminalProof(
            threadId: "thread-01",
            turnId: "turn-01",
            status: "COMPLETED",
            expectedLeaseDigest: String(repeating: "c", count: 64),
            terminalProofDigest: String(repeating: "d", count: 64),
            canonicalHead: owner.expectedHead,
            changedPathsDigest: String(repeating: "e", count: 64),
            testSummary: nil,
            buildSummary: nil,
            candidateContentDigest: String(repeating: "f", count: 64),
        )

        let activeReadback = try await service.fetchWriterLeaseCustodyReadback(
            for: owner,
            localObservation: localObservation,
            now: now,
        )
        #expect(activeReadback.resolutionStatus == .active)
        #expect(activeReadback.writerAuthority == .active)

        let recorded = try await service.recordVerifiedTerminalResultWhileLeaseActive(
            for: owner,
            admission: admission,
            localObservation: localObservation,
            terminalProof: proof,
            now: now,
        )

        #expect(recorded.resolutionStatus == .active)
        #expect(recorded.writerAuthority == .active)
        #expect(recorded.lease?.leaseId == leaseId)
        #expect(cloud.terminalOperationOrder == ["writerLease.recordTerminal", "engineeringExecutionJob.persistResult"])
        #expect(cloud.writerLeaseTerminalRecordCount == 1)
        #expect(cloud.writerLeaseTerminalCandidateContentDigest == String(repeating: "f", count: 64))
        #expect(cloud.terminalReleaseCallCount == 0)
        #expect(cloud.terminalJobResultRequestCount == 1)
        #expect(cloud.terminalJobResultJobId == jobId)
        #expect(cloud.terminalJobResultRunId == runId)
        #expect(cloud.terminalJobResultStatus == "COMPLETED")
    }

    @Test
    func candidateVerifierRejoinsFreshDeclaredRepositoryAndRejectsLocalLocationMismatch() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL) }
        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository)
        let result = try await service.fetchCandidateVerifierAuthority(for: context, repository: repository)
        #expect(result.matches(context, repository: repository))
        #expect(cloud.candidateReadCount == 1)
        let correctEntries = cloud.repositoryDiscoveryEntries
        for (remote, hash) in [(repository.normalizedRemoteIdentity!, String(repeating: "0", count: 64)), ("https://github.com/other/repo", repositoryPathHash(repositoryURL))] {
            cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(repositoryId: context.repositoryId, alias: repository.alias, remote: remote, pathHash: hash, locationRevision: 1)]
            do { _ = try await service.fetchCandidateVerifierAuthority(for: context, repository: repository); Issue.record("Wrong fresh declaration/location must reject") }
            catch DesktopIdentityLifecycleError.responseBindingMismatch {}
            #expect(cloud.candidateReadCount == 1)
        }
        cloud.repositoryDiscoveryEntries = correctEntries
        var wrongBranch = repository; wrongBranch.defaultBranch = "other"
        do { _ = try await service.fetchCandidateVerifierAuthority(for: context, repository: wrongBranch); Issue.record("Wrong configured default branch must reject") }
        catch DesktopIdentityLifecycleError.responseBindingMismatch {}
        #expect(cloud.candidateReadCount == 1)
        #expect(service.currentAuthority == authority)
    }

    @Test
    func candidateVerifierRejectsAuthorityLostDuringAuthenticatedReadback() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL) }
        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository)
        cloud.onCandidateRead = { service.stop() }
        do { _ = try await service.fetchCandidateVerifierAuthority(for: context, repository: repository); Issue.record("Authority lost during readback must reject") }
        catch DesktopIdentityLifecycleError.responseBindingMismatch {}
        #expect(cloud.candidateReadCount == 1)
        #expect(service.currentAuthority == nil)
    }

    @Test
    func candidateIntegrityProductCallerIsolatesRejectedResultAndHeartbeatRetriesExactBody() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL) }
        let authority = try #require(service.currentAuthority), repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        let readback = try #require(cloud.candidateReadback)
        let valid = makeIntegrityProductResult(authority: readback)
        #expect(readback.matches(context, repository: repository))
        #expect(readback.proofObligationBindings?.first?.semanticScope == CandidateIntegrityEvidenceFactsV1.semanticScope)
        #expect(valid.authority == readback)
        #expect(valid.jobId == readback.jobId && valid.executionRunId == readback.executionRunId)
        #expect(valid.goalVersionId == readback.goalVersionId && valid.repositoryBindingId == readback.repositoryBindingId)
        #expect(valid.contractDigest == readback.contractDigest && valid.claimId == readback.proofObligationBindings?.first?.claimId)
        #expect(readback.contractSchemaVersion == 2 && readback.proofObligationBindings?.first?.obligationId == valid.criterionId)
        #expect(valid.result.schemaVersion == 1 && valid.result.candidateContentDigest == readback.candidateContentDigest)
        #expect(valid.result.verifierId == RegisteredVerifierV1.qemuReadonlyCandidateId)
        #expect(valid.result.verifierVersion == RegisteredVerifierV1.version && valid.result.verifierPolicyVersion == RegisteredVerifierV1.policyVersion)
        #expect(valid.result.executionResult == .passed && valid.result.exitStatus == 0)
        let resultStart = try #require(CandidateIntegrityEvidenceFactsV1.date(valid.result.startedAt))
        let resultEnd = try #require(CandidateIntegrityEvidenceFactsV1.date(valid.result.completedAt))
        #expect(resultStart <= resultEnd && resultEnd <= Date() && resultEnd.timeIntervalSince(resultStart) <= 360)
        #expect(Date().timeIntervalSince(resultEnd) < 300)
        _ = try CandidateIntegrityEvidenceFactsV1.produce(valid, context: context, repository: repository, authority: readback)
        let stale = makeIntegrityProductResult(authority: readback, now: Date().addingTimeInterval(-1_000))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopIntegrityStore-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = DesktopStore(identityLifecycleService: service, configurationURL: directory.appendingPathComponent("configuration.json"))
        defer { store.stopEverything() }
        cloud.failFirstProofPost = true
        await store.publishCandidateIntegrityResults([stale, valid], context: context, repository: repository)
        #expect(cloud.proofPrepareCount == 1)
        #expect(cloud.proofSubmitBodies.count == 1)
        #expect(store.candidateIntegrityEvidenceReceipts.isEmpty)
        #expect(service.currentAuthority == authority)
        service.onHeartbeat?()
        try await waitUntil { store.candidateIntegrityEvidenceReceipts.count == 1 }
        #expect(cloud.proofPrepareCount == 1)
        try #require(cloud.proofSubmitBodies.count == 2)
        #expect(cloud.proofSubmitBodies[0] == cloud.proofSubmitBodies[1])
        #expect(service.currentAuthority == authority)
    }

    @Test
    func candidateIntegrityLifecycleRejectsSnapshotDriftAndAuthorityLossAfterSigning() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL) }
        let authority = try #require(service.currentAuthority), repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        let product = makeIntegrityProductResult(authority: try #require(cloud.candidateReadback))
        try cloud.setCandidateReadback(context: context, repository: repository) // V1 has no admitted semantic scope.
        do { _ = try await service.prepareCandidateIntegrityEvidence(result: product, context: context, repository: repository); Issue.record("Snapshot drift must reject before signer") } catch {}
        #expect(cloud.proofPrepareCount == 0)
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        cloud.onProofPrepared = { service.stop() }
        do { _ = try await service.prepareCandidateIntegrityEvidence(result: product, context: context, repository: repository); Issue.record("Authority loss after signing must reject publication") } catch {}
        #expect(cloud.proofPrepareCount == 1)
        #expect(cloud.proofSubmitBodies.isEmpty)
        #expect(service.currentAuthority == nil)
    }

    private func makeIntegrityProductResult(authority: CandidateVerifierCloudAuthorityV1, now: Date = Date()) -> CandidateBoundVerifierProductResultV1 {
        let runtime = VerifierRuntimeIdentityV1(qemuExecutablePath: "/host-path-canary", qemuExecutableSha256: String(repeating: "1", count: 64), guestKernelSha256: String(repeating: "3", count: 64), guestInitrdSha256: String(repeating: "4", count: 64), qemuDependencyManifestSha256: String(repeating: "2", count: 64), verificationInputDigest: String(repeating: "5", count: 64), candidateTreeSha256: String(repeating: "6", count: 64), candidateMountMode: "ro", scratchMountMode: "rw")
        let result = VerifierResultV1(schemaVersion: 1, candidateContentDigest: authority.candidateContentDigest, verifierId: RegisteredVerifierV1.qemuReadonlyCandidateId, verifierVersion: RegisteredVerifierV1.version, verifierPolicyVersion: RegisteredVerifierV1.policyVersion, executionResult: .passed, runtimeIdentity: runtime, startedAt: CandidateIntegrityEvidenceFactsV1.timestamp(now.addingTimeInterval(-2)), completedAt: CandidateIntegrityEvidenceFactsV1.timestamp(now.addingTimeInterval(-1)), exitStatus: 0, boundedReferences: ["reference-canary"])
        return CandidateBoundVerifierProductResultV1(authority: authority, jobId: authority.jobId, executionRunId: authority.executionRunId, goalVersionId: authority.goalVersionId, repositoryBindingId: authority.repositoryBindingId, contractDigest: authority.contractDigest, criterionId: "candidate-obligation", claimId: "candidate-claim", result: result)
    }

    @Test
    func terminalContextQueueFailsClosedOnConflictingFactsAndCapacity() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCustodyQueue-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let configURL = directory.appendingPathComponent("configuration.json")
        let queueURL = directory.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json")
        let store = DesktopStore(configurationURL: configURL)
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: directory)
        }

        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let runId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        let firstCandidateDigest = String(repeating: "a", count: 64)
        let conflictingCandidateDigest = String(repeating: "b", count: 64)
        let first = makeTerminalContext(
            jobId: jobId,
            runId: runId,
            candidateContentDigest: firstCandidateDigest,
        )
        store.retainVerifiedTerminalExecutionContext(first)
        let original = try Data(contentsOf: queueURL)
        let conflict = makeTerminalContext(
            jobId: jobId,
            runId: runId,
            candidateContentDigest: conflictingCandidateDigest,
        )
        store.retainVerifiedTerminalExecutionContext(conflict)
        #expect(try Data(contentsOf: queueURL) == original)
        #expect(store.custodyObservationStatus.contains("衝突"))
        let retained = try JSONDecoder().decode([DesktopPendingGoalGitCustodyReadback].self, from: original)
        #expect(retained.count == 1)
        #expect(retained.first?.terminalContext == first)
        let persistedJSON = String(decoding: original, as: UTF8.self)
        #expect(persistedJSON.contains(firstCandidateDigest))
        #expect(persistedJSON.contains("candidateContentDigest"))
        #expect(!persistedJSON.contains("binaryPatch"))
        let reloaded = DesktopStore.loadPendingGoalGitCustodyReadbacks(from: queueURL)
        #expect(reloaded.first?.terminalContext.candidateContentDigest == firstCandidateDigest)

        for _ in 1..<32 {
            store.retainVerifiedTerminalExecutionContext(makeTerminalContext())
        }
        let fullQueue = try Data(contentsOf: queueURL)
        store.retainVerifiedTerminalExecutionContext(makeTerminalContext())
        #expect(try Data(contentsOf: queueURL) == fullQueue)
        #expect(store.custodyObservationStatus.contains("上限"))
        #expect(try JSONDecoder().decode([DesktopPendingGoalGitCustodyReadback].self, from: fullQueue).count == 32)
    }

    @Test
    func expiredAndOversizedTerminalContextQueuesAreRejected() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCustodyQueueLoad-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let fileURL = directory.appendingPathComponent("pending.json")
        let now = Date()
        let expired = makeTerminalContext(retainedAt: now.addingTimeInterval(-31 * 24 * 60 * 60))
        try JSONEncoder().encode([DesktopPendingGoalGitCustodyReadback(terminalContext: expired)]).write(to: fileURL)
        #expect(DesktopStore.loadPendingGoalGitCustodyReadbacks(from: fileURL, now: now).isEmpty)

        let overCount = (0..<33).map { _ in DesktopPendingGoalGitCustodyReadback(terminalContext: makeTerminalContext()) }
        try JSONEncoder().encode(overCount).write(to: fileURL)
        #expect(DesktopStore.loadPendingGoalGitCustodyReadbacks(from: fileURL, now: now).isEmpty)

        try Data(repeating: 0x41, count: 1_000_001).write(to: fileURL)
        #expect(DesktopStore.loadPendingGoalGitCustodyReadbacks(from: fileURL, now: now).isEmpty)
    }

    @Test
    func legacyWorkspaceObservationRemainsReadableButIncompleteV2CannotFallBack() {
        var context = makeTerminalContext()
        #expect(context.workspaceObservation != nil)
        #expect(!context.hasV2CompanionEvidence)
        #expect(context.v2ObservationBlocker() == nil)

        context.companionInventoryStatus = .partial
        #expect(context.hasV2CompanionEvidence)
        #expect(context.v2ObservationBlocker() == "COMPANION_INVENTORY_NOT_COMPLETE")
    }

    @Test
    func wrongAuthorityRevisionSkipsPmReadbackAndUnavailablePmReadbackRetriesSameContext() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let (service, rootURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: rootURL)
        }

        let authority = try #require(service.currentAuthority)
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCustodyPmReadback-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let configURL = directory.appendingPathComponent("configuration.json")
        let queueURL = directory.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json")
        let store = DesktopStore(identityLifecycleService: service, configurationURL: configURL)
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: directory)
        }

        let staleRevisionContext = makeTerminalContext(
            authority: authority,
            authorityRevision: authority.authorityRevision + 1,
        )
        store.retainVerifiedTerminalExecutionContext(staleRevisionContext)
        await store.refreshPendingGoalGitCustodyPmReadbacks()
        #expect(cloud.pmAcceptanceReadbackRequestCount == 0)
        #expect(try JSONDecoder().decode([DesktopPendingGoalGitCustodyReadback].self, from: Data(contentsOf: queueURL)).first?.terminalContext == staleRevisionContext)

        let exactContext = makeTerminalContext(authority: authority)
        store.retainVerifiedTerminalExecutionContext(exactContext)
        let retainedBytes = try Data(contentsOf: queueURL)
        cloud.pmAcceptanceReadbackError = CloudDeviceClientError.invalidResponse
        await store.refreshPendingGoalGitCustodyPmReadbacks()
        #expect(cloud.pmAcceptanceReadbackRequestCount == 1)
        #expect(try Data(contentsOf: queueURL) == retainedBytes)
        #expect(store.custodyObservationStatus.contains("保留"))

        cloud.pmAcceptanceReadbackError = nil
        cloud.pmAcceptanceReadback = makePmAcceptanceReadback(for: exactContext)
        await store.refreshPendingGoalGitCustodyPmReadbacks()
        #expect(cloud.pmAcceptanceReadbackRequestCount == 2)
        #expect(cloud.pmAcceptanceJobId == exactContext.engineeringExecutionJobId)
        #expect(cloud.pmAcceptanceRunId == exactContext.executionRunId)
        #expect(try Data(contentsOf: queueURL) == retainedBytes)
        #expect(store.custodyObservationStatus.contains("已讀回"))
    }

    @Test
    func pmAcceptanceRejectsTerminalProofAndChangedPathsDigestMismatches() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let (service, rootURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: rootURL)
        }
        let authority = try #require(service.currentAuthority)
        let context = makeTerminalContext(authority: authority)

        cloud.pmAcceptanceReadback = makePmAcceptanceReadback(
            for: context,
            terminalProofDigest: String(repeating: "f", count: 64),
        )
        await #expect(throws: DesktopIdentityLifecycleError.authoritativeReadbackUnavailable) {
            try await service.fetchEngineeringExecutionPmAcceptance(for: context)
        }

        cloud.pmAcceptanceReadback = makePmAcceptanceReadback(
            for: context,
            changedPathsDigest: String(repeating: "f", count: 64),
        )
        await #expect(throws: DesktopIdentityLifecycleError.authoritativeReadbackUnavailable) {
            try await service.fetchEngineeringExecutionPmAcceptance(for: context)
        }
        #expect(cloud.pmAcceptanceReadbackRequestCount == 2)
    }

    @Test
    func acceptedEscrowCompositionRechecksExactPmCandidateAndRequiresCloudReadback() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let (service, rootURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: rootURL)
        }
        let authority = try #require(service.currentAuthority)
        let candidateDigest = String(repeating: "c", count: 64)
        let diffDigest = String(repeating: "d", count: 64)
        let changedPathsDigest = String(repeating: "e", count: 64)
        let context = makeTerminalContext(
            authority: authority,
            changedPathsDigest: changedPathsDigest,
            candidateContentDigest: candidateDigest,
        )
        let acceptance = makePmAcceptanceReadbackV2(
            for: context,
            candidateDigest: candidateDigest,
            diffDigest: diffDigest,
            changedPathsDigest: changedPathsDigest,
        )
        let localCandidate = AcceptedCandidateEscrowLocalCandidateV1(
            candidateContentDigest: candidateDigest,
            acceptedDiffSha256: diffDigest,
            changedPathsDigest: changedPathsDigest,
            changedPaths: ["Sources/Example.swift"],
            files: [AcceptedCandidateEscrowFileIdentityV1(
                path: "Sources/Example.swift",
                byteLength: 12,
                sha256: String(repeating: "f", count: 64),
            )],
        )
        let escrow = makeAcceptedEscrowAuthorityReadback(
            for: context,
            acceptance: acceptance,
            localCandidate: localCandidate,
        )
        cloud.pmAcceptanceReadback = acceptance
        cloud.acceptedEscrowAuthorityReadback = escrow

        let result = try await service.composeAcceptedCandidateEscrowAuthority(
            for: context,
            localCandidate: localCandidate,
        )

        #expect(result == escrow)
        #expect(cloud.pmAcceptanceReadbackRequestCount == 1)
        #expect(cloud.acceptedEscrowComposeRequestCount == 1)
        #expect(cloud.acceptedEscrowReadbackRequestCount == 1)
        #expect(cloud.acceptedEscrowChangedPaths == ["Sources/Example.swift"])
        #expect(cloud.acceptedEscrowFiles == localCandidate.files)
        #expect(cloud.acceptedEscrowIdempotencyKey == "accepted-escrow-v1:\(context.engineeringExecutionJobId):\(context.executionRunId)")
        #expect(result.durableEscrowProven == false)
    }

    @Test
    func acceptedEscrowProductCallerBuildsFromRetainedE1AndNeverPersistsCandidateBytes() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: repositoryURL)
        }
        let authority = try #require(service.currentAuthority)
        let supportURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopAcceptedEscrowProductCaller-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: supportURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: supportURL) }

        let companionRoot = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: supportURL)
        let candidateRoot = try companionRoot.prepareCandidateBytesRoot()
        let filePath = "Sources/ProductCaller.swift"
        let fileBytes = Data("let escrowCandidate = true\n".utf8)
        let registeredRepository = try #require(authority.repositoryBindings.first?.root)
        let gitFixture = try makeExpectedTreeGitFixture(
            registeredRepository: registeredRepository,
            managedWorkspacesRoot: companionRoot.prepare(),
            filePath: filePath,
            candidateBytes: fileBytes,
        )
        let candidateDigest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: gitFixture.baselineCommit,
            binaryPatch: gitFixture.patch,
            files: [(path: filePath, bytes: fileBytes)],
        )
        let changedPathsDigest = try AcceptedCandidateEscrowLocalReadbackV1.changedPathsPayloadDigest([filePath])
        let context = makeTerminalContext(
            authority: authority,
            expectedHead: gitFixture.baselineCommit,
            workspaceObservation: gitFixture.workspaceObservation,
            changedPathsDigest: changedPathsDigest,
            candidateContentDigest: candidateDigest,
        )
        let localCandidate = try writeAcceptedCandidateE1Fixture(
            rootURL: candidateRoot,
            context: context,
            patch: gitFixture.patch,
            filePath: filePath,
            fileBytes: fileBytes,
        )
        let acceptance = makePmAcceptanceReadbackV2(
            for: context,
            candidateDigest: candidateDigest,
            diffDigest: Self.sha256(gitFixture.patch),
            changedPathsDigest: changedPathsDigest,
        )
        cloud.pmAcceptanceReadback = acceptance
        let acceptedAuthority = makeAcceptedEscrowAuthorityReadback(
            for: context,
            acceptance: acceptance,
            localCandidate: localCandidate,
        )
        cloud.acceptedEscrowAuthorityReadback = acceptedAuthority

        let unsigned = try GoalGitCustodyObservationV1FactsProducer.produce(
            terminalContext: context,
            pmAcceptance: acceptance,
            localCandidate: localCandidate,
            acceptedAuthority: acceptedAuthority,
            expectedCommitTreeOid: String(repeating: "c", count: 40),
        )
        #expect(unsigned.facts.observation.currentCandidateBytesDigest == candidateDigest)
        #expect(unsigned.facts.observation.escrowBytesDigest == candidateDigest)
        #expect(unsigned.facts.observation.escrowManifestDigest == acceptedAuthority.acceptedEscrowDigest)
        #expect(unsigned.facts.observation.escrowStorageClass == "UNKNOWN")
        #expect(acceptedAuthority.durableEscrowProven == false)

        var missingWorkspaceObservation = context
        missingWorkspaceObservation.workspaceObservation = nil
        #expect(throws: GoalGitCustodyObservationV1FactsProducerError.self) {
            try GoalGitCustodyObservationV1FactsProducer.produce(
                terminalContext: missingWorkspaceObservation,
                pmAcceptance: acceptance,
                localCandidate: localCandidate,
                acceptedAuthority: acceptedAuthority,
                expectedCommitTreeOid: String(repeating: "c", count: 40),
            )
        }

        var mismatchedCandidateContext = context
        mismatchedCandidateContext.candidateContentDigest = String(repeating: "f", count: 64)
        #expect(throws: GoalGitCustodyObservationV1FactsProducerError.self) {
            try GoalGitCustodyObservationV1FactsProducer.produce(
                terminalContext: mismatchedCandidateContext,
                pmAcceptance: acceptance,
                localCandidate: localCandidate,
                acceptedAuthority: acceptedAuthority,
                expectedCommitTreeOid: String(repeating: "c", count: 40),
            )
        }

        let wrongJobAcceptance = makePmAcceptanceReadbackV2(
            for: context,
            candidateDigest: candidateDigest,
            diffDigest: Self.sha256(gitFixture.patch),
            changedPathsDigest: changedPathsDigest,
            jobId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        )
        #expect(throws: GoalGitCustodyObservationV1FactsProducerError.self) {
            try GoalGitCustodyObservationV1FactsProducer.produce(
                terminalContext: context,
                pmAcceptance: wrongJobAcceptance,
                localCandidate: localCandidate,
                acceptedAuthority: acceptedAuthority,
                expectedCommitTreeOid: String(repeating: "c", count: 40),
            )
        }

        let configurationURL = supportURL.appendingPathComponent("configuration.json")
        let registeredRepositoryRoot = try #require(authority.repositoryBindings.first?.root)
        try JSONEncoder().encode(DesktopConfiguration(roots: [registeredRepositoryRoot]))
            .write(to: configurationURL, options: .atomic)
        let queueURL = supportURL.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json")
        let store = DesktopStore(
            identityLifecycleService: service,
            configurationURL: configurationURL,
            managedCompanionWorkspaceRoot: companionRoot,
        )
        defer { store.stopEverything() }
        store.retainVerifiedTerminalExecutionContext(context)
        let retainedBeforeReadback = try Data(contentsOf: queueURL)
        let retainedRecords = try JSONDecoder().decode([DesktopPendingGoalGitCustodyReadback].self, from: retainedBeforeReadback)
        #expect(retainedRecords.first?.terminalContext.repositoryObservation == context.repositoryObservation)
        #expect(retainedRecords.first?.terminalContext.workspaceObservation == context.workspaceObservation)

        await store.refreshPendingGoalGitCustodyPmReadbacks()

        #expect(cloud.pmAcceptanceReadbackRequestCount == 2)
        #expect(cloud.pmAcceptanceJobId == context.engineeringExecutionJobId)
        #expect(cloud.pmAcceptanceRunId == context.executionRunId)
        #expect(cloud.acceptedEscrowComposeRequestCount == 1)
        #expect(cloud.acceptedEscrowReadbackRequestCount == 1)
        #expect(cloud.acceptedEscrowFiles == localCandidate.files)
        #expect(try Data(contentsOf: queueURL) == retainedBeforeReadback)
        #expect(retainedBeforeReadback.range(of: gitFixture.patch) == nil)
        #expect(retainedBeforeReadback.range(of: fileBytes) == nil)
        #expect(store.custodyObservationStatus.contains("Cloud 0032 admission"))
        #expect(store.custodyObservationStatus.contains("unsigned facts"))
        #expect(store.custodyObservationStatus.contains("未簽署或提交 custody"))
    }

    @Test
    func desktopStoreRetriesExact0032JoinWithoutSigningOrPostingAndKeepsUnsignedFacts() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: repositoryURL)
        }
        let authority = try #require(service.currentAuthority)
        let supportURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopExternalAdmissionStoreJoin-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: supportURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: supportURL) }

        let companionRoot = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: supportURL)
        let candidateRoot = try companionRoot.prepareCandidateBytesRoot()
        let filePath = "Sources/ExternalAdmissionJoin.swift"
        let fileBytes = Data("let externalAdmissionJoin = true\n".utf8)
        let registeredRepository = try #require(authority.repositoryBindings.first?.root)
        let gitFixture = try makeExpectedTreeGitFixture(
            registeredRepository: registeredRepository,
            managedWorkspacesRoot: companionRoot.prepare(),
            filePath: filePath,
            candidateBytes: fileBytes,
        )
        let candidateDigest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: gitFixture.baselineCommit,
            binaryPatch: gitFixture.patch,
            files: [(path: filePath, bytes: fileBytes)],
        )
        let changedPathsDigest = try AcceptedCandidateEscrowLocalReadbackV1.changedPathsPayloadDigest([filePath])
        let context = makeTerminalContext(
            authority: authority,
            expectedHead: gitFixture.baselineCommit,
            workspaceObservation: gitFixture.workspaceObservation,
            changedPathsDigest: changedPathsDigest,
            candidateContentDigest: candidateDigest,
        )
        let localCandidate = try writeAcceptedCandidateE1Fixture(
            rootURL: candidateRoot,
            context: context,
            patch: gitFixture.patch,
            filePath: filePath,
            fileBytes: fileBytes,
        )
        let acceptance = makePmAcceptanceReadbackV2(
            for: context,
            candidateDigest: candidateDigest,
            diffDigest: Self.sha256(gitFixture.patch),
            changedPathsDigest: changedPathsDigest,
        )
        let acceptedAuthority = makeAcceptedEscrowAuthorityReadback(
            for: context,
            acceptance: acceptance,
            localCandidate: localCandidate,
        )
        cloud.pmAcceptanceReadback = acceptance
        cloud.acceptedEscrowAuthorityReadback = acceptedAuthority

        let cloudHost = "custody-join-\(UUID().uuidString.lowercased()).example"
        let sessionConfiguration = URLSessionConfiguration.ephemeral
        sessionConfiguration.protocolClasses = [LifecycleCustodyURLProtocol.self]
        let custodyIdentity = LifecycleCustodyTestIdentity()
        cloud.custodyCloudClient = CloudDeviceClient(
            baseURL: URL(string: "https://\(cloudHost)")!,
            session: URLSession(configuration: sessionConfiguration),
            identity: custodyIdentity,
        )

        let receipt = try JSONDecoder().decode(
            GoalGitCustodyObservationCloudReadback.self,
            from: JSONSerialization.data(withJSONObject: [
                "custodyId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
                "revisionId": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                "revision": 4,
                "state": "COMMIT_ELIGIBLE",
                "decisionDigest": String(repeating: "9", count: 64),
            ]),
        )
        let queuedRecord = DesktopPendingGoalGitCustodyReadback(
            terminalContext: context,
            custodyObservationReceipt: receipt,
        )
        let configurationURL = supportURL.appendingPathComponent("configuration.json")
        let registeredRepositoryRoot = try #require(authority.repositoryBindings.first {
            $0.repositoryId == context.repositoryId
        }?.root)
        try JSONEncoder().encode(DesktopConfiguration(roots: [registeredRepositoryRoot]))
            .write(to: configurationURL, options: .atomic)
        let queueURL = supportURL.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json")
        try JSONEncoder().encode([queuedRecord]).write(to: queueURL, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: queueURL.path)

        var rejectedAdmission = Self.externalDurableAdmissionObject(
            for: context,
            acceptedAuthority: acceptedAuthority,
        )
        rejectedAdmission["goalId"] = "ffffffff-ffff-4fff-8fff-ffffffffffff"
        LifecycleCustodyURLProtocol.reset(
            host: cloudHost,
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: rejectedAdmission),
        )

        let store = DesktopStore(
            identityLifecycleService: service,
            configurationURL: configurationURL,
            managedCompanionWorkspaceRoot: companionRoot,
        )
        defer { store.stopEverything() }

        await store.refreshPendingGoalGitCustodyPmReadbacks()
        #expect(store.custodyObservationStatus.contains("保留同一 job/run 與 unsigned facts 待下次重試"))
        #expect(cloud.pmAcceptanceReadbackRequestCount == 2)
        #expect(cloud.acceptedEscrowComposeRequestCount == 1)
        #expect(cloud.acceptedEscrowReadbackRequestCount == 1)
        #expect(cloud.externalAdmissionReadbackRequestCount == 1)
        #expect(cloud.externalAdmissionWorkspaceId == context.workspaceId)
        #expect(cloud.externalAdmissionJobId == context.engineeringExecutionJobId)
        #expect(cloud.externalAdmissionRunId == context.executionRunId)
        #expect(cloud.custodyPrepareRequestCount == 0)
        #expect(cloud.custodySubmitRequestCount == 0)
        #expect(custodyIdentity.signCallCount == 0)

        LifecycleCustodyURLProtocol.updateResponse(
            host: cloudHost,
            statusCode: 200,
            payload: try JSONSerialization.data(withJSONObject: Self.externalDurableAdmissionObject(
                for: context,
                acceptedAuthority: acceptedAuthority,
            )),
        )
        await store.refreshPendingGoalGitCustodyPmReadbacks()

        #expect(store.custodyObservationStatus.contains("Fresh authenticated COMMIT_ELIGIBLE readback 未通過"))
        #expect(store.custodyObservationStatus.contains("未執行本機 commit"))
        #expect(cloud.pmAcceptanceReadbackRequestCount == 2)
        #expect(cloud.acceptedEscrowComposeRequestCount == 1)
        #expect(cloud.acceptedEscrowReadbackRequestCount == 1)
        #expect(cloud.externalAdmissionReadbackRequestCount == 2)
        #expect(cloud.externalAdmissionAcceptedAuthorityId == acceptedAuthority.id)
        #expect(cloud.externalAdmissionTerminalProofDigest == context.terminalProofDigest)
        #expect(cloud.custodyPrepareRequestCount == 0)
        #expect(cloud.custodySubmitRequestCount == 0)
        #expect(custodyIdentity.signCallCount == 0)

        let requests = LifecycleCustodyURLProtocol.requests(for: cloudHost)
        #expect(requests.count == 2)
        #expect(requests.allSatisfy { $0.httpMethod == "GET" })
        #expect(requests.allSatisfy {
            $0.url?.path == "/v1/engineering-execution-jobs/\(context.engineeringExecutionJobId)/external-durable-escrow-admission"
        })
        #expect(requests.allSatisfy { $0.value(forHTTPHeaderField: "Cache-Control") == "no-store" })
        #expect(requests.allSatisfy { $0.value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer ") == true })

        let persisted = try Data(contentsOf: queueURL)
        let accessToken = try #require(cloud.externalAdmissionAccessToken)
        #expect(persisted.range(of: Data(accessToken.utf8)) == nil)
        #expect(persisted.range(of: gitFixture.patch) == nil)
        #expect(persisted.range(of: fileBytes) == nil)
    }

    @Test
    func desktopStorePersistsAndRetriesExactSignedCustodyRequestAfterAmbiguousPost() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: repositoryURL)
        }
        let authority = try #require(service.currentAuthority)
        let supportURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCustodyProductRetry-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: supportURL, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: supportURL) }

        let companionRoot = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: supportURL)
        let candidateRoot = try companionRoot.prepareCandidateBytesRoot()
        let filePath = "Sources/CustodyProductRetry.swift"
        let fileBytes = Data("let exactCustodyProductRetry = true\n".utf8)
        let registeredRepository = try #require(authority.repositoryBindings.first?.root)
        let gitFixture = try makeExpectedTreeGitFixture(
            registeredRepository: registeredRepository,
            managedWorkspacesRoot: companionRoot.prepare(),
            filePath: filePath,
            candidateBytes: fileBytes,
        )
        let candidateDigest = try ProviderContractV11.candidateContentIdentityV1Digest(
            baselineCommit: gitFixture.baselineCommit,
            binaryPatch: gitFixture.patch,
            files: [(path: filePath, bytes: fileBytes)],
        )
        let changedPathsDigest = try AcceptedCandidateEscrowLocalReadbackV1.changedPathsPayloadDigest([filePath])
        let context = makeTerminalContext(
            authority: authority,
            expectedHead: gitFixture.baselineCommit,
            workspaceObservation: gitFixture.workspaceObservation,
            changedPathsDigest: changedPathsDigest,
            candidateContentDigest: candidateDigest,
        )
        let localCandidate = try writeAcceptedCandidateE1Fixture(
            rootURL: candidateRoot,
            context: context,
            patch: gitFixture.patch,
            filePath: filePath,
            fileBytes: fileBytes,
        )
        let acceptance = makePmAcceptanceReadbackV2(
            for: context,
            candidateDigest: candidateDigest,
            diffDigest: Self.sha256(gitFixture.patch),
            changedPathsDigest: changedPathsDigest,
        )
        let acceptedAuthority = makeAcceptedEscrowAuthorityReadback(
            for: context,
            acceptance: acceptance,
            localCandidate: localCandidate,
        )
        cloud.pmAcceptanceReadback = acceptance
        cloud.acceptedEscrowAuthorityReadback = acceptedAuthority

        let cloudHost = "custody-retry-\(UUID().uuidString.lowercased()).example"
        let sessionConfiguration = URLSessionConfiguration.ephemeral
        sessionConfiguration.protocolClasses = [LifecycleCustodyURLProtocol.self]
        let custodyIdentity = LifecycleCustodyTestIdentity()
        cloud.custodyCloudClient = CloudDeviceClient(
            baseURL: URL(string: "https://\(cloudHost)")!,
            session: URLSession(configuration: sessionConfiguration),
            identity: custodyIdentity,
        )

        let admission = Self.externalDurableAdmissionObject(
            for: context,
            acceptedAuthority: acceptedAuthority,
        )
        let receipt = [
            "custodyId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            "revisionId": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            "revision": 5,
            "state": "COMMIT_ELIGIBLE",
            "decisionDigest": String(repeating: "9", count: 64),
        ] as [String: Any]
        LifecycleCustodyURLProtocol.resetSequence(host: cloudHost, [
            (200, try JSONSerialization.data(withJSONObject: admission)),
            (503, Data("{\"error\":\"TEMPORARY_UNAVAILABLE\"}".utf8)),
            (201, try JSONSerialization.data(withJSONObject: receipt)),
        ])

        let configurationURL = supportURL.appendingPathComponent("configuration.json")
        let registeredRepositoryRoot = try #require(authority.repositoryBindings.first?.root)
        try JSONEncoder().encode(DesktopConfiguration(roots: [registeredRepositoryRoot]))
            .write(to: configurationURL, options: .atomic)
        let queueURL = supportURL.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json")
        let store = DesktopStore(
            identityLifecycleService: service,
            configurationURL: configurationURL,
            managedCompanionWorkspaceRoot: companionRoot,
        )
        defer { store.stopEverything() }
        store.retainVerifiedTerminalExecutionContext(context)

        await store.refreshPendingGoalGitCustodyPmReadbacks()

        #expect(cloud.externalAdmissionReadbackRequestCount == 1)
        #expect(cloud.custodyPrepareRequestCount == 1)
        #expect(cloud.custodySubmitRequestCount == 1)
        #expect(custodyIdentity.signCallCount == 1)
        #expect(store.custodyObservationStatus.contains("保留同一 requestId／nonce／signature／body"))

        let firstPersisted = try Data(contentsOf: queueURL)
        let firstRecords = try JSONDecoder().decode([DesktopPendingGoalGitCustodyReadback].self, from: firstPersisted)
        let firstRecord = try #require(firstRecords.first)
        let prepared = try #require(firstRecord.preparedCustodyObservationRequest)
        #expect(firstRecord.custodyObservationReceipt == nil)
        #expect(prepared.requestId.isEmpty == false)
        let accessToken = try #require(cloud.externalAdmissionAccessToken)
        #expect(firstPersisted.range(of: Data(accessToken.utf8)) == nil)
        #expect(firstPersisted.range(of: gitFixture.patch) == nil)
        #expect(firstPersisted.range(of: fileBytes) == nil)

        await store.refreshPendingGoalGitCustodyPmReadbacks()

        #expect(cloud.externalAdmissionReadbackRequestCount == 1)
        #expect(cloud.custodyPrepareRequestCount == 1)
        #expect(cloud.custodySubmitRequestCount == 2)
        #expect(custodyIdentity.signCallCount == 1)

        let requests = LifecycleCustodyURLProtocol.requests(for: cloudHost)
        let bodies = LifecycleCustodyURLProtocol.requestBodies(for: cloudHost)
        #expect(requests.count == 3)
        #expect(bodies.count == 3)
        #expect(requests[0].httpMethod == "GET")
        #expect(requests[0].url?.path == "/v1/engineering-execution-jobs/\(context.engineeringExecutionJobId)/external-durable-escrow-admission")
        #expect(requests[0].value(forHTTPHeaderField: "Authorization")?.hasPrefix("Bearer ") == true)
        #expect(requests[0].value(forHTTPHeaderField: "Cache-Control") == "no-store")
        let getQuery = URLComponents(url: try #require(requests[0].url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(Dictionary(uniqueKeysWithValues: getQuery.map { ($0.name, $0.value ?? "") }) == [
            "workspaceId": context.workspaceId,
            "executionRunId": context.executionRunId,
        ])
        #expect(requests[1].httpMethod == "POST")
        #expect(requests[2].httpMethod == "POST")
        #expect(requests[1].url == requests[2].url)
        #expect(requests[1].value(forHTTPHeaderField: "Authorization") == nil)
        #expect(requests[2].value(forHTTPHeaderField: "Authorization") == nil)
        #expect(bodies[1] == bodies[2])
        let firstSignedBody = try #require(bodies[1])
        let signedRequest = try JSONDecoder().decode(GoalGitCustodyObservationV1Request.self, from: firstSignedBody)
        let persistedSignedRequest = try JSONDecoder().decode(GoalGitCustodyObservationV1Request.self, from: prepared.encodedBody)
        #expect(signedRequest.facts.requestId == prepared.requestId)
        #expect(firstSignedBody == prepared.encodedBody)
        #expect(signedRequest.facts.nonce == persistedSignedRequest.facts.nonce)
        #expect(signedRequest.signature == String(repeating: "A", count: 86))

        let finalPersisted = try Data(contentsOf: queueURL)
        let finalRecords = try JSONDecoder().decode([DesktopPendingGoalGitCustodyReadback].self, from: finalPersisted)
        let finalRecord = try #require(finalRecords.first)
        #expect(finalRecord.preparedCustodyObservationRequest == prepared)
        #expect(finalRecord.custodyObservationReceipt?.revision == 5)
        #expect(finalRecord.custodyObservationReceipt?.state == "COMMIT_ELIGIBLE")
        #expect(finalPersisted.range(of: Data(accessToken.utf8)) == nil)
        #expect(finalPersisted.range(of: gitFixture.patch) == nil)
        #expect(finalPersisted.range(of: fileBytes) == nil)
    }

    @Test
    func externalDurableAdmissionReadbackRejectsAuthorityChangeDuringAwait() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        cloud.externalAdmissionReadbackDelayNanoseconds = 100_000_000
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: repositoryURL)
        }
        let authority = try #require(service.currentAuthority)
        let changedPathsDigest = String(repeating: "e", count: 64)
        let candidateDigest = String(repeating: "c", count: 64)
        let context = makeTerminalContext(
            authority: authority,
            changedPathsDigest: changedPathsDigest,
            candidateContentDigest: candidateDigest,
        )
        let acceptance = makePmAcceptanceReadbackV2(
            for: context,
            candidateDigest: candidateDigest,
            diffDigest: String(repeating: "d", count: 64),
            changedPathsDigest: changedPathsDigest,
        )
        let localCandidate = AcceptedCandidateEscrowLocalCandidateV1(
            candidateContentDigest: candidateDigest,
            acceptedDiffSha256: acceptance.reviewedCandidate.diffSha256,
            changedPathsDigest: changedPathsDigest,
            changedPaths: ["Sources/Example.swift"],
            files: [AcceptedCandidateEscrowFileIdentityV1(
                path: "Sources/Example.swift",
                byteLength: 0,
                sha256: String(repeating: "0", count: 64),
            )],
        )
        let acceptedAuthority = makeAcceptedEscrowAuthorityReadback(
            for: context,
            acceptance: acceptance,
            localCandidate: localCandidate,
        )

        let readbackTask = Task {
            try await service.fetchExternalDurableEscrowAdmission(
                for: context,
                acceptedAuthority: acceptedAuthority,
            )
        }
        try await waitUntil { cloud.externalAdmissionReadbackRequestCount == 1 }
        service.stop()

        do {
            _ = try await readbackTask.value
            Issue.record("External durability readback unexpectedly survived an authority change during await.")
        } catch let error as DesktopIdentityLifecycleError {
            #expect(error == .authoritativeReadbackUnavailable)
        } catch {
            Issue.record("External durability readback returned an unexpected error type: \(type(of: error)).")
        }
        #expect(cloud.externalAdmissionReadbackRequestCount == 1)
        #expect(cloud.custodyPrepareRequestCount == 0)
        #expect(cloud.custodySubmitRequestCount == 0)
    }

    @Test
    func readonlyCapabilityRenewalAtomicallyReplacesNearExpiryGrant() async throws {
        let cloud = MockLifecycleCloud()
        cloud.readonlyCapabilityExpiryOffsets = [30, 300]
        cloud.readonlyCapabilityTokenOverrides = ["initial-capability-token", "replacement-capability-token"]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 10_000_000,
        )
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil {
            service.snapshot.state == .active
                && cloud.readonlyCapabilityIssueCount >= 2
                && service.currentReadonlyCapabilityGrant()?.token == "replacement-capability-token"
        }

        let replacement = try #require(service.currentReadonlyCapabilityGrant())
        #expect(replacement.sessionId == MockLifecycleCloud.session)
        #expect(replacement.token == "replacement-capability-token")
        #expect(replacement.expiresAt.timeIntervalSinceNow > 60)
        let issueCountAfterReplacement = cloud.readonlyCapabilityIssueCount
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(cloud.readonlyCapabilityIssueCount == issueCountAfterReplacement)
    }

    @Test
    func failedReadonlyCapabilityRenewalRetainsStillValidGrant() async throws {
        let cloud = MockLifecycleCloud()
        let now = Date()
        cloud.readonlyCapabilityNow = { now }
        let nextAttempt = LifecycleResponseGate()
        defer { nextAttempt.release() }
        cloud.readonlyCapabilityExpiryOffsets = [30]
        cloud.readonlyCapabilityTokenOverrides = ["still-valid-capability-token"]
        cloud.readonlyCapabilityIssueFailures = [2]
        cloud.readonlyCapabilityIssueGates = [3: nextAttempt]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 10_000_000,
            readonlyCapabilityNow: { now },
        )
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil {
            service.snapshot.state == .active
                && nextAttempt.isWaiting
        }

        let retained = try #require(service.currentReadonlyCapabilityGrant())
        #expect(retained.token == "still-valid-capability-token")
        #expect(retained.sessionId == MockLifecycleCloud.session)
        #expect(retained.expiresAt > now)
        #expect(service.currentReadonlyCapabilityGrant(now: retained.expiresAt) == nil)
    }

    @Test
    func readonlyCapabilityRenewalRetainsCurrentGrantWhileReplacementIsPending() async throws {
        let cloud = MockLifecycleCloud()
        let now = Date()
        cloud.readonlyCapabilityNow = { now }
        let replacement = LifecycleResponseGate()
        defer { replacement.release() }
        cloud.readonlyCapabilityExpiryOffsets = [30, 300]
        cloud.readonlyCapabilityTokenOverrides = ["initial-capability-token", "replacement-capability-token"]
        cloud.readonlyCapabilityIssueGates = [2: replacement]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 10_000_000,
            readonlyCapabilityNow: { now },
        )
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil {
            service.snapshot.state == .active
                && service.currentReadonlyCapabilityGrant()?.token == "initial-capability-token"
        }
        let initialGrant = try #require(service.currentReadonlyCapabilityGrant())
        try await waitUntil { replacement.isWaiting }
        #expect(cloud.readonlyCapabilityIssueCount == 2)
        #expect(cloud.readonlyCapabilityIssueCompletedCount == 1)

        let retainedWhilePending = try #require(service.currentReadonlyCapabilityGrant())
        #expect(retainedWhilePending.capabilityId == initialGrant.capabilityId)
        #expect(retainedWhilePending.token == initialGrant.token)
        #expect(retainedWhilePending.expiresAt == initialGrant.expiresAt)
        #expect(retainedWhilePending.expiresAt > now)

        replacement.release()
        try await waitUntil {
            cloud.readonlyCapabilityIssueCompletedCount >= 2
                && service.currentReadonlyCapabilityGrant()?.token == "replacement-capability-token"
        }
    }

    @Test
    func staleReadonlyCapabilityResponseCannotReplaceGrantAfterAuthorityRestart() async throws {
        let cloud = MockLifecycleCloud()
        let stale = LifecycleResponseGate()
        defer { stale.release() }
        cloud.readonlyCapabilityExpiryOffsets = [30, 300]
        cloud.readonlyCapabilityTokenOverrides = ["stale-capability-token", "current-capability-token"]
        cloud.readonlyCapabilityIssueGates = [1: stale]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 10_000_000,
        )
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil { stale.isWaiting }
        service.stop()
        #expect(service.currentReadonlyCapabilityGrant() == nil)
        service.start(configuration: Self.configuration())

        try await waitUntil {
            service.snapshot.state == .active
                && cloud.readonlyCapabilityIssueCount == 2
                && service.currentReadonlyCapabilityGrant()?.token == "current-capability-token"
        }
        stale.release()
        try await waitUntil { service.traceEvents.contains { $0.stage == "readonlyCapability.staleResponse" } }
        #expect(service.currentReadonlyCapabilityGrant()?.token == "current-capability-token")
        #expect(service.currentReadonlyCapabilityGrant()?.capabilityId == "readonly-capability-2")
        #expect(service.snapshot.state == .active)
    }

    @Test
    func engineeringWorkStatusDiscardsReadbackFromPriorAuthorityGeneration() async throws {
        let cloud = MockLifecycleCloud()
        let response = LifecycleResponseGate()
        let configuration = Self.configuration()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
        )
        defer { service.stop() }
        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }
        let authority = try #require(service.currentAuthority)
        cloud.engineeringWorkStatusReadback = makeEngineeringWorkStatusReadback(authority: authority, now: Date())
        cloud.engineeringWorkStatusReadbackGate = response

        let pending = Task {
            try await service.fetchAuthoritativeEngineeringWorkStatus(
                currentBranch: nil, currentHead: nil, currentStatusDigest: nil,
            )
        }
        defer { response.release() }
        try await waitUntil { response.isWaiting }
        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }
        #expect(service.currentAuthority == authority)

        response.release()
        await #expect(throws: DesktopIdentityLifecycleError.authoritativeReadbackUnavailable) {
            _ = try await pending.value
        }
        #expect(service.snapshot.state == .active)
    }

    @Test
    func delayedReadonlyCapabilityAcquisitionStartsOwnerSocketAfterBindingWasAccepted() async throws {
        let cloud = MockLifecycleCloud()
        cloud.readonlyCapabilityIssueFailures = [1, 2, 3]
        let configuration = Self.configuration()
        let identityService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 10_000_000,
        )
        let authoritySocketPath = try temporaryOwnerCapabilitySocketPath(name: "renewed-authority")
        let ownerSocketPath = try temporaryOwnerCapabilitySocketPath(name: "renewed-owner")
        let authorityBroker = AuthorityBrokerService(
            snapshotFetcher: UnusedOwnerCapabilityAuthorityFetcher(),
            socketPath: authoritySocketPath,
        )
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopOwnerRenewal-\(UUID().uuidString).json")
        try JSONEncoder().encode(configuration).write(to: configurationURL)
        let store = DesktopStore(
            authorityBrokerService: authorityBroker,
            identityLifecycleService: identityService,
            configurationURL: configurationURL,
            ownerCapabilitySocketPath: ownerSocketPath,
        )
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: configurationURL)
            try? FileManager.default.removeItem(at: authoritySocketPath.deletingLastPathComponent())
            try? FileManager.default.removeItem(at: ownerSocketPath.deletingLastPathComponent())
        }

        identityService.start(configuration: configuration)
        try await waitUntil {
            identityService.snapshot.state == .active
                && cloud.readonlyCapabilityIssueCount >= 3
                && identityService.currentReadonlyCapabilityGrant() == nil
        }

        let authority = try #require(identityService.currentAuthority)
        let binding = try makeOwnerBinding(authority: authority)
        store.recordCompanionOwnerBindingDelivery(binding, succeeded: true)
        #expect(store.activeCompanionOwnerBinding == binding)
        #expect(FileManager.default.fileExists(atPath: ownerSocketPath.path) == false)

        cloud.readonlyCapabilityIssueFailures = []
        try await waitUntil {
            identityService.currentReadonlyCapabilityGrant() != nil
                && FileManager.default.fileExists(atPath: ownerSocketPath.path)
        }
        #expect(cloud.readonlyCapabilityIssueCount >= 4)
    }

    @Test
    func activeCloudResponseCreatesSessionBindsAuthorityAndStartsHeartbeat() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            lifecycleTraceFileChannel: trace.channel,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        var authorities: [DesktopIdentityAuthority?] = []
        var heartbeatCallbacks = 0
        service.onAuthorityChanged = { authorities.append($0) }
        service.onHeartbeat = { heartbeatCallbacks += 1 }

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active && cloud.heartbeatCount > 0 && heartbeatCallbacks > 0 }

        #expect(oauth.authorizeCount == 1)
        #expect(cloud.requestedMembershipId == Self.configuration().membershipId)
        #expect(cloud.requestedIdempotencyKey == "idempotency-1")
        #expect(cloud.createdSessionDeviceId == FixedLifecycleIdentity.device)
        #expect(cloud.leaseAcquireCount == 1)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        #expect(service.snapshot.deviceId == FixedLifecycleIdentity.device)
        #expect(service.snapshot.sessionId == MockLifecycleCloud.session)
        #expect(authorities.compactMap { $0 }.last?.sessionId == MockLifecycleCloud.session)
        #expect(heartbeatCallbacks > 0)
        let operationStages = try persistedStages(from: trace.channel).filter {
            $0.hasPrefix("deviceEnrollment.")
                || $0.hasPrefix("desktopLease.acquire.")
                || $0.hasPrefix("controlAuthority.establish.")
        }
        #expect(operationStages == [
            "deviceEnrollment.challenge.started",
            "deviceEnrollment.challenge.accepted",
            "deviceEnrollment.submission.started",
            "deviceEnrollment.submission.accepted",
            "deviceEnrollment.status.started",
            "deviceEnrollment.status.accepted",
            "desktopLease.acquire.started",
            "desktopLease.acquire.accepted",
            "controlAuthority.establish.started",
            "controlAuthority.establish.accepted",
        ])

        service.signOut()
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        #expect(service.snapshot.state == .stopped)
        #expect(cloud.leaseReleaseCount == 1)
        #expect((authorities.last ?? nil) == nil)
        #expect(tokenStore.boundValue == nil)
    }

    @Test
    func activeDeviceReenrollmentResumesExistingAuthorityWithoutEnrollmentRetry() async throws {
        let cloud = MockLifecycleCloud()
        cloud.challengeError = CloudDeviceClientError.rejectedWithCode(409, "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN")
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: trace.channel,
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active && cloud.heartbeatCount > 0 }

        #expect(cloud.challengeRequestCount == 1)
        #expect(cloud.enrollmentRequestCount == 0)
        #expect(cloud.statusRequestCount == 0)
        #expect(cloud.createdSessionCount == 1)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        #expect(service.snapshot.sessionId == MockLifecycleCloud.session)
        let operationStages = try persistedStages(from: trace.channel).filter {
            $0.hasPrefix("deviceEnrollment.")
                || $0.hasPrefix("desktopLease.acquire.")
                || $0.hasPrefix("controlAuthority.establish.")
        }
        #expect(operationStages == [
            "deviceEnrollment.challenge.started",
            "deviceEnrollment.challenge.rejected",
            "deviceEnrollment.activeDeviceRecovery.started",
            "desktopLease.acquire.started",
            "desktopLease.acquire.accepted",
            "controlAuthority.establish.started",
            "controlAuthority.establish.accepted",
        ])
        service.stop()
    }

    @Test
    func concurrencyLimitRejectionStopsBeforeSessionCreation() async throws {
        let cloud = MockLifecycleCloud()
        cloud.leaseError = CloudDeviceClientError.rejectedWithCode(409, "DESKTOP_CONCURRENCY_LIMIT_REACHED")
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: trace.channel,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .failed }

        #expect(cloud.leaseAcquireCount == 1)
        #expect(cloud.createdSessionCount == 0)
        #expect(cloud.heartbeatCount == 0)
        #expect(try persistedStages(from: trace.channel).filter { $0.hasPrefix("desktopLease.acquire.") } == [
            "desktopLease.acquire.started",
            "desktopLease.acquire.rejected",
        ])
    }

    @Test
    func nonResume409FailsClosedWithoutEnrollmentRetry() async throws {
        let cloud = MockLifecycleCloud()
        cloud.challengeError = CloudDeviceClientError.rejectedWithCode(409, "ENROLLMENT_CHALLENGE_INVALID")
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: trace.channel,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .failed }

        #expect(cloud.enrollmentRequestCount == 0)
        #expect(cloud.statusRequestCount == 0)
        #expect(cloud.createdSessionCount == 0)
        #expect(service.snapshot.sessionId.isEmpty)
        #expect(try persistedStages(from: trace.channel).filter { $0.hasPrefix("deviceEnrollment.") } == [
            "deviceEnrollment.challenge.started",
            "deviceEnrollment.challenge.rejected",
        ])
    }

    @Test
    func controlAuthorityCloudRejectionIsStageTracedAndFailsClosed() async throws {
        let cloud = MockLifecycleCloud()
        cloud.controlSessionError = CloudDeviceClientError.rejectedWithCode(403, "CONTROL_SESSION_REJECTED")
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: trace.channel,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .failed }

        #expect(try persistedStages(from: trace.channel).filter { $0.hasPrefix("controlAuthority.establish.") } == [
            "controlAuthority.establish.started",
            "controlAuthority.establish.rejected",
        ])
        #expect(service.currentAuthority == nil)
    }

    @Test
    func optionalDesktopLeaseIsStageTracedAsSkipped() async throws {
        let cloud = MockLifecycleCloudWithoutDesktopLease()
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: trace.channel,
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        #expect(try persistedStages(from: trace.channel).filter { $0.hasPrefix("desktopLease.acquire.") } == [
            "desktopLease.acquire.started",
            "desktopLease.acquire.skipped",
        ])
        service.stop()
    }

    @Test
    func requiredDesktopLeaseWithoutCloudCapabilityIsStageTracedAsUnavailable() async throws {
        let cloud = MockLifecycleCloudWithoutDesktopLease()
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            lifecycleTraceFileChannel: trace.channel,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .failed }

        #expect(try persistedStages(from: trace.channel).filter { $0.hasPrefix("desktopLease.acquire.") } == [
            "desktopLease.acquire.started",
            "desktopLease.acquire.unavailable",
        ])
        #expect(try persistedStages(from: trace.channel).contains("controlAuthority.establish.started") == false)
    }

    @Test
    func cleanInstallBootstrapStartsOAuthThenUsesCloudWorkContextBinding() async throws {
        let cloud = MockLifecycleCloud()
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback()
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            lifecycleTraceFileChannel: trace.channel,
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: DesktopConfiguration.cleanInstallBootstrap())
        try await waitUntil { service.snapshot.state == .active }

        #expect(oauth.authorizeCount == 1)
        #expect(cloud.freshSessionRequestCount == 1)
        #expect(cloud.requestedMembershipId == "00000000-0000-0000-0000-000000000003")
        #expect(cloud.createdSessionCount == 1)
        #expect(service.currentAuthority?.organizationId == "00000000-0000-0000-0000-000000000001")
        #expect(service.currentAuthority?.workspaceId == "00000000-0000-0000-0000-000000000002")
        #expect(service.currentAuthority?.membershipId == "00000000-0000-0000-0000-000000000003")
        #expect(service.currentAuthority?.projectRef == "intent-1")
        #expect(tokenStore.boundValue?.organizationId == "00000000-0000-0000-0000-000000000001")
        let persisted = try persistedStages(from: trace.channel)
        let readbackIndex = try #require(persisted.firstIndex(of: "freshSessionWorkContext.readback.received"))
        #expect(persisted.dropFirst(readbackIndex + 1).first == "freshSessionWorkContext.configuration.ready")

        service.stop()
    }

    @Test
    func cleanInstallBootstrapFailsClosedOnAmbiguousCloudWorkspaceWithoutEnrollment() async throws {
        let cloud = MockLifecycleCloud()
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback(
            workspaceResolution: "AMBIGUOUS_WORKSPACES",
            workspaceCount: 2,
        )
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            lifecycleTraceFileChannel: trace.channel,
        )

        service.start(configuration: DesktopConfiguration.cleanInstallBootstrap())
        try await waitUntil { service.snapshot.state == .failed }

        #expect(oauth.authorizeCount == 1)
        #expect(cloud.freshSessionRequestCount == 1)
        #expect(cloud.challengeRequestCount == 0)
        #expect(cloud.createdSessionCount == 0)
        #expect(tokenStore.boundValue == nil)
        #expect(service.currentAuthority == nil)
        let persisted = try persistedStages(from: trace.channel)
        let readbackIndex = try #require(persisted.firstIndex(of: "freshSessionWorkContext.readback.received"))
        #expect(persisted.dropFirst(readbackIndex + 1).first == "freshSessionWorkContext.selection.failed")
    }

    @Test
    func locallySuppliedBindingIdsCannotOverrideCloudFreshSessionIdentity() async throws {
        let cloud = MockLifecycleCloud()
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback()
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let forged = DesktopConfiguration(
            cloudBaseURL: "https://cloud.example",
            organizationSlug: "example-org",
            organizationId: "00000000-0000-0000-0000-000000000099",
            workspaceId: "00000000-0000-0000-0000-000000000098",
            membershipId: "00000000-0000-0000-0000-000000000097",
            projectRef: "forged-project",
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: forged)
        try await waitUntil { service.snapshot.state == .active }

        #expect(oauth.authorizeCount == 1)
        #expect(cloud.freshSessionRequestCount == 1)
        #expect(cloud.requestedMembershipId == "00000000-0000-0000-0000-000000000003")
        #expect(service.currentAuthority?.organizationId == "00000000-0000-0000-0000-000000000001")
        #expect(service.currentAuthority?.workspaceId == "00000000-0000-0000-0000-000000000002")
        #expect(service.currentAuthority?.membershipId == "00000000-0000-0000-0000-000000000003")
        #expect(service.currentAuthority?.projectRef == "intent-1")
        service.stop()
    }

    @Test
    func cleanInstallKeepsAccountSignedInWithoutWorkAndResumesWhenWorkAppears() async throws {
        let cloud = MockLifecycleCloud()
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback(hasIntent: false)
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            lifecycleTraceFileChannel: trace.channel,
        )
        let configuration = DesktopConfiguration.cleanInstallBootstrap()

        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .awaitingFirstWork }

        #expect(oauth.authorizeCount == 1)
        #expect(service.snapshot.isAccountSignedIn)
        #expect(service.snapshot.deviceId.isEmpty)
        #expect(cloud.challengeRequestCount == 0)
        #expect(cloud.createdSessionCount == 0)
        #expect(tokenStore.boundValue == nil)
        #expect(service.currentAuthority == nil)
        #expect(service.snapshot.message == "工作區尚無工作")
        let persisted = try persistedStages(from: trace.channel)
        let readbackIndex = try #require(persisted.firstIndex(of: "freshSessionWorkContext.readback.received"))
        #expect(persisted.dropFirst(readbackIndex + 1).first == "freshSessionWorkContext.intent.missing")
        #expect(persisted.dropFirst(readbackIndex + 2).first == "freshSessionWorkContext.awaitingFirstWork")

        cloud.requestStatus = "PENDING"
        cloud.deviceStatus = "PENDING"
        service.registerFirstWorkDevice()
        service.registerFirstWorkDevice()
        try await waitUntil { service.hasPendingEnrollmentApproval }

        #expect(cloud.challengeRequestCount == 1)
        #expect(cloud.enrollmentRequestCount == 1)
        #expect(service.snapshot.isAccountSignedIn)
        #expect(cloud.approvalCount == 0)
        #expect(cloud.leaseAcquireCount == 0)

        await service.approvePendingEnrollment()

        #expect(cloud.approvalCount == 1)
        #expect(service.snapshot.state == .awaitingFirstWork)
        #expect(service.snapshot.deviceId == FixedLifecycleIdentity.device)
        #expect(service.snapshot.sessionId.isEmpty)
        #expect(service.currentAuthority == nil)
        #expect(cloud.leaseAcquireCount == 0)
        #expect(cloud.createdSessionCount == 0)
        #expect(cloud.endpointRegistrationCount == 0)
        #expect(cloud.heartbeatCount == 0)
        #expect(tokenStore.boundValue == nil)

        cloud.challengeError = CloudDeviceClientError.rejectedWithCode(409, "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN")
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback()
        service.refreshFirstWork(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }

        #expect(oauth.authorizeCount == 1)
        #expect(cloud.freshSessionRequestCount == 2)
        #expect(cloud.challengeRequestCount == 2)
        #expect(cloud.enrollmentRequestCount == 1)
        #expect(cloud.leaseAcquireCount == 1)
        #expect(cloud.createdSessionCount == 1)
        #expect(service.currentAuthority?.projectRef == "intent-1")
        #expect(tokenStore.boundValue != nil)
        service.stop()
    }

    @Test(arguments: [false, true])
    func readyWorkWithLegacyRepositoryKeepsLoginAndRequiresAnExplicitFirstLocation(hasLegacyLocation: Bool) async throws {
        let repositoryId = "00000000-0000-4000-8000-000000000010"
        let remote = "https://github.com/example/planloop"
        let root = try temporaryRepositoryDirectory(in: URL(fileURLWithPath: "/private/tmp", isDirectory: true))
        defer { try? FileManager.default.removeItem(at: root) }
        let canonicalPath = try #require(BundleRuntimeLocator.canonicalFilesystemPath(root.path))
        let legacyPath = root.standardizedFileURL.resolvingSymlinksInPath().path
        let legacyHash = SHA256.hash(data: Data(legacyPath.utf8)).map { String(format: "%02x", $0) }.joined()
        let cloud = MockLifecycleCloud()
        if hasLegacyLocation {
            #expect(legacyHash != repositoryPathHash(root))
            cloud.repositoryRegistryRevision = 2
            cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
                repositoryId: repositoryId, alias: "planloop", remote: remote, pathHash: legacyHash, locationRevision: 1,
            )]
        }
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback(repositoryId: repositoryId)
        cloud.challengeError = CloudDeviceClientError.rejectedWithCode(409, "ACTIVE_DEVICE_REENROLLMENT_FORBIDDEN")
        let oauth = MockLifecycleOAuth()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
        )
        var configuration = DesktopConfiguration.cleanInstallBootstrap()
        configuration.roots = [RepoRoot(alias: "planloop", path: "/private/tmp/legacy-root")]

        service.start(configuration: configuration)
        try await waitUntil { service.canAttachInitialRepository && cloud.leaseReleaseCount == 1 }

        #expect(service.snapshot.isAccountSignedIn)
        #expect(service.snapshot.deviceId == FixedLifecycleIdentity.device)
        #expect(service.currentAuthority == nil)
        #expect(cloud.createdSessionCount == 0)
        #expect(cloud.declarationCalls.isEmpty)

        configuration.roots = [RepoRoot(
            alias: "planloop", path: canonicalPath, normalizedRemoteIdentity: remote, defaultBranch: "main",
        )]
        service.attachInitialRepository(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }

        #expect(oauth.authorizeCount == 1)
        #expect(cloud.initialRepositoryLocationCount == 1)
        #expect(cloud.declarationCalls.first?.repositoryId == repositoryId)
        #expect(cloud.declarationCalls.first?.expectedLocationRevision == (hasLegacyLocation ? 1 : nil))
        #expect(cloud.initialRepositoryLocationInput?.expectedCanonicalRepoPathHash == (hasLegacyLocation ? legacyHash : nil))
        #expect(cloud.declarationCallCountAtSessionCreation == 1)
        #expect(cloud.discoveryCount == 2)
        #expect(service.currentAuthority?.repositoryBindings.first?.root.path == canonicalPath)
        #expect(service.currentAuthority?.repositoryBindings.first?.canonicalRepoPathHash == repositoryPathHash(root))
        #expect(cloud.genesisCallCount == 0)
        service.stop()
    }

    @Test
    func firstWorkRejectsMismatchedEnrollmentApprovalWhileKeepingAccountSignedIn() async throws {
        let cloud = MockLifecycleCloud()
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback(hasIntent: false)
        cloud.requestStatus = "PENDING"
        cloud.deviceStatus = "PENDING"
        cloud.approvalResponseDeviceId = "00000000-0000-0000-0000-000000000099"
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: nil,
        )

        service.start(configuration: .cleanInstallBootstrap())
        try await waitUntil { service.snapshot.state == .awaitingFirstWork }
        service.registerFirstWorkDevice()
        try await waitUntil { service.hasPendingEnrollmentApproval }
        await service.approvePendingEnrollment()

        #expect(service.snapshot.isAccountSignedIn)
        #expect(service.snapshot.deviceId.isEmpty)
        #expect(!service.hasPendingEnrollmentApproval)
        #expect(service.currentAuthority == nil)
        #expect(cloud.leaseAcquireCount == 0)
        #expect(cloud.createdSessionCount == 0)
        service.stop()
    }

    @Test
    func firstWorkSessionCannotResumeAgainstDifferentWorkspace() async throws {
        let cloud = MockLifecycleCloud()
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback(hasIntent: false)
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            lifecycleTraceFileChannel: nil,
        )
        let configuration = DesktopConfiguration.cleanInstallBootstrap()
        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .awaitingFirstWork }

        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback(
            workspaceId: "00000000-0000-0000-0000-000000000098",
        )
        service.refreshFirstWork(configuration: configuration)
        try await waitUntil { service.snapshot.state == .failed }

        #expect(oauth.authorizeCount == 1)
        #expect(service.snapshot.message == DesktopIdentityLifecycleError.responseBindingMismatch.errorDescription)
        #expect(!service.snapshot.isAccountSignedIn)
        #expect(service.currentAuthority == nil)
        #expect(tokenStore.boundValue == nil)
        #expect(cloud.challengeRequestCount == 0)
    }

    @Test
    func cleanInstallBootstrapPersistsBoundedFreshSessionFailureStage() async throws {
        let cloudStagePrefixes = [
            [
                "freshSessionWorkContext.request.started",
                "freshSessionWorkContext.response.received",
                "cloud.request.rejected",
            ],
            [
                "freshSessionWorkContext.request.started",
                "freshSessionWorkContext.response.received",
                "freshSessionWorkContext.decode.failed",
            ],
        ]

        for cloudStages in cloudStagePrefixes {
            let cloud = MockLifecycleCloud()
            cloud.freshSessionTraceStagesToEmit = cloudStages
            let trace = try makeFreshSessionTraceChannel()
            defer { try? FileManager.default.removeItem(at: trace.directory) }
            let service = DesktopIdentityLifecycleService(
                identity: FixedLifecycleIdentity(),
                tokenStore: BoundMemoryOAuthTokenStore(),
                cloudFactory: { _, _ in cloud },
                oauthFactory: { _ in MockLifecycleOAuth() },
                lifecycleTraceFileChannel: trace.channel,
            )

            service.start(configuration: DesktopConfiguration.cleanInstallBootstrap())
            try await waitUntil { service.snapshot.state == .failed }

            let persisted = try persistedStages(from: trace.channel)
            let requestIndex = try #require(persisted.firstIndex(of: "freshSessionWorkContext.request.started"))
            let expected = cloudStages + ["freshSessionWorkContext.failed"]
            #expect(Array(persisted[requestIndex...].prefix(expected.count)) == expected)
            #expect(!persisted.contains("freshSessionWorkContext.readback.received"))
            let traceText = try String(contentsOf: trace.channel.fileURL, encoding: .utf8)
            #expect(!traceText.contains("access-token"))
            #expect(!traceText.contains("workspaceId"))
            #expect(!traceText.contains("errorType"))
            #expect(!traceText.contains("TRACE_DETAIL_MUST_NOT_PERSIST"))

            service.stop()
        }
    }

    @Test
    func emptyBootstrapConfigurationFailsBeforeHumanAuthDiscovery() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
        )

        service.start(configuration: DesktopConfiguration())
        try await waitUntil { service.snapshot.state == .failed }

        #expect(oauth.authorizeCount == 0)
        #expect(cloud.discoveryCount == 0)
        #expect(cloud.freshSessionRequestCount == 0)
        #expect(cloud.challengeRequestCount == 0)
    }

    @Test
    func exactBoundCredentialResumesWithoutBrowserAuthorization() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "stored-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: "stored-refresh-token"),
            savedAt: Date(),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: Self.configuration().organizationId,
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == 0)
        #expect(cloud.lastAccessToken == "stored-token")
    }

    @Test
    func mismatchedProviderCredentialNeverReachesCloud() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "provider-a-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: "provider-a-refresh"),
            savedAt: Date(),
            providerBindingId: "provider-a",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: Self.configuration().organizationId,
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        #expect(oauth.authorizeCount == 1)
        #expect(oauth.refreshCount == 0)
        #expect(cloud.lastAccessToken == "access-token")
    }

    @Test
    func issuerPathCaseMismatchFallsBackWithoutUsingStoredToken() async throws {
        let cloud = MockLifecycleCloud()
        cloud.providerIssuer = "https://idp.example/tenant"
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "path-case-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: "path-case-refresh"),
            savedAt: Date(),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example/Tenant",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: Self.configuration().organizationId,
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        #expect(oauth.authorizeCount == 1)
        #expect(oauth.refreshCount == 0)
        #expect(cloud.lastAccessToken == "access-token")
        #expect(cloud.lastAccessToken != "path-case-token")
    }

    @Test
    func expiredBoundCredentialRefreshesAndRebindsBeforeCloudUse() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "expired-token", tokenType: "Bearer", expiresIn: 60, refreshToken: "refresh-token"),
            savedAt: Date().addingTimeInterval(-120),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: Self.configuration().organizationId,
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == 1)
        #expect(cloud.lastAccessToken == "refreshed-access-token")
        #expect(tokenStore.boundValue?.tokens.accessToken == "refreshed-access-token")
    }

    @Test
    func expiredBoundCredentialWithoutRefreshFallsBackToBrowser() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "expired-token", tokenType: "Bearer", expiresIn: 60, refreshToken: nil),
            savedAt: Date().addingTimeInterval(-120),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: Self.configuration().organizationId,
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        #expect(oauth.authorizeCount == 1)
        #expect(oauth.refreshCount == 0)
        #expect(cloud.lastAccessToken == "access-token")
    }

    @Test
    func failedRefreshNeverSendsExpiredCredentialToCloud() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        oauth.refreshError = OAuthPKCEError.tokenExchangeFailed
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "expired-token", tokenType: "Bearer", expiresIn: 60, refreshToken: "refresh-token"),
            savedAt: Date().addingTimeInterval(-120),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: Self.configuration().organizationId,
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        #expect(oauth.refreshCount == 1)
        #expect(oauth.authorizeCount == 1)
        #expect(cloud.lastAccessToken == "access-token")
        #expect(cloud.lastAccessToken != "expired-token")
        #expect(tokenStore.boundValue?.tokens.accessToken == "access-token")
    }

    @Test
    func everyCredentialBindingMismatchFallsBackWithoutUsingStoredToken() async throws {
        let variants: [(String, String, String, String, String, String)] = [
            ("provider-a", "https://idp.example", "https://api.planloop.example", "desktop-client", "com.planloop.desktop://oauth/callback", Self.configuration().organizationId),
            ("provider-binding-01", "https://other-idp.example", "https://api.planloop.example", "desktop-client", "com.planloop.desktop://oauth/callback", Self.configuration().organizationId),
            ("provider-binding-01", "https://idp.example", "https://other-audience.example", "desktop-client", "com.planloop.desktop://oauth/callback", Self.configuration().organizationId),
            ("provider-binding-01", "https://idp.example", "https://api.planloop.example", "other-client", "com.planloop.desktop://oauth/callback", Self.configuration().organizationId),
            ("provider-binding-01", "https://idp.example", "https://api.planloop.example", "desktop-client", "https://wrong/callback", Self.configuration().organizationId),
            ("provider-binding-01", "https://idp.example/Tenant", "https://api.planloop.example", "desktop-client", "com.planloop.desktop://oauth/callback", Self.configuration().organizationId),
            ("provider-binding-01", "https://idp.example", "https://api.planloop.example", "desktop-client", "com.planloop.desktop://oauth/callback", "00000000-0000-0000-0000-000000000099"),
        ]

        for (providerBindingId, issuer, audience, clientId, redirectURI, organizationId) in variants {
            let cloud = MockLifecycleCloud()
            let oauth = MockLifecycleOAuth()
            let tokenStore = BoundMemoryOAuthTokenStore()
            tokenStore.boundValue = try StoredOAuthCredential(
                tokens: OAuthTokens(accessToken: "must-not-be-used", tokenType: "Bearer", expiresIn: 3600, refreshToken: "must-not-refresh"),
                savedAt: Date(),
                providerBindingId: providerBindingId,
                normalizedIssuer: issuer,
                canonicalAudience: audience,
                clientId: clientId,
                redirectURI: redirectURI,
                organizationId: organizationId,
            )
            let service = DesktopIdentityLifecycleService(
                identity: FixedLifecycleIdentity(),
                tokenStore: tokenStore,
                cloudFactory: { _, _ in cloud },
                oauthFactory: { _ in oauth },
            )

            service.start(configuration: Self.configuration())
            try await waitUntil { service.snapshot.state == .active }

            #expect(oauth.authorizeCount == 1)
            #expect(oauth.refreshCount == 0)
            #expect(cloud.lastAccessToken == "access-token")
            service.stop()
        }
    }

    @Test
    func malformedAndLegacyCredentialRecordsAreNotTrusted() throws {
        let legacyData = Data(#"{"tokens":{"accessToken":"legacy-token","tokenType":"Bearer","expiresIn":3600,"refreshToken":"legacy-refresh"},"savedAt":0}"#.utf8)
        #expect(throws: Error.self) {
            _ = try JSONDecoder().decode(StoredOAuthCredential.self, from: legacyData)
        }

        let valid = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "token", tokenType: "Bearer", expiresIn: 3600, refreshToken: "refresh"),
            savedAt: Date(),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: Self.configuration().organizationId,
        )
        let encodedValidObject = try JSONSerialization.jsonObject(with: JSONEncoder().encode(valid)) as! [String: Any]
        var object = encodedValidObject
        object["unexpected"] = true
        #expect(throws: Error.self) {
            _ = try JSONDecoder().decode(StoredOAuthCredential.self, from: JSONSerialization.data(withJSONObject: object))
        }
        object.removeValue(forKey: "unexpected")
        object["expiresAt"] = (valid.expiresAt.addingTimeInterval(86_400).timeIntervalSince1970)
        #expect(throws: Error.self) {
            _ = try JSONDecoder().decode(StoredOAuthCredential.self, from: JSONSerialization.data(withJSONObject: object))
        }

        var futureSavedAt = encodedValidObject
        futureSavedAt["savedAt"] = Date().addingTimeInterval(1).timeIntervalSinceReferenceDate
        #expect(throws: Error.self) {
            _ = try JSONDecoder().decode(StoredOAuthCredential.self, from: JSONSerialization.data(withJSONObject: futureSavedAt))
        }

        object = encodedValidObject
        object["tokenPurpose"] = "cloud_api"
        #expect(throws: Error.self) {
            _ = try JSONDecoder().decode(StoredOAuthCredential.self, from: JSONSerialization.data(withJSONObject: object))
        }

        object["tokenPurpose"] = StoredOAuthCredential.desktopIdentityTokenPurpose
        var badTokenType = object
        badTokenType["tokens"] = [
            "access_token": "token",
            "token_type": "MAC",
            "expires_in": 3600,
            "refresh_token": "refresh",
        ]
        #expect(throws: Error.self) {
            _ = try JSONDecoder().decode(StoredOAuthCredential.self, from: JSONSerialization.data(withJSONObject: badTokenType))
        }

        var missingExpiry = object
        missingExpiry["tokens"] = [
            "access_token": "token",
            "token_type": "Bearer",
            "expires_in": NSNull(),
            "refresh_token": "refresh",
        ]
        #expect(throws: Error.self) {
            _ = try JSONDecoder().decode(StoredOAuthCredential.self, from: JSONSerialization.data(withJSONObject: missingExpiry))
        }

        #expect(throws: Error.self) {
            _ = try StoredOAuthCredential(
                tokens: OAuthTokens(accessToken: "future-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: "refresh"),
                savedAt: Date().addingTimeInterval(1),
                providerBindingId: "provider-binding-01",
                normalizedIssuer: "https://idp.example",
                canonicalAudience: "https://api.planloop.example",
                clientId: "desktop-client",
                redirectURI: "com.planloop.desktop://oauth/callback",
                organizationId: Self.configuration().organizationId,
            )
        }
    }

    @Test
    func heartbeatBindingFailureStopsAuthorityAndFailsClosed() async throws {
        let cloud = MockLifecycleCloud()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: nil,
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        cloud.heartbeatError = CloudDeviceClientError.rejected(403)
        try await waitUntil { service.snapshot.state == .revoked }

        #expect(service.snapshot.deviceId.isEmpty)
        #expect(service.snapshot.sessionId.isEmpty)
        #expect(cloud.heartbeatCount > 0)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        #expect(cloud.leaseReleaseCount == 1)
    }

    @Test
    func pendingEnrollmentQueriesStatusAndNeverStartsHeartbeat() async throws {
        let cloud = MockLifecycleCloud()
        cloud.requestStatus = "PENDING"
        cloud.deviceStatus = "PENDING"
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .awaitingApproval }
        try await Task.sleep(nanoseconds: 5_000_000)

        #expect(cloud.heartbeatCount == 0)
        #expect(cloud.statusRequestCount == 1)
        #expect(cloud.createdSessionDeviceId == nil)
        #expect(service.snapshot.sessionId.isEmpty)
    }

    @Test
    func pendingEnrollmentCanBeExplicitlyApprovedWithoutRestartingOAuth() async throws {
        let cloud = MockLifecycleCloud()
        cloud.requestStatus = "PENDING"
        cloud.deviceStatus = "PENDING"
        let oauth = MockLifecycleOAuth()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .awaitingApproval }
        #expect(service.hasPendingEnrollmentApproval)

        await service.approvePendingEnrollment()
        try await waitUntil { service.snapshot.state == .active && cloud.heartbeatCount > 0 }

        #expect(oauth.authorizeCount == 1)
        #expect(cloud.approvalCount == 1)
        #expect(cloud.approvedRequestId == "00000000-0000-0000-0000-000000000006")
        #expect(cloud.createdSessionDeviceId == FixedLifecycleIdentity.device)
        #expect(!service.hasPendingEnrollmentApproval)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)

        await service.approvePendingEnrollment()
        #expect(cloud.approvalCount == 1)
        service.stop()
    }

    @Test
    func rejectedApprovalFailsClosedWithoutRetryAndClearsPendingContext() async throws {
        let cloud = MockLifecycleCloud()
        cloud.requestStatus = "PENDING"
        cloud.deviceStatus = "PENDING"
        cloud.approvalError = CloudDeviceClientError.rejected(403)
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .awaitingApproval }
        await service.approvePendingEnrollment()

        #expect(cloud.approvalCount == 1)
        #expect(!service.hasPendingEnrollmentApproval)
        #expect(service.snapshot.state == .failed)
        #expect(cloud.createdSessionDeviceId == nil)
    }

    @Test
    func mismatchedApprovalBindingFailsClosedAndDoesNotCreateSession() async throws {
        let cloud = MockLifecycleCloud()
        cloud.requestStatus = "PENDING"
        cloud.deviceStatus = "PENDING"
        cloud.approvalResponseDeviceId = "00000000-0000-0000-0000-000000000099"
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .awaitingApproval }
        await service.approvePendingEnrollment()

        #expect(cloud.approvalCount == 1)
        #expect(!service.hasPendingEnrollmentApproval)
        #expect(service.snapshot.state == .failed)
        #expect(cloud.createdSessionDeviceId == nil)
    }

    @Test
    func stopAndSignOutClearPendingApprovalContext() async throws {
        let firstCloud = MockLifecycleCloud()
        firstCloud.requestStatus = "PENDING"
        firstCloud.deviceStatus = "PENDING"
        let firstService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in firstCloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
        )
        firstService.start(configuration: Self.configuration())
        try await waitUntil { firstService.snapshot.state == .awaitingApproval }
        #expect(firstService.hasPendingEnrollmentApproval)
        firstService.stop()
        #expect(!firstService.hasPendingEnrollmentApproval)

        let secondCloud = MockLifecycleCloud()
        secondCloud.requestStatus = "PENDING"
        secondCloud.deviceStatus = "PENDING"
        let secondService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in secondCloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
        )
        secondService.start(configuration: Self.configuration())
        try await waitUntil { secondService.snapshot.state == .awaitingApproval }
        secondService.signOut()
        #expect(!secondService.hasPendingEnrollmentApproval)
    }

    @Test
    func missingAudienceFailsClosedBeforeOAuthTokenOrEnrollment() async throws {
        let cloud = MockLifecycleCloud()
        cloud.providerAudience = ""
        let oauth = MockLifecycleOAuth()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .failed }

        #expect(oauth.authorizeCount == 0)
        #expect(tokenStore.boundValue == nil)
        #expect(cloud.requestedMembershipId.isEmpty)
        #expect(cloud.createdSessionDeviceId == nil)
        #expect(cloud.heartbeatCount == 0)
    }

    @Test
    func lifecycleUsesAsyncIdentityAndBoundOAuthPersistenceBoundaries() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let identity = AsyncLifecycleIdentity()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let service = DesktopIdentityLifecycleService(
            identity: identity,
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        #expect(identity.asyncDeviceIdCount == 1)
        #expect(identity.asyncIdempotencyCount == 1)
        #expect(identity.syncDeviceIdCount == 0)
        #expect(identity.syncIdempotencyCount == 0)
        #expect(tokenStore.asyncBoundSaveCount == 1)
        #expect(tokenStore.syncBoundSaveCount == 0)

        service.stop()
    }

    @Test
    func lifecycleTraceProvesTaskAndFirstPartyHumanAuthProgression() async throws {
        let cloud = MockLifecycleCloud()
        let traceDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("planloop-lifecycle-service-trace-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: traceDirectory) }
        let traceChannel = try LifecycleTraceFileChannel(directoryURL: traceDirectory)
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: traceChannel,
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        let stages = service.traceEvents.map(\.stage)
        #expect(service.startInvocationCount == 1)
        #expect(service.stopInvocationCount == 1)
        #expect(stages.contains("start.enter"))
        #expect(stages.contains("lifecycleTask.created"))
        #expect(stages.contains("lifecycleTask.enter"))
        #expect(stages.contains("run.enter"))
        #expect(stages.contains("cloudClient.created"))
        #expect(stages.contains("planLoopHumanAuth.ready"))
        #expect(stages.contains("oauthClient.created"))
        #expect(stages.contains("oauthAuthorization.started"))
        #expect(stages.contains("oauthAuthorization.completed"))

        let persistedStages = try String(contentsOf: traceChannel.fileURL, encoding: .utf8)
            .split(separator: "\n")
            .compactMap { line -> String? in
                let object = try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any]
                return object?["stage"] as? String
            }
        #expect(persistedStages.contains("lifecycleTask.enter"))
        #expect(persistedStages.contains("run.enter"))
        #expect(persistedStages.contains("planLoopHumanAuth.ready"))

        service.stop()
    }

    @Test
    func managedAuthorityRegistersEndpointAndMaterializesControlledBinding() async throws {
        let cloud = MockLifecycleCloud()
        cloud.sessionRepositoryId = "repository-1"
        cloud.sessionActiveGoalRef = "goal-1"
        let managedStore = MockManagedRuntimeStore()
        let authorities = LockedAuthorityCollector()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: managedStore,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        service.onAuthorityChanged = { authority in authorities.append(authority) }

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        #expect(cloud.endpointRegistrationCount == 1)
        #expect(managedStore.materializationCount == 1)
        let activeAuthority = authorities.values.compactMap { $0 }.last
        #expect(activeAuthority?.endpointIdentity == "endpoint_identity_123456")
        #expect(activeAuthority?.managedRuntime?.port == DesktopConfiguration.managedMCPPort)
        #expect(activeAuthority?.repositoryId == "repository-1")
        #expect(managedStore.lastProvider?.authorizationIssuer == "https://idp.example")
        #expect(managedStore.lastProvider?.scopes == ["openid", "profile"])
        service.stop()
    }

    @Test
    func m2cIdentityValidationMaterializesCloudAuthorityAndForwardsValidatedTunnelBootstrap() async throws {
        let cloud = MockLifecycleCloudWithManagedTransportBootstrap()
        cloud.sessionRepositoryId = "repository-1"
        cloud.sessionActiveGoalRef = "goal-1"
        let organizationId = "10000000-0000-4000-8000-000000000001"
        let workspaceId = "20000000-0000-4000-8000-000000000002"
        let membershipId = "30000000-0000-4000-8000-000000000003"
        let deviceId = "40000000-0000-4000-8000-000000000004"
        let sessionId = "50000000-0000-4000-8000-000000000005"
        cloud.fixtureDeviceId = deviceId
        cloud.fixtureSessionId = sessionId
        let configuration = DesktopConfiguration(
            roots: [],
            cloudBaseURL: "https://cloud.example",
            organizationSlug: "example-org",
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            projectRef: "project_ref-01",
            enrolledDeviceId: deviceId,
            activeSessionId: sessionId,
        )
        let tokenStore = try Self.boundTokenStore(organizationId: organizationId)
        let managedStore = MockManagedRuntimeStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedV4LifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: managedStore,
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        var deliveredBootstrap: ManagedTransportBootstrapResponse?
        service.onManagedTransportBootstrapReady = { deliveredBootstrap = $0 }
        defer { service.stop() }

        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }

        #expect(cloud.challengeRequestCount == 1)
        #expect(cloud.enrollmentRequestCount == 1)
        #expect(cloud.leaseAcquireCount == 1)
        #expect(cloud.createdSessionCount == 1)
        #expect(cloud.endpointRegistrationCount == 1)
        #expect(managedStore.materializationCount == 1)
        #expect(cloud.managedTransportBootstrapRequestCount == 1)
        #expect(deliveredBootstrap?.endpointIdentity == service.currentAuthority?.endpointIdentity)
        let hostname = try #require(deliveredBootstrap?.tunnelHostname)
        let managedRuntime = try #require(service.currentAuthority?.managedRuntime)
        #expect(hostname != configuration.tunnelHostname)
        #expect(managedRuntime.pluginPublicOrigin == "https://\(hostname)")
        #expect(service.traceEvents.contains(where: { $0.stage == "managedTransportBootstrap.validated" }))
        #expect(service.currentAuthority?.managedRuntime?.port == DesktopConfiguration.managedMCPPort)
    }

    @Test
    func m2cIdentityValidationToleratesOnlyExplicitManagedTransportNotConfigured() async throws {
        let cloud = MockLifecycleCloudWithManagedTransportBootstrap()
        cloud.sessionRepositoryId = "repository-1"
        cloud.managedTransportBootstrapError = CloudDeviceClientError.rejectedWithCode(503, "MANAGED_TRANSPORT_BOOTSTRAP_UNAVAILABLE")
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        var deliveredBootstrap: ManagedTransportBootstrapResponse?
        service.onManagedTransportBootstrapReady = { deliveredBootstrap = $0 }
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        #expect(cloud.managedTransportBootstrapRequestCount == 1)
        #expect(cloud.endpointRegistrationCount == 1)
        #expect(deliveredBootstrap == nil)
        #expect(service.currentAuthority?.managedRuntime?.port == DesktopConfiguration.managedMCPPort)
        #expect(service.traceEvents.contains(where: { $0.stage == "managedTransportBootstrap.unavailable_existing_tunnel_validation" }))
    }

    @Test
    func standardIdentityLifecycleStillRequestsCloudManagedTransportBootstrap() async throws {
        let cloud = MockLifecycleCloudWithManagedTransportBootstrap()
        cloud.sessionRepositoryId = "repository-1"
        cloud.managedTransportBootstrapError = CloudDeviceClientError.rejectedWithCode(503, "MANAGED_TRANSPORT_BOOTSTRAP_UNAVAILABLE")
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .standard,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .failed }

        #expect(cloud.endpointRegistrationCount == 1)
        #expect(cloud.managedTransportBootstrapRequestCount == 1)
    }

    @Test(arguments: [true, false])
    func successorAdmissionUsesChildIntentAfterCheckingRootReadback(hasOwner: Bool) async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let (service, rootURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, includeFilesystemIdentity: true)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: rootURL)
        }
        let authority = try #require(service.currentAuthority)
        let binding = try #require(authority.repositoryBindings.first)
        let now = Date()
        let workStatus = makeEngineeringWorkStatusReadback(authority: authority, now: now)
        let owner = try #require(DesktopCompanionOwnerBinding(authority: authority, readback: workStatus, now: now))
        cloud.engineeringWorkStatusReadback = workStatus
        let observation = EngineeringRepositoryObservation(
            root: binding.root,
            currentBranch: "main",
            currentHead: String(repeating: "b", count: 40),
            currentStatusDigest: String(repeating: "a", count: 64),
            status: .fresh,
            reason: "test observation",
        )
        let job = EngineeringExecutionJobClaim(
            jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            intentId: "successor-intent",
            intentRevisionId: "successor-revision",
            goalId: owner.goalId,
            goalVersionId: owner.goalVersionId,
            repositoryId: owner.repositoryId,
            repositoryBindingId: owner.goalRepoBindingId,
            deviceId: owner.deviceId,
            executionRunId: nil,
            requestedPaths: ["Sources/Feature.swift"],
            status: "CLAIMED",
            createdAt: "2026-09-30T00:00:00Z",
            claimedAt: "2026-09-30T00:00:01Z",
            successorRootIntentId: authority.projectRef,
        )
        #expect(DesktopAutomaticExecutionDispatchPolicy.matches(
            job: job, ownerBinding: owner, authority: authority, intentId: authority.projectRef ?? "",
        ))
        #expect(binding.root.filesystemDeviceId != nil)
        #expect(binding.root.filesystemInode != nil)
        let existingOwner = hasOwner ? owner : nil
        if !hasOwner {
            await #expect(throws: DesktopIdentityLifecycleError.self) {
                _ = try await service.admitCurrentExecution(for: nil, localObservation: observation)
            }
            #expect(cloud.preparedAdmissionIntentIds.isEmpty)
        }

        await #expect(throws: MockAdmissionError.self) {
            _ = try await service.admitCurrentExecution(for: existingOwner, localObservation: observation, claimedJob: job)
        }
        #expect(cloud.lastEngineeringWorkStatusBranch == "main")
        #expect(cloud.preparedAdmissionIntentIds == ["successor-intent"])

        cloud.allowAdmissionPrepare = true
        for _ in 0..<2 {
            await #expect(throws: URLError.self) {
                _ = try await service.admitCurrentExecution(for: existingOwner, localObservation: observation, claimedJob: job)
            }
        }
        #expect(cloud.preparedAdmissionIntentIds == ["successor-intent", "successor-intent"])
        #expect(cloud.submittedAdmissionBodies == [Data("successor-intent".utf8), Data("successor-intent".utf8)])

        let differentJob = EngineeringExecutionJobClaim(
            jobId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            intentId: "other-successor",
            intentRevisionId: "other-revision",
            goalId: owner.goalId,
            goalVersionId: owner.goalVersionId,
            repositoryId: owner.repositoryId,
            repositoryBindingId: owner.goalRepoBindingId,
            deviceId: owner.deviceId,
            executionRunId: nil,
            requestedPaths: ["Sources/Feature.swift"],
            status: "CLAIMED",
            createdAt: "2026-09-30T00:00:00Z",
            claimedAt: "2026-09-30T00:00:01Z",
            successorRootIntentId: authority.projectRef,
        )
        await #expect(throws: DesktopIdentityLifecycleError.self) {
            _ = try await service.admitCurrentExecution(for: existingOwner, localObservation: observation, claimedJob: differentJob)
        }
        #expect(cloud.submittedAdmissionBodies.count == 2)
        await #expect(throws: URLError.self) {
            _ = try await service.admitCurrentExecution(for: existingOwner, localObservation: observation, claimedJob: job)
        }
        #expect(cloud.preparedAdmissionIntentIds == ["successor-intent", "successor-intent"])
        #expect(cloud.submittedAdmissionBodies == Array(repeating: Data("successor-intent".utf8), count: 3))
    }

    @Test
    func recoveredAdmissionKeepsExactReceiptWhenTrustedIntentReadFails() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let (service, rootURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, includeFilesystemIdentity: true)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: rootURL)
        }

        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first)
        let now = Date()
        let jobId = "12121212-1212-4212-8212-121212121212"
        let predecessorLeaseId = "13131313-1313-4313-8313-131313131313"
        let paths = ["Tests/FeatureTests.swift"]
        let baseline = String(repeating: "b", count: 40)
        let receipt = try DesktopExecutionAdmissionBindingTests.admissionReadback(
            now: now, leaseRepositoryBindingId: try #require(authority.goalRepoBindingId),
            leaseOwnerId: authority.deviceId, engineeringExecutionJobId: jobId, allowedRelativePaths: paths,
            expectedHead: baseline,
        )
        let timestamp = ISO8601DateFormatter().string(from: now)
        let job = EngineeringExecutionJobClaim(
            jobId: jobId, intentId: try #require(authority.projectRef), intentRevisionId: "intent-revision-1",
            goalId: try #require(authority.goalId), goalVersionId: try #require(authority.goalVersionId),
            repositoryId: try #require(authority.repositoryId), repositoryBindingId: receipt.writerLease.repositoryBindingId,
            deviceId: authority.deviceId, executionRunId: receipt.executionRunId, requestedPaths: paths,
            status: "RUNNING", createdAt: timestamp, claimedAt: timestamp, successorRootIntentId: nil,
            unstartedRecoveryLeaseId: predecessorLeaseId,
        )
        let observation = EngineeringRepositoryObservation(
            root: repository.root, currentBranch: "main", currentHead: baseline,
            currentStatusDigest: String(repeating: "a", count: 64), status: .fresh, reason: "test observation",
        )
        service.readUnstartedWriterProof = { requested, local in
            #expect(requested == job)
            #expect(local == observation)
            return DesktopUnstartedWriterRecoveryProof(
                jobId: jobId, executionRunId: receipt.executionRunId, predecessorLeaseId: predecessorLeaseId,
                companionObservationDigest: String(repeating: "e", count: 64),
            )
        }
        cloud.engineeringWorkStatusReadback = makeEngineeringWorkStatusReadback(authority: authority, now: now)
        cloud.allowAdmissionPrepare = true
        cloud.submittedAdmissionReadback = receipt

        let initial = try await service.admitCurrentExecution(for: nil, localObservation: observation, claimedJob: job)
        let owner = try #require(DesktopCompanionOwnerBinding(authority: authority, admitted: initial.cloudReadback, job: job))
        let admission = try #require(DesktopExecutionAdmissionBinding(ownerBinding: owner, readback: initial.cloudReadback))
        await #expect(throws: CloudDeviceClientError.self) {
            _ = try await service.fetchTrustedExecutionIntent(
                for: owner, admission: admission, localObservation: observation, requestedPaths: paths,
            )
        }

        let retried = try await service.admitCurrentExecution(for: nil, localObservation: observation, claimedJob: job)
        #expect(retried == initial)
        #expect(cloud.trustedIntentRequestIds == [receipt.requestId])
        #expect(cloud.trustedIntentRequestedPaths == [paths])
        #expect(cloud.preparedAdmissionIntentIds == [job.intentId])
        #expect(cloud.submittedAdmissionBodies.count == 2)
        #expect(cloud.submittedAdmissionBodies.first == cloud.submittedAdmissionBodies.last)
    }

    @Test
    func cloudVerifiedSuccessorClaimMustMatchTheActiveRoot() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let configuration = Self.configuration()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            heartbeatIntervalNanoseconds: 30_000_000_000,
        )
        defer { service.stop() }
        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }
        let authority = try #require(service.currentAuthority)
        func job(root: String?) -> EngineeringExecutionJobClaim {
            EngineeringExecutionJobClaim(
                jobId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                intentId: "successor-intent",
                intentRevisionId: "successor-revision",
                goalId: authority.goalId ?? "goal-1",
                goalVersionId: authority.goalVersionId ?? "goal-version-1",
                repositoryId: authority.repositoryId ?? "repository-1",
                repositoryBindingId: authority.goalRepoBindingId ?? "binding-1",
                deviceId: authority.deviceId,
                executionRunId: nil,
                requestedPaths: ["Sources/Feature.swift"],
                status: "CLAIMED",
                createdAt: "2026-09-30T00:00:00Z",
                claimedAt: "2026-09-30T00:00:01Z",
                successorRootIntentId: root,
            )
        }
        cloud.engineeringJobClaim = job(root: configuration.projectRef)
        let accepted = try await service.claimPendingEngineeringExecutionJob()
        #expect(accepted?.intentId == "successor-intent")
        #expect(accepted?.successorRootIntentId == configuration.projectRef)

        cloud.engineeringJobClaim = job(root: "wrong-root")
        await #expect(throws: DesktopIdentityLifecycleError.self) {
            _ = try await service.claimPendingEngineeringExecutionJob()
        }
        cloud.engineeringJobClaim = job(root: nil)
        await #expect(throws: DesktopIdentityLifecycleError.self) {
            _ = try await service.claimPendingEngineeringExecutionJob()
        }
        #expect(cloud.engineeringJobClaimRequestCount == 3)
    }

    @Test
    func m2cIdentityValidationBlocksManualWriterJobAdmission() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let identityService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopM2CNoWriter-\(UUID().uuidString).json")
        try JSONEncoder().encode(Self.configuration()).write(to: configurationURL)
        let store = DesktopStore(
            identityLifecycleService: identityService,
            configurationURL: configurationURL,
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
        )
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: configurationURL)
        }

        await store.requestExecutionAdmissionForActiveCompanion()

        #expect(cloud.engineeringJobClaimRequestCount == 0)
        #expect(store.executionAdmissionStatus.contains("blocks Writer Job/Lease"))
    }

    @Test
    func m2cIdentityValidationBlocksExplicitRepositoryRebindBeforeCloudMutation() throws {
        let cloud = MockLifecycleCloud()
        let identityService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
        )
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopM2CNoRebind-\(UUID().uuidString).json")
        try JSONEncoder().encode(Self.configuration()).write(to: configurationURL)
        let store = DesktopStore(
            identityLifecycleService: identityService,
            configurationURL: configurationURL,
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
        )
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: configurationURL)
        }

        store.explicitlyRebindConfiguredRepositories()

        #expect(cloud.productionRuntimeBuildIdentityRequestCount == 0)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(store.notice.contains("forbids Repository Rebind"))
    }

    @Test
    func m2cIdentityValidationHeartbeatCannotAutomaticallyClaimWriterJobs() async throws {
        let cloud = MockLifecycleCloudWithExecutionJobs()
        let identityService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopM2CNoPoll-\(UUID().uuidString).json")
        try JSONEncoder().encode(Self.configuration()).write(to: configurationURL)
        let store = DesktopStore(
            identityLifecycleService: identityService,
            configurationURL: configurationURL,
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
        )
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: configurationURL)
        }

        identityService.start(configuration: Self.configuration())
        try await waitUntil { identityService.snapshot.state == .active && cloud.heartbeatCount > 0 }
        try await Task.sleep(nanoseconds: 20_000_000)

        #expect(cloud.engineeringJobClaimRequestCount == 0)
        #expect(store.activeCompanionOwnerBinding == nil)
        #expect(store.writerLeaseCustodyReadback == nil)
    }

    @Test
    func freshSessionWithoutGoalMaterializesDiscoveryRuntimeWhileFilesystemAuthorityRemainsDeferred() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        cloud.sessionActiveGoalRef = nil
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: repositoryPathHash(root),
            locationRevision: 1,
        )]
        let managedStore = MockManagedRuntimeStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: managedStore,
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration(roots: [RepoRoot(
            alias: "planloop",
            path: root.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )]))
        try await waitUntil { service.snapshot.state == .active }

        #expect(cloud.discoveryCount == 1)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.productionRuntimeBuildIdentityRequestCount == 0)
        #expect(cloud.bindingCount == 0)
        #expect(cloud.endpointRegistrationCount == 1)
        #expect(managedStore.materializationCount == 1)
        #expect(managedStore.lastActiveGoalRef == nil)
        #expect(managedStore.lastRepositoryBindingCount == 1)
        service.stop()
    }

    @Test
    func normalLifecycleRequiresPreexistingExactPlanLoopDeclarationWithoutCreatingIt() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        let configuration = Self.configuration(roots: [RepoRoot(
            alias: "planloop",
            path: root.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )])

        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .failed }

        #expect(cloud.discoveryCount == 1)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        #expect(cloud.endpointRegistrationCount == 0)
        #expect(cloud.heartbeatCount == 0)
        #expect(service.snapshot.message.contains("獨立授權"))
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        #expect(cloud.leaseReleaseCount == 1)
    }

    @Test
    func changedRepositoryPathFailsClosedWithoutImplicitRebind() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        cloud.repositoryRegistryRevision = 7
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: String(repeating: "a", count: 64),
            locationRevision: 4,
        )]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration(roots: [RepoRoot(
            alias: "planloop",
            path: root.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )]))
        try await waitUntil { service.snapshot.state == .failed }

        #expect(cloud.discoveryCount == 1)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        #expect(cloud.endpointRegistrationCount == 0)
        #expect(cloud.heartbeatCount == 0)
        #expect(service.snapshot.message.contains("獨立授權"))
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        #expect(cloud.leaseReleaseCount == 1)
    }

    @Test
    func explicitRepositoryRebindUsesFreshRevisionsAndValidatesReadbackBeforeSession() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        cloud.repositoryRegistryRevision = 7
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: String(repeating: "a", count: 64),
            locationRevision: 4,
        )]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        var confirmedRepositoryReadback: ManagedMCPRepositoryBinding?
        service.onRepositoryRebindReadback = { binding in
            #expect(cloud.createdSessionCount == 0)
            confirmedRepositoryReadback = binding
        }

        service.start(
            configuration: Self.configuration(roots: [RepoRoot(
                alias: "planloop",
                path: root.path,
                normalizedRemoteIdentity: "https://github.com/example/planloop",
                defaultBranch: "main",
            )]),
            repositoryOperation: .declareOrRebindConfiguredRepositories,
        )
        try await waitUntil { service.snapshot.state == .active }

        #expect(cloud.declarationCalls.count == 1)
        #expect(cloud.declarationCalls[0].repositoryId == "repository-1")
        #expect(cloud.declarationCalls[0].canonicalAlias == "planloop")
        #expect(cloud.declarationCalls[0].canonicalRepoPathHash == repositoryPathHash(root))
        #expect(cloud.declarationCalls[0].expectedRegistryRevision == 7)
        #expect(cloud.declarationCalls[0].expectedLocationRevision == 4)
        #expect(cloud.productionRuntimeBuildIdentityRequestCount == 1)
        #expect(cloud.productionRuntimeBuildIdentityAccessToken == "access-token")
        #expect(cloud.discoveryCount == 2)
        #expect(cloud.declarationCallCountAtSessionCreation == 1)
        #expect(confirmedRepositoryReadback?.repositoryId == "repository-1")
        #expect(confirmedRepositoryReadback?.canonicalRepoPathHash == repositoryPathHash(root))
        #expect(confirmedRepositoryReadback?.locationRevision == 5)
        #expect(confirmedRepositoryReadback?.registryRevision == 8)
        #expect(service.currentAuthority?.repositoryBindings.first?.locationRevision == 5)
        #expect(service.currentAuthority?.repositoryBindings.first?.registryRevision == 8)
        service.stop()
    }

    @Test
    func confirmedRepositoryLocationReadbackPrecedesRejectedControlSession() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        cloud.repositoryRegistryRevision = 7
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: String(repeating: "a", count: 64),
            locationRevision: 4,
        )]
        cloud.controlSessionError = CloudDeviceClientError.rejectedWithCode(503, "CONTROL_SESSION_REJECTED")
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
        )
        var confirmedRepositoryLocation: ManagedMCPRepositoryBinding?
        service.onRepositoryRebindReadback = { binding in
            #expect(cloud.createdSessionCount == 0)
            confirmedRepositoryLocation = binding
        }

        service.start(
            configuration: Self.configuration(roots: [RepoRoot(
                alias: "planloop",
                path: root.path,
                normalizedRemoteIdentity: "https://github.com/example/planloop",
                defaultBranch: "main",
            )]),
            repositoryOperation: .declareOrRebindConfiguredRepositories,
        )
        try await waitUntil { service.snapshot.state == .failed }

        #expect(confirmedRepositoryLocation?.canonicalRepoPathHash == repositoryPathHash(root))
        #expect(confirmedRepositoryLocation?.locationRevision == 5)
        #expect(cloud.createdSessionCount == 1)
        #expect(service.currentAuthority == nil)
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        service.stop()
    }

    @Test
    func desktopStorePersistsReboundPathAfterCloudReadbackBeforeRejectedControlSession() async throws {
        let oldRepository = try temporaryRepositoryDirectory()
        let targetRepository = try temporaryRepositoryDirectory()
        defer {
            try? FileManager.default.removeItem(at: oldRepository)
            try? FileManager.default.removeItem(at: targetRepository)
        }
        let remote = "https://github.com/example/planloop"
        try initializeRebindRepository(at: oldRepository, remote: remote)
        try initializeRebindRepository(at: targetRepository, remote: remote)

        let stableRootID = UUID()
        let staleRoot = try DesktopStore.materializeRepositoryRoot(
            alias: "planloop",
            path: oldRepository.path,
            id: stableRootID,
        )
        try FileManager.default.removeItem(at: oldRepository)
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopRebindLifecycle-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: configurationURL) }
        try JSONEncoder().encode(Self.configuration(roots: [staleRoot])).write(to: configurationURL)

        let cloud = MockLifecycleCloud()
        cloud.repositoryRegistryRevision = 7
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: remote,
            pathHash: String(repeating: "a", count: 64),
            locationRevision: 4,
        )]
        cloud.controlSessionError = CloudDeviceClientError.rejectedWithCode(503, "CONTROL_SESSION_REJECTED")
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
        )
        let store = DesktopStore(
            identityLifecycleService: service,
            configurationURL: configurationURL,
        )
        let target = try #require(store.prepareRepositoryRebindConfirmationTarget(at: targetRepository.path))
        store.explicitlyRebindConfiguredRepositories(expectedPlanloopRoot: target)
        try await waitUntil { service.snapshot.state == .failed }

        let persisted = try JSONDecoder().decode(DesktopConfiguration.self, from: Data(contentsOf: configurationURL))
        let expectedPath = try #require(BundleRuntimeLocator.canonicalFilesystemPath(targetRepository.path))
        #expect(target.id == stableRootID)
        #expect(store.configuration.roots.first?.path == expectedPath)
        #expect(persisted.roots.first?.path == expectedPath)
        #expect(persisted.roots.first?.normalizedRemoteIdentity == staleRoot.normalizedRemoteIdentity)
        #expect(store.notice.contains("Cloud Repo 位置已讀回並保存"))
        #expect(cloud.declarationCalls.count == 1)
        #expect(cloud.createdSessionCount == 1)
        #expect(service.currentAuthority == nil)
        #expect(store.runtimeService.snapshot.state != .running)
        service.stop()
    }

    @Test
    func explicitRepositoryRebindRejectsDifferentRemoteBeforeCloudMutation() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/other/planloop",
            pathHash: String(repeating: "a", count: 64),
            locationRevision: 4,
        )]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
        )

        service.start(
            configuration: Self.configuration(roots: [RepoRoot(
                alias: "planloop",
                path: root.path,
                normalizedRemoteIdentity: "https://github.com/example/planloop",
                defaultBranch: "main",
            )]),
            repositoryOperation: .declareOrRebindConfiguredRepositories,
        )
        try await waitUntil { service.snapshot.state == .failed }

        #expect(cloud.discoveryCount == 1)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.createdSessionCount == 0)
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        #expect(cloud.leaseReleaseCount == 1)
        service.stop()
    }

    @Test
    func explicitRepositoryRebindRejectsUnapprovedProductionBuildIdentity() async throws {
        let invalidIdentities = [
            CloudRuntimeBuildIdentityReadback(
                service: "planloop-cloud",
                commitSha: String(repeating: "0", count: 40),
                branch: "main",
                sourceRepository: "saihoninbo/planloop",
                deployment: .expectedProduction,
                rebindCompatibilityContract: "planloop.repository-rebind/v1",
                buildIdentityStatus: "PROVEN",
            ),
            CloudRuntimeBuildIdentityReadback(
                service: "planloop-cloud",
                commitSha: "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b",
                branch: "release",
                sourceRepository: "saihoninbo/planloop",
                deployment: .expectedProduction,
                rebindCompatibilityContract: "planloop.repository-rebind/v1",
                buildIdentityStatus: "PROVEN",
            ),
            CloudRuntimeBuildIdentityReadback(
                service: "planloop-cloud",
                commitSha: "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b",
                branch: "main",
                sourceRepository: "saihoninbo/planloop",
                deployment: .expectedProduction,
                rebindCompatibilityContract: "planloop.repository-rebind/v1",
                buildIdentityStatus: "UNPROVEN",
            ),
            CloudRuntimeBuildIdentityReadback(
                service: "unexpected-cloud",
                commitSha: "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b",
                branch: "main",
                sourceRepository: "saihoninbo/planloop",
                deployment: .expectedProduction,
                rebindCompatibilityContract: "planloop.repository-rebind/v1",
                buildIdentityStatus: "PROVEN",
            ),
            CloudRuntimeBuildIdentityReadback(
                service: "planloop-cloud",
                commitSha: "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b",
                branch: "main",
                sourceRepository: "untrusted/fork",
                deployment: .expectedProduction,
                rebindCompatibilityContract: "planloop.repository-rebind/v1",
                buildIdentityStatus: "PROVEN",
            ),
            CloudRuntimeBuildIdentityReadback(
                service: "planloop-cloud",
                commitSha: "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b",
                branch: "main",
                sourceRepository: "saihoninbo/planloop",
                deployment: nil,
                rebindCompatibilityContract: "planloop.repository-rebind/v1",
                buildIdentityStatus: "PROVEN",
            ),
            CloudRuntimeBuildIdentityReadback(
                service: "planloop-cloud",
                commitSha: "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b",
                branch: "main",
                sourceRepository: "saihoninbo/planloop",
                deployment: CloudRuntimeDeploymentIdentity(
                    projectId: "629cd4fa-9a36-4979-b19b-fa90e9c1b488",
                    environmentId: "00000000-0000-4000-8000-000000000000",
                    environmentName: "preview",
                    serviceId: "beaa1268-13a6-429c-a988-b2e577ab7180",
                ),
                rebindCompatibilityContract: "planloop.repository-rebind/v1",
                buildIdentityStatus: "PROVEN",
            ),
            CloudRuntimeBuildIdentityReadback(
                service: "planloop-cloud",
                commitSha: "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b",
                branch: "main",
                sourceRepository: "saihoninbo/planloop",
                deployment: .expectedProduction,
                rebindCompatibilityContract: "planloop.repository-rebind/v2",
                buildIdentityStatus: "PROVEN",
            ),
        ]

        for identityReadback in invalidIdentities {
            let root = try temporaryRepositoryDirectory()
            defer { try? FileManager.default.removeItem(at: root) }
            let cloud = MockLifecycleCloud()
            cloud.productionRuntimeBuildIdentity = identityReadback
            let service = DesktopIdentityLifecycleService(
                identity: FixedLifecycleIdentity(),
                tokenStore: BoundMemoryOAuthTokenStore(),
                cloudFactory: { _, _ in cloud },
                oauthFactory: { _ in MockLifecycleOAuth() },
                managedRuntimeStore: MockManagedRuntimeStore(),
            )
            service.start(
                configuration: Self.configuration(roots: [RepoRoot(
                    alias: "planloop",
                    path: root.path,
                    normalizedRemoteIdentity: "https://github.com/example/planloop",
                    defaultBranch: "main",
                )]),
                repositoryOperation: .declareOrRebindConfiguredRepositories,
            )

            try await waitUntil { service.snapshot.state == .failed }
            #expect(cloud.productionRuntimeBuildIdentityRequestCount == 1)
            #expect(cloud.discoveryCount == 0)
            #expect(cloud.declarationCalls.isEmpty)
            #expect(cloud.createdSessionCount == 0)
            #expect(service.snapshot.message.contains("build identity"))
            try await waitUntil { cloud.leaseReleaseCount == 1 }
            service.stop()
        }
    }

    @Test
    func explicitRepositoryRebindFailsClosedWhenProductionBuildIdentityReadbackFails() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        cloud.productionRuntimeBuildIdentityError = CloudDeviceClientError.invalidResponse
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
        )

        service.start(
            configuration: Self.configuration(roots: [RepoRoot(
                alias: "planloop",
                path: root.path,
                normalizedRemoteIdentity: "https://github.com/example/planloop",
                defaultBranch: "main",
            )]),
            repositoryOperation: .declareOrRebindConfiguredRepositories,
        )

        try await waitUntil { service.snapshot.state == .failed }
        #expect(cloud.productionRuntimeBuildIdentityRequestCount == 1)
        #expect(cloud.discoveryCount == 0)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.createdSessionCount == 0)
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        service.stop()
    }

    @Test
    func explicitRepositoryRebindDoesNotCreateSessionWhenFreshReadbackIsUnavailable() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: String(repeating: "a", count: 64),
            locationRevision: 4,
        )]
        cloud.repositoryDiscoveryFailureCallNumbers = [2]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
        )

        service.start(
            configuration: Self.configuration(roots: [RepoRoot(
                alias: "planloop",
                path: root.path,
                normalizedRemoteIdentity: "https://github.com/example/planloop",
                defaultBranch: "main",
            )]),
            repositoryOperation: .declareOrRebindConfiguredRepositories,
        )
        try await waitUntil { service.snapshot.state == .failed }

        #expect(cloud.declarationCalls.count == 1)
        #expect(cloud.discoveryCount == 2)
        #expect(cloud.createdSessionCount == 0)
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        #expect(service.snapshot.message.contains("結果尚未確認"))
        service.stop()
    }

    @Test
    func configuredRootsWithoutDiscoveryCapabilityFailClosedBeforeEndpointOrMaterialization() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloudWithoutRepositoryDiscovery()
        let managedStore = MockManagedRuntimeStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: managedStore,
        )

        service.start(configuration: Self.configuration(roots: [RepoRoot(
            alias: "planloop",
            path: root.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )]))
        try await waitUntil { service.snapshot.state == .failed }

        #expect(cloud.leaseAcquireCount == 1)
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        #expect(cloud.leaseReleaseCount == 1)
        #expect(cloud.endpointRegistrationCount == 0)
        #expect(cloud.declarationCallCount == 0)
        #expect(cloud.bindingCount == 0)
        #expect(managedStore.materializationCount == 0)
    }

    @Test
    func exactExistingRepositoryDeclarationMaterializesWithoutMutation() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        cloud.repositoryRegistryRevision = 7
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: repositoryPathHash(root),
            locationRevision: 4,
        )]
        let managedStore = MockManagedRuntimeStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: managedStore,
        )

        service.start(configuration: Self.configuration(roots: [RepoRoot(
            alias: "planloop",
            path: root.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )]))
        try await waitUntil { service.snapshot.state == .active }

        #expect(cloud.discoveryCount == 1)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        #expect(managedStore.lastRepositoryBindingCount == 1)
        service.stop()
    }

    @Test
    func existingSessionRepositoryReadbackIsValidatedWithoutRebinding() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        cloud.sessionRepositoryId = "repository-1"
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: repositoryPathHash(root),
            locationRevision: 1,
        )]
        let managedStore = MockManagedRuntimeStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: managedStore,
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration(roots: [RepoRoot(
            alias: "planloop",
            path: root.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )]))
        try await waitUntil { service.snapshot.state == .active }

        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        #expect(managedStore.lastRepositoryBindingCount == 1)
        service.stop()
    }

    @Test
    func existingGoalRepoBindingRepairRequiresExactRevisionGapAndReissuesReadonlyCapability() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        try initializeRebindRepository(at: root, remote: "https://github.com/example/planloop")
        let configuration = Self.configuration(roots: [RepoRoot(
            alias: "planloop",
            path: root.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )])
        let goalId = "10000000-0000-4000-8000-000000000021"
        let goalVersionId = "10000000-0000-4000-8000-000000000022"
        let providerGoalId = "10000000-0000-4000-8000-000000000023"
        let previousBindingId = "10000000-0000-4000-8000-000000000024"
        let successorBindingId = "10000000-0000-4000-8000-000000000025"
        let head = String(decoding: try runGitFixture(["-C", root.path, "rev-parse", "HEAD"]), as: UTF8.self)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let statusDigest = try DesktopStore.inheritedStatusDigest(for: root.path)
        let remote = "https://github.com/example/planloop"
        let repositoryId = "10000000-0000-4000-8000-000000000027"
        let cloud = MockLifecycleCloudWithProviderAdoption()
        cloud.sessionRepositoryId = repositoryId
        cloud.sessionActiveGoalRef = providerGoalId
        cloud.sessionAuthorityRevision = 5
        // The real Control Session response omits the adopted Goal projection
        // when the authority revisions do not match.
        cloud.repositoryRegistryRevision = 8
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: repositoryId,
            alias: "planloop",
            remote: remote,
            pathHash: repositoryPathHash(root),
            locationRevision: 2,
        )]
        cloud.currentGoalRepoBindingReadback = CurrentGoalRepoBindingReadback(
            bindingId: previousBindingId,
            workspaceId: configuration.workspaceId,
            sessionId: MockLifecycleCloud.session,
            goalId: goalId,
            goalVersionId: goalVersionId,
            goalVersion: 1,
            legacyActiveGoalRef: providerGoalId,
            repositoryId: repositoryId,
            canonicalRemoteIdentity: remote,
            branch: "main",
            inheritedHead: head,
            inheritedStatusDigest: statusDigest,
            authorityRevision: 4,
            boundAt: "2026-11-20T00:00:00.000Z",
            boundByUserId: configuration.membershipId,
        )
        cloud.successorGoalRepoBindingReadback = CurrentGoalRepoBindingReadback(
            bindingId: successorBindingId,
            workspaceId: configuration.workspaceId,
            sessionId: MockLifecycleCloud.session,
            goalId: goalId,
            goalVersionId: goalVersionId,
            goalVersion: 1,
            legacyActiveGoalRef: providerGoalId,
            repositoryId: repositoryId,
            canonicalRemoteIdentity: remote,
            branch: "main",
            inheritedHead: head,
            inheritedStatusDigest: statusDigest,
            authorityRevision: 6,
            boundAt: "2026-11-27T00:01:00.000Z",
            boundByUserId: configuration.membershipId,
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
            heartbeatIntervalNanoseconds: 10_000_000_000,
        )
        service.readBoundProviderGoal = { requestedGoalId, requestedProviderGoalId in
            #expect(requestedGoalId == goalId)
            #expect(requestedProviderGoalId == providerGoalId)
            return DesktopCodexGoalReadback(
                providerGoalId: providerGoalId,
                providerThreadId: "10000000-0000-4000-8000-000000000026",
                objective: "Existing M2-C Goal",
                observedState: "ACTIVE",
                observedAt: "2026-11-27T00:00:00.000Z",
                providerEvidenceDigest: String(repeating: "c", count: 64),
            )
        }
        defer { service.stop() }

        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }
        #expect(service.currentAuthority?.authorityRevision == 5)
        #expect(service.currentAuthority?.goalRepoBindingId == nil)

        let preview = try await service.prepareGoalRepoSessionBindingRepair(root: configuration.roots[0])
        #expect(preview.currentBinding.bindingId == previousBindingId)
        #expect(preview.sessionAuthorityRevision == 5)
        #expect(preview.successorAuthorityRevision == 6)
        #expect(cloud.goalRepoBindingSuccessorCallCount == 0)

        let observedAt = "2026-11-27T00:00:00.000Z"
        let attestationObject: [String: Any] = [
            "attestationId": "10000000-0000-4000-8000-000000000041",
            "organizationId": configuration.organizationId,
            "workspaceId": configuration.workspaceId,
            "goalId": goalId,
            "goalRepoBindingId": successorBindingId,
            "providerThreadBindingId": "10000000-0000-4000-8000-000000000042",
            "sessionId": MockLifecycleCloud.session,
            "deviceId": FixedLifecycleIdentity.device,
            "membershipId": configuration.membershipId,
            "repositoryId": repositoryId,
            "goalVersionId": goalVersionId,
            "goalVersion": 1,
            "goalContractDigest": String(repeating: "d", count: 64),
            "providerGoalId": providerGoalId,
            "providerThreadId": "10000000-0000-4000-8000-000000000026",
            "objective": "Existing M2-C Goal",
            "observedState": "ACTIVE",
            "observedAt": observedAt,
            "expiresAt": "2099-11-27T00:10:00.000Z",
            "providerEvidenceDigest": String(repeating: "c", count: 64),
            "canonicalRemoteIdentity": remote,
            "branch": "main",
            "inheritedHead": head,
            "inheritedStatusDigest": statusDigest,
            "authorityRevision": 6,
            "deviceRepositoryLocationId": "00000000-0000-4000-8000-000000000005",
            "deviceRepositoryLocationRevision": 2,
            "deviceRepositoryPathDigest": repositoryPathHash(root),
            "deviceRepositoryObservedAt": "2026-08-09T00:00:00.000Z",
            "provenanceKind": "DEVICE_ATTESTED_PROVIDER_OBSERVATION",
            "proofRequestId": "10000000-0000-4000-8000-000000000043",
            "proofIssuedAt": observedAt,
            "deviceProofDigest": String(repeating: "e", count: 64),
            "attestedByUserId": configuration.membershipId,
            "createdAt": observedAt,
        ]
        cloud.renewedAttestation = try JSONDecoder().decode(
            ProviderGoalBindingAttestationWire.self,
            from: JSONSerialization.data(withJSONObject: attestationObject),
        )
        let firstPostRepairCapabilityAttempt = cloud.readonlyCapabilityIssueCount + 1
        cloud.readonlyCapabilityIssueFailures = [firstPostRepairCapabilityAttempt]
        cloud.readonlyCapabilityIssueError = .rejectedWithCode(409, "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED")

        let result = try await service.confirmGoalRepoSessionBindingRepair(preview: preview)

        #expect(result.binding.bindingId == successorBindingId)
        #expect(result.authorityRefreshed)
        #expect(result.readonlyCapabilityReady)
        #expect(cloud.goalRepoBindingSuccessorCallCount == 1)
        #expect(cloud.lastGoalRepoBindingSuccessorRequest?.predecessorBindingId == previousBindingId)
        #expect(cloud.createdSessionCount == 2)
        #expect(cloud.renewalCount == 1)
        #expect(cloud.readonlyCapabilityIssueCount == firstPostRepairCapabilityAttempt + 1)
        #expect(service.currentAuthority?.goalId == goalId)
        #expect(service.currentAuthority?.goalVersionId == goalVersionId)
        #expect(service.currentAuthority?.goalRepoBindingId == successorBindingId)
        #expect(service.currentAuthority?.authorityRevision == 6)
        #expect(service.currentReadonlyCapabilityGrant()?.sessionId == MockLifecycleCloud.session)
    }

    @Test
    func existingGoalRepoBindingRepairStopsBeforeMutationWhenPredecessorReadbackDrifts() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        try initializeRebindRepository(at: root, remote: "https://github.com/example/planloop")
        let configuration = Self.configuration(roots: [RepoRoot(
            alias: "planloop",
            path: root.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )])
        let goalId = "10000000-0000-4000-8000-000000000031"
        let goalVersionId = "10000000-0000-4000-8000-000000000032"
        let providerGoalId = "10000000-0000-4000-8000-000000000033"
        let previousBindingId = "10000000-0000-4000-8000-000000000034"
        let repositoryId = "10000000-0000-4000-8000-000000000035"
        let cloud = MockLifecycleCloud()
        cloud.sessionRepositoryId = repositoryId
        cloud.sessionActiveGoalRef = providerGoalId
        cloud.sessionAuthorityRevision = 5
        cloud.sessionAdoptedGoalBinding = AdoptedGoalBindingReadback(
            organizationId: configuration.organizationId,
            workspaceId: configuration.workspaceId,
            sessionId: MockLifecycleCloud.session,
            repositoryId: repositoryId,
            authorityRevision: 5,
            codexGoalId: providerGoalId,
            goalId: goalId,
            goalVersionId: goalVersionId,
            goalRepoBindingId: previousBindingId,
        )
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: repositoryId,
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: repositoryPathHash(root),
            locationRevision: 2,
        )]
        let head = String(decoding: try runGitFixture(["-C", root.path, "rev-parse", "HEAD"]), as: UTF8.self)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let statusDigest = try DesktopStore.inheritedStatusDigest(for: root.path)
        cloud.currentGoalRepoBindingReadback = CurrentGoalRepoBindingReadback(
            bindingId: previousBindingId,
            workspaceId: configuration.workspaceId,
            sessionId: MockLifecycleCloud.session,
            goalId: goalId,
            goalVersionId: goalVersionId,
            goalVersion: 1,
            legacyActiveGoalRef: providerGoalId,
            repositoryId: repositoryId,
            canonicalRemoteIdentity: "https://github.com/example/planloop",
            branch: "main",
            inheritedHead: head,
            inheritedStatusDigest: statusDigest,
            authorityRevision: 4,
            boundAt: "2026-11-20T00:00:00.000Z",
            boundByUserId: configuration.membershipId,
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
            heartbeatIntervalNanoseconds: 10_000_000_000,
        )
        service.readBoundProviderGoal = { goalId, providerGoalId in
            DesktopCodexGoalReadback(
                providerGoalId: providerGoalId,
                providerThreadId: "10000000-0000-4000-8000-000000000036",
                objective: "Existing M2-C Goal",
                observedState: "ACTIVE",
                observedAt: "2026-11-27T00:00:00.000Z",
                providerEvidenceDigest: String(repeating: "c", count: 64),
            )
        }
        defer { service.stop() }
        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }

        let stalePreview = try await service.prepareGoalRepoSessionBindingRepair(root: configuration.roots[0])
        cloud.currentGoalRepoBindingReadback = CurrentGoalRepoBindingReadback(
            bindingId: previousBindingId,
            workspaceId: configuration.workspaceId,
            sessionId: MockLifecycleCloud.session,
            goalId: goalId,
            goalVersionId: goalVersionId,
            goalVersion: 1,
            legacyActiveGoalRef: providerGoalId,
            repositoryId: repositoryId,
            canonicalRemoteIdentity: "https://github.com/example/planloop",
            branch: "main",
            inheritedHead: head,
            inheritedStatusDigest: statusDigest,
            authorityRevision: 3,
            boundAt: "2026-11-20T00:00:00.000Z",
            boundByUserId: configuration.membershipId,
        )

        await #expect(throws: DesktopIdentityLifecycleError.goalRepoBindingRepairPreflightMismatch) {
            _ = try await service.confirmGoalRepoSessionBindingRepair(preview: stalePreview)
        }
        #expect(cloud.goalRepoBindingSuccessorCallCount == 0)
        #expect(service.currentAuthority?.goalRepoBindingId == previousBindingId)
        #expect(service.currentAuthority?.authorityRevision == 5)
    }

    @Test
    func sessionRepositoryOutsideDiscoveryFailsClosedWithoutRebinding() async throws {
        let root = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: root) }
        let cloud = MockLifecycleCloud()
        cloud.sessionRepositoryId = "repository-outside-discovery"
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: repositoryPathHash(root),
            locationRevision: 1,
        )]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
        )

        service.start(configuration: Self.configuration(roots: [RepoRoot(
            alias: "planloop",
            path: root.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )]))
        try await waitUntil { service.snapshot.state == .failed }

        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        #expect(cloud.leaseReleaseCount == 1)
    }

    @Test
    func restartWaitsForPreviousDesktopLeaseReleaseBeforeAcquiringAgain() async throws {
        let cloud = MockLifecycleCloud()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        cloud.leaseReleaseDelayNanoseconds = 50_000_000

        service.stop()
        service.start(configuration: Self.configuration())

        try await Task.sleep(nanoseconds: 10_000_000)
        #expect(cloud.leaseAcquireCount == 1)
        #expect(cloud.leaseReleaseCount == 1)

        try await waitUntil { service.snapshot.state == .active }
        #expect(cloud.leaseAcquireCount == 2)

        service.stop()
        try await waitUntil { cloud.leaseReleaseCount == 2 }
    }

    @Test
    func threeActiveDeclaredRepositoriesMaterializeWithoutDeclarationOrGlobalBinding() async throws {
        let roots = try (1...3).map { index -> URL in
            let root = try temporaryRepositoryDirectory()
            return root
        }
        defer { for root in roots { try? FileManager.default.removeItem(at: root) } }
        let cloud = MockLifecycleCloud()
        let managedStore = MockManagedRuntimeStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: managedStore,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        let aliases = ["planloop", "desktop_control", "idin_pm"]
        let repoRoots = roots.enumerated().map { index, root in
            RepoRoot(
                alias: aliases[index],
                path: root.path,
                normalizedRemoteIdentity: "https://github.com/example/\(aliases[index])",
                defaultBranch: "main",
            )
        }
        cloud.repositoryDiscoveryEntries = repoRoots.enumerated().map { index, root in
            MockLifecycleCloud.discoveryEntry(
                repositoryId: "repository-\(index + 1)",
                alias: root.alias,
                remote: root.normalizedRemoteIdentity!,
                pathHash: repositoryPathHash(roots[index]),
                locationRevision: index + 1,
            )
        }

        service.start(configuration: Self.configuration(roots: repoRoots))
        try await waitUntil { service.snapshot.state == .active }

        #expect(cloud.discoveryCount == 1)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        #expect(managedStore.lastRepositoryBindingCount == 3)
        service.stop()
    }

    @Test
    func missingNonPlanLoopDeclarationIsAliasLocalWithoutBlockingCanonicalBootstrap() async throws {
        let planloopRoot = try temporaryRepositoryDirectory()
        let staleRoot = try temporaryRepositoryDirectory()
        defer {
            try? FileManager.default.removeItem(at: planloopRoot)
            try? FileManager.default.removeItem(at: staleRoot)
        }
        let cloud = MockLifecycleCloud()
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: repositoryPathHash(planloopRoot),
            locationRevision: 1,
        )]
        let managedStore = MockManagedRuntimeStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: managedStore,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        service.start(configuration: Self.configuration(roots: [
            RepoRoot(
                alias: "planloop",
                path: planloopRoot.path,
                normalizedRemoteIdentity: "https://github.com/example/planloop",
                defaultBranch: "main",
            ),
            RepoRoot(
                alias: "desktop_control",
                path: staleRoot.path,
                normalizedRemoteIdentity: "https://github.com/example/desktop-control",
                defaultBranch: "main",
            ),
        ]))

        try await waitUntil { service.snapshot.state == .active }

        #expect(cloud.discoveryCount == 1)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        #expect(managedStore.lastRepositoryBindingCount == 1)
        #expect(service.traceEvents.contains(where: {
            $0.stage == "repositoryAuthority.aliasRejected" && $0.detail == "alias=desktop_control"
        }))
        service.stop()
    }

    @Test
    func repositoryDiscoveryDigestMatchesCloudForHTTPSRemote() {
        let projection = Self.discoveryResponse(now: Date(timeIntervalSince1970: 1_795_192_826)).projection
        // Calculated by repositoryRegistryProjectionDigest in shared-contracts.
        #expect(projection.projectionDigest == "99a78d69e2ff9f245438ff8c2459854f52629b3c460a7193bdce33c22603a01f")
    }

    @Test
    func repositoryDiscoveryValidatorAcceptsOnlyFreshDigestBoundExactScope() throws {
        let now = Date()
        let response = Self.discoveryResponse(now: now)
        let validated = try DesktopRepositoryDiscoveryValidator.validate(
            response,
            workspaceId: Self.configuration().workspaceId,
            deviceId: FixedLifecycleIdentity.device,
            membershipId: Self.configuration().membershipId,
            now: now,
        )
        #expect(validated.projection.repositories.map(\.canonicalAlias) == ["planloop"])

        let tamperedProjection = DeviceRepositoryDiscoveryProjection(
            projectionVersion: response.projection.projectionVersion,
            workspaceId: response.projection.workspaceId,
            deviceId: response.projection.deviceId,
            membershipId: response.projection.membershipId,
            registryRevision: response.projection.registryRevision,
            projectionDigest: String(repeating: "a", count: 64),
            issuedAt: response.projection.issuedAt,
            expiresAt: response.projection.expiresAt,
            repositories: response.projection.repositories,
        )
        let tampered = DeviceRepositoryDiscoveryResponse(
            authority: DeviceRepositoryDiscoveryAuthority(
                authorityVersion: response.authority.authorityVersion,
                authorityKind: response.authority.authorityKind,
                authorityId: response.authority.authorityId,
                workspaceId: response.authority.workspaceId,
                deviceId: response.authority.deviceId,
                membershipId: response.authority.membershipId,
                projectionDigest: tamperedProjection.projectionDigest,
                scope: response.authority.scope,
                authorityRevision: response.authority.authorityRevision,
                issuedAt: response.authority.issuedAt,
                expiresAt: response.authority.expiresAt,
            ),
            projection: tamperedProjection,
        )
        #expect(throws: DesktopIdentityLifecycleError.responseBindingMismatch) {
            _ = try DesktopRepositoryDiscoveryValidator.validate(tampered, workspaceId: Self.configuration().workspaceId, deviceId: FixedLifecycleIdentity.device, membershipId: Self.configuration().membershipId, now: now)
        }
    }

    @Test
    func repositoryDiscoveryValidatorRejectsExpiredIncompleteScopeAndDuplicateAliases() throws {
        let now = Date()
        let valid = Self.discoveryResponse(now: now)
        let expiredProjection = DeviceRepositoryDiscoveryProjection(
            projectionVersion: 1,
            workspaceId: valid.projection.workspaceId,
            deviceId: valid.projection.deviceId,
            membershipId: valid.projection.membershipId,
            registryRevision: 1,
            projectionDigest: valid.projection.projectionDigest,
            issuedAt: ISO8601DateFormatter().string(from: now.addingTimeInterval(-600)),
            expiresAt: ISO8601DateFormatter().string(from: now.addingTimeInterval(-300)),
            repositories: valid.projection.repositories,
        )
        let expired = DeviceRepositoryDiscoveryResponse(
            authority: DeviceRepositoryDiscoveryAuthority(authorityVersion: 1, authorityKind: "WORKSPACE_REPO_DISCOVERY", authorityId: "authority-1", workspaceId: expiredProjection.workspaceId, deviceId: expiredProjection.deviceId, membershipId: expiredProjection.membershipId, projectionDigest: expiredProjection.projectionDigest, scope: ["repository:list"], authorityRevision: 1, issuedAt: expiredProjection.issuedAt, expiresAt: expiredProjection.expiresAt),
            projection: expiredProjection,
        )
        #expect(throws: DesktopIdentityLifecycleError.responseBindingMismatch) {
            _ = try DesktopRepositoryDiscoveryValidator.validate(expired, workspaceId: Self.configuration().workspaceId, deviceId: FixedLifecycleIdentity.device, membershipId: Self.configuration().membershipId, now: now)
        }

        let duplicateEntry = DeviceRepositoryDiscoveryEntry(
            logicalRepositoryId: "repository-2",
            canonicalAlias: "planloop",
            synonyms: [],
            displayName: "Duplicate",
            normalizedRemoteIdentity: "https://github.com/example/duplicate",
            defaultBranch: "main",
            location: valid.projection.repositories[0].location,
        )
        let duplicateProjectionWithoutDigest = DeviceRepositoryDiscoveryProjection(projectionVersion: 1, workspaceId: valid.projection.workspaceId, deviceId: valid.projection.deviceId, membershipId: valid.projection.membershipId, registryRevision: 1, projectionDigest: "", issuedAt: valid.projection.issuedAt, expiresAt: valid.projection.expiresAt, repositories: valid.projection.repositories + [duplicateEntry])
        let duplicateDigest = DesktopRepositoryDiscoveryValidator.projectionDigest(duplicateProjectionWithoutDigest)
        let duplicateProjection = DeviceRepositoryDiscoveryProjection(projectionVersion: 1, workspaceId: duplicateProjectionWithoutDigest.workspaceId, deviceId: duplicateProjectionWithoutDigest.deviceId, membershipId: duplicateProjectionWithoutDigest.membershipId, registryRevision: 1, projectionDigest: duplicateDigest, issuedAt: duplicateProjectionWithoutDigest.issuedAt, expiresAt: duplicateProjectionWithoutDigest.expiresAt, repositories: duplicateProjectionWithoutDigest.repositories)
        let duplicate = DeviceRepositoryDiscoveryResponse(authority: DeviceRepositoryDiscoveryAuthority(authorityVersion: 1, authorityKind: "WORKSPACE_REPO_DISCOVERY", authorityId: "authority-1", workspaceId: duplicateProjection.workspaceId, deviceId: duplicateProjection.deviceId, membershipId: duplicateProjection.membershipId, projectionDigest: duplicateDigest, scope: ["repository:list", "repository:resolve"], authorityRevision: 1, issuedAt: duplicateProjection.issuedAt, expiresAt: duplicateProjection.expiresAt), projection: duplicateProjection)
        #expect(throws: DesktopIdentityLifecycleError.responseBindingMismatch) {
            _ = try DesktopRepositoryDiscoveryValidator.validate(duplicate, workspaceId: Self.configuration().workspaceId, deviceId: FixedLifecycleIdentity.device, membershipId: Self.configuration().membershipId, now: now)
        }
    }

    @Test
    func repositoryDiscoveryValidatorRejectsInvalidLocationIdentityAndObservation() throws {
        let now = Date()
        let valid = Self.discoveryResponse(now: now)
        for location in [
            DeviceRepositoryDiscoveryLocation(
                workspaceId: valid.projection.workspaceId,
                deviceId: valid.projection.deviceId,
                deviceRepositoryLocationId: "not-a-uuid",
                deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z",
                canonicalRepoPathHash: valid.projection.repositories[0].location.canonicalRepoPathHash,
                locationRevision: 1,
            ),
            DeviceRepositoryDiscoveryLocation(
                workspaceId: valid.projection.workspaceId,
                deviceId: valid.projection.deviceId,
                deviceRepositoryLocationId: valid.projection.repositories[0].location.deviceRepositoryLocationId,
                deviceRepositoryObservedAt: "not-a-timestamp",
                canonicalRepoPathHash: valid.projection.repositories[0].location.canonicalRepoPathHash,
                locationRevision: 1,
            ),
        ] {
            let entry = DeviceRepositoryDiscoveryEntry(
                logicalRepositoryId: valid.projection.repositories[0].logicalRepositoryId,
                canonicalAlias: valid.projection.repositories[0].canonicalAlias,
                synonyms: valid.projection.repositories[0].synonyms,
                displayName: valid.projection.repositories[0].displayName,
                normalizedRemoteIdentity: valid.projection.repositories[0].normalizedRemoteIdentity,
                defaultBranch: valid.projection.repositories[0].defaultBranch,
                location: location,
            )
            let projectionWithoutDigest = DeviceRepositoryDiscoveryProjection(
                projectionVersion: 1,
                workspaceId: valid.projection.workspaceId,
                deviceId: valid.projection.deviceId,
                membershipId: valid.projection.membershipId,
                registryRevision: 1,
                projectionDigest: "",
                issuedAt: valid.projection.issuedAt,
                expiresAt: valid.projection.expiresAt,
                repositories: [entry],
            )
            let digest = DesktopRepositoryDiscoveryValidator.projectionDigest(projectionWithoutDigest)
            let projection = DeviceRepositoryDiscoveryProjection(
                projectionVersion: projectionWithoutDigest.projectionVersion,
                workspaceId: projectionWithoutDigest.workspaceId,
                deviceId: projectionWithoutDigest.deviceId,
                membershipId: projectionWithoutDigest.membershipId,
                registryRevision: projectionWithoutDigest.registryRevision,
                projectionDigest: digest,
                issuedAt: projectionWithoutDigest.issuedAt,
                expiresAt: projectionWithoutDigest.expiresAt,
                repositories: projectionWithoutDigest.repositories,
            )
            let response = DeviceRepositoryDiscoveryResponse(
                authority: DeviceRepositoryDiscoveryAuthority(
                    authorityVersion: 1,
                    authorityKind: "WORKSPACE_REPO_DISCOVERY",
                    authorityId: "authority-1",
                    workspaceId: projection.workspaceId,
                    deviceId: projection.deviceId,
                    membershipId: projection.membershipId,
                    projectionDigest: digest,
                    scope: ["repository:list", "repository:resolve"],
                    authorityRevision: 1,
                    issuedAt: projection.issuedAt,
                    expiresAt: projection.expiresAt,
                ),
                projection: projection,
            )
            #expect(throws: DesktopIdentityLifecycleError.responseBindingMismatch) {
                _ = try DesktopRepositoryDiscoveryValidator.validate(
                    response,
                    workspaceId: projection.workspaceId,
                    deviceId: projection.deviceId,
                    membershipId: projection.membershipId,
                    now: now,
                )
            }
        }
    }

    @Test
    func genericProviderAdoptionIsExplicitAndFailsClosedWhenCloudDoesNotAdvertiseCapability() async throws {
        let cloud = MockLifecycleCloud()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
        )

        await #expect(throws: DesktopIdentityLifecycleError.providerGoalAdoptionUnavailable) {
            try await service.adoptInitialProviderGoal(
                cloud: cloud,
                accessToken: "access-token",
                input: Self.providerAdoptionInput(),
            )
        }
        #expect(cloud.createdSessionCount == 0)
        #expect(cloud.heartbeatCount == 0)
    }

    @Test(arguments: [false, true])
    func confirmedFirstWorkRetriesExactRequestsAndAdoptsOnlyOneCodexGoal(reopenAfterGenesis: Bool) async throws {
        let cloud = MockLifecycleCloudWithProviderAdoption()
        let configuration = Self.configuration()
        let rootURL = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: rootURL) }
        let root = RepoRoot(
            alias: "planloop", path: rootURL.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop", defaultBranch: "main",
            observedHead: String(repeating: "a", count: 40), observedStatusDigest: String(repeating: "b", count: 64),
        )
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "00000000-0000-4000-8000-000000000021", alias: root.alias,
            remote: root.normalizedRemoteIdentity!, pathHash: repositoryPathHash(rootURL), locationRevision: 1,
        )]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(), tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud }, oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        defer { service.stop() }
        service.start(configuration: Self.configuration(roots: [root]))
        try await waitUntil { service.snapshot.state == .active }
        let claim = Self.genesisIntent(repositoryAlias: root.alias, inheritedHead: root.observedHead!, inheritedStatusDigest: root.observedStatusDigest!).repositoryClaim
        let intent = GenesisAdmissionIntent(
            messageId: "first-work", correlationId: "first-work-correlation",
            idempotencyKey: "88888888-8888-4888-8888-888888888888",
            issuedAt: ISO8601DateFormatter().string(from: Date()),
            expiresAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(600)),
            goalRef: configuration.projectRef,
            goalContractPayload: .semantic([
                "objective": .string("Run the scoped first work"), "constraints": .array([]),
                "nonGoals": .array([]), "stopConditions": .array([]),
                "acceptanceClaims": .array([]), "proofObligations": .array([]),
                "verificationPolicy": .object(["source": .string("planloop.engineering-intent"),
                    "intentId": .string(configuration.projectRef), "intentRevisionId": .string("revision-2")]),
            ]),
            contractSchemaVersion: 2, repositoryClaim: claim,
        )
        var preparations = 0
        var observations = 0
        var holdPreparation = reopenAfterGenesis
        func attempt() async throws -> ProviderGoalAdoptionResponse {
            try await service.completeConfirmedFirstWork(
                intent: reopenAfterGenesis && !holdPreparation ? nil : intent, repositoryRoot: root,
                prepareGoal: { objective, goalId in
                    if holdPreparation { throw DesktopCodexGoalAdoptionError.commandFailed }
                    #expect(goalId == service.currentAuthority?.goalId)
                    preparations += 1
                    return PreparedDesktopCodexGoal(providerGoalId: "00000000-0000-4000-8000-000000000031",
                        providerThreadId: "00000000-0000-4000-8000-000000000032", objective: objective)
                },
                observeGoal: { prepared in
                    observations += 1
                    return DesktopCodexGoalReadback(providerGoalId: prepared.providerGoalId,
                        providerThreadId: prepared.providerThreadId, objective: prepared.objective,
                        observedState: "ACTIVE", observedAt: "2026-09-05T00:00:03.000Z",
                        providerEvidenceDigest: String(repeating: "c", count: 64))
                },
            )
        }

        if reopenAfterGenesis {
            await #expect(throws: DesktopCodexGoalAdoptionError.self) { _ = try await attempt() }
            #expect(preparations == 0)
            let receipt = try #require(cloud.genesisReceiptForResume)
            #expect(service.approvedFirstWorkGoalID == receipt.goalId)
            cloud.sessionRepositoryId = receipt.repositoryId
            cloud.sessionActiveGoalRef = intent.goalRef
            cloud.sessionAuthorityRevision = receipt.authorityRevision
            cloud.sessionPendingProviderGenesis = PendingProviderGenesisReadback(
                receipt: receipt, goalContractPayload: intent.goalContractPayload,
                canonicalRemoteIdentity: claim.canonicalRemoteIdentity, branch: claim.branch,
                inheritedHead: claim.inheritedHead, inheritedStatusDigest: claim.inheritedStatusDigest,
            )
            service.stop()
            service.start(configuration: Self.configuration(roots: [root]))
            try await waitUntil { service.snapshot.state == .active }
            #expect(service.currentAuthority?.goalId == receipt.goalId)
            #expect(service.approvedFirstWorkGoalID == receipt.goalId)
            #expect(cloud.adoptionInputs.isEmpty)
            holdPreparation = false
        } else {
            cloud.genesisError = CloudDeviceClientError.invalidResponse
            await #expect(throws: CloudDeviceClientError.self) { _ = try await attempt() }
            #expect(preparations == 0)
            cloud.genesisError = nil
        }
        let first = try #require(cloud.lastGenesisInput)
        cloud.adoptionError = CloudDeviceClientError.invalidResponse
        await #expect(throws: CloudDeviceClientError.self) { _ = try await attempt() }
        #expect(cloud.lastGenesisInput?.operationId == first.operationId)
        #expect(cloud.lastGenesisInput?.proofRequestId == first.proofRequestId)
        #expect(cloud.lastGenesisInput?.proofIssuedAt == first.proofIssuedAt)
        let originalProof = try #require(cloud.adoptionInputs.first)
        cloud.adoptionError = nil
        let adopted = try await attempt()
        #expect(service.approvedFirstWorkGoalID == nil)
        #expect(cloud.adoptionInputs.count == 2)
        #expect(cloud.adoptionInputs.last?.attestationRequestId == originalProof.attestationRequestId)
        #expect(cloud.adoptionInputs.last?.providerEvidenceDigest == originalProof.providerEvidenceDigest)
        #expect(cloud.genesisCallCount == (reopenAfterGenesis ? 1 : 2))
        #expect(cloud.bindingCount == 1)
        #expect(preparations == 1)
        #expect(observations == 1)
        #expect(service.currentAuthority?.activeGoalRef == adopted.providerGoalId)
        #expect(service.currentAuthority?.goalRepoBindingId == adopted.goalRepoBindingId)
        #expect(service.currentAuthority?.authorityRevision == adopted.authorityRevision)
        let heartbeatCount = cloud.heartbeatCount
        try await waitUntil { cloud.heartbeatCount > heartbeatCount }

        let current = try #require(service.currentAuthority)
        cloud.sessionActiveGoalRef = adopted.providerGoalId
        cloud.sessionRepositoryId = originalProof.repositoryId
        cloud.sessionAuthorityRevision = adopted.authorityRevision
        cloud.sessionPendingProviderGenesis = nil
        cloud.sessionAdoptedGoalBinding = AdoptedGoalBindingReadback(
            organizationId: current.organizationId, workspaceId: current.workspaceId, sessionId: current.sessionId,
            repositoryId: originalProof.repositoryId, authorityRevision: adopted.authorityRevision,
            codexGoalId: adopted.providerGoalId, goalId: adopted.goalId, goalVersionId: adopted.goalVersionId,
            goalRepoBindingId: adopted.goalRepoBindingId,
        )
        service.stop()
        let priorIssueCount = cloud.readonlyCapabilityIssueCount
        cloud.readonlyCapabilityIssueFailures = [priorIssueCount + 1]
        cloud.readonlyCapabilityIssueError = .rejectedWithCode(409, "FRESH_PROVIDER_ACTIVE_READBACK_REQUIRED")
        cloud.renewedAttestation = adopted.attestation.attestation
        service.readBoundProviderGoal = { goalId, providerGoalId in
            #expect(goalId == adopted.goalId)
            #expect(providerGoalId == adopted.providerGoalId)
            return DesktopCodexGoalReadback(
                providerGoalId: providerGoalId, providerThreadId: adopted.providerThreadId,
                objective: originalProof.providerObjective, observedState: "ACTIVE",
                observedAt: ISO8601DateFormatter().string(from: Date()),
                providerEvidenceDigest: String(repeating: "f", count: 64),
            )
        }
        service.start(configuration: Self.configuration(roots: [root]))
        try await waitUntil { service.snapshot.state == .active }
        #expect(service.currentAuthority?.goalId == adopted.goalId)
        #expect(service.currentAuthority?.goalVersionId == adopted.goalVersionId)
        #expect(service.currentAuthority?.goalRepoBindingId == adopted.goalRepoBindingId)
        #expect(service.approvedFirstWorkGoalID == nil)
        #expect(cloud.adoptionInputs.count == 2)
        #expect(cloud.renewalCount == 1)
        #expect(cloud.readonlyCapabilityIssueCount == priorIssueCount + 2)
        #expect(service.currentReadonlyCapabilityGrant()?.sessionId == current.sessionId)
    }

    @Test
    func explicitGenesisBindsAnUnboundSessionAndUsesThePostBindRevision() async throws {
        let rootURL = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: rootURL) }
        let root = RepoRoot(
            alias: "planloop",
            path: rootURL.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )
        let cloud = MockLifecycleCloud()
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: repositoryPathHash(rootURL),
            locationRevision: 1,
        )]
        let tokenStore = try Self.boundTokenStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        service.start(configuration: Self.configuration(roots: [root]))
        try await waitUntil { service.snapshot.state == .active }

        let freshRoot = RepoRoot(
            id: root.id,
            alias: root.alias,
            path: root.path,
            normalizedRemoteIdentity: root.normalizedRemoteIdentity,
            defaultBranch: root.defaultBranch,
            observedHead: String(repeating: "a", count: 40),
            observedStatusDigest: String(repeating: "b", count: 64),
        )
        let response = try await service.admitInitialGenesis(
            intent: Self.genesisIntent(repositoryAlias: "planloop", inheritedHead: freshRoot.observedHead!, inheritedStatusDigest: freshRoot.observedStatusDigest!),
            repositoryRoot: freshRoot,
        )

        #expect(response.created)
        #expect(cloud.bindingCount == 1)
        #expect(cloud.genesisCallCount == 1)
        #expect(cloud.lastGenesisInput?.expectedAuthorityRevision == 2)
        #expect(service.currentAuthority?.repositoryId == "repository-1")
        #expect(service.currentAuthority?.authorityRevision == 3)
        #expect(service.currentAuthority?.activeGoalRef == "goal/genesis-1")
        service.stop()
    }

    @Test
    func explicitGenesisDoesNotDuplicateAnExistingRepositoryBinding() async throws {
        let rootURL = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: rootURL) }
        let root = RepoRoot(
            alias: "planloop",
            path: rootURL.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )
        let cloud = MockLifecycleCloud()
        cloud.sessionRepositoryId = "repository-1"
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: "repository-1",
            alias: "planloop",
            remote: "https://github.com/example/planloop",
            pathHash: repositoryPathHash(rootURL),
            locationRevision: 1,
        )]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        service.start(configuration: Self.configuration(roots: [root]))
        try await waitUntil { service.snapshot.state == .active }
        let freshRoot = RepoRoot(
            id: root.id,
            alias: root.alias,
            path: root.path,
            normalizedRemoteIdentity: root.normalizedRemoteIdentity,
            defaultBranch: root.defaultBranch,
            observedHead: String(repeating: "a", count: 40),
            observedStatusDigest: String(repeating: "b", count: 64),
        )

        _ = try await service.admitInitialGenesis(
            intent: Self.genesisIntent(repositoryAlias: "planloop", inheritedHead: freshRoot.observedHead!, inheritedStatusDigest: freshRoot.observedStatusDigest!),
            repositoryRoot: freshRoot,
        )

        #expect(cloud.bindingCount == 0)
        #expect(cloud.genesisCallCount == 1)
        #expect(cloud.lastGenesisInput?.expectedAuthorityRevision == 1)
        #expect(service.currentAuthority?.authorityRevision == 2)
        service.stop()
    }

    @Test
    func explicitGenesisFailsClosedWhenSessionIsBoundToAnotherRepository() async throws {
        let rootURL = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: rootURL) }
        let planloop = RepoRoot(
            alias: "planloop",
            path: rootURL.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )
        let otherURL = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: otherURL) }
        let other = RepoRoot(alias: "other", path: otherURL.path, normalizedRemoteIdentity: "https://github.com/example/other", defaultBranch: "main")
        let cloud = MockLifecycleCloud()
        cloud.sessionRepositoryId = "repository-2"
        cloud.repositoryDiscoveryEntries = [
            MockLifecycleCloud.discoveryEntry(repositoryId: "repository-1", alias: "planloop", remote: "https://github.com/example/planloop", pathHash: repositoryPathHash(rootURL), locationRevision: 1),
            MockLifecycleCloud.discoveryEntry(repositoryId: "repository-2", alias: "other", remote: "https://github.com/example/other", pathHash: repositoryPathHash(otherURL), locationRevision: 1),
        ]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        service.start(configuration: Self.configuration(roots: [planloop, other]))
        try await waitUntil { service.snapshot.state == .active }
        let freshRoot = RepoRoot(
            id: planloop.id,
            alias: planloop.alias,
            path: planloop.path,
            normalizedRemoteIdentity: planloop.normalizedRemoteIdentity,
            defaultBranch: planloop.defaultBranch,
            observedHead: String(repeating: "a", count: 40),
            observedStatusDigest: String(repeating: "b", count: 64),
        )

        await #expect(throws: DesktopIdentityLifecycleError.responseBindingMismatch) {
            _ = try await service.admitInitialGenesis(
                intent: Self.genesisIntent(repositoryAlias: "planloop", inheritedHead: freshRoot.observedHead!, inheritedStatusDigest: freshRoot.observedStatusDigest!),
                repositoryRoot: freshRoot,
            )
        }
        #expect(cloud.bindingCount == 0)
        #expect(cloud.genesisCallCount == 0)
        service.stop()
    }

    @Test
    func explicitGenesisRejectsStaleRepositoryBindRevision() async throws {
        let rootURL = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: rootURL) }
        let root = RepoRoot(alias: "planloop", path: rootURL.path, normalizedRemoteIdentity: "https://github.com/example/planloop", defaultBranch: "main")
        let cloud = MockLifecycleCloud()
        cloud.bindingResponseAuthorityRevisionOffset = 2
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(repositoryId: "repository-1", alias: "planloop", remote: "https://github.com/example/planloop", pathHash: repositoryPathHash(rootURL), locationRevision: 1)]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        service.start(configuration: Self.configuration(roots: [root]))
        try await waitUntil { service.snapshot.state == .active }
        let freshRoot = RepoRoot(id: root.id, alias: root.alias, path: root.path, normalizedRemoteIdentity: root.normalizedRemoteIdentity, defaultBranch: root.defaultBranch, observedHead: String(repeating: "a", count: 40), observedStatusDigest: String(repeating: "b", count: 64))

        await #expect(throws: DesktopIdentityLifecycleError.responseBindingMismatch) {
            _ = try await service.admitInitialGenesis(
                intent: Self.genesisIntent(repositoryAlias: "planloop", inheritedHead: freshRoot.observedHead!, inheritedStatusDigest: freshRoot.observedStatusDigest!),
                repositoryRoot: freshRoot,
            )
        }
        #expect(cloud.bindingCount == 1)
        #expect(cloud.genesisCallCount == 0)
        #expect(service.currentAuthority?.repositoryId == nil)
        service.stop()
    }

    @Test
    func explicitGenesisRejectsRepositoryBindScopeMismatch() async throws {
        let rootURL = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: rootURL) }
        let root = RepoRoot(alias: "planloop", path: rootURL.path, normalizedRemoteIdentity: "https://github.com/example/planloop", defaultBranch: "main")
        let cloud = MockLifecycleCloud()
        cloud.bindingResponseWorkspaceIdOverride = "00000000-0000-0000-0000-000000000099"
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(repositoryId: "repository-1", alias: "planloop", remote: "https://github.com/example/planloop", pathHash: repositoryPathHash(rootURL), locationRevision: 1)]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        service.start(configuration: Self.configuration(roots: [root]))
        try await waitUntil { service.snapshot.state == .active }
        let freshRoot = RepoRoot(id: root.id, alias: root.alias, path: root.path, normalizedRemoteIdentity: root.normalizedRemoteIdentity, defaultBranch: root.defaultBranch, observedHead: String(repeating: "a", count: 40), observedStatusDigest: String(repeating: "b", count: 64))

        await #expect(throws: DesktopIdentityLifecycleError.responseBindingMismatch) {
            _ = try await service.admitInitialGenesis(
                intent: Self.genesisIntent(repositoryAlias: "planloop", inheritedHead: freshRoot.observedHead!, inheritedStatusDigest: freshRoot.observedStatusDigest!),
                repositoryRoot: freshRoot,
            )
        }
        #expect(cloud.bindingCount == 1)
        #expect(cloud.genesisCallCount == 0)
        #expect(service.currentAuthority?.repositoryId == nil)
        service.stop()
    }

    private static func providerAdoptionInput() -> InitialProviderGoalAdoptionInput {
        InitialProviderGoalAdoptionInput(
            organizationId: configuration().organizationId,
            workspaceId: configuration().workspaceId,
            goalId: "00000000-0000-0000-0000-000000000009",
            goalVersionId: "00000000-0000-0000-0000-00000000000a",
            goalVersion: 1,
            goalRepoBindingId: "00000000-0000-0000-0000-00000000000b",
            goalContractDigest: String(repeating: "d", count: 64),
            providerGoalId: "provider-goal-01",
            providerThreadId: "provider-thread-01",
            sessionId: MockLifecycleCloud.session,
            deviceId: FixedLifecycleIdentity.device,
            membershipId: configuration().membershipId,
            repositoryId: "repository-01",
            expectedAuthorityRevision: 1,
            canonicalRemoteIdentity: "https://github.com/example/planloop",
            branch: "main",
            inheritedHead: String(repeating: "a", count: 40),
            inheritedStatusDigest: String(repeating: "b", count: 64),
            providerObjective: "PLANLOOP_GENERIC_INITIAL_PROVIDER_GOAL_ADOPTION_V1",
            providerObservedAt: "2026-08-09T00:00:00.000Z",
            providerEvidenceDigest: String(repeating: "c", count: 64),
            attestationRequestId: "00000000-0000-0000-0000-000000000008",
            attestationIssuedAt: "2026-08-09T00:00:01.000Z",
            attestationNonce: "nonce-12345678",
        )
    }

    private static func boundTokenStore(organizationId: String? = nil) throws -> BoundMemoryOAuthTokenStore {
        let store = BoundMemoryOAuthTokenStore()
        store.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "access-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: "refresh-token"),
            savedAt: Date(),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: organizationId ?? Self.configuration().organizationId,
        )
        return store
    }

    private static func freshSessionReadback() throws -> FreshSessionWorkContextDiscoveryCloudReadback {
        let object: [String: Any] = [
            "kind": "planloop.fresh-session-work-context-discovery",
            "version": 1,
            "authority": "CLOUD_AUTHORITATIVE",
            "source": "CLOUD_CONTROL_PLANE",
            "observedAt": "2026-09-11T00:00:00.000Z",
            "identityResolution": "NEW_ONLY",
            "workspaceResolution": "AUTO_BOUND_SINGLE_WORKSPACE",
            "workspaceCandidates": [[
                "organizationId": Self.configuration().organizationId,
                "workspaceId": Self.configuration().workspaceId,
                "membershipId": Self.configuration().membershipId,
                "role": "OWNER",
                "status": "ACTIVE",
                "displayName": "PlanLoop",
            ]],
            "selectedWorkspaceId": Self.configuration().workspaceId,
            "workspaceScopeCompleteness": "COMPLETE",
            "repositoryResolution": "FIRST_USE_ZERO_REPOSITORY",
            "repositoryCandidates": [],
            "selectedRepositoryId": NSNull(),
            "repositoryScopeCompleteness": "COMPLETE",
            "repositoryId": NSNull(),
            "intentResolution": "FIRST_USE_ZERO_INTENT",
            "candidates": [],
            "selectedIntentId": NSNull(),
            "intentScopeCompleteness": "COMPLETE",
            "conflicts": [],
            "executionAuthorized": false,
            "contentDigest": String(repeating: "a", count: 64),
        ]
        return try JSONDecoder().decode(
            FreshSessionWorkContextDiscoveryCloudReadback.self,
            from: JSONSerialization.data(withJSONObject: object),
        )
    }

    private static func bootstrapFreshSessionReadback(
        workspaceResolution: String = "AUTO_BOUND_SINGLE_WORKSPACE",
        workspaceCount: Int = 1,
        workspaceId: String = "00000000-0000-0000-0000-000000000002",
        hasIntent: Bool = true,
        repositoryId: String? = nil,
    ) throws -> FreshSessionWorkContextDiscoveryCloudReadback {
        let workspaceCandidates: [[String: Any]] = (0..<workspaceCount).map { index in
            [
                "organizationId": "00000000-0000-0000-0000-000000000001",
                "workspaceId": index == 0 ? workspaceId : "00000000-0000-0000-0000-00000000000(index + 2)",
                "membershipId": index == 0 ? "00000000-0000-0000-0000-000000000003" : "00000000-0000-0000-0000-00000000000(index + 3)",
                "role": "OWNER",
                "status": "ACTIVE",
                "displayName": "PlanLoop \(index + 1)",
            ]
        }
        let object: [String: Any] = [
            "kind": "planloop.fresh-session-work-context-discovery",
            "version": 1,
            "authority": "CLOUD_AUTHORITATIVE",
            "source": "CLOUD_CONTROL_PLANE",
            "observedAt": "2026-09-11T00:00:00.000Z",
            "identityResolution": "NEW_ONLY",
            "workspaceResolution": workspaceResolution,
            "workspaceCandidates": workspaceCandidates,
            "selectedWorkspaceId": workspaceCount == 1 ? workspaceId : NSNull(),
            "workspaceScopeCompleteness": "COMPLETE",
            "repositoryResolution": repositoryId == nil ? "FIRST_USE_ZERO_REPOSITORY" : "AUTO_BOUND_SINGLE_REPOSITORY",
            "repositoryCandidates": repositoryId.map { [[
                "organizationId": "00000000-0000-0000-0000-000000000001", "workspaceId": workspaceId,
                "repositoryId": $0, "canonicalAlias": "planloop", "displayName": "PlanLoop", "status": "ACTIVE",
            ]] } ?? [],
            "selectedRepositoryId": (repositoryId as Any?) ?? NSNull(),
            "repositoryScopeCompleteness": "COMPLETE",
            "repositoryId": (repositoryId as Any?) ?? NSNull(),
            "intentResolution": hasIntent ? "AUTO_BOUND_SINGLE_INTENT" : "FIRST_USE_ZERO_INTENT",
            "candidates": hasIntent ? [[
                "intentId": "intent-1",
                "revision": 1,
                "state": "INTENT_READY",
                "goalLinked": false,
                "goalId": NSNull(),
                "updatedAt": "2026-09-11T00:00:00.000Z",
            ]] : [],
            "selectedIntentId": hasIntent ? "intent-1" : NSNull(),
            "intentScopeCompleteness": "COMPLETE",
            "conflicts": [],
            "executionAuthorized": false,
            "contentDigest": String(repeating: "a", count: 64),
        ]
        return try JSONDecoder().decode(
            FreshSessionWorkContextDiscoveryCloudReadback.self,
            from: JSONSerialization.data(withJSONObject: object),
        )
    }

    private static func genesisIntent(
        repositoryAlias: String,
        inheritedHead: String,
        inheritedStatusDigest: String,
    ) -> GenesisAdmissionIntent {
        GenesisAdmissionIntent(
            messageId: "message-genesis-1",
            correlationId: "correlation-genesis-1",
            idempotencyKey: "88888888-8888-4888-8888-888888888888",
            issuedAt: "2026-09-05T00:00:00.000Z",
            expiresAt: "2099-09-05T00:00:00.000Z",
            goalRef: "goal/genesis-1",
            goalContractPayload: .legacy(GoalContractPayload(
                objective: "Create the first Goal",
                acceptanceCriteria: [GoalAcceptanceCriterion(
                    criterionId: "criterion-1",
                    description: "The Genesis chain is active",
                    required: true,
                    verification: GoalVerificationContract(
                        verifierId: "desktop.genesis",
                        verifierVersion: "1.0.0",
                        verifierPolicyVersion: "policy-1",
                        typedParameters: ["scope": .string("workspace")],
                        expectedResult: ["status": .string("ACTIVE")],
                    ),
                )],
                constraints: ["readonly-source-evidence"],
                nonGoals: ["provider-adoption"],
                stopConditions: ["authority-mismatch"],
                verificationPolicy: ["mode": .string("strict")],
            )),
            contractSchemaVersion: 1,
            repositoryClaim: GenesisAdmissionRepositoryClaim(
                repositoryAlias: repositoryAlias,
                canonicalRemoteIdentity: "https://github.com/example/planloop",
                branch: "main",
                inheritedHead: inheritedHead,
                inheritedStatusDigest: inheritedStatusDigest,
            ),
        )
    }

    private static func discoveryResponse(now: Date) -> DeviceRepositoryDiscoveryResponse {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let issuedAt = formatter.string(from: now)
        let expiresAt = formatter.string(from: now.addingTimeInterval(300))
        let entry = DeviceRepositoryDiscoveryEntry(
            logicalRepositoryId: "repository-1",
            canonicalAlias: "planloop",
            synonyms: ["planloop-main"],
            displayName: "PlanLoop",
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
            location: DeviceRepositoryDiscoveryLocation(workspaceId: Self.configuration().workspaceId, deviceId: FixedLifecycleIdentity.device, deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005", deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z", canonicalRepoPathHash: String(repeating: "b", count: 64), locationRevision: 1),
        )
        let unsigned = DeviceRepositoryDiscoveryProjection(projectionVersion: 1, workspaceId: Self.configuration().workspaceId, deviceId: FixedLifecycleIdentity.device, membershipId: Self.configuration().membershipId, registryRevision: 1, projectionDigest: "", issuedAt: issuedAt, expiresAt: expiresAt, repositories: [entry])
        let digest = DesktopRepositoryDiscoveryValidator.projectionDigest(unsigned)
        return DeviceRepositoryDiscoveryResponse(
            authority: DeviceRepositoryDiscoveryAuthority(authorityVersion: 1, authorityKind: "WORKSPACE_REPO_DISCOVERY", authorityId: "authority-1", workspaceId: unsigned.workspaceId, deviceId: unsigned.deviceId, membershipId: unsigned.membershipId, projectionDigest: digest, scope: ["repository:list", "repository:resolve"], authorityRevision: unsigned.registryRevision, issuedAt: issuedAt, expiresAt: expiresAt),
            projection: DeviceRepositoryDiscoveryProjection(projectionVersion: 1, workspaceId: unsigned.workspaceId, deviceId: unsigned.deviceId, membershipId: unsigned.membershipId, registryRevision: unsigned.registryRevision, projectionDigest: digest, issuedAt: issuedAt, expiresAt: expiresAt, repositories: unsigned.repositories),
        )
    }

    private static func configuration(roots: [RepoRoot] = []) -> DesktopConfiguration {
        DesktopConfiguration(
            roots: roots,
            cloudBaseURL: "https://cloud.example",
            organizationSlug: "example-org",
            organizationId: "00000000-0000-0000-0000-000000000001",
            workspaceId: "00000000-0000-0000-0000-000000000002",
            membershipId: "00000000-0000-0000-0000-000000000003",
            projectRef: "project_ref-01",
            enrolledDeviceId: FixedLifecycleIdentity.device,
            activeSessionId: MockLifecycleCloud.session,
        )
    }

    private func temporaryOwnerCapabilitySocketPath(name: String) throws -> URL {
        let cacheDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .resolvingSymlinksInPath()
        let parent = cacheDirectory.appendingPathComponent("pl-\(UUID().uuidString.prefix(8))-\(name)", isDirectory: true)
        return parent.appendingPathComponent("owner.sock", isDirectory: false)
    }

    private func makeOwnerBinding(
        authority: DesktopIdentityAuthority,
        now: Date = Date(),
    ) throws -> DesktopCompanionOwnerBinding {
        try #require(DesktopCompanionOwnerBinding(
            authority: authority,
            readback: makeEngineeringWorkStatusReadback(authority: authority, now: now),
            now: now,
        ))
    }

    private func startGenesisAuthorizedLifecycle(
        cloud: MockLifecycleCloud,
        integrityIdentity: Bool = false,
        includeFilesystemIdentity: Bool = false,
    ) async throws -> (DesktopIdentityLifecycleService, URL) {
        let rootURL = try temporaryRepositoryDirectory()
        let repositoryId = "00000000-0000-4000-8000-000000000021"
        let root = RepoRoot(
            alias: "planloop",
            path: rootURL.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
            filesystemDeviceId: includeFilesystemIdentity ? "1" : nil,
            filesystemInode: includeFilesystemIdentity ? "2" : nil,
        )
        var configuration = Self.configuration(roots: [root])
        if integrityIdentity {
            // Dedicated proof fixtures use canonical UUIDs without changing
            // the identity assumptions of the existing lifecycle tests.
            configuration.organizationId = "00000000-0000-4000-8000-000000000001"
            configuration.workspaceId = "00000000-0000-4000-8000-000000000002"
            configuration.membershipId = "00000000-0000-4000-8000-000000000003"
            configuration.enrolledDeviceId = "00000000-0000-4000-8000-000000000007"
            configuration.activeSessionId = "00000000-0000-4000-8000-000000000004"
        }
        cloud.fixtureDeviceId = configuration.enrolledDeviceId
        cloud.fixtureSessionId = configuration.activeSessionId
        cloud.fixtureMembershipId = configuration.membershipId
        cloud.sessionRepositoryId = repositoryId
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: repositoryId,
            alias: root.alias,
            remote: root.normalizedRemoteIdentity!,
            pathHash: repositoryPathHash(rootURL),
            locationRevision: 1,
            workspaceId: configuration.workspaceId,
            deviceId: configuration.enrolledDeviceId,
        )]
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(id: configuration.enrolledDeviceId),
            tokenStore: try Self.boundTokenStore(organizationId: configuration.organizationId),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            // These tests drive queue refresh explicitly; a recurring
            // heartbeat can race those assertions under CI suite parallelism.
            heartbeatIntervalNanoseconds: 3_600_000_000_000,
        )
        service.start(configuration: configuration)
        do {
            try await waitUntil { service.snapshot.state == .active }
            let freshRoot = RepoRoot(
                id: root.id,
                alias: root.alias,
                path: root.path,
                normalizedRemoteIdentity: root.normalizedRemoteIdentity,
                defaultBranch: root.defaultBranch,
                observedHead: String(repeating: "a", count: 40),
                observedStatusDigest: String(repeating: "b", count: 64),
                filesystemDeviceId: root.filesystemDeviceId,
                filesystemInode: root.filesystemInode,
            )
            _ = try await service.admitInitialGenesis(
                intent: Self.genesisIntent(
                    repositoryAlias: root.alias,
                    inheritedHead: freshRoot.observedHead!,
                    inheritedStatusDigest: freshRoot.observedStatusDigest!,
                ),
                repositoryRoot: freshRoot,
            )
            guard let authority = service.currentAuthority,
                  authority.goalId != nil,
                  authority.goalVersionId != nil,
                  authority.goalRepoBindingId != nil else {
                throw DesktopIdentityLifecycleError.authoritativeReadbackUnavailable
            }
            // Genesis changes the authority revision and discards the prior grant.
            // Verifier callers need the heartbeat-issued grant for this revision.
            try await waitUntil { service.currentReadonlyCapabilityGrant() != nil }
            return (service, rootURL)
        } catch {
            service.stop()
            try? FileManager.default.removeItem(at: rootURL)
            throw error
        }
    }

    private func makeTerminalContext(
        authority: DesktopIdentityAuthority? = nil,
        jobId: String = UUID().uuidString.lowercased(),
        runId: String = UUID().uuidString.lowercased(),
        authorityRevision: Int? = nil,
        expectedHead: String? = nil,
        workspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation? = nil,
        terminalProofDigest: String = String(repeating: "d", count: 64),
        changedPathsDigest: String = String(repeating: "e", count: 64),
        candidateContentDigest: String? = nil,
        retainedAt: Date = Date(),
    ) -> DesktopVerifiedTerminalExecutionContext {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let head = expectedHead ?? String(repeating: "b", count: 40)
        var context = DesktopVerifiedTerminalExecutionContext(
            organizationId: authority?.organizationId ?? "00000000-0000-0000-0000-000000000001",
            workspaceId: authority?.workspaceId ?? "00000000-0000-0000-0000-000000000002",
            sessionId: authority?.sessionId ?? MockLifecycleCloud.session,
            membershipId: authority?.membershipId ?? "00000000-0000-0000-0000-000000000003",
            deviceId: authority?.deviceId ?? MockLifecycleCloud.device,
            intentId: authority?.projectRef ?? "intent-1",
            repositoryId: authority?.repositoryId ?? "00000000-0000-0000-0000-000000000005",
            goalId: authority?.goalId ?? "00000000-0000-0000-0000-000000000006",
            goalVersionId: authority?.goalVersionId ?? "00000000-0000-0000-0000-000000000007",
            repositoryBindingId: authority?.goalRepoBindingId ?? "00000000-0000-0000-0000-000000000008",
            authorityRevision: authorityRevision ?? authority?.authorityRevision ?? 1,
            engineeringExecutionJobId: jobId,
            executionRunId: runId,
            writerLeaseId: "writer-lease-01",
            writerEpoch: 2,
            writerFencingToken: 3,
            expectedHead: head,
            terminalProofDigest: terminalProofDigest,
            terminalStatus: "COMPLETED",
            canonicalHead: head,
            changedPathsDigest: changedPathsDigest,
            candidateContentDigest: candidateContentDigest,
            retainedAt: formatter.string(from: retainedAt),
        )
        context.repositoryObservation = DesktopExecutionAdmissionRepositoryObservation(
            branch: "main",
            head: head,
            statusDigest: String(repeating: "1", count: 64),
            worktreeIdentity: ExecutionAdmissionObservationV1WorktreeIdentity(
                pathDigest: String(repeating: "2", count: 64),
                device: "1",
                inode: "2",
                locationRevision: 1,
            ),
        )
        context.workspaceObservation = workspaceObservation ?? DesktopExecutionOwnerProtocolV2.WorkspaceObservation(
            branchRef: "planloop/goal-v1",
            worktreeStatusDigest: String(repeating: "3", count: 64),
            worktreeState: "DIRTY",
            indexState: "EMPTY",
            currentHead: head,
            workspaceIdentity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity(
                pathDigest: String(repeating: "4", count: 64),
                device: "1",
                inode: "3",
            ),
        )
        return context
    }

    private func makeExpectedTreeGitFixture(
        registeredRepository: RepoRoot,
        managedWorkspacesRoot: URL,
        filePath: String,
        candidateBytes: Data,
    ) throws -> (
        baselineCommit: String,
        patch: Data,
        workspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation
    ) {
        guard let remoteIdentity = registeredRepository.normalizedRemoteIdentity,
              !filePath.isEmpty,
              !filePath.hasPrefix("/"),
              !filePath.split(separator: "/").contains("..") else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.identityMismatch
        }

        let repositoryURL = URL(fileURLWithPath: registeredRepository.path, isDirectory: true)
            .standardizedFileURL
        try FileManager.default.createDirectory(at: managedWorkspacesRoot, withIntermediateDirectories: true)
        _ = try runGitFixture(["-C", repositoryURL.path, "init", "--quiet", "--initial-branch=main"])
        _ = try runGitFixture(["-C", repositoryURL.path, "config", "--local", "user.name", "PlanLoop Test Fixture"])
        _ = try runGitFixture(["-C", repositoryURL.path, "config", "--local", "user.email", "fixture@invalid.test"])
        _ = try runGitFixture(["-C", repositoryURL.path, "remote", "add", "origin", remoteIdentity])

        let baselineFileURL = repositoryURL.appendingPathComponent(filePath)
        try FileManager.default.createDirectory(
            at: baselineFileURL.deletingLastPathComponent(),
            withIntermediateDirectories: true,
        )
        try Data("baseline fixture\n".utf8).write(to: baselineFileURL)
        _ = try runGitFixture(["-C", repositoryURL.path, "add", "--", filePath])
        _ = try runGitFixture(["-C", repositoryURL.path, "commit", "--quiet", "-m", "baseline fixture"])
        let baselineCommitData = try runGitFixture(["-C", repositoryURL.path, "rev-parse", "--verify", "HEAD^{commit}"])
        guard let baselineCommit = String(data: baselineCommitData, encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
              baselineCommit.range(of: "^(?:[a-f0-9]{40}|[a-f0-9]{64})$", options: .regularExpression) != nil else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.gitCommandFailed
        }

        let worktreeURL = managedWorkspacesRoot.appendingPathComponent("goal-run", isDirectory: true)
        _ = try runGitFixture([
            "-C", repositoryURL.path,
            "worktree", "add", "--quiet", "-b", "codex/goal-run", worktreeURL.path, baselineCommit,
        ])
        let candidateFileURL = worktreeURL.appendingPathComponent(filePath)
        try FileManager.default.createDirectory(
            at: candidateFileURL.deletingLastPathComponent(),
            withIntermediateDirectories: true,
        )
        try candidateBytes.write(to: candidateFileURL)

        let patch = try runGitFixture([
            "-C", worktreeURL.path,
            "-c", "core.fsmonitor=false", "-c", "diff.external=",
            "diff", "--binary", "--no-ext-diff", "--no-renames", baselineCommit,
            "--", ":(literal)\(filePath)",
        ])
        let status = try runGitFixture([
            "-C", worktreeURL.path,
            "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames",
        ])
        guard !patch.isEmpty,
              let attributes = try? FileManager.default.attributesOfItem(atPath: worktreeURL.path),
              let device = attributes[.systemNumber] as? NSNumber,
              let inode = attributes[.systemFileNumber] as? NSNumber else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.worktreeUnavailable
        }

        return (
            baselineCommit: baselineCommit,
            patch: patch,
            workspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation(
                branchRef: "refs/heads/codex/goal-run",
                worktreeStatusDigest: Self.sha256(status),
                worktreeState: "DIRTY",
                indexState: "EMPTY",
                currentHead: baselineCommit,
                workspaceIdentity: DesktopExecutionOwnerProtocolV2.WorkspaceIdentity(
                    pathDigest: Self.sha256(Data(worktreeURL.standardizedFileURL.path.utf8)),
                    device: device.stringValue,
                    inode: inode.stringValue,
                ),
            ),
        )
    }

    private func runGitFixture(_ arguments: [String]) throws -> Data {
        let result = try GoalGitCustodyLocalGitProcessRunnerV1().run(arguments: arguments)
        guard result.exitStatus == 0 else {
            throw GoalGitCustodyLocalCommitAdapterV1Error.gitCommandFailed
        }
        return result.standardOutput
    }

    private func makePmAcceptanceReadback(
        for context: DesktopVerifiedTerminalExecutionContext,
        terminalProofDigest: String? = nil,
        changedPathsDigest: String? = nil,
    ) -> EngineeringExecutionPmAcceptanceReadback {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let digest = String(repeating: "a", count: 64)
        return EngineeringExecutionPmAcceptanceReadback(
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            organizationId: context.organizationId,
            workspaceId: context.workspaceId,
            goalId: context.goalId,
            jobId: context.engineeringExecutionJobId,
            goalVersionId: context.goalVersionId,
            repositoryBindingId: context.repositoryBindingId,
            repositoryId: context.repositoryId,
            deviceId: context.deviceId,
            executionRunId: context.executionRunId,
            terminalProofDigest: terminalProofDigest ?? context.terminalProofDigest,
            reviewedCandidate: EngineeringExecutionPmAcceptanceCandidateReadback(
                custodyRevision: 1,
                baselineCommit: context.expectedHead,
                escrowDigest: digest,
                candidateContentDigest: nil,
                diffSha256: digest,
                changedPathsDigest: changedPathsDigest ?? context.changedPathsDigest,
            ),
            decision: "ACCEPTED",
            decisionDigest: digest,
            auditEventId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            decidedAt: formatter.string(from: Date()),
        )
    }

    private func makePmAcceptanceReadbackV2(
        for context: DesktopVerifiedTerminalExecutionContext,
        candidateDigest: String,
        diffDigest: String,
        changedPathsDigest: String,
        jobId: String? = nil,
    ) -> EngineeringExecutionPmAcceptanceReadback {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return EngineeringExecutionPmAcceptanceReadback(
            id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            organizationId: context.organizationId,
            workspaceId: context.workspaceId,
            goalId: context.goalId,
            jobId: jobId ?? context.engineeringExecutionJobId,
            goalVersionId: context.goalVersionId,
            repositoryBindingId: context.repositoryBindingId,
            repositoryId: context.repositoryId,
            deviceId: context.deviceId,
            executionRunId: context.executionRunId,
            terminalProofDigest: context.terminalProofDigest,
            reviewedCandidate: EngineeringExecutionPmAcceptanceCandidateReadback(
                custodyRevision: 7,
                baselineCommit: context.expectedHead,
                escrowDigest: nil,
                candidateContentDigest: candidateDigest,
                diffSha256: diffDigest,
                changedPathsDigest: changedPathsDigest,
            ),
            decision: "ACCEPTED",
            decisionDigest: String(repeating: "9", count: 64),
            auditEventId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            decidedAt: formatter.string(from: Date()),
        )
    }

    private func makeAcceptedEscrowAuthorityReadback(
        for context: DesktopVerifiedTerminalExecutionContext,
        acceptance: EngineeringExecutionPmAcceptanceReadback,
        localCandidate: AcceptedCandidateEscrowLocalCandidateV1,
    ) -> AcceptedCandidateEscrowAuthorityReadback {
        let digest = String(repeating: "4", count: 64)
        let manifest = AcceptedCandidateEscrowAuthorityManifestReadback(
            schemaVersion: 2,
            status: "ACCEPTED",
            organizationId: context.organizationId,
            workspaceId: context.workspaceId,
            goalId: context.goalId,
            goalVersionId: context.goalVersionId,
            repositoryBindingId: context.repositoryBindingId,
            repositoryId: context.repositoryId,
            deviceId: context.deviceId,
            jobId: context.engineeringExecutionJobId,
            executionRunId: context.executionRunId,
            terminalProofDigest: context.terminalProofDigest,
            candidateContentDigest: localCandidate.candidateContentDigest,
            custodyRevision: acceptance.reviewedCandidate.custodyRevision,
            baselineCommit: context.expectedHead,
            acceptedDiffSha256: acceptance.reviewedCandidate.diffSha256,
            changedPathsDigest: context.changedPathsDigest,
            changedPaths: localCandidate.changedPaths,
            files: localCandidate.files,
            reviewEvidenceSetDigest: String(repeating: "1", count: 64),
            verifierEvidenceDigest: String(repeating: "2", count: 64),
            pmAcceptanceDigest: acceptance.decisionDigest,
            candidateIdentityPreserved: true,
            exactBytesRecovered: true,
            durableEscrowProven: false,
            escrowDigest: digest,
        )
        return AcceptedCandidateEscrowAuthorityReadback(
            id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            organizationId: context.organizationId,
            workspaceId: context.workspaceId,
            goalId: context.goalId,
            goalVersionId: context.goalVersionId,
            repositoryBindingId: context.repositoryBindingId,
            repositoryId: context.repositoryId,
            deviceId: context.deviceId,
            jobId: context.engineeringExecutionJobId,
            executionRunId: context.executionRunId,
            pmAcceptanceId: acceptance.id,
            terminalProofDigest: context.terminalProofDigest,
            candidateContentDigest: localCandidate.candidateContentDigest,
            custodyRevision: acceptance.reviewedCandidate.custodyRevision,
            baselineCommit: context.expectedHead,
            acceptedDiffSha256: acceptance.reviewedCandidate.diffSha256,
            changedPathsDigest: context.changedPathsDigest,
            reviewEvidenceSetDigest: manifest.reviewEvidenceSetDigest,
            verifierEvidenceDigest: manifest.verifierEvidenceDigest,
            pmAcceptanceDigest: acceptance.decisionDigest,
            acceptedEscrowDigest: digest,
            durableEscrowProven: false,
            manifest: manifest,
            requestDigest: String(repeating: "5", count: 64),
            auditEventId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            createdAt: "2026-10-03T00:00:00.000Z",
        )
    }

    private static func externalDurableAdmissionObject(
        for context: DesktopVerifiedTerminalExecutionContext,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
    ) -> [String: Any] {
        let candidateDigest = context.candidateContentDigest ?? acceptedAuthority.candidateContentDigest
        let verifiedAtFormatter = ISO8601DateFormatter()
        verifiedAtFormatter.timeZone = TimeZone(secondsFromGMT: 0)
        verifiedAtFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let fileObjects: [[String: Any]] = acceptedAuthority.manifest.files.map { file in
            ["path": file.path, "byteLength": file.byteLength, "sha256": file.sha256]
        }
        return [
            "schemaVersion": 1,
            "purpose": "EXTERNAL_DURABLE_ESCROW_ADMISSION",
            "organizationId": context.organizationId,
            "workspaceId": context.workspaceId,
            "goalId": context.goalId,
            "goalVersionId": context.goalVersionId,
            "repositoryBindingId": context.repositoryBindingId,
            "repositoryId": context.repositoryId,
            "deviceId": context.deviceId,
            "jobId": context.engineeringExecutionJobId,
            "executionRunId": context.executionRunId,
            "writerLeaseId": context.writerLeaseId,
            "writerEpoch": context.writerEpoch,
            "writerFencingToken": context.writerFencingToken,
            "terminalProofDigest": context.terminalProofDigest,
            "custodyRevision": acceptedAuthority.custodyRevision,
            "baselineCommit": context.expectedHead,
            "candidateContentDigest": candidateDigest,
            "acceptedDiffSha256": acceptedAuthority.acceptedDiffSha256,
            "changedPathsDigest": acceptedAuthority.changedPathsDigest,
            "acceptedEscrowDigest": acceptedAuthority.acceptedEscrowDigest,
            "manifestDigest": acceptedAuthority.manifest.escrowDigest,
            "files": fileObjects,
            "providerAccountScopeDigest": String(repeating: "6", count: 64),
            "objectIdentityDigest": String(repeating: "7", count: 64),
            "objectVersionDigest": String(repeating: "8", count: 64),
            "writeAcknowledgementDigest": String(repeating: "9", count: 64),
            "writeObjectBytesDigest": candidateDigest,
            "independentReadbackDigest": String(repeating: "a", count: 64),
            "readbackObjectBytesDigest": candidateDigest,
            "durabilityProvenanceDigest": String(repeating: "f", count: 64),
            "verifiedAt": verifiedAtFormatter.string(from: Date()),
            "durableEscrowProven": true,
        ]
    }

    private func writeAcceptedCandidateE1Fixture(
        rootURL: URL,
        context: DesktopVerifiedTerminalExecutionContext,
        patch: Data,
        filePath: String,
        fileBytes: Data,
    ) throws -> AcceptedCandidateEscrowLocalCandidateV1 {
        let candidateDigest = try #require(context.candidateContentDigest)
        let digestURL = rootURL.appendingPathComponent(candidateDigest, isDirectory: true)
        try FileManager.default.createDirectory(at: digestURL, withIntermediateDirectories: false)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: digestURL.path)
        let bindingMaterial = "[\"\(context.engineeringExecutionJobId.lowercased())\",\"\(context.executionRunId.lowercased())\",\"\(context.writerLeaseId)\",\(context.writerEpoch),\(context.writerFencingToken)]"
        let bindingKey = Self.sha256(Data(bindingMaterial.utf8))
        let bindingURL = digestURL.appendingPathComponent(bindingKey, isDirectory: true)
        try FileManager.default.createDirectory(at: bindingURL, withIntermediateDirectories: false)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: bindingURL.path)

        let patchURL = bindingURL.appendingPathComponent("binary-patch.bin")
        let manifestURL = bindingURL.appendingPathComponent("manifest.json")
        let fileURL = bindingURL.appendingPathComponent("file-0000.bin")
        try patch.write(to: patchURL)
        try fileBytes.write(to: fileURL)
        let manifest: [String: Any] = [
            "schemaVersion": 1,
            "jobId": context.engineeringExecutionJobId,
            "executionRunId": context.executionRunId,
            "writerLeaseId": context.writerLeaseId,
            "writerEpoch": context.writerEpoch,
            "writerFencingToken": context.writerFencingToken,
            "baselineCommit": context.expectedHead,
            "candidateContentDigest": candidateDigest,
            "binaryPatchByteLength": patch.count,
            "files": [[
                "path": filePath,
                "byteLength": fileBytes.count,
                "storageName": "file-0000.bin",
            ]],
        ]
        try JSONSerialization.data(withJSONObject: manifest).write(to: manifestURL)
        for fileURL in [patchURL, manifestURL, fileURL] {
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
        }
        return try AcceptedCandidateEscrowLocalReadbackV1.read(
            rootURL: rootURL,
            terminalContext: context,
            expectedCandidateContentDigest: candidateDigest,
            expectedChangedPathsDigest: context.changedPathsDigest,
        )
    }

    private static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private func makeTerminalContextAdmission(
        ownerBinding: DesktopCompanionOwnerBinding,
        jobId: String,
        runId: String,
        leaseId: String,
        scopeDigest: String,
        now: Date,
    ) throws -> ExecutionAdmissionCloudReadback {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let object: [String: Any] = [
            "contractVersion": 1,
            "messageType": "execution.admission.result",
            "requestId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "executionRunId": runId,
            "engineeringExecutionJobId": jobId,
            "scopeApprovalId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            "scopeDigest": scopeDigest,
            "reused": false,
            "writerLease": [
                "contractVersion": 1,
                "messageType": "writer.lease",
                "leaseId": leaseId,
                "ownerId": ownerBinding.deviceId,
                "repositoryBindingId": ownerBinding.goalRepoBindingId,
                "executionRunId": runId,
                "scopeDigest": scopeDigest,
                "expectedHead": ownerBinding.expectedHead,
                "allowedRelativePaths": ["Sources/PlanLoopDesktop.swift"],
                "issuedAt": formatter.string(from: now.addingTimeInterval(-1)),
                "expiresAt": formatter.string(from: now.addingTimeInterval(600)),
                "renewBy": formatter.string(from: now.addingTimeInterval(300)),
                "epoch": ownerBinding.writerEpoch,
                "fencingToken": ownerBinding.writerFencingToken,
            ],
        ]
        return try JSONDecoder().decode(
            ExecutionAdmissionCloudReadback.self,
            from: JSONSerialization.data(withJSONObject: object),
        )
    }

    private func makeEngineeringWorkStatusReadback(
        authority: DesktopIdentityAuthority,
        now: Date,
        writerLeaseId: String = "writer-lease-1",
        writerEpoch: Int = 1,
        writerFencingToken: Int = 1,
        writer: EngineeringWorkStatusCloudWriter? = nil,
    ) -> EngineeringWorkStatusCloudReadback {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let digest = String(repeating: "a", count: 64)
        let head = String(repeating: "b", count: 40)
        return EngineeringWorkStatusCloudReadback(
            contractVersion: 1,
            authority: "CLOUD_AUTHORITATIVE",
            source: "CLOUD_CONTROL_PLANE",
            observedAt: formatter.string(from: now),
            freshness: "FRESH",
            identity: EngineeringWorkStatusCloudIdentity(
                organizationId: authority.organizationId,
                workspaceId: authority.workspaceId,
                sessionId: authority.sessionId,
                deviceId: authority.deviceId,
                membershipId: authority.membershipId,
                authorityRevision: authority.authorityRevision,
                sessionStatus: "ACTIVE",
            ),
            goal: EngineeringWorkStatusCloudGoal(
                goalId: authority.goalId ?? "goal-1",
                goalRef: authority.activeGoalRef ?? "active-goal-ref",
                goalVersionId: authority.goalVersionId ?? "goal-version-1",
                goalVersion: 1,
                intentId: authority.projectRef ?? "intent-1",
                intentRevision: 1,
                intentRevisionId: "intent-revision-1",
                intentState: "INTENT_READY",
                frozenScopeDigest: digest,
                terminal: false,
            ),
            repository: EngineeringWorkStatusCloudRepository(
                repositoryId: authority.repositoryId ?? "repo-1",
                repositoryBindingId: authority.goalRepoBindingId ?? "goal-repo-binding-1",
                canonicalRemoteIdentity: "https://example.test/repo",
                branch: "main",
                inheritedHead: head,
                inheritedStatusDigest: digest,
                currentBranch: "main",
                currentHead: head,
                currentStatusDigest: digest,
            ),
            writer: writer ?? EngineeringWorkStatusCloudWriter(
                status: "ACTIVE",
                writerAuthority: "ACTIVE",
                leaseId: writerLeaseId,
                epoch: writerEpoch,
                fencingToken: writerFencingToken,
                expiresAt: formatter.string(from: now.addingTimeInterval(600)),
                reason: "fixture",
            ),
            authorityRevision: EngineeringWorkStatusCloudAuthorityRevision(
                value: authority.authorityRevision,
                status: "MATCH",
                reason: "fixture",
            ),
            runtime: EngineeringWorkStatusCloudRuntime(status: "NOT_PROVEN", reason: "fixture"),
            localObservationAttestation: EngineeringWorkStatusCloudObservationAttestation(
                status: "ATTESTED",
                requestId: "observation-1",
                issuedAt: formatter.string(from: now),
                reason: "fixture",
            ),
            evidence: EngineeringWorkStatusCloudEvidence(applicability: "REUSABLE", reasons: ["fixture"], contentDigest: digest),
            evidenceCeiling: EngineeringWorkStatusCloudEvidenceCeiling(level: "FRESH_REPO_EVIDENCE", reason: "fixture"),
            reconciliation: EngineeringWorkStatusCloudReconciliation(decision: "CONTINUE_ALLOWED", reasons: ["fixture"], contentDigest: digest),
            provenance: [],
            executionAuthority: false,
            automaticContinuation: false,
            contentDigest: digest,
        )
    }

    private func makeWriterLeaseReadback(
        for ownerBinding: DesktopCompanionOwnerBinding,
        leaseId: String? = nil,
        expiresAfter: TimeInterval = 600,
        ownerId: String = "owner-01",
        executionRunId: String = "execution-run-01",
        scopeDigest: String = String(repeating: "a", count: 64),
        resolutionStatus: String = "ACTIVE",
        writerAuthority: String = "ACTIVE",
        currentEpoch: Int? = nil,
        currentFencingToken: Int? = nil,
        noChangeClosure: [String: Any]? = nil,
    ) throws -> DesktopWriterLeaseCustodyReadback {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let now = Date()
        let lease: [String: Any] = [
            "contractVersion": 1,
            "messageType": "writer.lease",
            "leaseId": leaseId ?? ownerBinding.writerLeaseId,
            "ownerId": ownerId,
            "repositoryBindingId": ownerBinding.goalRepoBindingId,
            "executionRunId": executionRunId,
            "scopeDigest": scopeDigest,
            "expectedHead": ownerBinding.expectedHead,
            "allowedRelativePaths": ["Sources/PlanLoopDesktop.swift"],
            "issuedAt": formatter.string(from: now.addingTimeInterval(-60)),
            "expiresAt": formatter.string(from: now.addingTimeInterval(expiresAfter)),
            "renewBy": formatter.string(from: now.addingTimeInterval(min(300, expiresAfter - 1))),
            "epoch": ownerBinding.writerEpoch,
            "fencingToken": ownerBinding.writerFencingToken,
        ]
        var object: [String: Any] = [
            "contractVersion": 1,
            "messageType": "writer.lease.custody.readback",
            "repositoryBindingId": ownerBinding.goalRepoBindingId,
            "resolutionStatus": resolutionStatus,
            "lease": lease,
            "writerAuthority": writerAuthority,
            "authorityScope": "CUSTODY_LEDGER_ONLY",
            "reason": resolutionStatus == "FENCED" ? (noChangeClosure == nil ? "LEASE_RELEASED" : "NO_CHANGE_CLOSED") : "LEASE_ACTIVE",
            "currentEpoch": currentEpoch ?? ownerBinding.writerEpoch,
            "currentFencingToken": currentFencingToken ?? ownerBinding.writerFencingToken,
            "renewalAfterRenewByObserved": false,
            "predecessor": [
                "completion": "NOT_CLAIMED",
                "pmPass": "NOT_CLAIMED",
                "disposition": "INTERRUPTED_ORPHANED",
            ],
            "nextGoalAdmission": resolutionStatus == "FENCED" ? "ALLOWED_AFTER_FRESH_BASELINE" : "HOLD",
            "recovery": NSNull(),
        ]
        if let noChangeClosure { object["noChangeClosure"] = noChangeClosure }
        return try JSONDecoder().decode(
            DesktopWriterLeaseCustodyReadback.self,
            from: JSONSerialization.data(withJSONObject: object),
        )
    }

    private func temporaryRepositoryDirectory(in parent: URL = FileManager.default.temporaryDirectory) throws -> URL {
        let url = parent
            .appendingPathComponent("planloop-desktop-repository-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func initializeRebindRepository(at repository: URL, remote: String) throws {
        _ = try runGitFixture(["-C", repository.path, "init", "-b", "main"])
        _ = try runGitFixture(["-C", repository.path, "config", "user.email", "codex@example.invalid"])
        _ = try runGitFixture(["-C", repository.path, "config", "user.name", "Codex Test"])
        _ = try runGitFixture(["-C", repository.path, "remote", "add", "origin", remote])
        try Data("fixture\n".utf8).write(to: repository.appendingPathComponent("README.md"))
        _ = try runGitFixture(["-C", repository.path, "add", "README.md"])
        _ = try runGitFixture(["-C", repository.path, "commit", "-m", "initial"])
        _ = try runGitFixture(["-C", repository.path, "update-ref", "refs/remotes/origin/main", "HEAD"])
        _ = try runGitFixture(["-C", repository.path, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"])
    }

    private func repositoryPathHash(_ url: URL) -> String {
        guard let canonicalPath = BundleRuntimeLocator.canonicalFilesystemPath(url.path) else {
            Issue.record("Could not resolve the test repository path")
            return ""
        }
        return SHA256.hash(data: Data(canonicalPath.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func waitUntil(
        _ predicate: @escaping @MainActor () -> Bool,
    ) async throws {
        // Lifecycle bootstrap crosses several bounded async authority seams
        // (OAuth, lease, session, repository readback, and managed runtime).
        // A 200ms ceiling made the full Swift Testing suite report cascading
        // assertions under normal scheduler pressure even though the same
        // lifecycle completed when isolated. Keep the wait bounded, but give
        // the suite enough time to observe the already-authorized result.
        for _ in 0..<1_000 {
            if predicate() { return }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        try #require(predicate(), "Timed out waiting for lifecycle state")
    }
}

/// Controls when a mock response completes even if its caller is cancelled.
private final class LifecycleResponseGate: @unchecked Sendable {
    private let lock = NSLock()
    private var released = false
    private var waiter: CheckedContinuation<Void, Never>?

    var isWaiting: Bool { lock.withLock { waiter != nil } }

    func wait() async {
        await withCheckedContinuation { continuation in
            let alreadyReleased = lock.withLock {
                if released { return true }
                precondition(waiter == nil)
                waiter = continuation
                return false
            }
            if alreadyReleased { continuation.resume() }
        }
    }

    func release() {
        let pending = lock.withLock {
            released = true
            let pending = waiter
            waiter = nil
            return pending
        }
        pending?.resume()
    }
}

private final class UnusedOwnerCapabilityAuthorityFetcher: AuthoritySnapshotFetching, @unchecked Sendable {
    func fetch(_ input: AuthoritySnapshotFetchInput) async throws -> SessionAuthoritySnapshot {
        throw AuthoritySnapshotCloudClientError.responseInvalid
    }
}

private class MockLifecycleCloud: DesktopIdentityCloudAPI, DesktopLeaseCloudAPI, DesktopRepoDiscoveryCloudAPI, DesktopRepositoryDeclarationCloudAPI, DesktopInitialRepositoryLocationCloudAPI, DesktopRepositoryBindingCloudAPI, DesktopGoalRepoSessionBindingCloudAPI, DesktopGenesisAdmissionCloudAPI, DesktopFreshSessionWorkContextDiscoveryCloudAPI, DesktopReadonlyCapabilityIssuanceCloudAPI, DesktopMaterialAuthorizationCloudAPI, DesktopAuthoritativeEngineeringWorkStatusCloudAPI, DesktopWriterLeaseAuthorityCloudAPI, CloudDeviceClientTraceConfigurable, @unchecked Sendable {
    struct DeclarationCall: Equatable {
        let repositoryId: String?
        let canonicalAlias: String
        let canonicalRepoPathHash: String
        let expectedRegistryRevision: Int?
        let expectedLocationRevision: Int?
    }

    static let device = FixedLifecycleIdentity.device
    static let session = "00000000-0000-0000-0000-000000000004"
    var fixtureDeviceId = device
    var fixtureSessionId = session
    var fixtureMembershipId = "00000000-0000-0000-0000-000000000003"

    var requestedMembershipId = ""
    var requestedIdempotencyKey = ""
    var createdSessionDeviceId: String?
    var createdSessionCount = 0
    var declarationCallCountAtSessionCreation = -1
    var challengeRequestCount = 0
    var enrollmentRequestCount = 0
    var heartbeatCount = 0
    var heartbeatError: Error?
    var challengeError: Error?
    var controlSessionError: Error?
    var statusRequestCount = 0
    var requestStatus = "APPROVED"
    var deviceStatus = "ACTIVE"
    var providerIssuer = "https://idp.example"
    var providerAudience = "https://api.planloop.example"
    var lastAccessToken: String?
    var freshSessionRequestCount = 0
    var freshSessionReadback: FreshSessionWorkContextDiscoveryCloudReadback?
    var freshSessionTraceStagesToEmit: [String] = []
    private var traceHandler: (@Sendable (CloudDeviceClientTraceEvent) -> Void)?
    var approvalCount = 0
    var approvedRequestId: String?
    var approvalError: Error?
    var approvalResponseRequestId: String?
    var approvalResponseDeviceId: String?
    var approvalResponseStatus = "ACTIVE"
    var endpointRegistrationCount = 0
    var sessionRepositoryId: String?
    var sessionActiveGoalRef: String?
    var sessionAuthorityRevision = 1
    var sessionPendingProviderGenesis: PendingProviderGenesisReadback?
    var sessionAdoptedGoalBinding: AdoptedGoalBindingReadback?
    var currentGoalRepoBindingReadback: CurrentGoalRepoBindingReadback?
    var successorGoalRepoBindingReadback: CurrentGoalRepoBindingReadback?
    var goalRepoBindingSuccessorCallCount = 0
    var lastGoalRepoBindingSuccessorRequest: GoalRepoBindingSuccessorRequest?
    var genesisReceiptForResume: GenesisAdmissionResponse?
    var leaseAcquireCount = 0
    var leaseReleaseCount = 0
    var leaseReleaseDelayNanoseconds: UInt64 = 0
    var leaseError: Error?
    var productionRuntimeBuildIdentityRequestCount = 0
    var productionRuntimeBuildIdentityAccessToken: String?
    var productionRuntimeBuildIdentityError: Error?
    var productionRuntimeBuildIdentity: CloudRuntimeBuildIdentityReadback? = CloudRuntimeBuildIdentityReadback(
        service: "planloop-cloud",
        commitSha: "2705ce218cc4c8b667ba438a78cb8ad2f93d4f9b",
        branch: "main",
        sourceRepository: "saihoninbo/planloop",
        deployment: .expectedProduction,
        rebindCompatibilityContract: "planloop.repository-rebind/v1",
        buildIdentityStatus: "PROVEN",
    )
    var discoveryCount = 0
    var bindingCount = 0
    var declarationCalls: [DeclarationCall] = []
    var initialRepositoryLocationCount = 0
    var initialRepositoryLocationInput: RepositoryDeclarationBody?
    var declarationError: Error?
    var repositoryDiscoveryFailureCallNumbers: Set<Int> = []
    var repositoryRegistryRevision = 1
    var repositoryDiscoveryEntries: [DeviceRepositoryDiscoveryEntry] = []
    var genesisCallCount = 0
    var lastGenesisInput: InitialGenesisAdmissionInput?
    var genesisError: Error?
    var bindingResponseAuthorityRevisionOffset = 1
    var bindingResponseLocationRevisionOverride: Int?
    var bindingResponseRegistryRevisionOverride: Int?
    var bindingResponseWorkspaceIdOverride: String?
    private let readonlyCapabilityIssueStateLock = NSLock()
    private var readonlyCapabilityIssueCountStorage = 0
    private var readonlyCapabilityIssueCompletedCountStorage = 0
    var readonlyCapabilityIssueCount: Int {
        withReadonlyCapabilityIssueStateLock { readonlyCapabilityIssueCountStorage }
    }
    var lastReadonlyCapabilitySessionId: String?
    var lastReadonlyCapabilityAccessToken: String?
    var readonlyCapabilityExpiryOffsets: [TimeInterval] = []
    var readonlyCapabilityNow: @Sendable () -> Date = Date.init
    var readonlyCapabilityTokenOverrides: [String] = []
    var readonlyCapabilityIssueFailures: Set<Int> = []
    var readonlyCapabilityIssueError: CloudDeviceClientError = .invalidResponse
    var readonlyCapabilityIssueGates: [Int: LifecycleResponseGate] = [:]
    var readonlyCapabilityIssueCompletedCount: Int {
        withReadonlyCapabilityIssueStateLock { readonlyCapabilityIssueCompletedCountStorage }
    }
    var engineeringWorkStatusReadback: EngineeringWorkStatusCloudReadback?
    var engineeringWorkStatusReadbackGate: LifecycleResponseGate?
    var requireCompleteEngineeringWorkStatusObservation = false
    var lastEngineeringWorkStatusBranch: String?
    var lastEngineeringWorkStatusHead: String?
    var lastEngineeringWorkStatusDigest: String?
    var writerLeaseCustodyReadback: DesktopWriterLeaseCustodyReadback?
    var writerLeaseReadbackRequestCount = 0
    var writerLeaseReadbackAccessToken: String?
    var writerLeaseReadbackWorkspaceId: String?
    var writerLeaseReadbackRepositoryBindingId: String?
    var writerLeaseTerminalRecordCount = 0
    var writerLeaseTerminalCandidateContentDigest: String?
    var noChangeClosureRequestCount = 0
    var lastNoChangeClosureFacts: WriterLeaseNoChangeObservationFactsV1?
    var terminalOperationOrder: [String] = []

    static func discoveryEntry(
        repositoryId: String,
        alias: String,
        remote: String,
        pathHash: String,
        locationRevision: Int,
        workspaceId: String = "00000000-0000-0000-0000-000000000002",
        deviceId: String = MockLifecycleCloud.device,
    ) -> DeviceRepositoryDiscoveryEntry {
        DeviceRepositoryDiscoveryEntry(
            logicalRepositoryId: repositoryId,
            canonicalAlias: alias,
            synonyms: [],
            displayName: alias,
            normalizedRemoteIdentity: remote,
            defaultBranch: "main",
            location: DeviceRepositoryDiscoveryLocation(
                workspaceId: workspaceId,
                deviceId: deviceId,
                deviceRepositoryLocationId: "00000000-0000-4000-8000-000000000005",
                deviceRepositoryObservedAt: "2026-08-09T00:00:00.000Z",
                canonicalRepoPathHash: pathHash,
                locationRevision: locationRevision,
            ),
        )
    }

    func discoverPlanLoopHumanAuth() async throws -> OAuthProviderMetadata {
        OAuthProviderMetadata(
            providerBindingId: "provider-binding-01",
            authorizationIssuer: providerIssuer,
            canonicalAudience: providerAudience,
            authorizationEndpoint: URL(string: "https://idp.example/authorize")!,
            tokenEndpoint: URL(string: "https://idp.example/token")!,
            clientId: "desktop-client",
            scopes: ["openid", "profile"],
            pkceMethod: "S256",
            redirectUri: "com.planloop.desktop://oauth/callback",
        )
    }

    func issueReadonlyCapability(
        accessToken: String,
        sessionId: String,
        ttlSeconds: Int?,
    ) async throws -> DesktopReadonlyCapabilityGrant {
        let issueNumber = withReadonlyCapabilityIssueStateLock {
            readonlyCapabilityIssueCountStorage += 1
            return readonlyCapabilityIssueCountStorage
        }
        if readonlyCapabilityIssueFailures.contains(issueNumber) {
            throw readonlyCapabilityIssueError
        }
        await readonlyCapabilityIssueGates[issueNumber]?.wait()
        withReadonlyCapabilityIssueStateLock {
            readonlyCapabilityIssueCompletedCountStorage += 1
        }
        lastReadonlyCapabilitySessionId = sessionId
        lastReadonlyCapabilityAccessToken = accessToken
        let issueIndex = issueNumber - 1
        let expiryOffset = readonlyCapabilityExpiryOffsets.indices.contains(issueIndex)
            ? readonlyCapabilityExpiryOffsets[issueIndex]
            : Double(ttlSeconds ?? 300)
        let token = readonlyCapabilityTokenOverrides.indices.contains(issueIndex)
            ? readonlyCapabilityTokenOverrides[issueIndex]
            : "opaque.readonly-capability-token"
        return DesktopReadonlyCapabilityGrant(
            capabilityId: "readonly-capability-\(issueNumber)",
            sessionId: sessionId,
            token: token,
            scope: .readonlyFilesystem,
            expiresAt: readonlyCapabilityNow().addingTimeInterval(expiryOffset),
        )
    }

    private func withReadonlyCapabilityIssueStateLock<T>(_ operation: () throws -> T) rethrows -> T {
        readonlyCapabilityIssueStateLock.lock()
        defer { readonlyCapabilityIssueStateLock.unlock() }
        return try operation()
    }

    func fetchEngineeringWorkStatus(
        accessToken: String,
        organizationId: String,
        workspaceId: String,
        sessionId: String,
        intentId: String,
        deviceId: String,
        currentBranch: String?,
        currentHead: String?,
        currentStatusDigest: String?,
        v2Context: EngineeringWorkStatusV2Context?,
    ) async throws -> EngineeringWorkStatusCloudReadback {
        lastEngineeringWorkStatusBranch = currentBranch
        lastEngineeringWorkStatusHead = currentHead
        lastEngineeringWorkStatusDigest = currentStatusDigest
        if requireCompleteEngineeringWorkStatusObservation,
           currentBranch?.isEmpty != false || currentHead?.isEmpty != false || currentStatusDigest?.isEmpty != false {
            throw CloudDeviceClientError.invalidResponse
        }
        guard let engineeringWorkStatusReadback else {
            throw CloudDeviceClientError.invalidResponse
        }
        await engineeringWorkStatusReadbackGate?.wait()
        return engineeringWorkStatusReadback
    }

    func fetchWriterLeaseAuthority(
        accessToken: String,
        workspaceId: String,
        repositoryBindingId: String,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        writerLeaseReadbackRequestCount += 1
        writerLeaseReadbackAccessToken = accessToken
        writerLeaseReadbackWorkspaceId = workspaceId
        writerLeaseReadbackRepositoryBindingId = repositoryBindingId
        guard let writerLeaseCustodyReadback else {
            throw CloudDeviceClientError.invalidResponse
        }
        return writerLeaseCustodyReadback
    }

    func closeNoChangeWriterLease(
        accessToken: String,
        facts: WriterLeaseNoChangeObservationFactsV1,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        noChangeClosureRequestCount += 1
        lastNoChangeClosureFacts = facts
        guard let writerLeaseCustodyReadback else { throw CloudDeviceClientError.invalidResponse }
        return writerLeaseCustodyReadback
    }

    func recordWriterLeaseTerminal(
        accessToken: String,
        workspaceId: String,
        repositoryBindingId: String,
        leaseId: String,
        expectedEpoch: Int,
        expectedFencingToken: Int,
        expectedLeaseDigest: String,
        terminalProofDigest: String,
        candidateContentDigest: String?,
        canonicalHead: String,
        changedPathsDigest: String,
        executionStatus: String?,
        testSummary: String?,
        buildSummary: String?,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        writerLeaseTerminalRecordCount += 1
        terminalOperationOrder.append("writerLease.recordTerminal")
        writerLeaseTerminalCandidateContentDigest = candidateContentDigest
        guard let writerLeaseCustodyReadback else { throw CloudDeviceClientError.invalidResponse }
        return writerLeaseCustodyReadback
    }

    func releaseWriterLease(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        jobId: String,
        executionRunId: String,
        repositoryBindingId: String,
        leaseId: String,
        expectedEpoch: Int,
        expectedFencingToken: Int,
        expectedLeaseDigest: String,
        terminalProofDigest: String,
        candidateContentDigest: String?,
        canonicalHead: String,
        changedPathsDigest: String,
        executionStatus: String?,
        testSummary: String?,
        buildSummary: String?,
        integrationCustodyRevision: Int,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        throw CloudDeviceClientError.invalidResponse
    }

    func read(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant? {
        throw CloudDeviceClientError.invalidResponse
    }

    func consume(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
        consumptionRef: String,
        consumedBy: String,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant {
        throw CloudDeviceClientError.invalidResponse
    }

    func fetchFreshSessionWorkContext(
        accessToken: String,
        workspaceId: String?,
        repositoryId: String?,
        projectRef: String?,
    ) async throws -> FreshSessionWorkContextDiscoveryCloudReadback {
        freshSessionRequestCount += 1
        lastAccessToken = accessToken
        for stage in freshSessionTraceStagesToEmit {
            traceHandler?(CloudDeviceClientTraceEvent(stage: stage, detail: "TRACE_DETAIL_MUST_NOT_PERSIST"))
        }
        guard let freshSessionReadback else {
            throw CloudDeviceClientError.invalidResponse
        }
        return freshSessionReadback
    }

    func setTraceHandler(_ handler: (@Sendable (CloudDeviceClientTraceEvent) -> Void)?) {
        traceHandler = handler
    }

    func requestEnrollmentChallenge(accessToken: String, deviceId: String, organizationId: String, workspaceId: String, membershipId: String) async throws -> EnrollmentChallengeResponse {
        challengeRequestCount += 1
        if let challengeError { throw challengeError }
        lastAccessToken = accessToken
        requestedMembershipId = membershipId
        return EnrollmentChallengeResponse(
            challengeId: "00000000-0000-0000-0000-000000000005",
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            nonce: "nonce-12345678",
            expiresAt: "2026-07-23T00:01:00.000Z",
        )
    }

    func enroll(accessToken: String, deviceId: String, organizationId: String, workspaceId: String, membershipId: String, idempotencyKey: String, challengeId: String, nonce: String, issuedAt: String) async throws -> EnrollmentResponse {
        enrollmentRequestCount += 1
        requestedIdempotencyKey = idempotencyKey
        return EnrollmentResponse(requestId: "00000000-0000-0000-0000-000000000006", deviceId: deviceId, status: "PENDING")
    }

    func enrollmentStatus(accessToken: String, requestId: String) async throws -> EnrollmentStatusResponse {
        statusRequestCount += 1
        return EnrollmentStatusResponse(requestId: requestId, deviceId: fixtureDeviceId, requestStatus: requestStatus, deviceStatus: deviceStatus)
    }

    func approveEnrollment(accessToken: String, requestId: String) async throws -> EnrollmentApprovalResponse {
        approvalCount += 1
        if let approvalError { throw approvalError }
        approvedRequestId = requestId
        requestStatus = "APPROVED"
        deviceStatus = "ACTIVE"
        return EnrollmentApprovalResponse(
            requestId: approvalResponseRequestId ?? requestId,
            deviceId: approvalResponseDeviceId ?? fixtureDeviceId,
            status: approvalResponseStatus,
        )
    }

    func createControlSession(accessToken: String, deviceId: String, workspaceId: String, projectRef: String) async throws -> ControlSessionResponse {
        createdSessionCount += 1
        declarationCallCountAtSessionCreation = declarationCalls.count
        createdSessionDeviceId = deviceId
        if let controlSessionError { throw controlSessionError }
        return ControlSessionResponse(
            sessionId: fixtureSessionId, workspaceId: workspaceId, deviceId: deviceId, projectRef: projectRef,
            repositoryId: sessionRepositoryId, activeGoalRef: sessionActiveGoalRef,
            authorityRevision: sessionAuthorityRevision, status: "ACTIVE", pendingProviderGenesis: sessionPendingProviderGenesis,
            adoptedGoalBinding: sessionAdoptedGoalBinding,
        )
    }

    func registerEndpoint(accessToken: String, deviceId: String, endpointIdentity: String) async throws -> EndpointRegistrationResponse {
        endpointRegistrationCount += 1
        return EndpointRegistrationResponse(deviceId: deviceId, endpointIdentity: endpointIdentity, status: "ACTIVE", revokedAt: nil)
    }

    func fetchCurrentGoalRepoBinding(accessToken: String, sessionId: String) async throws -> CurrentGoalRepoBindingReadback {
        guard sessionId == fixtureSessionId, let readback = currentGoalRepoBindingReadback else {
            throw CloudDeviceClientError.invalidResponse
        }
        return readback
    }

    func createGoalRepoBindingSuccessor(
        accessToken: String,
        input: GoalRepoBindingSuccessorRequest,
    ) async throws -> CurrentGoalRepoBindingReadback {
        goalRepoBindingSuccessorCallCount += 1
        lastGoalRepoBindingSuccessorRequest = input
        guard let predecessor = currentGoalRepoBindingReadback,
              predecessor.bindingId == input.predecessorBindingId,
              predecessor.sessionId == input.sessionId else {
            throw CloudDeviceClientError.invalidResponse
        }
        let successor = successorGoalRepoBindingReadback ?? CurrentGoalRepoBindingReadback(
            bindingId: "10000000-0000-4000-8000-000000000099",
            workspaceId: input.workspaceId,
            sessionId: input.sessionId,
            goalId: input.goalId,
            goalVersionId: input.goalVersionId,
            goalVersion: predecessor.goalVersion,
            legacyActiveGoalRef: predecessor.legacyActiveGoalRef,
            repositoryId: input.repositoryId,
            canonicalRemoteIdentity: input.canonicalRemoteIdentity,
            branch: input.branch,
            inheritedHead: input.inheritedHead,
            inheritedStatusDigest: input.inheritedStatusDigest,
            authorityRevision: input.expectedAuthorityRevision + 1,
            boundAt: "2026-11-27T00:00:00.000Z",
            boundByUserId: "00000000-0000-4000-8000-000000000003",
        )
        currentGoalRepoBindingReadback = successor
        sessionAuthorityRevision = successor.authorityRevision
        sessionRepositoryId = successor.repositoryId
        sessionActiveGoalRef = successor.legacyActiveGoalRef
        sessionAdoptedGoalBinding = AdoptedGoalBindingReadback(
            organizationId: "00000000-0000-0000-0000-000000000001",
            workspaceId: successor.workspaceId,
            sessionId: successor.sessionId,
            repositoryId: successor.repositoryId,
            authorityRevision: successor.authorityRevision,
            codexGoalId: successor.legacyActiveGoalRef,
            goalId: successor.goalId,
            goalVersionId: successor.goalVersionId,
            goalRepoBindingId: successor.bindingId,
        )
        return successor
    }

    func acquireDesktopLease(accessToken: String, deviceId: String, organizationId: String, workspaceId: String, membershipId: String) async throws -> DesktopLeaseResponse {
        leaseAcquireCount += 1
        if let leaseError { throw leaseError }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let expiresAt = formatter.string(from: Date().addingTimeInterval(90))
        return DesktopLeaseResponse(deviceId: deviceId, membershipId: membershipId, acquiredAt: formatter.string(from: Date()), expiresAt: expiresAt)
    }

    func releaseDesktopLease(accessToken: String, deviceId: String, organizationId: String, workspaceId: String, membershipId: String) async throws {
        leaseReleaseCount += 1
        if leaseReleaseDelayNanoseconds > 0 {
            try await Task.sleep(nanoseconds: leaseReleaseDelayNanoseconds)
        }
    }

    func fetchProductionRuntimeBuildIdentity(accessToken: String) async throws -> CloudRuntimeBuildIdentityReadback {
        productionRuntimeBuildIdentityRequestCount += 1
        productionRuntimeBuildIdentityAccessToken = accessToken
        if let productionRuntimeBuildIdentityError {
            throw productionRuntimeBuildIdentityError
        }
        guard let productionRuntimeBuildIdentity else {
            throw CloudDeviceClientError.invalidResponse
        }
        return productionRuntimeBuildIdentity
    }

    func declareRepository(
        accessToken: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        deviceId: String,
        logicalKey: String,
        displayName: String,
        canonicalAlias: String,
        synonyms: [String],
        normalizedRemoteIdentity: String,
        defaultBranch: String,
        canonicalRepoPathHash: String,
        repositoryId: String?,
        expectedRegistryRevision: Int?,
        expectedLocationRevision: Int?,
    ) async throws -> DeviceRepositoryDeclarationResponse {
        declarationCalls.append(DeclarationCall(
            repositoryId: repositoryId,
            canonicalAlias: canonicalAlias,
            canonicalRepoPathHash: canonicalRepoPathHash,
            expectedRegistryRevision: expectedRegistryRevision,
            expectedLocationRevision: expectedLocationRevision,
        ))
        if let declarationError { throw declarationError }
        let resolvedRepositoryId = repositoryId ?? "repository-\(repositoryDiscoveryEntries.count + 1)"
        let locationRevision = (expectedLocationRevision ?? 0) + 1
        repositoryRegistryRevision = (expectedRegistryRevision ?? repositoryRegistryRevision) + 1
        let entry = Self.discoveryEntry(
            repositoryId: resolvedRepositoryId,
            alias: canonicalAlias,
            remote: normalizedRemoteIdentity,
            pathHash: canonicalRepoPathHash,
            locationRevision: locationRevision,
        )
        repositoryDiscoveryEntries.removeAll { $0.logicalRepositoryId == resolvedRepositoryId }
        repositoryDiscoveryEntries.append(entry)
        return DeviceRepositoryDeclarationResponse(
            workspaceId: workspaceId,
            membershipId: membershipId,
            deviceId: deviceId,
            logicalRepositoryId: resolvedRepositoryId,
            canonicalAlias: canonicalAlias,
            synonyms: synonyms,
            displayName: displayName,
            normalizedRemoteIdentity: normalizedRemoteIdentity,
            defaultBranch: defaultBranch,
            deviceRepositoryLocationId: entry.location.deviceRepositoryLocationId,
            deviceRepositoryObservedAt: entry.location.deviceRepositoryObservedAt,
            canonicalRepoPathHash: canonicalRepoPathHash,
            locationRevision: locationRevision,
            registryRevision: repositoryRegistryRevision,
        )
    }

    func attachInitialRepositoryLocation(accessToken: String, input: RepositoryDeclarationBody) async throws -> DeviceRepositoryDeclarationResponse {
        guard input.initialLocationOnly == true else { throw CloudDeviceClientError.invalidResponse }
        initialRepositoryLocationCount += 1
        initialRepositoryLocationInput = input
        return try await declareRepository(
            accessToken: accessToken, organizationId: input.organizationId, workspaceId: input.workspaceId,
            membershipId: input.membershipId, deviceId: input.deviceId, logicalKey: input.logicalKey,
            displayName: input.displayName, canonicalAlias: input.canonicalAlias, synonyms: input.synonyms,
            normalizedRemoteIdentity: input.normalizedRemoteIdentity, defaultBranch: input.defaultBranch,
            canonicalRepoPathHash: input.canonicalRepoPathHash, repositoryId: input.repositoryId,
            expectedRegistryRevision: input.expectedRegistryRevision, expectedLocationRevision: input.expectedLocationRevision,
        )
    }

    func discoverDeclaredRepositories(accessToken: String, workspaceId: String, deviceId: String) async throws -> DeviceRepositoryDiscoveryResponse {
        discoveryCount += 1
        if repositoryDiscoveryFailureCallNumbers.contains(discoveryCount) {
            throw CloudDeviceClientError.invalidResponse
        }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let issuedAtDate = Date()
        let issuedAt = formatter.string(from: issuedAtDate)
        let expiresAt = formatter.string(from: issuedAtDate.addingTimeInterval(299))
        let unsignedProjection = DeviceRepositoryDiscoveryProjection(
            projectionVersion: 1,
            workspaceId: workspaceId,
            deviceId: deviceId,
            membershipId: fixtureMembershipId,
            registryRevision: repositoryRegistryRevision,
            projectionDigest: "",
            issuedAt: issuedAt,
            expiresAt: expiresAt,
            repositories: repositoryDiscoveryEntries,
        )
        let projectionDigest = DesktopRepositoryDiscoveryValidator.projectionDigest(unsignedProjection)
        return DeviceRepositoryDiscoveryResponse(
            authority: DeviceRepositoryDiscoveryAuthority(
                authorityVersion: 1,
                authorityKind: "WORKSPACE_REPO_DISCOVERY",
                authorityId: "authority-1",
                workspaceId: workspaceId,
                deviceId: deviceId,
                membershipId: fixtureMembershipId,
                projectionDigest: projectionDigest,
                scope: ["repository:list", "repository:resolve"],
                authorityRevision: repositoryRegistryRevision,
                issuedAt: issuedAt,
                expiresAt: expiresAt,
            ),
            projection: DeviceRepositoryDiscoveryProjection(
                projectionVersion: 1,
                workspaceId: workspaceId,
                deviceId: deviceId,
                membershipId: fixtureMembershipId,
                registryRevision: repositoryRegistryRevision,
                projectionDigest: projectionDigest,
                issuedAt: issuedAt,
                expiresAt: expiresAt,
                repositories: repositoryDiscoveryEntries,
            ),
        )
    }

    func bindDeclaredRepository(accessToken: String, input: RepositoryBindingBody) async throws -> DeviceRepositoryBindingResponse {
        bindingCount += 1
        guard let repository = repositoryDiscoveryEntries.first(where: { $0.logicalRepositoryId == input.repositoryId }) else {
            throw DesktopIdentityLifecycleError.responseBindingMismatch
        }
        return DeviceRepositoryBindingResponse(
            authorityVersion: 1,
            authorityKind: "DEVICE_DECLARED_REPOSITORY",
            bindingId: "00000000-0000-4000-8000-000000000010",
            workspaceId: bindingResponseWorkspaceIdOverride ?? input.workspaceId,
            membershipId: input.membershipId,
            deviceId: input.deviceId,
            repositoryId: input.repositoryId,
            canonicalAlias: repository.canonicalAlias,
            locationRevision: bindingResponseLocationRevisionOverride ?? repository.location.locationRevision,
            registryRevision: bindingResponseRegistryRevisionOverride ?? repositoryRegistryRevision,
            authorityRevision: input.expectedAuthorityRevision + bindingResponseAuthorityRevisionOffset,
            issuedAt: "2026-08-09T00:00:00.000Z",
            expiresAt: "2099-08-09T00:10:00.000Z",
        )
    }

    func admitInitialGenesis(accessToken: String, input: InitialGenesisAdmissionInput) async throws -> GenesisAdmissionResponse {
        genesisCallCount += 1
        lastGenesisInput = input
        if let genesisError { throw genesisError }
        var object: [String: Any] = [
            "created": true,
            "genesisId": "00000000-0000-4000-8000-000000000011",
            "guardId": "00000000-0000-4000-8000-000000000012",
            "operationId": input.operationId,
            "organizationId": input.organizationId,
            "workspaceId": input.workspaceId,
            "repositoryId": input.repositoryId,
            "actorUserId": "00000000-0000-4000-8000-000000000013",
            "status": "ACTIVE",
            "goalId": "00000000-0000-4000-8000-000000000014",
            "goalVersionId": "00000000-0000-4000-8000-000000000015",
            "goalVersion": 1,
            "goalRepoBindingId": "00000000-0000-4000-8000-000000000016",
            "authorityRevision": input.expectedAuthorityRevision + 1,
            "requestDigest": String(repeating: "0", count: 64),
            "resultDigest": String(repeating: "1", count: 64),
            "auditDigest": String(repeating: "2", count: 64),
            "createdAt": "2026-09-05T00:00:02.000Z",
        ]
        if input.linkReadyIntent == true { object["goalContractDigest"] = String(repeating: "d", count: 64) }
        let response = try JSONDecoder().decode(
            GenesisAdmissionResponse.self,
            from: JSONSerialization.data(withJSONObject: object),
        )
        if input.linkReadyIntent == true {
            object["created"] = false
            genesisReceiptForResume = try JSONDecoder().decode(GenesisAdmissionResponse.self, from: JSONSerialization.data(withJSONObject: object))
        }
        return response
    }

    func sendHeartbeat(deviceId: String, organizationId: String, issuedAt: String, nonce: String, status: String, runtimeVersion: String) async throws -> HeartbeatResponse {
        heartbeatCount += 1
        if let heartbeatError { throw heartbeatError }
        return HeartbeatResponse(deviceId: deviceId, receivedAt: Date().timeIntervalSince1970)
    }

    func closeControlSession(accessToken: String, sessionId: String) async throws {}
}

private final class MockLifecycleCandidateVerifierCloud: MockLifecycleCloud, DesktopCandidateVerifierCloudAPI, DesktopCandidateIntegrityEvidenceCloudAPI, @unchecked Sendable {
    var candidateReadCount = 0
    var candidateReadback: CandidateVerifierCloudAuthorityV1?
    var onCandidateRead: (@MainActor @Sendable () -> Void)?

    func setCandidateReadback(context: DesktopVerifiedTerminalExecutionContext, repository: RepoRoot, integrity: Bool = false) throws {
        var object: [String: Any] = ["schemaVersion": 1, "organizationId": context.organizationId, "workspaceId": context.workspaceId,
            "sessionId": context.sessionId, "membershipId": context.membershipId, "deviceId": context.deviceId,
            "goalId": context.goalId, "goalVersionId": context.goalVersionId, "repositoryId": context.repositoryId, "repositoryBindingId": context.repositoryBindingId,
            "authorityRevision": context.authorityRevision, "canonicalRemoteIdentity": repository.normalizedRemoteIdentity!, "branch": repository.defaultBranch!,
            "baselineCommit": context.expectedHead, "jobId": context.engineeringExecutionJobId, "executionRunId": context.executionRunId,
            "writerLeaseId": context.writerLeaseId, "writerEpoch": context.writerEpoch, "writerFencingToken": context.writerFencingToken,
            "allowedRelativePaths": ["README.md"],
            "terminalProofDigest": context.terminalProofDigest, "changedPathsDigest": context.changedPathsDigest,
            "candidateContentDigest": context.candidateContentDigest!, "contractDigest": String(repeating: "d", count: 64), "contractSchemaVersion": 1, "verificationCriteria": []]
        if integrity {
            object["contractSchemaVersion"] = 2
            object["proofObligationBindings"] = [["obligationId": "candidate-obligation", "claimId": "candidate-claim", "semanticScope": "CANDIDATE_INTEGRITY_V1"]]
            object["verificationCriteria"] = [["criterionId": "candidate-obligation", "description": "candidate integrity only", "required": true, "verification": ["verifierId": RegisteredVerifierV1.qemuReadonlyCandidateId, "verifierVersion": RegisteredVerifierV1.version, "verifierPolicyVersion": RegisteredVerifierV1.policyVersion, "typedParameters": ["timeoutMs": 2_000], "expectedResult": ["status": "PASS"], "freeFormCommand": false]]]
        }
        candidateReadback = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
    }

    var proofPrepareCount = 0
    var proofSubmitBodies: [Data] = []
    var failFirstProofPost = false
    var onProofPrepared: (@MainActor @Sendable () -> Void)?
    func prepareCandidateIntegrityEvidence(facts: CandidateIntegrityEvidenceFactsV1) async throws -> PreparedCandidateIntegrityEvidenceRequestV1 {
        proofPrepareCount += 1
        let signature = Data(repeating: 0, count: 64).base64EncodedString().replacingOccurrences(of: "=", with: "")
        let envelope = CandidateIntegrityEvidenceEnvelopeV1(schemaVersion: 1, purpose: CandidateIntegrityEvidenceFactsV1.purpose, facts: facts, signature: signature)
        let request = PreparedCandidateIntegrityEvidenceRequestV1(envelope: envelope, encodedBody: try JSONEncoder().encode(envelope))
        await onProofPrepared?()
        return request
    }
    func submitCandidateIntegrityEvidence(request: PreparedCandidateIntegrityEvidenceRequestV1) async throws -> CandidateIntegrityEvidenceCloudReceiptV1 {
        proofSubmitBodies.append(request.encodedBody)
        if failFirstProofPost && proofSubmitBodies.count == 1 { throw CloudDeviceClientError.rejected(503) }
        let facts = request.envelope.facts
        let object: [String: Any] = ["schemaVersion": 1, "purpose": CandidateIntegrityEvidenceFactsV1.purpose, "evidenceClass": "CANDIDATE_INTEGRITY", "producerId": "planloop.cloud.candidate-integrity.v1", "requestId": facts.requestId, "requestDigest": facts.requestDigest!, "evidenceId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "verificationId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "graphClaimId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc", "obligationId": facts.obligationId, "claimId": facts.claimId, "candidateContentDigest": facts.candidateContentDigest, "approvalDigest": String(repeating: "7", count: 64), "observedAt": facts.issuedAt, "freshnessExpiresAt": CandidateIntegrityEvidenceFactsV1.timestamp(CandidateIntegrityEvidenceFactsV1.date(facts.completedAt)!.addingTimeInterval(300))]
        return try JSONDecoder().decode(CandidateIntegrityEvidenceCloudReceiptV1.self, from: JSONSerialization.data(withJSONObject: object))
    }

    func fetchCandidateVerifierAuthority(capability: DesktopReadonlyCapabilityGrant, jobId: String, executionRunId: String) async throws -> CandidateVerifierCloudAuthorityV1 {
        candidateReadCount += 1
        await onCandidateRead?()
        guard let candidateReadback, candidateReadback.sessionId == capability.sessionId,
              candidateReadback.jobId == jobId, candidateReadback.executionRunId == executionRunId else { throw CloudDeviceClientError.invalidResponse }
        return candidateReadback
    }
}

private final class MockLifecycleCloudWithProviderAdoption: MockLifecycleCloud, DesktopProviderGoalAdoptionCloudAPI, DesktopProviderGoalAttestationCloudAPI, @unchecked Sendable {
    var adoptionError: Error?
    var adoptionInputs: [InitialProviderGoalAdoptionInput] = []
    var renewedAttestation: ProviderGoalBindingAttestationWire?
    var renewalCount = 0

    func attestBoundProviderGoal(accessToken: String, workspaceId: String, sessionId: String, deviceId: String,
                                 readback: DesktopCodexGoalReadback) async throws -> ProviderGoalBindingAttestationWire {
        renewalCount += 1
        let attestation = try #require(renewedAttestation)
        #expect(attestation.workspaceId == workspaceId)
        #expect(attestation.sessionId == sessionId)
        #expect(attestation.deviceId == deviceId)
        #expect(readback.matchesActiveProviderGoal(attestation.providerGoalId))
        #expect(readback.providerThreadId == attestation.providerThreadId)
        return attestation
    }

    func adoptInitialProviderGoal(accessToken: String, input: InitialProviderGoalAdoptionInput) async throws -> ProviderGoalAdoptionResponse {
        adoptionInputs.append(input)
        if let adoptionError { throw adoptionError }
        let binding = "00000000-0000-4000-8000-000000000041"
        let threadBinding = "00000000-0000-4000-8000-000000000042"
        let revision = input.expectedAuthorityRevision + 1
        let attestation: [String: Any] = [
            "attestationId": "00000000-0000-4000-8000-000000000043", "organizationId": input.organizationId,
            "workspaceId": input.workspaceId, "goalId": input.goalId, "goalRepoBindingId": binding,
            "providerThreadBindingId": threadBinding, "sessionId": input.sessionId, "deviceId": input.deviceId,
            "membershipId": input.membershipId, "repositoryId": input.repositoryId, "goalVersionId": input.goalVersionId,
            "goalVersion": input.goalVersion, "goalContractDigest": input.goalContractDigest, "providerGoalId": input.providerGoalId,
            "providerThreadId": input.providerThreadId, "objective": input.providerObjective, "observedState": "ACTIVE",
            "observedAt": input.providerObservedAt, "expiresAt": "2099-09-05T00:10:00.000Z",
            "providerEvidenceDigest": input.providerEvidenceDigest, "canonicalRemoteIdentity": input.canonicalRemoteIdentity,
            "branch": input.branch, "inheritedHead": input.inheritedHead, "inheritedStatusDigest": input.inheritedStatusDigest,
            "authorityRevision": revision, "deviceRepositoryLocationId": "00000000-0000-4000-8000-000000000005",
            "deviceRepositoryLocationRevision": 1, "deviceRepositoryPathDigest": String(repeating: "a", count: 64),
            "deviceRepositoryObservedAt": "2026-08-09T00:00:00.000Z", "provenanceKind": "DEVICE_ATTESTED_PROVIDER_OBSERVATION",
            "proofRequestId": input.attestationRequestId, "proofIssuedAt": input.attestationIssuedAt,
            "deviceProofDigest": String(repeating: "e", count: 64), "attestedByUserId": "00000000-0000-4000-8000-000000000013",
            "createdAt": input.attestationIssuedAt,
        ]
        let response: [String: Any] = [
            "classification": "PROVIDER_GOAL_GENERIC_ADOPTED", "goalId": input.goalId, "goalVersionId": input.goalVersionId,
            "goalVersion": input.goalVersion, "predecessorGoalRepoBindingId": input.goalRepoBindingId,
            "goalRepoBindingId": binding, "providerThreadBindingId": threadBinding, "sessionId": input.sessionId,
            "providerGoalId": input.providerGoalId, "providerThreadId": input.providerThreadId, "authorityRevision": revision,
            "attestation": ["classification": "VALID", "continueSameGoal": true, "attestation": attestation],
        ]
        return try JSONDecoder().decode(ProviderGoalAdoptionResponse.self, from: JSONSerialization.data(withJSONObject: response))
    }
}

private final class MockLifecycleCloudWithManagedTransportBootstrap: MockLifecycleCloud, DesktopManagedTransportBootstrapCloudAPI, @unchecked Sendable {
    var managedTransportBootstrapRequestCount = 0
    var managedTransportBootstrapError: Error?

    func requestManagedTransportBootstrap(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        sessionId: String,
        endpointIdentity: String,
    ) async throws -> ManagedTransportBootstrapResponse {
        managedTransportBootstrapRequestCount += 1
        if let managedTransportBootstrapError { throw managedTransportBootstrapError }
        let now = Date()
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let payload: [String: Any] = [
            "kind": "planloop.managed-transport-bootstrap",
            "version": 1,
            "transport": "cloudflared",
            "bootstrapId": UUID().uuidString,
            "organizationId": organizationId,
            "deviceId": deviceId,
            "workspaceId": workspaceId,
            "membershipId": membershipId,
            "sessionId": sessionId,
            "endpointIdentity": endpointIdentity,
            "tunnelHostname": "pl-isolated.mcp.foodiebro.tech",
            "token": String(repeating: "A", count: 40),
            "issuedAt": formatter.string(from: now.addingTimeInterval(-1)),
            "expiresAt": formatter.string(from: now.addingTimeInterval(90)),
            "oneShot": true,
        ]
        return try JSONDecoder().decode(
            ManagedTransportBootstrapResponse.self,
            from: JSONSerialization.data(withJSONObject: payload),
        )
    }
}

private enum MockAdmissionError: Error { case stoppedBeforeSubmit }

private final class MockLifecycleCloudWithExecutionJobs: MockLifecycleCloud, DesktopEngineeringExecutionJobCloudAPI, DesktopExecutionAdmissionCloudAPI, DesktopTrustedExecutionIntentCloudAPI, DesktopDispatchedRunReconciliationCloudAPI, @unchecked Sendable {
    var dispatchedRunReadback: DesktopDispatchedRunReconciliationReadback?
    var dispatchedRunRequestCount = 0

    func fetchDispatchedRunReconciliation(
        accessToken: String, workspaceId: String, sessionId: String, jobId: String, executionRunId: String,
    ) async throws -> DesktopDispatchedRunReconciliationReadback {
        dispatchedRunRequestCount += 1
        guard let dispatchedRunReadback else { throw CloudDeviceClientError.invalidResponse }
        return dispatchedRunReadback
    }

    var engineeringJobClaimRequestCount = 0
    var engineeringJobClaim: EngineeringExecutionJobClaim?
    var preparedAdmissionIntentIds: [String] = []
    var allowAdmissionPrepare = false
    var submittedAdmissionBodies: [Data] = []
    var submittedAdmissionReadback: ExecutionAdmissionCloudReadback?
    var trustedIntentRequestIds: [String] = []
    var trustedIntentRequestedPaths: [[String]] = []
    var writerLeaseReleaseReadback: DesktopWriterLeaseCustodyReadback?
    var writerLeaseReleaseError: Error?
    var writerLeaseReleaseGoalId: String?
    var writerLeaseReleaseJobId: String?
    var writerLeaseReleaseExecutionRunId: String?
    var terminalJobResultReadback: EngineeringExecutionJobResultReadback?
    var terminalJobResultError: Error?
    var terminalJobResultRequestCount = 0
    var terminalReleaseCallCount = 0
    var terminalJobResultAccessToken: String?
    var terminalJobResultWorkspaceId: String?
    var terminalJobResultDeviceId: String?
    var terminalJobResultJobId: String?
    var terminalJobResultRunId: String?
    var terminalJobResultStatus: String?
    var pmAcceptanceReadback: EngineeringExecutionPmAcceptanceReadback?
    var pmAcceptanceReadbackError: Error?
    var pmAcceptanceReadbackRequestCount = 0
    var pmAcceptanceWorkspaceId: String?
    var pmAcceptanceJobId: String?
    var pmAcceptanceRunId: String?
    var acceptedEscrowAuthorityReadback: AcceptedCandidateEscrowAuthorityReadback?
    var acceptedEscrowComposeError: Error?
    var acceptedEscrowReadbackError: Error?
    var acceptedEscrowComposeRequestCount = 0
    var acceptedEscrowReadbackRequestCount = 0
    var acceptedEscrowWorkspaceId: String?
    var acceptedEscrowJobId: String?
    var acceptedEscrowRunId: String?
    var acceptedEscrowTerminalProofDigest: String?
    var acceptedEscrowChangedPaths: [String]?
    var acceptedEscrowFiles: [AcceptedCandidateEscrowFileIdentityV1]?
    var acceptedEscrowIdempotencyKey: String?
    var custodyCloudClient: CloudDeviceClient?
    var externalAdmissionReadbackRequestCount = 0
    var externalAdmissionWorkspaceId: String?
    var externalAdmissionJobId: String?
    var externalAdmissionRunId: String?
    var externalAdmissionAcceptedAuthorityId: String?
    var externalAdmissionTerminalProofDigest: String?
    var externalAdmissionAccessToken: String?
    var externalAdmissionReadbackDelayNanoseconds: UInt64 = 0
    var custodyPrepareRequestCount = 0
    var custodySubmitRequestCount = 0

    override func releaseWriterLease(
        accessToken: String,
        workspaceId: String,
        goalId: String,
        jobId: String,
        executionRunId: String,
        repositoryBindingId: String,
        leaseId: String,
        expectedEpoch: Int,
        expectedFencingToken: Int,
        expectedLeaseDigest: String,
        terminalProofDigest: String,
        candidateContentDigest: String?,
        canonicalHead: String,
        changedPathsDigest: String,
        executionStatus: String?,
        testSummary: String?,
        buildSummary: String?,
        integrationCustodyRevision: Int,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        terminalReleaseCallCount += 1
        terminalOperationOrder.append("writerLease.release")
        writerLeaseReleaseGoalId = goalId
        writerLeaseReleaseJobId = jobId
        writerLeaseReleaseExecutionRunId = executionRunId
        if let writerLeaseReleaseError { throw writerLeaseReleaseError }
        guard let writerLeaseReleaseReadback else { throw CloudDeviceClientError.invalidResponse }
        return writerLeaseReleaseReadback
    }

    func claimPendingEngineeringExecutionJob(
        accessToken: String,
        workspaceId: String,
        sessionId: String,
        deviceId: String,
    ) async throws -> EngineeringExecutionJobClaim? {
        engineeringJobClaimRequestCount += 1
        return engineeringJobClaim
    }

    func prepareExecutionAdmission(
        organizationId: String, workspaceId: String, sessionId: String, intentId: String, deviceId: String,
        currentBranch: String, currentHead: String, currentStatusDigest: String, v2Context: EngineeringWorkStatusV2Context,
    ) async throws -> PreparedExecutionAdmissionRequest {
        preparedAdmissionIntentIds.append(intentId)
        guard allowAdmissionPrepare else { throw MockAdmissionError.stoppedBeforeSubmit }
        return PreparedExecutionAdmissionRequest(
            requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            encodedBody: Data(intentId.utf8),
            deviceId: deviceId,
            repositoryBindingId: v2Context.goalRepoBindingId,
            expectedHead: currentHead,
            repositoryObservation: DesktopExecutionAdmissionRepositoryObservation(
                branch: currentBranch, head: currentHead, statusDigest: currentStatusDigest,
                worktreeIdentity: ExecutionAdmissionObservationV1WorktreeIdentity(
                    pathDigest: v2Context.worktreeIdentity.pathDigest,
                    device: v2Context.worktreeIdentity.device,
                    inode: v2Context.worktreeIdentity.inode,
                    locationRevision: v2Context.worktreeIdentity.locationRevision,
                ),
            ),
        )
    }

    func submitExecutionAdmission(
        accessToken: String, preparedRequest: PreparedExecutionAdmissionRequest,
    ) async throws -> ExecutionAdmissionCloudReadback {
        submittedAdmissionBodies.append(preparedRequest.encodedBody)
        if let submittedAdmissionReadback { return submittedAdmissionReadback }
        throw URLError(.timedOut)
    }

    func fetchTrustedExecutionIntent(
        accessToken: String, requestId: String, requestedPaths: [String],
    ) async throws -> DesktopTrustedExecutionIntentReadback {
        trustedIntentRequestIds.append(requestId)
        trustedIntentRequestedPaths.append(requestedPaths)
        throw CloudDeviceClientError.invalidResponse
    }

    func persistEngineeringExecutionJobResult(
        accessToken: String,
        jobId: String,
        workspaceId: String,
        deviceId: String,
        repositoryBindingId: String,
        executionRunId: String,
        writerLeaseId: String,
        status: String,
        finalHead: String,
        changedPathsDigest: String,
        terminalProofDigest: String,
        candidateContentDigest: String?,
        testSummary: String?,
        buildSummary: String?,
        failureReason: String?,
        workspaceObservation: DesktopExecutionOwnerProtocolV2.WorkspaceObservation?,
    ) async throws -> EngineeringExecutionJobResultReadback {
        terminalJobResultRequestCount += 1
        terminalOperationOrder.append("engineeringExecutionJob.persistResult")
        terminalJobResultAccessToken = accessToken
        terminalJobResultWorkspaceId = workspaceId
        terminalJobResultDeviceId = deviceId
        terminalJobResultJobId = jobId
        terminalJobResultRunId = executionRunId
        terminalJobResultStatus = status
        if let terminalJobResultError { throw terminalJobResultError }
        guard let terminalJobResultReadback else { throw CloudDeviceClientError.invalidResponse }
        return terminalJobResultReadback
    }

    func fetchEngineeringExecutionPmAcceptance(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> EngineeringExecutionPmAcceptanceReadback? {
        pmAcceptanceReadbackRequestCount += 1
        pmAcceptanceWorkspaceId = workspaceId
        pmAcceptanceJobId = jobId
        pmAcceptanceRunId = executionRunId
        if let pmAcceptanceReadbackError { throw pmAcceptanceReadbackError }
        return pmAcceptanceReadback
    }

    func composeAcceptedCandidateEscrowAuthority(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
        terminalProofDigest: String,
        changedPaths: [String],
        files: [AcceptedCandidateEscrowFileIdentityV1],
        idempotencyKey: String,
    ) async throws -> AcceptedCandidateEscrowAuthorityReadback {
        acceptedEscrowComposeRequestCount += 1
        acceptedEscrowWorkspaceId = workspaceId
        acceptedEscrowJobId = jobId
        acceptedEscrowRunId = executionRunId
        acceptedEscrowTerminalProofDigest = terminalProofDigest
        acceptedEscrowChangedPaths = changedPaths
        acceptedEscrowFiles = files
        acceptedEscrowIdempotencyKey = idempotencyKey
        if let acceptedEscrowComposeError { throw acceptedEscrowComposeError }
        guard let acceptedEscrowAuthorityReadback else { throw CloudDeviceClientError.invalidResponse }
        return acceptedEscrowAuthorityReadback
    }

    func fetchAcceptedCandidateEscrowAuthority(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
    ) async throws -> AcceptedCandidateEscrowAuthorityReadback? {
        acceptedEscrowReadbackRequestCount += 1
        if let acceptedEscrowReadbackError { throw acceptedEscrowReadbackError }
        guard acceptedEscrowWorkspaceId == workspaceId,
              acceptedEscrowJobId == jobId,
              acceptedEscrowRunId == executionRunId else {
            throw CloudDeviceClientError.invalidResponse
        }
        return acceptedEscrowAuthorityReadback
    }

    func fetchExternalDurableEscrowAdmission(
        accessToken: String,
        workspaceId: String,
        jobId: String,
        executionRunId: String,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback,
        terminalContext: DesktopVerifiedTerminalExecutionContext,
    ) async throws -> CloudVerifiedExternalDurableEscrowAdmissionV1? {
        externalAdmissionReadbackRequestCount += 1
        externalAdmissionWorkspaceId = workspaceId
        externalAdmissionJobId = jobId
        externalAdmissionRunId = executionRunId
        externalAdmissionAcceptedAuthorityId = acceptedAuthority.id
        externalAdmissionTerminalProofDigest = terminalContext.terminalProofDigest
        externalAdmissionAccessToken = accessToken
        if externalAdmissionReadbackDelayNanoseconds > 0 {
            try await Task.sleep(nanoseconds: externalAdmissionReadbackDelayNanoseconds)
            return nil
        }
        guard let custodyCloudClient else { throw CloudDeviceClientError.invalidResponse }
        return try await custodyCloudClient.fetchExternalDurableEscrowAdmission(
            accessToken: accessToken,
            workspaceId: workspaceId,
            jobId: jobId,
            executionRunId: executionRunId,
            acceptedAuthority: acceptedAuthority,
            terminalContext: terminalContext,
        )
    }

    func prepareGoalGitCustodyObservation(
        facts: GoalGitCustodyObservationV1Facts,
        acceptedAuthority: AcceptedCandidateEscrowAuthorityReadback?,
        externalDurableAdmission: CloudVerifiedExternalDurableEscrowAdmissionV1?,
        terminalContext: DesktopVerifiedTerminalExecutionContext?,
    ) async throws -> PreparedGoalGitCustodyObservationRequest {
        custodyPrepareRequestCount += 1
        guard let custodyCloudClient else { throw CloudDeviceClientError.invalidResponse }
        return try await custodyCloudClient.prepareGoalGitCustodyObservation(
            facts: facts,
            acceptedAuthority: acceptedAuthority,
            externalDurableAdmission: externalDurableAdmission,
            terminalContext: terminalContext,
        )
    }

    func submitGoalGitCustodyObservation(
        _ preparedRequest: PreparedGoalGitCustodyObservationRequest,
    ) async throws -> GoalGitCustodyObservationCloudReadback {
        custodySubmitRequestCount += 1
        guard let custodyCloudClient else { throw CloudDeviceClientError.invalidResponse }
        return try await custodyCloudClient.submitGoalGitCustodyObservation(preparedRequest)
    }
}

private final class MockLifecycleCloudWithoutDesktopLease: DesktopIdentityCloudAPI, @unchecked Sendable {
    private let base = MockLifecycleCloud()

    func discoverPlanLoopHumanAuth() async throws -> OAuthProviderMetadata {
        try await base.discoverPlanLoopHumanAuth()
    }

    func requestEnrollmentChallenge(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> EnrollmentChallengeResponse {
        try await base.requestEnrollmentChallenge(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        )
    }

    func enroll(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
    ) async throws -> EnrollmentResponse {
        try await base.enroll(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            idempotencyKey: idempotencyKey,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
    }

    func enrollmentStatus(accessToken: String, requestId: String) async throws -> EnrollmentStatusResponse {
        try await base.enrollmentStatus(accessToken: accessToken, requestId: requestId)
    }

    func approveEnrollment(accessToken: String, requestId: String) async throws -> EnrollmentApprovalResponse {
        try await base.approveEnrollment(accessToken: accessToken, requestId: requestId)
    }

    func createControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
    ) async throws -> ControlSessionResponse {
        try await base.createControlSession(
            accessToken: accessToken,
            deviceId: deviceId,
            workspaceId: workspaceId,
            projectRef: projectRef,
        )
    }

    func registerEndpoint(
        accessToken: String,
        deviceId: String,
        endpointIdentity: String,
    ) async throws -> EndpointRegistrationResponse {
        try await base.registerEndpoint(
            accessToken: accessToken,
            deviceId: deviceId,
            endpointIdentity: endpointIdentity,
        )
    }

    func sendHeartbeat(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
    ) async throws -> HeartbeatResponse {
        try await base.sendHeartbeat(
            deviceId: deviceId,
            organizationId: organizationId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
        )
    }

    func closeControlSession(accessToken: String, sessionId: String) async throws {
        try await base.closeControlSession(accessToken: accessToken, sessionId: sessionId)
    }
}

private final class MockLifecycleCloudWithoutRepositoryDiscovery: DesktopIdentityCloudAPI, DesktopLeaseCloudAPI, @unchecked Sendable {
    private let base = MockLifecycleCloud()

    var leaseAcquireCount: Int { base.leaseAcquireCount }
    var leaseReleaseCount: Int { base.leaseReleaseCount }
    var endpointRegistrationCount: Int { base.endpointRegistrationCount }
    var declarationCallCount: Int { base.declarationCalls.count }
    var bindingCount: Int { base.bindingCount }

    func discoverPlanLoopHumanAuth() async throws -> OAuthProviderMetadata {
        try await base.discoverPlanLoopHumanAuth()
    }

    func requestEnrollmentChallenge(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> EnrollmentChallengeResponse {
        try await base.requestEnrollmentChallenge(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        )
    }

    func enroll(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
        idempotencyKey: String,
        challengeId: String,
        nonce: String,
        issuedAt: String,
    ) async throws -> EnrollmentResponse {
        try await base.enroll(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
            idempotencyKey: idempotencyKey,
            challengeId: challengeId,
            nonce: nonce,
            issuedAt: issuedAt,
        )
    }

    func enrollmentStatus(accessToken: String, requestId: String) async throws -> EnrollmentStatusResponse {
        try await base.enrollmentStatus(accessToken: accessToken, requestId: requestId)
    }

    func approveEnrollment(accessToken: String, requestId: String) async throws -> EnrollmentApprovalResponse {
        try await base.approveEnrollment(accessToken: accessToken, requestId: requestId)
    }

    func createControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
    ) async throws -> ControlSessionResponse {
        try await base.createControlSession(
            accessToken: accessToken,
            deviceId: deviceId,
            workspaceId: workspaceId,
            projectRef: projectRef,
        )
    }

    func registerEndpoint(
        accessToken: String,
        deviceId: String,
        endpointIdentity: String,
    ) async throws -> EndpointRegistrationResponse {
        try await base.registerEndpoint(
            accessToken: accessToken,
            deviceId: deviceId,
            endpointIdentity: endpointIdentity,
        )
    }

    func sendHeartbeat(
        deviceId: String,
        organizationId: String,
        issuedAt: String,
        nonce: String,
        status: String,
        runtimeVersion: String,
    ) async throws -> HeartbeatResponse {
        try await base.sendHeartbeat(
            deviceId: deviceId,
            organizationId: organizationId,
            issuedAt: issuedAt,
            nonce: nonce,
            status: status,
            runtimeVersion: runtimeVersion,
        )
    }

    func closeControlSession(accessToken: String, sessionId: String) async throws {
        try await base.closeControlSession(accessToken: accessToken, sessionId: sessionId)
    }

    func acquireDesktopLease(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws -> DesktopLeaseResponse {
        try await base.acquireDesktopLease(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        )
    }

    func releaseDesktopLease(
        accessToken: String,
        deviceId: String,
        organizationId: String,
        workspaceId: String,
        membershipId: String,
    ) async throws {
        try await base.releaseDesktopLease(
            accessToken: accessToken,
            deviceId: deviceId,
            organizationId: organizationId,
            workspaceId: workspaceId,
            membershipId: membershipId,
        )
    }
}

@MainActor
private final class MockManagedRuntimeStore: ManagedMCPRuntimeConfigurationStoring {
    var materializationCount = 0
    var lastActiveGoalRef: String?
    var lastRepositoryBindingCount = 0
    var lastProvider: OAuthProviderMetadata?

    func loadOrCreateEndpointIdentity() throws -> String { "endpoint_identity_123456" }

    func materialize(
        configuration: DesktopConfiguration,
        deviceId: String,
        workspaceId: String,
        repositoryId: String?,
        activeGoalRef: String?,
        authorityRevision: Int,
        repositoryBindings: [ManagedMCPRepositoryBinding],
        provider: OAuthProviderMetadata?,
        capabilityPolicyV2: CapabilityPolicyV2Snapshot?,
        now: Date,
    ) throws -> ManagedMCPRuntimeConfiguration {
        materializationCount += 1
        lastActiveGoalRef = activeGoalRef
        lastRepositoryBindingCount = repositoryBindings.count
        lastProvider = provider
        return ManagedMCPRuntimeConfiguration(
            endpointIdentity: "endpoint_identity_123456",
            endpointIdentityURL: URL(fileURLWithPath: "/tmp/endpoint-identity"),
            mappingsURL: URL(fileURLWithPath: "/tmp/device-repo-mappings.json"),
            approvalsURL: URL(fileURLWithPath: "/tmp/local-root-approvals.json"),
            descriptorURL: URL(fileURLWithPath: "/tmp/managed-mcp-runtime.json"),
            rootAlias: "planloop",
            rootPath: "/tmp/PlanLoop",
            port: DesktopConfiguration.managedMCPPort,
            controlPlaneURL: URL(string: "https://cloud.example")!,
            pluginAuthMode: "human_bearer",
            pluginPublicOrigin: "https://\(configuration.tunnelHostname)",
            pluginOAuthIssuer: provider?.authorizationIssuer ?? "https://accounts.example.com",
            pluginOAuthScopes: provider?.scopes ?? ["openid", "profile"],
        )
    }
}

private final class LockedAuthorityCollector: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: [DesktopIdentityAuthority?] = []

    func append(_ value: DesktopIdentityAuthority?) {
        lock.lock()
        stored.append(value)
        lock.unlock()
    }

    var values: [DesktopIdentityAuthority?] {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }
}

private final class MockLifecycleOAuth: DesktopOAuthAPI, @unchecked Sendable {
    var authorizeCount = 0
    var refreshCount = 0
    var refreshError: Error?

    func authorize(state: String) async throws -> (code: String, verifier: String) {
        authorizeCount += 1
        return ("code-1", "verifier-1")
    }

    func exchangeCode(_ code: String, verifier: String) async throws -> OAuthTokens {
        OAuthTokens(accessToken: "access-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: "refresh-token")
    }

    func refreshAccessToken(_ refreshToken: String) async throws -> OAuthTokens {
        refreshCount += 1
        if let refreshError { throw refreshError }
        return OAuthTokens(accessToken: "refreshed-access-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: refreshToken)
    }
}

private final class LifecycleCustodyTestIdentity: DesktopDeviceIdentity, @unchecked Sendable {
    private let lock = NSLock()
    private var storedSignCallCount = 0

    var signCallCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return storedSignCallCount
    }

    func publicKeyPEM() throws -> String { "test-custody-public-key" }

    func sign(_ data: Data) throws -> String {
        lock.lock()
        storedSignCallCount += 1
        lock.unlock()
        return String(repeating: "A", count: 86)
    }

    func deviceId() throws -> String { MockLifecycleCloud.device }

    func enrollmentIdempotencyKey(membershipId: String) throws -> String {
        "custody-test-\(membershipId)"
    }
}

private final class LifecycleCustodyURLProtocol: URLProtocol {
    private static let lock = NSLock()
    private struct ResponseState {
        var statusCode: Int
        var payload: Data
        var sequence: [(Int, Data)]
    }

    nonisolated(unsafe) private static var responsesByHost: [String: ResponseState] = [:]
    nonisolated(unsafe) private static var requestsByHost: [String: [URLRequest]] = [:]
    nonisolated(unsafe) private static var requestBodiesByHost: [String: [Data?]] = [:]

    static func requests(for host: String) -> [URLRequest] {
        lock.lock()
        defer { lock.unlock() }
        return requestsByHost[host] ?? []
    }

    static func requestBodies(for host: String) -> [Data?] {
        lock.lock()
        defer { lock.unlock() }
        return requestBodiesByHost[host] ?? []
    }

    static func reset(host: String, statusCode: Int, payload: Data) {
        lock.lock()
        responsesByHost[host] = ResponseState(statusCode: statusCode, payload: payload, sequence: [])
        requestsByHost[host] = []
        requestBodiesByHost[host] = []
        lock.unlock()
    }

    static func resetSequence(host: String, _ responses: [(Int, Data)]) {
        lock.lock()
        responsesByHost[host] = ResponseState(statusCode: 200, payload: Data("{}".utf8), sequence: responses)
        requestsByHost[host] = []
        requestBodiesByHost[host] = []
        lock.unlock()
    }

    static func updateResponse(host: String, statusCode: Int, payload: Data) {
        lock.lock()
        responsesByHost[host] = ResponseState(statusCode: statusCode, payload: payload, sequence: [])
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let requestBody = Self.bodyData(for: request)
        Self.lock.lock()
        let host = request.url?.host ?? ""
        Self.requestsByHost[host, default: []].append(request)
        Self.requestBodiesByHost[host, default: []].append(requestBody)
        var state = Self.responsesByHost[host]
            ?? ResponseState(statusCode: 500, payload: Data("{}".utf8), sequence: [])
        let responseTuple: (Int, Data)
        if state.sequence.isEmpty {
            responseTuple = (state.statusCode, state.payload)
        } else {
            responseTuple = state.sequence.removeFirst()
            Self.responsesByHost[host] = state
        }
        Self.lock.unlock()

        guard let url = request.url,
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: responseTuple.0,
                  httpVersion: nil,
                  headerFields: ["Content-Type": "application/json"],
              ) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: responseTuple.1)
        client?.urlProtocolDidFinishLoading(self)
    }

    private static func bodyData(for request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 8_192)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { break }
            data.append(contentsOf: buffer[..<count])
        }
        return data
    }

    override func stopLoading() {}
}

private final class BoundMemoryOAuthTokenStore: AsyncDesktopBoundOAuthCredentialPersistence, @unchecked Sendable {
    var boundValue: StoredOAuthCredential?
    var syncBoundSaveCount = 0
    var asyncBoundSaveCount = 0

    func saveBound(_ credential: StoredOAuthCredential) throws {
        syncBoundSaveCount += 1
        boundValue = credential
    }

    func readBound() throws -> StoredOAuthCredential? { boundValue }
    func deleteBound() throws { boundValue = nil }

    func saveBoundAsync(_ credential: StoredOAuthCredential) async throws {
        asyncBoundSaveCount += 1
        boundValue = credential
    }

    func readBoundAsync() async throws -> StoredOAuthCredential? { boundValue }
}

private struct FixedV4LifecycleIdentity: DesktopDeviceIdentity {
    static let device = "40000000-0000-4000-8000-000000000004"
    var id = Self.device

    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { "signature" }
    func deviceId() throws -> String { id }
    func enrollmentIdempotencyKey(membershipId: String) throws -> String { "idempotency-v4" }
}

private struct FixedLifecycleIdentity: DesktopDeviceIdentity {
    static let device = "00000000-0000-0000-0000-000000000007"
    var id = Self.device

    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { "signature" }
    func deviceId() throws -> String { id }
    func enrollmentIdempotencyKey(membershipId: String) throws -> String { "idempotency-1" }
}

private final class AsyncLifecycleIdentity: AsyncDesktopDeviceIdentity, @unchecked Sendable {
    static let device = FixedLifecycleIdentity.device
    var syncDeviceIdCount = 0
    var syncIdempotencyCount = 0
    var asyncDeviceIdCount = 0
    var asyncIdempotencyCount = 0

    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { "signature" }
    func deviceId() throws -> String {
        syncDeviceIdCount += 1
        return Self.device
    }
    func enrollmentIdempotencyKey(membershipId: String) throws -> String {
        syncIdempotencyCount += 1
        return "idempotency-sync"
    }

    func publicKeyPEMAsync() async throws -> String { "test-public-key" }
    func signAsync(_ data: Data) async throws -> String { "signature" }
    func deviceIdAsync() async throws -> String {
        asyncDeviceIdCount += 1
        return Self.device
    }
    func enrollmentIdempotencyKeyAsync(membershipId: String) async throws -> String {
        asyncIdempotencyCount += 1
        return "idempotency-async"
    }
}
