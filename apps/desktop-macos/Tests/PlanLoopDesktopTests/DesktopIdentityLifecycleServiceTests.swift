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
    func writerLeaseRenewalRefreshesBoundProviderAttestationBeforeCloudRenewal() async throws {
        let cloud = MockLifecycleCloudWithProviderAdoption()
        let rootURL = try temporaryRepositoryDirectory()
        defer { try? FileManager.default.removeItem(at: rootURL) }
        let remote = "https://github.com/example/planloop"
        let repositoryId = "10000000-0000-4000-8000-000000000027"
        let goalId = "10000000-0000-4000-8000-000000000021"
        let goalVersionId = "10000000-0000-4000-8000-000000000022"
        let expectedProviderGoalId = "10000000-0000-4000-8000-000000000023"
        let bindingId = "10000000-0000-4000-8000-000000000024"
        let authorityRevision = 5
        let configuration = Self.configuration(roots: [RepoRoot(
            alias: "planloop", path: rootURL.path, normalizedRemoteIdentity: remote, defaultBranch: "main",
            filesystemDeviceId: "1", filesystemInode: "2",
        )])
        let statusDigest = String(repeating: "b", count: 64)
        let inheritedHead = String(repeating: "c", count: 40)
        cloud.fixtureDeviceId = configuration.enrolledDeviceId
        cloud.fixtureSessionId = configuration.activeSessionId
        cloud.fixtureMembershipId = configuration.membershipId
        cloud.sessionRepositoryId = repositoryId
        cloud.sessionActiveGoalRef = expectedProviderGoalId
        cloud.sessionAuthorityRevision = authorityRevision
        cloud.repositoryRegistryRevision = 8
        cloud.repositoryDiscoveryEntries = [MockLifecycleCloud.discoveryEntry(
            repositoryId: repositoryId, alias: "planloop", remote: remote,
            pathHash: repositoryPathHash(rootURL), locationRevision: 2,
            workspaceId: configuration.workspaceId, deviceId: configuration.enrolledDeviceId,
        )]
        cloud.sessionAdoptedGoalBinding = AdoptedGoalBindingReadback(
            organizationId: configuration.organizationId, workspaceId: configuration.workspaceId,
            sessionId: configuration.activeSessionId, repositoryId: repositoryId,
            authorityRevision: authorityRevision, codexGoalId: expectedProviderGoalId,
            goalId: goalId, goalVersionId: goalVersionId, goalRepoBindingId: bindingId,
        )
        cloud.currentGoalRepoBindingReadback = CurrentGoalRepoBindingReadback(
            bindingId: bindingId, workspaceId: configuration.workspaceId,
            sessionId: configuration.activeSessionId, goalId: goalId, goalVersionId: goalVersionId,
            goalVersion: 1, legacyActiveGoalRef: expectedProviderGoalId, repositoryId: repositoryId,
            canonicalRemoteIdentity: remote, branch: "main", inheritedHead: inheritedHead,
            inheritedStatusDigest: statusDigest, authorityRevision: authorityRevision,
            boundAt: "2026-12-10T00:00:00.000Z", boundByUserId: configuration.membershipId,
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(id: configuration.enrolledDeviceId),
            tokenStore: try Self.boundTokenStore(organizationId: configuration.organizationId),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 30_000_000_000,
        )
        defer { service.stop() }
        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }
        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first)
        let providerGoalId = try #require(authority.activeGoalRef)
        #expect(providerGoalId == expectedProviderGoalId)
        let providerThreadId = "10000000-0000-4000-8000-000000000061"
        let now = Date()
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let jobId = "10000000-0000-4000-8000-000000000062"
        let readback = try DesktopExecutionAdmissionBindingTests.admissionReadback(
            now: now,
            leaseRepositoryBindingId: try #require(authority.goalRepoBindingId),
            leaseOwnerId: authority.deviceId,
            engineeringExecutionJobId: jobId,
            allowedRelativePaths: ["Sources/PlanLoopDesktop.swift"],
            expectedHead: String(repeating: "c", count: 40),
        )
        let timestamp = formatter.string(from: now)
        let job = EngineeringExecutionJobClaim(
            jobId: jobId,
            intentId: try #require(authority.projectRef),
            intentRevisionId: "revision-2",
            goalId: try #require(authority.goalId),
            goalVersionId: try #require(authority.goalVersionId),
            repositoryId: repository.repositoryId,
            repositoryBindingId: try #require(authority.goalRepoBindingId),
            deviceId: authority.deviceId,
            executionRunId: readback.executionRunId,
            requestedPaths: ["Sources/PlanLoopDesktop.swift"],
            status: "RUNNING",
            createdAt: timestamp,
            claimedAt: timestamp,
            successorRootIntentId: nil,
            unstartedRecoveryLeaseId: "10000000-0000-4000-8000-000000000063",
        )
        let ownerBinding = try #require(DesktopCompanionOwnerBinding(
            authority: authority,
            admitted: readback,
            job: job,
            now: now,
        ))
        let filesystemDevice = try #require(repository.root.filesystemDeviceId)
        let filesystemInode = try #require(repository.root.filesystemInode)
        let repositoryObservation = DesktopExecutionAdmissionRepositoryObservation(
            branch: "main",
            head: readback.writerLease.expectedHead,
            statusDigest: String(repeating: "b", count: 64),
            worktreeIdentity: ExecutionAdmissionObservationV1WorktreeIdentity(
                pathDigest: repository.canonicalRepoPathHash,
                device: filesystemDevice,
                inode: filesystemInode,
                locationRevision: repository.locationRevision,
            ),
        )
        let admission = try #require(DesktopExecutionAdmissionBinding(
            ownerBinding: ownerBinding,
            readback: readback,
            repositoryObservation: repositoryObservation,
            intentId: authority.projectRef,
            now: now,
        ))

        let renewedExpiry = formatter.string(from: now.addingTimeInterval(900))
        let renewedBy = formatter.string(from: now.addingTimeInterval(720))
        let lease = admission.writerLease
        cloud.writerLeaseRenewalReadback = try JSONDecoder().decode(
            DesktopWriterLeaseCustodyReadback.self,
            from: JSONSerialization.data(withJSONObject: [
                "contractVersion": 1,
                "messageType": "writer.lease.custody.readback",
                "repositoryBindingId": ownerBinding.goalRepoBindingId,
                "resolutionStatus": "ACTIVE",
                "lease": [
                    "contractVersion": 1, "messageType": "writer.lease",
                    "leaseId": lease.leaseId, "ownerId": lease.ownerId,
                    "repositoryBindingId": lease.repositoryBindingId,
                    "executionRunId": lease.executionRunId, "scopeDigest": lease.scopeDigest,
                    "expectedHead": lease.expectedHead, "allowedRelativePaths": lease.allowedRelativePaths,
                    "issuedAt": lease.issuedAt, "expiresAt": renewedExpiry, "renewBy": renewedBy,
                    "epoch": lease.epoch, "fencingToken": lease.fencingToken,
                ],
                "writerAuthority": "ACTIVE", "authorityScope": "CUSTODY_LEDGER_ONLY",
                "reason": "LEASE_ACTIVE", "currentEpoch": lease.epoch,
                "currentFencingToken": lease.fencingToken, "renewalAfterRenewByObserved": false,
                "predecessor": ["completion": "NOT_CLAIMED", "pmPass": "NOT_CLAIMED", "disposition": "INTERRUPTED_ORPHANED"],
                "nextGoalAdmission": "HOLD", "recovery": NSNull(),
            ]),
        )
        cloud.renewedAttestation = try JSONDecoder().decode(
            ProviderGoalBindingAttestationWire.self,
            from: JSONSerialization.data(withJSONObject: [
                "attestationId": "10000000-0000-4000-8000-000000000064",
                "organizationId": authority.organizationId, "workspaceId": authority.workspaceId,
                "goalId": authority.goalId!, "goalRepoBindingId": authority.goalRepoBindingId!,
                "providerThreadBindingId": "10000000-0000-4000-8000-000000000065",
                "sessionId": authority.sessionId, "deviceId": authority.deviceId,
                "membershipId": authority.membershipId, "repositoryId": repository.repositoryId,
                "goalVersionId": authority.goalVersionId!, "goalVersion": 1,
                "goalContractDigest": String(repeating: "d", count: 64),
                "providerGoalId": providerGoalId, "providerThreadId": providerThreadId,
                "objective": "M2-C writer renewal attestation refresh", "observedState": "ACTIVE",
                "observedAt": timestamp, "expiresAt": formatter.string(from: now.addingTimeInterval(3600)),
                "providerEvidenceDigest": String(repeating: "e", count: 64),
                "canonicalRemoteIdentity": repository.root.normalizedRemoteIdentity!, "branch": "main",
                "inheritedHead": String(repeating: "c", count: 40),
                "inheritedStatusDigest": String(repeating: "b", count: 64),
                "authorityRevision": authority.authorityRevision,
                "deviceRepositoryLocationId": repository.deviceRepositoryLocationId,
                "deviceRepositoryLocationRevision": repository.locationRevision,
                "deviceRepositoryPathDigest": repository.canonicalRepoPathHash,
                "deviceRepositoryObservedAt": repository.deviceRepositoryObservedAt,
                "provenanceKind": "DEVICE_ATTESTED_PROVIDER_OBSERVATION",
                "proofRequestId": "10000000-0000-4000-8000-000000000066",
                "proofIssuedAt": timestamp, "deviceProofDigest": String(repeating: "f", count: 64),
                "attestedByUserId": authority.membershipId, "createdAt": timestamp,
            ]),
        )
        var providerGoalReadCount = 0
        service.readBoundProviderGoal = { requestedGoalId, requestedProviderGoalId in
            providerGoalReadCount += 1
            #expect(requestedGoalId == authority.goalId)
            #expect(requestedProviderGoalId == providerGoalId)
            return DesktopCodexGoalReadback(
                providerGoalId: providerGoalId,
                providerThreadId: providerThreadId,
                objective: "M2-C writer renewal attestation refresh",
                observedState: "ACTIVE",
                observedAt: timestamp,
                providerEvidenceDigest: String(repeating: "e", count: 64),
            )
        }

        #expect(admission.matches(ownerBinding: ownerBinding))
        #expect(admission.repositoryObservation?.isValid == true)
        #expect(admission.engineeringExecutionJobId == jobId)
        #expect(UUID(uuidString: authority.goalId ?? "") != nil)
        #expect(authority.projectRef != authority.activeGoalRef)

        // A failed renewal followed by an unchanged, still-live custody
        // readback must stay a failure. The old expiry alone cannot prove the
        // Cloud accepted this renewal request.
        cloud.writerLeaseCustodyReadback = try JSONDecoder().decode(
            DesktopWriterLeaseCustodyReadback.self,
            from: JSONSerialization.data(withJSONObject: [
                "contractVersion": 1,
                "messageType": "writer.lease.custody.readback",
                "repositoryBindingId": ownerBinding.goalRepoBindingId,
                "resolutionStatus": "ACTIVE",
                "lease": [
                    "contractVersion": 1, "messageType": "writer.lease",
                    "leaseId": lease.leaseId, "ownerId": lease.ownerId,
                    "repositoryBindingId": lease.repositoryBindingId,
                    "executionRunId": lease.executionRunId, "scopeDigest": lease.scopeDigest,
                    "expectedHead": lease.expectedHead, "allowedRelativePaths": lease.allowedRelativePaths,
                    "issuedAt": lease.issuedAt, "expiresAt": lease.expiresAt, "renewBy": lease.renewBy,
                    "epoch": lease.epoch, "fencingToken": lease.fencingToken,
                ],
                "writerAuthority": "ACTIVE", "authorityScope": "CUSTODY_LEDGER_ONLY",
                "reason": "LEASE_ACTIVE", "currentEpoch": lease.epoch,
                "currentFencingToken": lease.fencingToken, "renewalAfterRenewByObserved": false,
                "predecessor": ["completion": "NOT_CLAIMED", "pmPass": "NOT_CLAIMED", "disposition": "INTERRUPTED_ORPHANED"],
                "nextGoalAdmission": "HOLD", "recovery": NSNull(),
            ]),
        )
        cloud.writerLeaseRenewalError = CloudDeviceClientError.invalidResponse
        var staleLeaseWasReturned = false
        do {
            _ = try await service.renewWriterLease(for: ownerBinding, admission: admission, now: now)
            staleLeaseWasReturned = true
        } catch {
            #expect(error is CloudDeviceClientError)
        }
        #expect(!staleLeaseWasReturned)
        #expect(cloud.writerLeaseReadbackRequestCount == 1)
        cloud.writerLeaseRenewalError = nil

        let renewed = try await service.renewWriterLease(for: ownerBinding, admission: admission, now: now)
        #expect(renewed.writerLease.leaseId == lease.leaseId)
        #expect(renewed.writerLease.executionRunId == lease.executionRunId)
        #expect(renewed.writerLease.expiresAt == renewedExpiry)
        #expect(providerGoalReadCount == 2)
        #expect(cloud.renewalCount == 2)
        #expect(cloud.writerLeaseRenewalCallCount == 2)
        #expect(cloud.writerLeaseReadbackRequestCount == 1)
        #expect(cloud.writerLeaseRenewalRequest?.locationRevision == repository.locationRevision)
        #expect(cloud.writerLeaseRenewalRequest?.locationPathDigest == repository.canonicalRepoPathHash)
        #expect(cloud.renewalOperationOrder == ["attestation", "writerLeaseRenewal", "attestation", "writerLeaseRenewal"])
    }

    @Test
    func terminalContextBuilderRequiresCloudBoundPlanVersionAndExactExpectedHead() async throws {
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
        // No Cloud-verified trusted V2 intent/planVersion was resolved in this
        // fixture, so a terminal receipt must remain unconstructable.
        #expect(context == nil)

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

    @Test(arguments: [0.0, 301.0, 302.0])
    func terminalResultPersistsOnlyWhileExactWriterLeaseRemainsActive(ownerAge: TimeInterval) async throws {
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
        let admittedAt = now.addingTimeInterval(-ownerAge)
        let boundIntent = ownerAge == 302 ? "approved-successor" : configuration.projectRef
        let owner = try makeOwnerBinding(authority: authority, now: admittedAt)
        var workStatus = makeEngineeringWorkStatusReadback(
            authority: authority,
            now: now,
            intentId: boundIntent,
            writerLeaseId: owner.writerLeaseId,
            writerEpoch: owner.writerEpoch,
            writerFencingToken: owner.writerFencingToken,
        )
        let jobId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        let runId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
        workStatus.executionJob = .init(
            jobId: jobId, status: "RUNNING", executionRunId: runId, deviceId: owner.deviceId,
            repositoryId: owner.repositoryId, repositoryBindingId: owner.goalRepoBindingId,
            repositoryObservation: .init(head: owner.expectedHead, branch: "main"),
            writerLeaseId: owner.writerLeaseId, terminalAt: nil,
        )
        cloud.engineeringWorkStatusReadback = workStatus
        let scopeDigest = String(repeating: "a", count: 64)
        let leaseId = owner.writerLeaseId
        let admissionReadback = try makeTerminalContextAdmission(
            ownerBinding: owner,
            jobId: jobId,
            runId: runId,
            leaseId: leaseId,
            scopeDigest: scopeDigest,
            now: admittedAt,
        )
        let admission = try #require(DesktopExecutionAdmissionBinding(
            ownerBinding: owner,
            readback: admissionReadback,
            intentId: boundIntent,
            now: admittedAt,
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

        if ownerAge > 300 {
            #expect(owner.expiresAt < now)
            await #expect(throws: DesktopIdentityLifecycleError.authoritativeReadbackUnavailable) {
                _ = try await service.fetchWriterLeaseCustodyReadback(
                    for: owner, localObservation: localObservation, now: now,
                )
            }
            var rotated = makeEngineeringWorkStatusReadback(
                authority: authority, now: now, intentId: boundIntent, writerLeaseId: leaseId,
                writerEpoch: owner.writerEpoch + 1, writerFencingToken: owner.writerFencingToken,
            )
            rotated.executionJob = workStatus.executionJob
            cloud.engineeringWorkStatusReadback = rotated
            await #expect(throws: DesktopIdentityLifecycleError.authoritativeReadbackUnavailable) {
                _ = try await service.recordVerifiedTerminalResultWhileLeaseActive(
                    for: owner, admission: admission, localObservation: localObservation, terminalProof: proof, now: now,
                )
            }
            var otherRun = workStatus
            otherRun.executionJob = .init(
                jobId: jobId, status: "RUNNING", executionRunId: UUID().uuidString, deviceId: owner.deviceId,
                repositoryId: owner.repositoryId, repositoryBindingId: owner.goalRepoBindingId,
                repositoryObservation: .init(head: owner.expectedHead, branch: "main"),
                writerLeaseId: leaseId, terminalAt: nil,
            )
            cloud.engineeringWorkStatusReadback = otherRun
            await #expect(throws: DesktopIdentityLifecycleError.authoritativeReadbackUnavailable) {
                _ = try await service.fetchWriterLeaseCustodyReadback(
                    for: owner, localObservation: localObservation, admittedRun: admission, now: now,
                )
            }
            cloud.engineeringWorkStatusReadback = workStatus
            await #expect(throws: DesktopIdentityLifecycleError.authoritativeReadbackUnavailable) {
                _ = try await service.fetchWriterLeaseCustodyReadback(
                    for: owner, localObservation: localObservation, admittedRun: admission,
                    now: admittedAt.addingTimeInterval(600),
                )
            }
            #expect(cloud.writerLeaseTerminalRecordCount == 0)
        } else {
            let activeReadback = try await service.fetchWriterLeaseCustodyReadback(
                for: owner, localObservation: localObservation, now: now,
            )
            #expect(activeReadback.resolutionStatus == .active)
            #expect(activeReadback.writerAuthority == .active)
        }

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
        #expect(cloud.lastEngineeringWorkStatusIntentId == boundIntent)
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
    func candidateVerifierCanRetrySameTerminalAfterPreflightFailureOnLaterReadiness() async throws {
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCandidateVerifierRetry-\(UUID().uuidString).json")
        let store = DesktopStore(configurationURL: configurationURL)
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: configurationURL)
        }
        let context = makeTerminalContext(candidateContentDigest: String(repeating: "c", count: 64))
        #expect(context.isValid)
        #expect(store.scheduleCandidateBoundVerification(context))

        try await waitUntil {
            store.candidateVerifierStatus.contains("當前權威／契約／bytes 讀回未通過")
        }

        var retryScheduled = false
        for _ in 0..<100 {
            if store.scheduleCandidateBoundVerification(context) {
                retryScheduled = true
                break
            }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        #expect(retryScheduled, "a later readiness trigger may retry the exact context after preflight failure")
        try await Task.sleep(nanoseconds: 50_000_000)
    }

    @Test
    func closeoutReadbackFingerprintRequiresExactCompletedRunAndReadonlyDag() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL) }
        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        try cloud.setCloseoutSemanticRevision(7, readbackAt: "2026-12-12T01:00:00.000Z")
        let complete = try #require(cloud.candidateReadback)
        #expect(complete.matches(context, repository: repository))
        let initialFingerprint = try #require(DesktopStore.closeoutReadbackFingerprint(from: complete, context: context))
        #expect(DesktopStore.closeoutReadbackFingerprint(from: complete, context: context) == initialFingerprint)

        try cloud.setCloseoutSemanticRevision(7, readbackAt: "2026-12-12T01:05:00.000Z")
        let timestampOnlyRefresh = try #require(cloud.candidateReadback)
        #expect(DesktopStore.closeoutReadbackFingerprint(from: timestampOnlyRefresh, context: context) == initialFingerprint,
                "readback timestamps alone do not cause a closeout retry")

        let mismatchedRun = makeTerminalContext(authority: authority, jobId: UUID().uuidString.lowercased(), candidateContentDigest: String(repeating: "c", count: 64))
        #expect(DesktopStore.closeoutReadbackFingerprint(from: complete, context: mismatchedRun) == nil)

        try cloud.setCloseoutSemanticRevision(8, readbackAt: "2026-12-12T01:10:00.000Z")
        let progressed = try #require(cloud.candidateReadback)
        let progressedFingerprint = try #require(DesktopStore.closeoutReadbackFingerprint(from: progressed, context: context))
        #expect(progressedFingerprint != initialFingerprint, "a changed Cloud DAG semantic revision permits a new closeout readback")
        try cloud.setCloseoutSemanticRevision(8, runState: "NOT_PROVEN")
        let unprovenTerminal = try #require(cloud.candidateReadback)
        #expect(DesktopStore.closeoutReadbackFingerprint(from: unprovenTerminal, context: context) == nil)

        try cloud.setCloseoutSemanticRevision(9, executionAuthority: "WRITER")
        let executableDag = try #require(cloud.candidateReadback)
        #expect(DesktopStore.closeoutReadbackFingerprint(from: executableDag, context: context) == nil)
    }

    @Test
    func expiredRetainedProductAfterDefiniteRejectionCanRecover() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopIntegrityExpiry-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL); try? FileManager.default.removeItem(at: directory) }
        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        let result = makeIntegrityProductResult(authority: try #require(cloud.candidateReadback), now: Date().addingTimeInterval(-270))
        try JSONEncoder().encode([DesktopPendingGoalGitCustodyReadback(terminalContext: context)])
            .write(to: directory.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json"))
        var registryAttempts = 0
        let product = CandidateBoundVerifierProductV1(execution: CandidateBoundVerifierExecutionV1(
            runner: QemuReadonlyVerifierRunnerV1(runtimeRegistry: {
                registryAttempts += 1
                throw ProductVerifierRuntimeRegistryV1Error.artifactAuthorityUnavailable
            }),
        ))
        let store = DesktopStore(identityLifecycleService: service, configurationURL: directory.appendingPathComponent("configuration.json"), candidateBoundVerifierProduct: product)
        defer { store.stopEverything() }
        cloud.nextProofError = .rejectedWithCode(401, "STALE_DEVICE_PROOF")
        #expect(await store.publishCandidateIntegrityResults([result], context: context, repository: repository) == false)
        #expect(cloud.proofSubmitBodies.count == 1)
        let completedAt = try #require(CandidateIntegrityEvidenceFactsV1.date(result.result.completedAt))
        let remainingFreshness = completedAt.addingTimeInterval(300).timeIntervalSinceNow
        if remainingFreshness > 0 {
            try await Task.sleep(nanoseconds: UInt64((remainingFreshness + 0.05) * 1_000_000_000))
        }
        await store.refreshCandidateIntegrityEvidence()
        try await waitUntil { registryAttempts > 0 }
        #expect(cloud.proofSubmitBodies.count == 1)
    }

    @Test
    func restartedCandidateRetriesVerificationOnlyAfterDefiniteNonadmission() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopIntegrityStale-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL); try? FileManager.default.removeItem(at: directory) }
        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        let result = makeIntegrityProductResult(authority: try #require(cloud.candidateReadback))
        try JSONEncoder().encode([DesktopPendingGoalGitCustodyReadback(terminalContext: context)])
            .write(to: directory.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json"))
        let configuration = directory.appendingPathComponent("configuration.json")
        let first = DesktopStore(identityLifecycleService: service, configurationURL: configuration)
        cloud.failFirstProofPost = true
        #expect(await first.publishCandidateIntegrityResults([result], context: context, repository: repository) == false)
        var registryAttempts = 0
        let product = CandidateBoundVerifierProductV1(execution: CandidateBoundVerifierExecutionV1(
            runner: QemuReadonlyVerifierRunnerV1(runtimeRegistry: {
                registryAttempts += 1
                throw ProductVerifierRuntimeRegistryV1Error.artifactAuthorityUnavailable
            }),
        ))
        let recovered = DesktopStore(identityLifecycleService: service, configurationURL: configuration, candidateBoundVerifierProduct: product)
        cloud.nextProofError = .rejected(503)
        await recovered.refreshCandidateIntegrityEvidence()
        #expect(registryAttempts == 0, "an ambiguous POST must retain the signed request")
        cloud.nextProofError = .rejectedWithCode(401, "STALE_DEVICE_PROOF")
        await recovered.refreshCandidateIntegrityEvidence()
        try await waitUntil { registryAttempts > 0 }
        #expect(cloud.proofSubmitBodies.count == 3)
        #expect(Set(cloud.proofSubmitBodies).count == 1)
        first.stopEverything()
        recovered.stopEverything()
    }

    @Test
    func candidateIntegrityRestartReplaysTheSameSignedRequest() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopIntegrityRestart-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL); try? FileManager.default.removeItem(at: directory) }
        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        let result = makeIntegrityProductResult(authority: try #require(cloud.candidateReadback))
        try JSONEncoder().encode([DesktopPendingGoalGitCustodyReadback(terminalContext: context)])
            .write(to: directory.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json"))
        let configuration = directory.appendingPathComponent("configuration.json")
        let first = DesktopStore(identityLifecycleService: service, configurationURL: configuration)
        cloud.failFirstProofPost = true
        #expect(await first.publishCandidateIntegrityResults([result], context: context, repository: repository) == false)
        #expect(cloud.proofSubmitBodies.count == 1)
        let recovered = DesktopStore(identityLifecycleService: service, configurationURL: configuration)
        await recovered.refreshCandidateIntegrityEvidence()
        #expect(cloud.proofPrepareCount == 1)
        #expect(cloud.proofSubmitBodies.count == 2)
        #expect(cloud.proofSubmitBodies.first == cloud.proofSubmitBodies.last)
        #expect(recovered.candidateIntegrityEvidenceReceipts.count == 1)
        first.stopEverything()
        recovered.stopEverything()
    }

    @Test
    func candidateIntegrityPreparationFailureRetriesExactResultWithoutRerunningVerifier() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopIntegrityRetry-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL); try? FileManager.default.removeItem(at: directory) }
        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        let result = makeIntegrityProductResult(authority: try #require(cloud.candidateReadback))
        try JSONEncoder().encode([DesktopPendingGoalGitCustodyReadback(terminalContext: context)])
            .write(to: directory.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json"))
        let store = DesktopStore(identityLifecycleService: service, configurationURL: directory.appendingPathComponent("configuration.json"))
        defer { store.stopEverything() }
        cloud.failFirstProofPrepare = true
        #expect(await store.publishCandidateIntegrityResults([result], context: context, repository: repository) == false)
        #expect(cloud.proofPrepareCount == 1 && cloud.proofSubmitBodies.isEmpty)
        // A later readiness refresh uses the retained output without QEMU.
        await store.refreshCandidateIntegrityEvidence()
        #expect(cloud.proofPrepareCount == 2)
        #expect(cloud.proofSubmitBodies.count == 1)
        let facts = try #require(cloud.preparedCandidateIntegrityFacts.last)
        #expect(facts.jobId == context.engineeringExecutionJobId)
        #expect(facts.executionRunId == context.executionRunId)
        #expect(facts.completedAt == result.result.completedAt)
        #expect(store.candidateIntegrityEvidenceReceipts.count == 1)
        await store.refreshCandidateIntegrityEvidence()
        #expect(cloud.proofPrepareCount == 2 && cloud.proofSubmitBodies.count == 1)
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
        try JSONEncoder().encode([DesktopPendingGoalGitCustodyReadback(terminalContext: context)])
            .write(to: directory.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json"))
        let store = DesktopStore(identityLifecycleService: service, configurationURL: directory.appendingPathComponent("configuration.json"))
        defer { store.stopEverything() }
        cloud.failFirstProofPost = true
        let firstReceiptAccepted = await store.publishCandidateIntegrityResults([stale, valid], context: context, repository: repository)
        #expect(!firstReceiptAccepted, "closeout continuation must wait for a matching Cloud evidence receipt")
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

    @Test
    func candidateIntegrityEvidencePreparationAcceptsFreshReadOnlyAuthorityProjection() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL) }
        let authority = try #require(service.currentAuthority), repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        let originalProjection = try #require(cloud.candidateReadback)
        let product = makeIntegrityProductResult(authority: originalProjection)
        cloud.refreshPostWriteDagReadbackOnCandidateReadNumber = 1

        let prepared = try await service.prepareCandidateIntegrityEvidence(result: product, context: context, repository: repository)
        #expect(prepared.isValid())
        let refreshedProjection = try #require(cloud.candidateReadback)
        #expect(refreshedProjection != originalProjection)
        #expect(refreshedProjection.hasSameExecutionAuthority(as: originalProjection))
        #expect(cloud.proofPrepareCount == 1)
    }

    @Test
    func candidateIntegrityEvidencePrepareAllowsRefreshedReadOnlyProjection() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL) }
        let authority = try #require(service.currentAuthority), repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        let initialReadback = try #require(cloud.candidateReadback)
        let product = makeIntegrityProductResult(authority: initialReadback)

        cloud.refreshReusableEvidenceAfterProofPrepare = true
        let prepared = try await service.prepareCandidateIntegrityEvidence(result: product, context: context, repository: repository)
        #expect(prepared.isValid())
        let refreshedReadback = try #require(cloud.candidateReadback)
        #expect(refreshedReadback != initialReadback)
        #expect(refreshedReadback.hasSameExecutionAuthority(as: initialReadback))
        #expect(refreshedReadback.reusableCandidateIntegrityEvidence?.count == 1)
        #expect(refreshedReadback.candidateIntegrityRunEvidenceReadbackV1 != nil)
    }

    @Test
    func candidateIntegrityEvidenceSubmitAllowsRefreshedReadOnlyProjectionButRejectsAuthorityDrift() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL) }
        let authority = try #require(service.currentAuthority), repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        let initialReadback = try #require(cloud.candidateReadback)
        let product = makeIntegrityProductResult(authority: initialReadback)
        let prepared = try await service.prepareCandidateIntegrityEvidence(result: product, context: context, repository: repository)

        cloud.refreshReusableEvidenceAfterProofSubmit = true
        let receipt = try await service.submitCandidateIntegrityEvidence(request: prepared, context: context, repository: repository)
        #expect(receipt.evidenceId == "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        let refreshedReadback = try #require(cloud.candidateReadback)
        #expect(refreshedReadback != initialReadback)
        #expect(refreshedReadback.hasSameExecutionAuthority(as: initialReadback))
        #expect(refreshedReadback.reusableCandidateIntegrityEvidence?.count == 1)
        #expect(refreshedReadback.candidateIntegrityRunEvidenceReadbackV1 != nil)

        let secondProduct = makeIntegrityProductResult(authority: refreshedReadback)
        let secondPrepared = try await service.prepareCandidateIntegrityEvidence(result: secondProduct, context: context, repository: repository)
        cloud.changeAuthorityRevisionAfterProofSubmit = true
        do {
            _ = try await service.submitCandidateIntegrityEvidence(request: secondPrepared, context: context, repository: repository)
            Issue.record("Changed execution authority must reject evidence submission")
        } catch DesktopIdentityLifecycleError.responseBindingMismatch {}
    }

    @Test
    func acceptedCandidateIntegrityReceiptContinuesTheSameRunWithoutWriterAdmission() async throws {
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud, integrityIdentity: true)
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopReceiptCloseout-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let configurationURL = directory.appendingPathComponent("configuration.json")
        let journalURL = directory.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json")
        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first?.root)
        let context = makeTerminalContext(authority: authority, candidateContentDigest: String(repeating: "c", count: 64))
        try JSONEncoder().encode([DesktopPendingGoalGitCustodyReadback(terminalContext: context)]).write(to: journalURL)

        let store = DesktopStore(identityLifecycleService: service, configurationURL: configurationURL)
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: directory)
            try? FileManager.default.removeItem(at: repositoryURL)
        }
        try cloud.setCandidateReadback(context: context, repository: repository, integrity: true)
        cloud.refreshReusableEvidenceAfterProofSubmit = true
        cloud.failFirstProofPost = true
        let initial = try #require(cloud.candidateReadback)
        let result = makeIntegrityProductResult(authority: initial)
        #expect(!store.hasLiveAcceptedExecutionAdmission)
        #expect(!store.runtimeService.isCompanionRunning)
        #expect(await store.publishCandidateIntegrityResults([result], context: context, repository: repository) == false)
        #expect(store.candidateIntegrityEvidenceReceipts.isEmpty)
        #expect(DesktopStore.loadPendingGoalGitCustodyReadbacks(from: journalURL).first?.closeoutReadbackCheckpoint == nil)

        try cloud.setCloseoutSemanticRevision(7)
        await store.refreshCandidateIntegrityEvidence()
        let receipt = try #require(store.candidateIntegrityEvidenceReceipts.first)
        let facts = try #require(cloud.preparedCandidateIntegrityFacts.last)
        #expect(receipt.matches(facts))
        #expect(cloud.proofSubmitBodies.count == 2)
        #expect(Set(cloud.proofSubmitBodies).count == 1)

        let receiptIdentity = "\(receipt.requestId):\(receipt.requestDigest):\(receipt.evidenceId)"
        let evidenceDigest = SHA256.hash(data: Data(receiptIdentity.utf8)).map { String(format: "%02x", $0) }.joined()
        let checkpoint = try #require(DesktopStore.loadPendingGoalGitCustodyReadbacks(from: journalURL).first?.closeoutReadbackCheckpoint)
        #expect(checkpoint.evidenceDigest == evidenceDigest)
        let initialReadback = try #require(cloud.candidateReadback)
        let initialFingerprint = try #require(DesktopStore.closeoutReadbackFingerprint(from: initialReadback, context: context))
        #expect(checkpoint.readbackFingerprint == initialFingerprint)
        #expect(store.candidateVerifierStatus.contains("Cloud 已重評此候選"))

        let reads = cloud.candidateReadCount
        await store.refreshPendingCloseoutReevaluations()
        #expect(cloud.candidateReadCount == reads, "the immediate heartbeat should not repeat the just-completed read")

        // A production Cloud DAG signs its readback timestamp into the snapshot
        // digest. A timestamp/digest-only refresh must not rewrite the journal.
        let oldJournal = try Data(contentsOf: journalURL)
        try cloud.setCloseoutSemanticRevision(7, readbackAt: "2026-12-12T01:10:00.000Z", dagDigest: String(repeating: "e", count: 64))
        let nextHeartbeat = Date().addingTimeInterval(61)
        await store.refreshPendingCloseoutReevaluations(now: nextHeartbeat)
        #expect(cloud.candidateReadCount == reads + 1)
        #expect(try Data(contentsOf: journalURL) == oldJournal)

        try cloud.setCloseoutSemanticRevision(8)
        await store.refreshPendingCloseoutReevaluations(now: nextHeartbeat.addingTimeInterval(61))
        let updated = try #require(DesktopStore.loadPendingGoalGitCustodyReadbacks(from: journalURL).first)
        #expect(updated.terminalContext == context)
        #expect(updated.closeoutReadbackCheckpoint?.evidenceDigest == evidenceDigest)
        #expect(updated.closeoutReadbackCheckpoint?.readbackFingerprint != initialFingerprint)
        #expect(!store.hasLiveAcceptedExecutionAdmission)
        #expect(cloud.trustedIntentRequestIds.isEmpty)
        #expect(cloud.preparedAdmissionIntentIds.isEmpty)
    }

    @Test(.enabled(
        if: ProcessInfo.processInfo.environment["PLANLOOP_VERIFIER_RUNTIME_TEST_BUNDLE"] != nil
            && ProcessInfo.processInfo.environment["PLANLOOP_COMPANION_RUNTIME_TEST_BUNDLE"] != nil,
        "Requires isolated verifier and Companion runtime bundles",
    ))
    func desktopStoreServesBoundVerifierReadbackForExactRunOverOwnerSocketWithCompanionActive() async throws {
        let runtimeBundlePath = try #require(ProcessInfo.processInfo.environment["PLANLOOP_VERIFIER_RUNTIME_TEST_BUNDLE"])
        let runtimeBundle = try #require(Bundle(url: URL(fileURLWithPath: runtimeBundlePath)))
        let companionBundlePath = try #require(ProcessInfo.processInfo.environment["PLANLOOP_COMPANION_RUNTIME_TEST_BUNDLE"])
        let companionBundle = try #require(Bundle(url: URL(fileURLWithPath: companionBundlePath)))
        let runtimeManifestURL = try #require(runtimeBundle.resourceURL)
            .appendingPathComponent("Runtime", isDirectory: true)
            .appendingPathComponent(ProductVerifierRuntimeRegistryV1.manifestRelativePath)
        let runtimeManifest = try #require(
            JSONSerialization.jsonObject(with: Data(contentsOf: runtimeManifestURL)) as? [String: Any],
        )
        let expectedQemuExecutableSha256 = try #require(runtimeManifest["qemuExecutableSha256"] as? String)
        let cloud = MockLifecycleCandidateVerifierCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(
            cloud: cloud,
            integrityIdentity: true,
            lifecycleWaitMessage: "genesis authority for Companion owner-socket integration",
        )
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopBoundVerifierOwnerSocket-\(UUID().uuidString)", isDirectory: true)
        let supportURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopBoundVerifierOwnerSocketWorkspace-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: supportURL, withIntermediateDirectories: true)
        let configurationURL = directory.appendingPathComponent("configuration.json")
        let journalURL = directory.appendingPathComponent("pending-goal-git-custody-readbacks-v1.json")
        let authoritySocketPath = try temporaryOwnerCapabilitySocketPath(name: "candidate-verifier-authority")
        let ownerSocketPath = try temporaryOwnerCapabilitySocketPath(name: "candidate-verifier-owner")
        let authorityBroker = AuthorityBrokerService(
            snapshotFetcher: UnusedOwnerCapabilityAuthorityFetcher(),
            socketPath: authoritySocketPath,
        )
        let companionRoot = ManagedCompanionWorkspaceRoot(applicationSupportDirectory: supportURL)
        let runtimeService = PlanLoopRuntimeService(bundle: companionBundle, companionWorkspaceRoot: companionRoot)
        defer {
            runtimeService.stop()
            service.stop()
            authorityBroker.stop()
            try? FileManager.default.removeItem(at: directory)
            try? FileManager.default.removeItem(at: supportURL)
            try? FileManager.default.removeItem(at: authoritySocketPath.deletingLastPathComponent())
            try? FileManager.default.removeItem(at: ownerSocketPath.deletingLastPathComponent())
            try? FileManager.default.removeItem(at: repositoryURL)
        }

        let authority = try #require(service.currentAuthority)
        let repository = try #require(authority.repositoryBindings.first?.root)
        let candidateRoot = try companionRoot.prepareCandidateBytesRoot()
        let filePath = "README.md"
        let fileBytes = Data("let boundCandidateIntegrity = true\n".utf8)
        let gitFixture = try makeExpectedTreeGitFixture(
            registeredRepository: repository,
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
        let bindingNow = Date()
        let ownerReadback = makeEngineeringWorkStatusReadback(
            authority: authority,
            now: bindingNow,
            writerLeaseId: "writer-lease-owner-socket",
            writerEpoch: 2,
            writerFencingToken: 3,
            currentHead: gitFixture.baselineCommit,
            canonicalRemoteIdentity: repository.normalizedRemoteIdentity!,
        )
        let ownerBinding = try #require(DesktopCompanionOwnerBinding(
            authority: authority,
            readback: ownerReadback,
            now: bindingNow,
        ))
        let context = makeTerminalContext(
            authority: authority,
            writerLeaseId: ownerBinding.writerLeaseId,
            writerEpoch: ownerBinding.writerEpoch,
            writerFencingToken: ownerBinding.writerFencingToken,
            ownerBindingId: ownerBinding.bindingId,
            admissionRequestId: UUID().uuidString.lowercased(),
            planVersionId: UUID().uuidString.lowercased(),
            scopeDigest: String(repeating: "f", count: 64),
            expectedHead: gitFixture.baselineCommit,
            workspaceObservation: gitFixture.workspaceObservation,
            changedPathsDigest: changedPathsDigest,
            candidateContentDigest: candidateDigest,
        )
        _ = try writeAcceptedCandidateE1Fixture(
            rootURL: candidateRoot,
            context: context,
            patch: gitFixture.patch,
            filePath: filePath,
            fileBytes: fileBytes,
        )
        try cloud.setCandidateReadback(
            context: context,
            repository: repository,
            integrity: true,
            verifierTimeoutMs: 60_000,
        )
        cloud.failFirstProofPost = true
        cloud.refreshReusableEvidenceAfterProofSubmit = true
        let desktopConfiguration = Self.configuration(roots: [repository])
        try JSONEncoder().encode(desktopConfiguration)
            .write(to: configurationURL, options: .atomic)

        let runner = QemuReadonlyVerifierRunnerV1(runtimeRegistry: {
            try ProductVerifierRuntimeRegistryV1.load(bundle: runtimeBundle)
        })
        let verifierProduct = CandidateBoundVerifierProductV1(
            execution: CandidateBoundVerifierExecutionV1(runner: runner),
        )
        let store = DesktopStore(
            runtimeService: runtimeService,
            authorityBrokerService: authorityBroker,
            identityLifecycleService: service,
            configurationURL: configurationURL,
            ownerCapabilitySocketPath: ownerSocketPath,
            managedCompanionWorkspaceRoot: companionRoot,
            candidateBoundVerifierProduct: verifierProduct,
        )
        defer { store.stopEverything() }

        authorityBroker.startForHuman(configuration: desktopConfiguration)
        try #require(
            authorityBroker.snapshot.state == .ready,
            Comment(rawValue: "authority broker did not start: \(authorityBroker.snapshot.state.title) — \(authorityBroker.snapshot.message)"),
        )
        try await waitUntil(message: "readonly capability refresh after genesis") {
            service.currentReadonlyCapabilityGrant() != nil
        }
        let companionStarted = runtimeService.startCompanion(
            canonicalRepositoryPath: repository.path,
            ownerCapabilitySocketPath: ownerSocketPath,
            onMessage: { data in store.handleCompanionRuntimeMessage(data) },
        )
        #expect(companionStarted)
        try await waitUntil(message: "Companion construction-only hello before owner binding") {
            runtimeService.isWaitingForCompanionAdmission
        }
        let ownerBindingDelivered = runtimeService.bindCompanionOwner(ownerBinding)
        #expect(ownerBindingDelivered)
        store.recordCompanionOwnerBindingDelivery(ownerBinding, succeeded: ownerBindingDelivered)
        try await waitUntil(message: "Desktop owner socket after binding delivery") {
            store.activeCompanionOwnerBinding == ownerBinding
                && FileManager.default.fileExists(atPath: ownerSocketPath.path)
        }

        store.retainVerifiedTerminalExecutionContext(context)
        var verifierFinished = false
        for _ in 0..<1_200 {
            if store.candidateVerifierResults.count == 1 && cloud.proofSubmitBodies.count == 1 {
                verifierFinished = true
                break
            }
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        #expect(verifierFinished, "the bound verifier must run and submit the first exact proof body")
        let productResult = try #require(store.candidateVerifierResults.first)
        #expect(productResult.jobId == context.engineeringExecutionJobId)
        #expect(productResult.executionRunId == context.executionRunId)
        #expect(productResult.result.executionResult == .passed)
        #expect(productResult.result.candidateContentDigest == candidateDigest)
        #expect(productResult.result.runtimeIdentity.qemuExecutableSha256 == expectedQemuExecutableSha256)
        #expect(productResult.result.runtimeIdentity.candidateMountMode == "ro")
        #expect(!store.hasLiveAcceptedExecutionAdmission)
        #expect(store.runtimeService.isCompanionRunning)
        #expect(store.candidateIntegrityEvidenceReceipts.isEmpty)

        try cloud.setCloseoutSemanticRevision(7)
        await store.refreshCandidateIntegrityEvidence()
        var receiptAndCloseoutReady = false
        for _ in 0..<200 {
            let record = DesktopStore.loadPendingGoalGitCustodyReadbacks(from: journalURL).first
            if store.candidateIntegrityEvidenceReceipts.count == 1,
               record?.terminalContext == context,
               record?.closeoutReadbackCheckpoint?.evidenceDigest != nil,
               record?.closeoutReadbackCheckpoint?.readbackFingerprint != nil {
                receiptAndCloseoutReady = true
                break
            }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        #expect(receiptAndCloseoutReady, "the accepted fixture receipt must close the same Job/Run readback")
        let receipt = try #require(store.candidateIntegrityEvidenceReceipts.first)
        let facts = try #require(cloud.preparedCandidateIntegrityFacts.last)
        #expect(receipt.matches(facts))
        #expect(cloud.proofSubmitBodies.count == 2)
        #expect(Set(cloud.proofSubmitBodies).count == 1)
        #expect(cloud.trustedIntentRequestIds.isEmpty)
        #expect(cloud.preparedAdmissionIntentIds.isEmpty)

        // The real Companion process remains owner-bound while this test client
        // exercises Desktop's strict V2 socket endpoint for the same exact Run.
        let requestNow = Date()
        let requestId = UUID().uuidString.lowercased()
        let requestFormatter = ISO8601DateFormatter()
        requestFormatter.timeZone = TimeZone(secondsFromGMT: 0)
        requestFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let ownerReadbackRequest: [String: Any] = [
            "protocolVersion": 2,
            "requestId": requestId,
            "operation": "execution.candidate-integrity.readback",
            "requestedAt": requestFormatter.string(from: requestNow),
            "requestExpiresAt": requestFormatter.string(from: requestNow.addingTimeInterval(20)),
            "identity": [
                "bindingId": try #require(context.ownerBindingId),
                "admissionRequestId": try #require(context.admissionRequestId),
                "workspaceId": context.workspaceId,
                "sessionId": context.sessionId,
                "deviceId": context.deviceId,
                "repositoryId": context.repositoryId,
                "goalId": context.goalId,
                "authorityRevision": context.authorityRevision,
                "executionRunId": context.executionRunId,
                "goalVersionId": context.goalVersionId,
                "planVersionId": try #require(context.planVersionId),
                "repositoryBindingId": context.repositoryBindingId,
                "leaseId": context.writerLeaseId,
                "scopeDigest": try #require(context.scopeDigest),
                "expectedHead": context.expectedHead,
                "epoch": context.writerEpoch,
                "fencingToken": context.writerFencingToken,
            ],
            "jobId": context.engineeringExecutionJobId,
        ]
        var framedRequest = try JSONSerialization.data(withJSONObject: ownerReadbackRequest, options: [.sortedKeys])
        framedRequest.append(0x0A)
        let framedResponse = try await Task.detached(priority: .userInitiated) {
            try AuthorityBrokerUnixSocketTestClient.roundTrip(framedRequest, to: ownerSocketPath)
        }.value
        #expect(framedResponse.last == 0x0A)
        let response = try #require(
            JSONSerialization.jsonObject(with: Data(framedResponse.dropLast())) as? [String: Any],
        )
        #expect(response["protocolVersion"] as? Int == 2)
        #expect(response["requestId"] as? String == requestId)
        #expect(response["operation"] as? String == "execution.candidate-integrity.readback")
        #expect(response["result"] as? String == "OK")
        let payload = try #require(response["payload"] as? [String: Any])
        #expect(payload["state"] as? String == "RECORDED")
        let runEvidence = try #require(payload["candidateIntegrityRunEvidenceReadbackV1"] as? [String: Any])
        #expect(runEvidence["state"] as? String == "PROVEN_COMPLETE")
        let runScope = try #require(runEvidence["scope"] as? [String: Any])
        #expect(runScope["jobId"] as? String == context.engineeringExecutionJobId)
        #expect(runScope["executionRunId"] as? String == context.executionRunId)
        let goalDag = try #require(payload["postWriteGoalDagReevaluationV1"] as? [String: Any])
        let dagScope = try #require(goalDag["scope"] as? [String: Any])
        #expect(dagScope["jobId"] as? String == context.engineeringExecutionJobId)
        #expect(dagScope["executionRunId"] as? String == context.executionRunId)

        // A verify request for this retained Run returns the existing exact
        // receipt and must not enqueue another execution or evidence submission.
        var verifyRequest = ownerReadbackRequest
        verifyRequest["requestId"] = UUID().uuidString.lowercased()
        verifyRequest["operation"] = "execution.candidate-integrity.verify"
        var verifyFrame = try JSONSerialization.data(withJSONObject: verifyRequest, options: [.sortedKeys])
        verifyFrame.append(0x0A)
        let verifyResponse = try await Task.detached(priority: .userInitiated) {
            try AuthorityBrokerUnixSocketTestClient.roundTrip(verifyFrame, to: ownerSocketPath)
        }.value
        let verified = try #require(JSONSerialization.jsonObject(with: Data(verifyResponse.dropLast())) as? [String: Any])
        #expect(verified["operation"] as? String == "execution.candidate-integrity.verify")
        #expect(verified["result"] as? String == "OK")
        let verifiedPayload = try #require(verified["payload"] as? [String: Any])
        #expect(verifiedPayload["state"] as? String == "RECORDED")
        let verifiedEvidence = try #require(verifiedPayload["candidateIntegrityRunEvidenceReadbackV1"] as? [String: Any])
        let verifiedScope = try #require(verifiedEvidence["scope"] as? [String: Any])
        #expect(verifiedScope["jobId"] as? String == context.engineeringExecutionJobId)
        #expect(verifiedScope["executionRunId"] as? String == context.executionRunId)
        #expect(cloud.proofSubmitBodies.count == 2)
    }

    private func makeIntegrityProductResult(authority: CandidateVerifierCloudAuthorityV1, now: Date = Date()) -> CandidateBoundVerifierProductResultV1 {
        let runtime = VerifierRuntimeIdentityV1(qemuExecutablePath: "/host-path-canary", qemuExecutableSha256: String(repeating: "1", count: 64), guestKernelSha256: String(repeating: "3", count: 64), guestInitrdSha256: String(repeating: "4", count: 64), qemuDependencyManifestSha256: String(repeating: "2", count: 64), verificationInputDigest: String(repeating: "5", count: 64), candidateTreeSha256: String(repeating: "6", count: 64), candidateMountMode: "ro", scratchMountMode: "rw")
        let result = VerifierResultV1(schemaVersion: 1, candidateContentDigest: authority.candidateContentDigest, verifierId: RegisteredVerifierV1.qemuReadonlyCandidateId, verifierVersion: RegisteredVerifierV1.version, verifierPolicyVersion: RegisteredVerifierV1.policyVersion, executionResult: .passed, runtimeIdentity: runtime, startedAt: CandidateIntegrityEvidenceFactsV1.timestamp(now.addingTimeInterval(-2)), completedAt: CandidateIntegrityEvidenceFactsV1.timestamp(now.addingTimeInterval(-1)), exitStatus: 0, boundedReferences: ["reference-canary"])
        return CandidateBoundVerifierProductResultV1(authority: authority, jobId: authority.jobId, executionRunId: authority.executionRunId, goalVersionId: authority.goalVersionId, repositoryBindingId: authority.repositoryBindingId, contractDigest: authority.contractDigest, criterionId: "candidate-obligation", claimId: "candidate-claim", result: result)
    }

    @Test
    func restoredCandidateVerifierContextsRequireExactCurrentAuthorityAndUnambiguousJobRun() async throws {
        let cloud = MockLifecycleCloud()
        let (service, repositoryURL) = try await startGenesisAuthorizedLifecycle(cloud: cloud)
        defer { service.stop(); try? FileManager.default.removeItem(at: repositoryURL) }
        let authority = try #require(service.currentAuthority)
        let candidateDigest = String(repeating: "c", count: 64)
        let exact = makeTerminalContext(authority: authority, candidateContentDigest: candidateDigest)
        let differentGoal = makeTerminalContext(candidateContentDigest: candidateDigest)
        let withoutCandidate = makeTerminalContext(authority: authority)
        let staleRevision = makeTerminalContext(
            authority: authority,
            authorityRevision: authority.authorityRevision + 1,
            candidateContentDigest: candidateDigest,
        )

        let selected = DesktopStore.candidateVerifierRecoveryContexts(
            authority: authority,
            records: [
                DesktopPendingGoalGitCustodyReadback(terminalContext: exact),
                DesktopPendingGoalGitCustodyReadback(terminalContext: differentGoal),
                DesktopPendingGoalGitCustodyReadback(terminalContext: withoutCandidate),
                DesktopPendingGoalGitCustodyReadback(terminalContext: staleRevision),
            ],
        )
        #expect(selected == [exact])

        let conflictingFacts = makeTerminalContext(
            authority: authority,
            jobId: exact.engineeringExecutionJobId,
            runId: exact.executionRunId,
            terminalProofDigest: String(repeating: "f", count: 64),
            candidateContentDigest: candidateDigest,
        )
        #expect(DesktopStore.candidateVerifierRecoveryContexts(
            authority: authority,
            records: [
                DesktopPendingGoalGitCustodyReadback(terminalContext: exact),
                DesktopPendingGoalGitCustodyReadback(terminalContext: conflictingFacts),
            ],
        ).isEmpty)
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
    func closeoutReadbackCheckpointSurvivesRestartAndInvalidCheckpointDoesNotDropContext() throws {
        let directory = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopCloseoutCheckpoint-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let fileURL = directory.appendingPathComponent("pending.json")
        let context = makeTerminalContext(candidateContentDigest: String(repeating: "c", count: 64))
        let pendingCheckpoint = DesktopCloseoutReadbackCheckpointV1(
            evidenceDigest: String(repeating: "e", count: 64),
            readbackFingerprint: nil,
        )
        try JSONEncoder().encode([
            DesktopPendingGoalGitCustodyReadback(terminalContext: context, closeoutReadbackCheckpoint: pendingCheckpoint),
        ]).write(to: fileURL)
        let pending = try #require(DesktopStore.loadPendingGoalGitCustodyReadbacks(from: fileURL).first)
        #expect(pending.terminalContext == context)
        #expect(pending.closeoutReadbackCheckpoint == pendingCheckpoint)

        let checkpoint = DesktopCloseoutReadbackCheckpointV1(
            evidenceDigest: String(repeating: "e", count: 64),
            readbackFingerprint: String(repeating: "f", count: 64),
        )
        try JSONEncoder().encode([
            DesktopPendingGoalGitCustodyReadback(
                terminalContext: context,
                closeoutReadbackCheckpoint: checkpoint,
            ),
        ]).write(to: fileURL)
        let restored = DesktopStore.loadPendingGoalGitCustodyReadbacks(from: fileURL)
        #expect(restored.count == 1)
        #expect(restored.first?.terminalContext == context)
        #expect(restored.first?.closeoutReadbackCheckpoint == checkpoint)

        let malformed = DesktopCloseoutReadbackCheckpointV1(evidenceDigest: "invalid", readbackFingerprint: "invalid")
        try JSONEncoder().encode([
            DesktopPendingGoalGitCustodyReadback(
                terminalContext: context,
                closeoutReadbackCheckpoint: malformed,
            ),
        ]).write(to: fileURL)
        let sanitized = DesktopStore.loadPendingGoalGitCustodyReadbacks(from: fileURL)
        #expect(sanitized.count == 1, "untrusted retry metadata cannot discard the durable terminal context")
        #expect(sanitized.first?.closeoutReadbackCheckpoint == nil)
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
    func staleAttestationStopsCapabilityRetriesUntilAuthorityRecheckAndKeepsHeartbeatAlive() async throws {
        let cloud = MockLifecycleCloud()
        cloud.readonlyCapabilityIssueFailures = [1]
        cloud.readonlyCapabilityIssueError = .rejectedWithCode(409, "ATTESTATION_STALE")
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
                && cloud.heartbeatCount >= 3
                && cloud.readonlyCapabilityIssueCount == 1
        }

        #expect(cloud.readonlyCapabilityIssueCount == 1)
        #expect(cloud.heartbeatCount >= 3)
        #expect(service.snapshot.message.contains("ATTESTATION_STALE"))

        // A fresh explicit lifecycle recheck advances the authority generation
        // and permits one new capability request after the external binding is
        // repaired; the stale generation never retries on every heartbeat.
        service.start(configuration: Self.configuration())
        try await waitUntil {
            service.snapshot.state == .active
                && cloud.readonlyCapabilityIssueCount == 2
                && service.currentReadonlyCapabilityGrant() != nil
        }

        #expect(cloud.readonlyCapabilityIssueCount == 2)
        #expect(service.currentReadonlyCapabilityGrant()?.scope == .readonlyFilesystem)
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
    func autoStartResumesOnlyTheCompleteSavedSession() async throws {
        let configuration = Self.configuration()
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopAutoStartResume-\(UUID().uuidString).json")
        try JSONEncoder().encode(configuration).write(to: configurationURL)
        defer { try? FileManager.default.removeItem(at: configurationURL) }

        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(organizationId: configuration.organizationId),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 30_000_000_000,
        )
        let authoritySocketPath = try temporaryOwnerCapabilitySocketPath(name: "auto-start-authority")
        let ownerSocketPath = try temporaryOwnerCapabilitySocketPath(name: "auto-start-owner")
        let authorityBroker = AuthorityBrokerService(
            snapshotFetcher: UnusedOwnerCapabilityAuthorityFetcher(),
            socketPath: authoritySocketPath,
        )
        let store = DesktopStore(
            authorityBrokerService: authorityBroker,
            identityLifecycleService: service,
            configurationURL: configurationURL,
            ownerCapabilitySocketPath: ownerSocketPath,
        )
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: authoritySocketPath.deletingLastPathComponent())
            try? FileManager.default.removeItem(at: ownerSocketPath.deletingLastPathComponent())
        }

        store.autoStartIfConfigured()
        try await waitUntil { service.snapshot.state == .active }

        #expect(service.currentAuthority?.sessionId == configuration.activeSessionId)
        #expect(cloud.controlSessionResumeRequestCount == 1)
        #expect(cloud.expectedControlSessionIds == [configuration.activeSessionId])
        #expect(cloud.freshSessionRequestCount == 0)
        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == 0)
    }

    @Test
    func autoStartSkipsCleanInstallAndNoWriterValidationMode() throws {
        let cleanCloud = MockLifecycleCloud()
        let cleanURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopAutoStartClean-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: cleanURL) }
        let cleanService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cleanCloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            runtimeLaunchMode: .standard,
        )
        let cleanStore = DesktopStore(identityLifecycleService: cleanService, configurationURL: cleanURL)
        cleanStore.autoStartIfConfigured()
        #expect(cleanService.snapshot.state == .notConfigured)
        #expect(cleanCloud.createdSessionCount == 0)

        let validationConfiguration = Self.configuration()
        let validationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopAutoStartValidation-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: validationURL) }
        try JSONEncoder().encode(validationConfiguration).write(to: validationURL)
        let validationCloud = MockLifecycleCloud()
        let validationService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in validationCloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
        )
        let validationStore = DesktopStore(
            identityLifecycleService: validationService,
            configurationURL: validationURL,
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
        )
        validationStore.autoStartIfConfigured()
        #expect(validationService.snapshot.state == .notConfigured)
        #expect(validationCloud.createdSessionCount == 0)
    }

    @Test(arguments: [false, true])
    func autoStartNeverOpensBrowserWhenBoundCredentialIsMissingOrRefreshFails(hasExpiredCredential: Bool) async throws {
        let configuration = Self.configuration()
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopAutoStartCredential-\(UUID().uuidString).json")
        try JSONEncoder().encode(configuration).write(to: configurationURL)
        defer { try? FileManager.default.removeItem(at: configurationURL) }

        let tokenStore = BoundMemoryOAuthTokenStore()
        if hasExpiredCredential {
            tokenStore.boundValue = try StoredOAuthCredential(
                tokens: OAuthTokens(
                    accessToken: "expired-owner-access-token",
                    tokenType: "Bearer",
                    expiresIn: 3_600,
                    refreshToken: "stored-owner-refresh-token",
                ),
                savedAt: Date().addingTimeInterval(-7_200),
                providerBindingId: "provider-binding-01",
                normalizedIssuer: "https://idp.example",
                canonicalAudience: "https://api.planloop.example",
                clientId: "desktop-client",
                redirectURI: "com.planloop.desktop://oauth/callback",
                organizationId: configuration.organizationId,
            )
        }

        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        if hasExpiredCredential {
            oauth.refreshError = CloudDeviceClientError.rejectedWithCode(503, "TOKEN_REFRESH_UNAVAILABLE")
        }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            runtimeLaunchMode: .standard,
        )
        let authoritySocketPath = try temporaryOwnerCapabilitySocketPath(name: "auto-start-credential-authority")
        let ownerSocketPath = try temporaryOwnerCapabilitySocketPath(name: "auto-start-credential-owner")
        let authorityBroker = AuthorityBrokerService(
            snapshotFetcher: UnusedOwnerCapabilityAuthorityFetcher(),
            socketPath: authoritySocketPath,
        )
        let store = DesktopStore(
            authorityBrokerService: authorityBroker,
            identityLifecycleService: service,
            configurationURL: configurationURL,
            ownerCapabilitySocketPath: ownerSocketPath,
        )
        defer {
            store.stopEverything()
            try? FileManager.default.removeItem(at: authoritySocketPath.deletingLastPathComponent())
            try? FileManager.default.removeItem(at: ownerSocketPath.deletingLastPathComponent())
        }

        store.autoStartIfConfigured()
        try await waitUntil { service.snapshot.state == .failed }

        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == (hasExpiredCredential ? 1 : 0))
        #expect(cloud.createdSessionCount == 0)
        #expect(cloud.controlSessionResumeRequestCount == 0)
        #expect(cloud.endpointRegistrationCount == 0)
        #expect(cloud.managedTransportBootstrapRequestCount == 0)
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

        await service.signOut()
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        #expect(service.snapshot.state == .stopped)
        #expect(!service.snapshot.isAccountSignedIn)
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
        let tokenStore = BoundMemoryOAuthTokenStore()
        let trace = try makeFreshSessionTraceChannel()
        defer { try? FileManager.default.removeItem(at: trace.directory) }
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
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
        #expect(service.snapshot.isAccountSignedIn)
        #expect(!service.snapshot.isAccountConnectionReady)
        #expect(service.snapshot.accountStatusLabel == "登入憑證保留，Cloud 狀態需核對")
        #expect(tokenStore.boundValue != nil)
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
    func firstWorkSessionRetainsInMemoryCredentialAndResumesAfterTransientCloudFailure() async throws {
        let cloud = MockLifecycleCloud()
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback(hasIntent: false)
        let tokenStore = BoundMemoryOAuthTokenStore()
        let configuration = DesktopConfiguration.cleanInstallBootstrap()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: nil,
        )
        defer { service.stop() }

        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .awaitingFirstWork }
        #expect(tokenStore.boundValue == nil)

        cloud.humanAuthDiscoveryError = URLError(.networkConnectionLost)
        service.refreshFirstWork(configuration: configuration)
        try await waitUntil { service.snapshot.state == .connectionInterrupted }
        #expect(service.snapshot.isAccountSignedIn)
        #expect(service.snapshot.accountStatusLabel == "登入憑證保留，Cloud 連線中斷")
        #expect(tokenStore.boundValue == nil)

        cloud.humanAuthDiscoveryError = nil
        service.handleConnectivityRecoverySignal()
        try await waitUntil { service.snapshot.state == .awaitingFirstWork }

        cloud.freshSessionError = URLError(.networkConnectionLost)
        service.refreshFirstWork(configuration: configuration)
        try await waitUntil { service.snapshot.state == .connectionInterrupted }
        #expect(service.snapshot.isAccountSignedIn)
        #expect(tokenStore.boundValue == nil)

        cloud.freshSessionError = nil
        service.handleConnectivityRecoverySignal()
        try await waitUntil { service.snapshot.state == .awaitingFirstWork }
        #expect(service.snapshot.isAccountSignedIn)
        #expect(cloud.freshSessionRequestCount >= 4)
        #expect(tokenStore.boundValue == nil)

        cloud.freshSessionError = CloudDeviceClientError.invalidResponse
        service.refreshFirstWork(configuration: configuration)
        try await waitUntil { service.snapshot.state == .failed }
        #expect(!service.snapshot.isAccountSignedIn)
        #expect(tokenStore.boundValue == nil)
    }

    @Test
    func stoppingUnpersistedFirstWorkSessionClearsRetainedLoginState() async throws {
        let cloud = MockLifecycleCloud()
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback(hasIntent: false)
        let tokenStore = BoundMemoryOAuthTokenStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: nil,
        )

        service.start(configuration: DesktopConfiguration.cleanInstallBootstrap())
        try await waitUntil { service.snapshot.state == .awaitingFirstWork }
        #expect(service.snapshot.isAccountSignedIn)
        #expect(tokenStore.boundValue == nil)

        service.stop()

        #expect(service.snapshot.state == .stopped)
        #expect(!service.snapshot.isAccountSignedIn)
        #expect(service.snapshot.accountStatusLabel == "尚未登入")
    }

    @Test
    func cancelledConnectivityRecoveryCannotReplaceANewerLifecycle() async throws {
        let cloud = MockLifecycleCloud()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        cloud.heartbeatError = URLError(.notConnectedToInternet)
        try await waitUntil { service.snapshot.state == .connectionInterrupted }

        let readGate = LifecycleResponseGate()
        tokenStore.gateNextAsyncRead(readGate)
        service.handleConnectivityRecoverySignal()
        try await waitUntil { readGate.isWaiting }

        cloud.heartbeatError = nil
        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        #expect(service.startInvocationCount == 2)

        cloud.heartbeatError = URLError(.notConnectedToInternet)
        try await waitUntil { service.snapshot.state == .connectionInterrupted }
        readGate.release()
        try await Task.sleep(nanoseconds: 1_000_000_000)

        #expect(service.startInvocationCount == 2)
        #expect(service.snapshot.state == .connectionInterrupted)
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
            #expect(!service.snapshot.isAccountSignedIn)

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
        oauth.refreshResponse = OAuthTokens(
            accessToken: "refreshed-access-token",
            tokenType: "Bearer",
            expiresIn: 3600,
            refreshToken: "rotated-refresh-token",
        )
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
        #expect(tokenStore.boundValue?.tokens.refreshToken == "rotated-refresh-token")
    }

    @Test
    func repeatedRefreshWithoutRotatedTokenPreservesBoundTokenAcrossRestart() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        oauth.refreshResponse = OAuthTokens(
            accessToken: "refreshed-access-token-without-rotation",
            tokenType: "Bearer",
            expiresIn: 60,
            refreshToken: nil,
        )
        let tokenStore = BoundMemoryOAuthTokenStore()
        let credentialIdentity = (
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: Self.configuration().organizationId,
        )
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(
                accessToken: "expired-token",
                tokenType: "Bearer",
                expiresIn: 60,
                refreshToken: "original-bound-refresh-token",
            ),
            savedAt: Date().addingTimeInterval(-120),
            providerBindingId: credentialIdentity.providerBindingId,
            normalizedIssuer: credentialIdentity.normalizedIssuer,
            canonicalAudience: credentialIdentity.canonicalAudience,
            clientId: credentialIdentity.clientId,
            redirectURI: credentialIdentity.redirectURI,
            organizationId: credentialIdentity.organizationId,
        )
        let firstService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 30_000_000_000,
        )
        defer { firstService.stop() }

        firstService.start(configuration: Self.configuration())
        try await waitUntil { firstService.snapshot.state == .active }

        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == 1)
        #expect(cloud.lastAccessToken == "refreshed-access-token-without-rotation")
        #expect(tokenStore.boundValue?.tokens.accessToken == "refreshed-access-token-without-rotation")
        #expect(tokenStore.boundValue?.tokens.refreshToken == "original-bound-refresh-token")

        let refreshedCredential = try #require(tokenStore.boundValue)
        firstService.stop()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: refreshedCredential.tokens,
            savedAt: Date().addingTimeInterval(-120),
            providerBindingId: credentialIdentity.providerBindingId,
            normalizedIssuer: credentialIdentity.normalizedIssuer,
            canonicalAudience: credentialIdentity.canonicalAudience,
            clientId: credentialIdentity.clientId,
            redirectURI: credentialIdentity.redirectURI,
            organizationId: credentialIdentity.organizationId,
        )
        oauth.refreshResponse = OAuthTokens(
            accessToken: "second-refreshed-access-token",
            tokenType: "Bearer",
            expiresIn: 3600,
            refreshToken: nil,
        )
        let secondService = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 30_000_000_000,
        )
        defer { secondService.stop() }
        secondService.start(configuration: Self.configuration())
        try await waitUntil { secondService.snapshot.state == .active }

        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == 2)
        #expect(oauth.refreshedTokenInputs == ["original-bound-refresh-token", "original-bound-refresh-token"])
        #expect(cloud.lastAccessToken == "second-refreshed-access-token")
        #expect(tokenStore.boundValue?.tokens.refreshToken == "original-bound-refresh-token")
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
    func planLoopRefreshWithoutRotatedTokenStopsActiveAuthorityAndRequiresAuthorization() async throws {
        let cloud = MockLifecycleCloud()
        cloud.providerClientId = "planloop-desktop"
        cloud.providerScopes = ["openid", "offline_access"]
        let oauth = MockLifecycleOAuth()
        oauth.refreshResponse = OAuthTokens(accessToken: "unexpected-access-token", tokenType: "Bearer", expiresIn: 3_600, refreshToken: nil)
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "planloop-access-token", tokenType: "Bearer", expiresIn: 3_600, refreshToken: "planloop-refresh-token"),
            savedAt: Date(), providerBindingId: "provider-binding-01", normalizedIssuer: cloud.providerIssuer,
            canonicalAudience: cloud.providerAudience, clientId: cloud.providerClientId,
            redirectURI: "com.planloop.desktop://oauth/callback", organizationId: Self.configuration().organizationId,
        )
        let original = try #require(tokenStore.boundValue)
        var expired = false
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(), tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud }, oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 30_000_000_000,
            credentialNow: { Date().addingTimeInterval(expired ? 7_200 : 0) },
        )
        defer { service.stop() }
        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        let activeSession = service.snapshot.sessionId
        expired = true

        let result = await service.refreshBoundCredentialInPlace()

        #expect(result == .reauthorizationRequired)
        #expect(service.currentAuthority == nil)
        #expect(service.snapshot.sessionId.isEmpty)
        #expect(tokenStore.boundValue?.tokens.accessToken == original.tokens.accessToken)
        #expect(tokenStore.boundValue?.tokens.refreshToken == original.tokens.refreshToken)
        #expect(activeSession == MockLifecycleCloud.session)
    }

    @Test
    func revokedPlanLoopRefreshGrantStopsTheDesktopAuthority() async throws {
        let cloud = MockLifecycleCloud()
        cloud.providerClientId = "planloop-desktop"
        cloud.providerScopes = ["openid", "offline_access"]
        let oauth = MockLifecycleOAuth()
        oauth.refreshError = OAuthPKCEError.refreshGrantRejected
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "planloop-access-token", tokenType: "Bearer", expiresIn: 3_600, refreshToken: "planloop-refresh-token"),
            savedAt: Date(), providerBindingId: "provider-binding-01", normalizedIssuer: cloud.providerIssuer,
            canonicalAudience: cloud.providerAudience, clientId: cloud.providerClientId,
            redirectURI: "com.planloop.desktop://oauth/callback", organizationId: Self.configuration().organizationId,
        )
        let original = try #require(tokenStore.boundValue)
        var expired = false
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(), tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud }, oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 30_000_000_000,
            credentialNow: { Date().addingTimeInterval(expired ? 7_200 : 0) },
        )
        defer { service.stop() }
        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        expired = true

        let result = await service.refreshBoundCredentialInPlace()

        #expect(result == .reauthorizationRequired)
        #expect(service.currentAuthority == nil)
        #expect(tokenStore.boundValue?.tokens.accessToken == original.tokens.accessToken)
        #expect(tokenStore.boundValue?.tokens.refreshToken == original.tokens.refreshToken)
    }

    @Test
    func PlanLoopSignOutRevokesRefreshAndAccessTokensAfterLocalCredentialDeletion() async throws {
        let cloud = MockLifecycleCloud()
        cloud.providerClientId = "planloop-desktop"
        cloud.providerScopes = ["openid", "offline_access"]
        let oauth = MockLifecycleOAuth()
        let configuration = Self.configuration()
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "planloop-access-token", tokenType: "Bearer", expiresIn: 3_600, refreshToken: "planloop-refresh-token"),
            savedAt: Date(), providerBindingId: "provider-binding-01", normalizedIssuer: cloud.providerIssuer,
            canonicalAudience: cloud.providerAudience, clientId: "planloop-desktop",
            redirectURI: "com.planloop.desktop://oauth/callback", organizationId: configuration.organizationId,
        )
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(), tokenStore: tokenStore, cloudFactory: { _, _ in cloud }, oauthFactory: { _ in oauth },
        )
        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }

        await service.signOut()

        #expect(tokenStore.boundValue == nil)
        #expect(oauth.revokedRefreshTokens == ["planloop-refresh-token"])
        #expect(oauth.revokedAccessTokens == ["planloop-access-token"])
        #expect(service.currentAuthority == nil)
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
    func inPlaceBoundCredentialRefreshPreservesActiveAuthoritySessionAndLease() async throws {
        let cloud = MockLifecycleCloud()
        cloud.providerClientId = "planloop-desktop"
        cloud.providerScopes = ["openid", "offline_access"]
        let oauth = MockLifecycleOAuth()
        oauth.refreshResponse = OAuthTokens(
            accessToken: "refreshed-in-place-access-token",
            tokenType: "Bearer",
            expiresIn: 3_600,
            refreshToken: "rotated-in-place-refresh-token",
        )
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "planloop-active-access-token", tokenType: "Bearer", expiresIn: 3_600, refreshToken: "planloop-original-refresh-token"),
            savedAt: Date(), providerBindingId: "provider-binding-01", normalizedIssuer: cloud.providerIssuer,
            canonicalAudience: cloud.providerAudience, clientId: "planloop-desktop",
            redirectURI: "com.planloop.desktop://oauth/callback", organizationId: Self.configuration().organizationId,
        )
        let originalCredential = try #require(tokenStore.boundValue)
        let originalRefreshToken = try #require(originalCredential.tokens.refreshToken)
        var treatActiveCredentialAsExpired = false
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 30_000_000_000,
            credentialNow: { Date().addingTimeInterval(treatActiveCredentialAsExpired ? 7_200 : 0) },
        )
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        let authorityBeforeRefresh = try #require(service.currentAuthority)
        let sessionIdBeforeRefresh = service.snapshot.sessionId
        let createdSessionCountBeforeRefresh = cloud.createdSessionCount
        let resumedSessionCountBeforeRefresh = cloud.controlSessionResumeRequestCount
        let endpointRegistrationCountBeforeRefresh = cloud.endpointRegistrationCount
        let managedBootstrapCountBeforeRefresh = cloud.managedTransportBootstrapRequestCount
        let desktopLeaseAcquiresBeforeRefresh = cloud.leaseAcquireCount
        let desktopLeaseReleasesBeforeRefresh = cloud.leaseReleaseCount
        let credentialSavesBeforeRefresh = tokenStore.asyncBoundSaveCount

        #expect(service.activeCredentialReusable == true)
        #expect(service.snapshot.credentialReusable == true)
        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == 0)

        treatActiveCredentialAsExpired = true
        #expect(service.activeCredentialReusable == false)
        let result = await service.refreshBoundCredentialInPlace(force: true)
        treatActiveCredentialAsExpired = false

        #expect(result == .refreshed)
        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == 1)
        #expect(oauth.refreshedTokenInputs == [originalRefreshToken])
        #expect(tokenStore.boundValue?.tokens.accessToken == "refreshed-in-place-access-token")
        #expect(tokenStore.boundValue?.tokens.refreshToken == "rotated-in-place-refresh-token")
        let refreshRequestId = try #require(oauth.refreshIdempotencyKeys.first ?? nil)
        #expect(UUID(uuidString: refreshRequestId) != nil)
        #expect(tokenStore.boundValue?.tokens.pendingRefreshRequestId == nil)
        #expect(tokenStore.boundValue?.providerBindingId == originalCredential.providerBindingId)
        #expect(tokenStore.asyncBoundSaveCount == credentialSavesBeforeRefresh + 2)

        #expect(service.snapshot.state == .active)
        #expect(service.snapshot.credentialReusable == true)
        #expect(service.activeCredentialReusable == true)
        #expect(service.snapshot.sessionId == sessionIdBeforeRefresh)
        #expect(service.currentAuthority == authorityBeforeRefresh)
        #expect(cloud.lastAccessToken == originalCredential.tokens.accessToken)
        #expect(cloud.createdSessionCount == createdSessionCountBeforeRefresh)
        #expect(cloud.controlSessionResumeRequestCount == resumedSessionCountBeforeRefresh)
        #expect(cloud.endpointRegistrationCount == endpointRegistrationCountBeforeRefresh)
        #expect(cloud.managedTransportBootstrapRequestCount == managedBootstrapCountBeforeRefresh)
        #expect(cloud.leaseAcquireCount == desktopLeaseAcquiresBeforeRefresh)
        #expect(cloud.leaseReleaseCount == desktopLeaseReleasesBeforeRefresh)

        service.stop()
        try await waitUntil { cloud.leaseReleaseCount == desktopLeaseReleasesBeforeRefresh + 1 }
        #expect(cloud.lastLeaseReleaseAccessToken == "refreshed-in-place-access-token")
    }

    @Test
    func inPlaceBoundCredentialRefreshWithoutRefreshTokenRetainsActiveCredentialAndSession() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let configuration = Self.configuration()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let originalCredential = try StoredOAuthCredential(
            tokens: OAuthTokens(
                accessToken: "active-access-token-without-refresh-token",
                tokenType: "Bearer",
                expiresIn: 3_600,
                refreshToken: nil,
            ),
            savedAt: Date(),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: configuration.organizationId,
        )
        tokenStore.boundValue = originalCredential
        var treatActiveCredentialAsExpired = false
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 30_000_000_000,
            credentialNow: { Date().addingTimeInterval(treatActiveCredentialAsExpired ? 7_200 : 0) },
        )
        defer { service.stop() }

        service.start(configuration: configuration)
        try await waitUntil { service.snapshot.state == .active }

        let authorityBeforeRefresh = try #require(service.currentAuthority)
        let sessionIdBeforeRefresh = service.snapshot.sessionId
        let createdSessionCountBeforeRefresh = cloud.createdSessionCount
        let resumedSessionCountBeforeRefresh = cloud.controlSessionResumeRequestCount
        let endpointRegistrationCountBeforeRefresh = cloud.endpointRegistrationCount
        let managedBootstrapCountBeforeRefresh = cloud.managedTransportBootstrapRequestCount
        let desktopLeaseAcquiresBeforeRefresh = cloud.leaseAcquireCount
        let desktopLeaseReleasesBeforeRefresh = cloud.leaseReleaseCount
        let synchronousSavesBeforeRefresh = tokenStore.syncBoundSaveCount
        let asynchronousSavesBeforeRefresh = tokenStore.asyncBoundSaveCount

        #expect(service.activeCredentialReusable == true)
        #expect(service.snapshot.credentialReusable == true)

        treatActiveCredentialAsExpired = true
        let result = await service.refreshBoundCredentialInPlace(force: true)

        #expect(result == .reauthorizationRequired)
        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == 0)
        #expect(tokenStore.boundValue?.tokens.accessToken == originalCredential.tokens.accessToken)
        #expect(tokenStore.boundValue?.tokens.refreshToken == nil)
        #expect(tokenStore.boundValue?.savedAt == originalCredential.savedAt)
        #expect(tokenStore.syncBoundSaveCount == synchronousSavesBeforeRefresh)
        #expect(tokenStore.asyncBoundSaveCount == asynchronousSavesBeforeRefresh)

        #expect(service.snapshot.state == .active)
        #expect(service.snapshot.credentialReusable == false)
        #expect(service.activeCredentialReusable == false)
        #expect(service.snapshot.sessionId == sessionIdBeforeRefresh)
        #expect(service.currentAuthority == authorityBeforeRefresh)
        #expect(cloud.createdSessionCount == createdSessionCountBeforeRefresh)
        #expect(cloud.controlSessionResumeRequestCount == resumedSessionCountBeforeRefresh)
        #expect(cloud.endpointRegistrationCount == endpointRegistrationCountBeforeRefresh)
        #expect(cloud.managedTransportBootstrapRequestCount == managedBootstrapCountBeforeRefresh)
        #expect(cloud.leaseAcquireCount == desktopLeaseAcquiresBeforeRefresh)
        #expect(cloud.leaseReleaseCount == desktopLeaseReleasesBeforeRefresh)
    }

    @Test
    func inPlaceBoundCredentialRefreshFailureRetainsCredentialAndActiveAuthority() async throws {
        let cloud = MockLifecycleCloud()
        cloud.providerClientId = "planloop-desktop"
        cloud.providerScopes = ["openid", "offline_access"]
        let oauth = MockLifecycleOAuth()
        oauth.refreshError = OAuthPKCEError.tokenExchangeFailed
        let tokenStore = try Self.boundTokenStore()
        let fixtureCredential = try #require(tokenStore.boundValue)
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: fixtureCredential.tokens,
            savedAt: fixtureCredential.savedAt,
            providerBindingId: fixtureCredential.providerBindingId,
            normalizedIssuer: cloud.providerIssuer,
            canonicalAudience: cloud.providerAudience,
            clientId: cloud.providerClientId,
            redirectURI: fixtureCredential.redirectURI,
            organizationId: fixtureCredential.organizationId,
        )
        let originalCredential = try #require(tokenStore.boundValue)
        let originalRefreshToken = try #require(originalCredential.tokens.refreshToken)
        var treatActiveCredentialAsExpired = false
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 30_000_000_000,
            credentialNow: { Date().addingTimeInterval(treatActiveCredentialAsExpired ? 7_200 : 0) },
        )
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        let authorityBeforeRefresh = try #require(service.currentAuthority)
        let sessionIdBeforeRefresh = service.snapshot.sessionId
        let createdSessionCountBeforeRefresh = cloud.createdSessionCount
        let resumedSessionCountBeforeRefresh = cloud.controlSessionResumeRequestCount
        let endpointRegistrationCountBeforeRefresh = cloud.endpointRegistrationCount
        let managedBootstrapCountBeforeRefresh = cloud.managedTransportBootstrapRequestCount
        let desktopLeaseAcquiresBeforeRefresh = cloud.leaseAcquireCount
        let desktopLeaseReleasesBeforeRefresh = cloud.leaseReleaseCount
        let synchronousSavesBeforeRefresh = tokenStore.syncBoundSaveCount
        let asynchronousSavesBeforeRefresh = tokenStore.asyncBoundSaveCount

        #expect(service.activeCredentialReusable == true)
        #expect(service.snapshot.credentialReusable == true)

        treatActiveCredentialAsExpired = true
        let result = await service.refreshBoundCredentialInPlace(force: true)

        #expect(result == .failed)
        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == 1)
        #expect(oauth.refreshedTokenInputs == [originalRefreshToken])
        let pendingRefreshRequestId = try #require(tokenStore.boundValue?.tokens.pendingRefreshRequestId)
        #expect(UUID(uuidString: pendingRefreshRequestId) != nil)
        #expect(tokenStore.boundValue?.tokens.accessToken == originalCredential.tokens.accessToken)
        #expect(tokenStore.boundValue?.tokens.refreshToken == originalCredential.tokens.refreshToken)
        #expect(tokenStore.boundValue?.savedAt == originalCredential.savedAt)
        #expect(tokenStore.syncBoundSaveCount == synchronousSavesBeforeRefresh)
        #expect(tokenStore.asyncBoundSaveCount == asynchronousSavesBeforeRefresh + 1)

        #expect(service.snapshot.state == .active)
        #expect(service.snapshot.credentialReusable == false)
        #expect(service.activeCredentialReusable == false)
        #expect(service.snapshot.sessionId == sessionIdBeforeRefresh)
        #expect(service.currentAuthority == authorityBeforeRefresh)
        #expect(cloud.lastAccessToken == originalCredential.tokens.accessToken)
        #expect(cloud.createdSessionCount == createdSessionCountBeforeRefresh)
        #expect(cloud.controlSessionResumeRequestCount == resumedSessionCountBeforeRefresh)
        #expect(cloud.endpointRegistrationCount == endpointRegistrationCountBeforeRefresh)
        #expect(cloud.managedTransportBootstrapRequestCount == managedBootstrapCountBeforeRefresh)
        #expect(cloud.leaseAcquireCount == desktopLeaseAcquiresBeforeRefresh)
        #expect(cloud.leaseReleaseCount == desktopLeaseReleasesBeforeRefresh)

        let repeatedManualRetry = await service.refreshBoundCredentialInPlace(force: true)
        #expect(repeatedManualRetry == .failed)
        #expect(oauth.refreshCount == 2)
        #expect(oauth.refreshIdempotencyKeys == [pendingRefreshRequestId, pendingRefreshRequestId])
        #expect(tokenStore.boundValue?.tokens.pendingRefreshRequestId == pendingRefreshRequestId)
        #expect(tokenStore.asyncBoundSaveCount == asynchronousSavesBeforeRefresh + 1)
    }

    @Test
    func interruptedRefreshReusesPendingRequestIdAfterLifecycleRestart() async throws {
        let cloud = MockLifecycleCloud()
        cloud.providerClientId = "planloop-desktop"
        cloud.providerScopes = ["openid", "offline_access"]
        let oauth = MockLifecycleOAuth()
        oauth.refreshError = OAuthPKCEError.tokenExchangeFailed
        let tokenStore = BoundMemoryOAuthTokenStore()
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "expired-access-token", tokenType: "Bearer", expiresIn: 60, refreshToken: "persistent-refresh-token"),
            savedAt: Date().addingTimeInterval(-120),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: cloud.providerIssuer,
            canonicalAudience: cloud.providerAudience,
            clientId: cloud.providerClientId,
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: Self.configuration().organizationId,
        )
        let firstLifecycle = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(), tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud }, oauthFactory: { _ in oauth },
        )

        firstLifecycle.start(configuration: Self.configuration())
        try await waitUntil { firstLifecycle.snapshot.state == .connectionInterrupted }
        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshCount == 1)
        let pendingRequestId = try #require(tokenStore.boundValue?.tokens.pendingRefreshRequestId)
        #expect(UUID(uuidString: pendingRequestId) != nil)
        firstLifecycle.stop()

        oauth.refreshError = nil
        oauth.refreshResponse = OAuthTokens(
            accessToken: "recovered-access-token",
            tokenType: "Bearer",
            expiresIn: 3_600,
            refreshToken: "recovered-refresh-token",
        )
        let resumedLifecycle = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(), tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud }, oauthFactory: { _ in oauth },
        )
        defer { resumedLifecycle.stop() }

        resumedLifecycle.start(configuration: Self.configuration())
        try await waitUntil { resumedLifecycle.snapshot.state == .active }

        #expect(oauth.authorizeCount == 0)
        #expect(oauth.refreshIdempotencyKeys == [pendingRequestId, pendingRequestId])
        #expect(tokenStore.boundValue?.tokens.accessToken == "recovered-access-token")
        #expect(tokenStore.boundValue?.tokens.refreshToken == "recovered-refresh-token")
        #expect(tokenStore.boundValue?.tokens.pendingRefreshRequestId == nil)
    }

    @Test
    func concurrentBoundCredentialRefreshDoesNotSubmitTwice() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let gate = LifecycleResponseGate()
        oauth.refreshGate = gate
        var expired = false
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            credentialNow: { Date().addingTimeInterval(expired ? 7_200 : 0) },
        )
        defer { gate.release(); service.stop() }
        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        let authority = try #require(service.currentAuthority)
        let releases = cloud.leaseReleaseCount
        let acquisitions = cloud.leaseAcquireCount

        expired = true
        let first = Task { await service.refreshBoundCredentialInPlace() }
        try await waitUntil { gate.isWaiting }
        let concurrent = await service.refreshBoundCredentialInPlace(force: true)
        #expect(concurrent == .unavailable)
        #expect(oauth.refreshCount == 1)
        gate.release()
        let result = await first.value
        expired = false
        #expect(result == .refreshed)
        #expect(service.currentAuthority == authority)
        #expect(cloud.leaseReleaseCount == releases)
        #expect(cloud.leaseAcquireCount == acquisitions)
    }

    @Test
    func stoppedLifecycleDiscardsPendingCredentialRefreshResults() async throws {
        for shouldFail in [false, true] {
            let cloud = MockLifecycleCloud()
            let oauth = MockLifecycleOAuth()
            let gate = LifecycleResponseGate()
            oauth.refreshGate = gate
            if shouldFail { oauth.refreshError = OAuthPKCEError.tokenExchangeFailed }
            let tokenStore = try Self.boundTokenStore()
            let original = try #require(tokenStore.boundValue)
            var expired = false
            let service = DesktopIdentityLifecycleService(
                identity: FixedLifecycleIdentity(),
                tokenStore: tokenStore,
                cloudFactory: { _, _ in cloud },
                oauthFactory: { _ in oauth },
                credentialNow: { Date().addingTimeInterval(expired ? 7_200 : 0) },
            )
            defer { gate.release(); service.stop() }
            service.start(configuration: Self.configuration())
            try await waitUntil { service.snapshot.state == .active }

            expired = true
            let pending = Task { await service.refreshBoundCredentialInPlace() }
            try await waitUntil { gate.isWaiting }
            service.stop()
            let stoppedMessage = service.snapshot.message
            gate.release()
            let result = await pending.value

            #expect(result == .unavailable)
            #expect(service.snapshot.state == .stopped)
            #expect(service.snapshot.message == stoppedMessage)
            #expect(service.currentAuthority == nil)
            #expect(tokenStore.boundValue?.tokens.accessToken == original.tokens.accessToken)
            #expect(tokenStore.boundValue?.tokens.refreshToken == original.tokens.refreshToken)
        }
    }

    @Test
    func expiredDesktopLeaseRejectsPendingCredentialRefresh() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        let gate = LifecycleResponseGate()
        oauth.refreshGate = gate
        let tokenStore = try Self.boundTokenStore()
        let original = try #require(tokenStore.boundValue)
        var expired = false
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            heartbeatIntervalNanoseconds: 1_000_000,
            credentialNow: { Date().addingTimeInterval(expired ? 7_200 : 0) },
        )
        defer { gate.release(); service.stop() }
        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }

        expired = true
        let pending = Task { await service.refreshBoundCredentialInPlace() }
        try await waitUntil { gate.isWaiting }
        cloud.heartbeatError = CloudDeviceClientError.rejectedWithCode(409, "DESKTOP_LEASE_EXPIRED")
        try await waitUntil { service.snapshot.state == .failed }
        let failureMessage = service.snapshot.message
        gate.release()
        let result = await pending.value

        #expect(result == .unavailable)
        #expect(service.currentAuthority == nil)
        #expect(service.snapshot.state == .failed)
        #expect(service.snapshot.message == failureMessage)
        #expect(service.snapshot.isAccountSignedIn)
        #expect(tokenStore.boundValue?.tokens.accessToken == original.tokens.accessToken)
        #expect(tokenStore.boundValue?.tokens.refreshToken == original.tokens.refreshToken)
    }

    @Test
    func failedBoundCredentialRefreshCanRecoverOnExplicitRetry() async throws {
        let cloud = MockLifecycleCloud()
        let oauth = MockLifecycleOAuth()
        oauth.refreshError = OAuthPKCEError.tokenExchangeFailed
        let tokenStore = try Self.boundTokenStore()
        let original = try #require(tokenStore.boundValue)
        var expired = false
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            credentialNow: { Date().addingTimeInterval(expired ? 7_200 : 0) },
        )
        defer { service.stop() }
        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        let authority = try #require(service.currentAuthority)
        let releases = cloud.leaseReleaseCount
        expired = true
        let failed = await service.refreshBoundCredentialInPlace()
        #expect(failed == .failed)
        #expect(tokenStore.boundValue?.tokens.accessToken == original.tokens.accessToken)
        let automaticRetry = await service.refreshBoundCredentialInPlace()
        #expect(automaticRetry == .reauthorizationRequired)
        #expect(oauth.refreshCount == 1)

        oauth.refreshError = nil
        let recovered = await service.refreshBoundCredentialInPlace(force: true)
        expired = false
        #expect(recovered == .refreshed)
        #expect(oauth.refreshCount == 2)
        #expect(tokenStore.boundValue?.tokens.accessToken == "refreshed-access-token")
        #expect(service.currentAuthority == authority)
        #expect(cloud.leaseReleaseCount == releases)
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
    func heartbeatUnclassifiedRejectionStopsAuthorityWithoutProjectingLogout() async throws {
        let cloud = MockLifecycleCloud()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: nil,
            heartbeatIntervalNanoseconds: 1_000_000,
        )

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        let persistedCredentialBeforeHeartbeatFailure = try #require(tokenStore.boundValue)
        cloud.heartbeatError = CloudDeviceClientError.rejected(403)
        try await waitUntil { service.snapshot.state == .failed }

        #expect(service.snapshot.isAccountSignedIn)
        #expect(!service.snapshot.isAccountConnectionReady)
        #expect(!service.snapshot.isCloudAuthorityActive)
        #expect(service.snapshot.accountStatusLabel == "登入憑證保留，Cloud 狀態需核對")
        #expect(service.currentAuthority == nil)
        #expect(service.snapshot.deviceId.isEmpty)
        #expect(service.snapshot.sessionId.isEmpty)
        #expect(cloud.heartbeatCount > 0)
        #expect(cloud.declarationCalls.isEmpty)
        #expect(cloud.bindingCount == 0)
        try await waitUntil { cloud.leaseReleaseCount == 1 }
        #expect(cloud.leaseReleaseCount == 1)
        #expect(tokenStore.boundValue?.tokens.accessToken == persistedCredentialBeforeHeartbeatFailure.tokens.accessToken)
        #expect(tokenStore.boundValue?.tokens.refreshToken == persistedCredentialBeforeHeartbeatFailure.tokens.refreshToken)
    }

    @Test
    func heartbeatTransportFailureRetainsLoginAndRecoversAfterConnectivityReturns() async throws {
        let cloud = MockLifecycleCloud()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            lifecycleTraceFileChannel: nil,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        let persistedCredential = try #require(tokenStore.boundValue)
        cloud.heartbeatError = URLError(.notConnectedToInternet)
        try await waitUntil { service.snapshot.state == .connectionInterrupted }

        #expect(service.snapshot.isAccountSignedIn)
        #expect(!service.snapshot.isCloudAuthorityActive)
        #expect(service.currentAuthority == nil)
        #expect(tokenStore.boundValue?.tokens.accessToken == persistedCredential.tokens.accessToken)
        #expect(tokenStore.boundValue?.tokens.refreshToken == persistedCredential.tokens.refreshToken)

        cloud.heartbeatError = nil
        service.handleConnectivityRecoverySignal()
        try await waitUntil { service.snapshot.state == .active }
        #expect(service.snapshot.isAccountSignedIn)
        #expect(service.snapshot.isAccountConnectionReady)
        #expect(service.snapshot.isCloudAuthorityActive)
        try await waitUntil { cloud.heartbeatCount >= 2 }
        #expect(cloud.heartbeatCount >= 2)
        #expect(service.startInvocationCount == 2)
    }

    @Test
    func explicitHeartbeatDeviceRevocationStopsAuthorityButKeepsEnterpriseLogin() async throws {
        let cloud = MockLifecycleCloud()
        let tokenStore = BoundMemoryOAuthTokenStore()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        defer { service.stop() }

        service.start(configuration: Self.configuration())
        try await waitUntil { service.snapshot.state == .active }
        cloud.heartbeatError = CloudDeviceClientError.rejectedWithCode(403, "DEVICE_NOT_ACTIVE")
        try await waitUntil { service.snapshot.state == .revoked }

        #expect(service.snapshot.isAccountSignedIn)
        #expect(!service.snapshot.isCloudAuthorityActive)
        #expect(service.snapshot.accountStatusLabel == "登入憑證保留，裝置授權已撤銷")
        #expect(service.currentAuthority == nil)
        #expect(tokenStore.boundValue != nil)

        let startCountAfterRevocation = service.startInvocationCount
        service.handleConnectivityRecoverySignal()
        try await Task.sleep(nanoseconds: 2_000_000)
        #expect(service.startInvocationCount == startCountAfterRevocation)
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
        await secondService.signOut()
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
        try await waitUntil { service.snapshot.state == .connectionInterrupted }

        #expect(cloud.endpointRegistrationCount == 1)
        #expect(cloud.managedTransportBootstrapRequestCount == 1)
        #expect(service.snapshot.isAccountSignedIn)
    }

    @Test
    func standardIdentityLifecycleDoesNotBlindlyResumeAfterCloudflareBootstrapUnavailable() async throws {
        let cloud = MockLifecycleCloudWithManagedTransportBootstrap()
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback()
        cloud.sessionRepositoryId = "repository-1"
        cloud.managedTransportBootstrapError = CloudDeviceClientError.rejectedWithCode(503, "CLOUDFLARE_API_UNAVAILABLE")
        let oauth = MockLifecycleOAuth()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .standard,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        defer { service.stop() }

        service.start(configuration: DesktopConfiguration.cleanInstallBootstrap())
        try await waitUntil { service.snapshot.state == .failed }

        #expect(service.snapshot.isAccountSignedIn)
        #expect(oauth.authorizeCount == 1)
        #expect(cloud.freshSessionRequestCount == 1)
        #expect(cloud.createdSessionCount == 1)
        #expect(cloud.endpointRegistrationCount == 1)
        #expect(cloud.managedTransportBootstrapRequestCount == 1)
        #expect(cloud.controlSessionResumeRequestCount == 0)

        // Provider-side 503 is an HTTP response, not evidence that the
        // desktop network recovered. A path/wake signal must not replay it.
        service.handleConnectivityRecoverySignal()
        #expect(service.snapshot.state == .failed)
        #expect(oauth.authorizeCount == 1)
        #expect(cloud.freshSessionRequestCount == 1)
        #expect(cloud.createdSessionCount == 1)
        #expect(cloud.endpointRegistrationCount == 1)
        #expect(cloud.managedTransportBootstrapRequestCount == 1)
        #expect(cloud.controlSessionResumeRequestCount == 0)
        #expect(service.currentAuthority == nil)
    }

    @Test
    func cloudflareBootstrapFailurePersistsRestoreLocatorWithoutPublishingAuthority() async throws {
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopRecoverableSession-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: configurationURL) }

        let cloud = MockLifecycleCloudWithManagedTransportBootstrap()
        cloud.freshSessionReadback = try Self.bootstrapFreshSessionReadback()
        let repositoryId = "90000000-0000-4000-8000-000000000009"
        cloud.sessionRepositoryId = repositoryId
        cloud.sessionActiveGoalRef = "intent-1"
        cloud.sessionAuthorityRevision = 5
        cloud.managedTransportBootstrapError = CloudDeviceClientError.rejectedWithCode(503, "CLOUDFLARE_API_UNAVAILABLE")
        cloud.currentGoalRepoBindingReadback = CurrentGoalRepoBindingReadback(
            bindingId: "60000000-0000-4000-8000-000000000006",
            workspaceId: "00000000-0000-0000-0000-000000000002",
            sessionId: cloud.fixtureSessionId,
            goalId: "70000000-0000-4000-8000-000000000007",
            goalVersionId: "80000000-0000-4000-8000-000000000008",
            goalVersion: 1,
            legacyActiveGoalRef: "intent-1",
            repositoryId: repositoryId,
            canonicalRemoteIdentity: "https://github.com/example/planloop",
            branch: "main",
            inheritedHead: String(repeating: "a", count: 40),
            inheritedStatusDigest: String(repeating: "b", count: 64),
            authorityRevision: 4,
            boundAt: "2026-12-14T00:00:00.000Z",
            boundByUserId: "00000000-0000-0000-0000-000000000003",
        )
        let oauth = MockLifecycleOAuth()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: BoundMemoryOAuthTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in oauth },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .standard,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        let store = DesktopStore(
            identityLifecycleService: service,
            configurationURL: configurationURL,
        )
        defer { store.stopEverything() }

        store.startIdentityLifecycle()
        try await waitUntil { service.snapshot.state == .failed }

        #expect(service.currentAuthority == nil)
        #expect(store.configuration.enrolledDeviceId == cloud.fixtureDeviceId)
        #expect(store.configuration.activeSessionId == cloud.fixtureSessionId)
        #expect(store.authorityBrokerService.snapshot.state != .ready)
        #expect(store.runtimeService.snapshot.state != .running)
        #expect(store.tunnelService.snapshot.state != .connected)

        let persisted = try JSONDecoder().decode(DesktopConfiguration.self, from: Data(contentsOf: configurationURL))
        #expect(persisted.enrolledDeviceId == cloud.fixtureDeviceId)
        #expect(persisted.activeSessionId == cloud.fixtureSessionId)
        #expect(persisted.workspaceId == "00000000-0000-0000-0000-000000000002")
        #expect(persisted.projectRef == "intent-1")

        let desktopLeaseAcquiresBeforeReadonlyReadbacks = cloud.leaseAcquireCount
        let bindingReadback = try await service.readRecoverableGoalRepoBinding(configuration: store.configuration)
        #expect(bindingReadback.sessionId == cloud.fixtureSessionId)
        #expect(bindingReadback.workspaceId == store.configuration.workspaceId)
        #expect(bindingReadback.binding == cloud.currentGoalRepoBindingReadback)
        #expect(service.currentAuthority == nil)
        #expect(cloud.createdSessionCount == 1)
        #expect(cloud.endpointRegistrationCount == 1)
        #expect(cloud.managedTransportBootstrapRequestCount == 1)
        #expect(oauth.authorizeCount == 1)
        #expect(oauth.refreshCount == 0)

        let authorityDiagnosticsPayload: [String: Any] = [
            "readback": [
                "authority": "NOT_PROVEN",
                "source": "cloud_control_plane",
                "scope": "STORED_CURRENT_BINDING_PROJECTION",
                "executionAuthority": false,
                "bindingAuthority": "NOT_EVALUATED",
                "organizationId": "00000000-0000-0000-0000-000000000001",
                "workspaceId": "00000000-0000-0000-0000-000000000002",
                "reason": "REPOSITORY_BINDING_MISMATCH",
                "session": [
                    "sessionId": cloud.fixtureSessionId,
                    "status": "ACTIVE",
                    "authorityRevision": 5,
                    "activeGoalRef": "intent-1",
                ],
                "binding": [
                    "bindingId": "60000000-0000-4000-8000-000000000006",
                    "workspaceId": "00000000-0000-0000-0000-000000000002",
                    "sessionId": cloud.fixtureSessionId,
                    "goalId": "70000000-0000-4000-8000-000000000007",
                    "goalVersionId": "80000000-0000-4000-8000-000000000008",
                    "goalVersion": 1,
                "repositoryId": repositoryId,
                    "authorityRevision": 4,
                ],
                "diagnostics": [
                    "sessionBinding": [
                        "bindingPresent": true,
                        "bindingIdMatches": true,
                        "bindingOrganizationIdMatches": true,
                        "bindingWorkspaceIdMatches": true,
                        "sessionIdMatches": true,
                        "repositoryIdMatches": true,
                        "activeGoalRefMatches": true,
                        "authorityRevisionMatches": false,
                    ],
                    "goalVersion": [
                        "present": true,
                        "active": false,
                        "goalIdMatches": true,
                        "versionMatches": true,
                        "contractDigestMatches": true,
                    ],
                    "attestation": [
                        "status": "STALE",
                        "observedActive": true,
                        "expiryValid": false,
                        "observationFresh": false,
                        "proofTimeValid": true,
                        "bindingMatches": false,
                        "sessionMatches": true,
                        "deviceMatches": true,
                        "repositoryMatches": true,
                        "goalVersionMatches": true,
                        "contractDigestMatches": true,
                        "providerThreadMatches": true,
                        "locationRevisionMatches": false,
                        "pathDigestMatches": false,
                        "provenanceMatches": true,
                    ],
                    "locationHistory": [
                        "currentRevision": 3,
                        "previousRevision": 2,
                        "changedSincePrevious": true,
                        "pathChangedSinceAttestation": true,
                        "attestedRevisionMatchesCurrent": false,
                        "historyAvailable": true,
                        "truncated": false,
                    ],
                ],
            ],
        ]
        var authorityDiagnosticsEnvelopePayload = authorityDiagnosticsPayload
        let authorityReadbackPayload = authorityDiagnosticsEnvelopePayload["readback"] as! [String: Any]
        authorityDiagnosticsEnvelopePayload["staleBindingDiagnostics"] = authorityReadbackPayload["diagnostics"]
        cloud.workspaceAdminGoalAuthorityReadback = try JSONDecoder().decode(
            GoalAuthorityLocationHistoryEnvelope.self,
            from: JSONSerialization.data(withJSONObject: authorityDiagnosticsEnvelopePayload),
        )
        let authorityDiagnostics = try await service.readRecoverableGoalAuthorityDiagnostics(
            configuration: store.configuration,
        )
        #expect(authorityDiagnostics.readback.authority == "NOT_PROVEN")
        #expect(authorityDiagnostics.readback.reason == "REPOSITORY_BINDING_MISMATCH")
        #expect(authorityDiagnostics.readback.diagnostics?.sessionBinding?.authorityRevisionMatches == false)
        #expect(authorityDiagnostics.readback.diagnostics?.goalVersion?.active == false)
        #expect(authorityDiagnostics.readback.diagnostics?.attestation?.status == "STALE")
        #expect(authorityDiagnostics.readback.diagnostics?.attestation?.observationFresh == false)
        #expect(authorityDiagnostics.readback.diagnostics?.attestation?.proofTimeValid == true)
        if case .some(.summary(let history)) = authorityDiagnostics.readback.diagnostics?.locationHistory {
            #expect(history.changedSincePrevious == true)
            #expect(history.pathChangedSinceAttestation == true)
        } else {
            Issue.record("Admin authority readback must preserve location-history diagnostics.")
        }
        #expect(cloud.workspaceAdminGoalAuthorityReadbackRequestCount == 1)
        #expect(service.snapshot.state == .failed)
        #expect(service.currentAuthority == nil)
        #expect(cloud.createdSessionCount == 1)
        #expect(cloud.endpointRegistrationCount == 1)
        #expect(cloud.managedTransportBootstrapRequestCount == 1)
        #expect(cloud.goalRepoBindingSuccessorCallCount == 0)
        #expect(cloud.readonlyCapabilityIssueCount == 0)
        #expect(cloud.leaseAcquireCount == desktopLeaseAcquiresBeforeReadonlyReadbacks)
        #expect(oauth.authorizeCount == 1)
        #expect(oauth.refreshCount == 0)

        cloud.currentGoalRepoBindingReadbackError = CloudDeviceClientError.rejectedWithCode(404, "GOAL_REPO_BINDING_NOT_FOUND")
        let missingBindingReadback = try await service.readRecoverableGoalRepoBinding(configuration: store.configuration)
        #expect(missingBindingReadback.binding == nil)
        #expect(cloud.createdSessionCount == 1)
        #expect(cloud.endpointRegistrationCount == 1)
        #expect(cloud.managedTransportBootstrapRequestCount == 1)
        cloud.currentGoalRepoBindingReadbackError = nil
    }

    @Test
    func mismatchedExpectedSessionFailsClosedWithoutCreatingReplacementSession() async throws {
        let configurationURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("PlanLoopDesktopMismatchedSession-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: configurationURL) }

        var initialConfiguration = Self.configuration()
        initialConfiguration.activeSessionId = "60000000-0000-4000-8000-000000000006"
        try JSONEncoder().encode(initialConfiguration).write(to: configurationURL)

        let cloud = MockLifecycleCloudWithManagedTransportBootstrap()
        cloud.sessionRepositoryId = "repository-1"
        cloud.fixtureSessionId = "70000000-0000-4000-8000-000000000007"
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(id: initialConfiguration.enrolledDeviceId),
            tokenStore: try Self.boundTokenStore(organizationId: initialConfiguration.organizationId),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .standard,
            heartbeatIntervalNanoseconds: 1_000_000,
        )
        let store = DesktopStore(
            identityLifecycleService: service,
            configurationURL: configurationURL,
        )
        defer { store.stopEverything() }

        store.startIdentityLifecycle()
        try await waitUntil { service.snapshot.state == .failed }

        #expect(service.currentAuthority == nil)
        #expect(service.snapshot.isAccountSignedIn)
        #expect(cloud.controlSessionResumeRequestCount == 1)
        #expect(cloud.expectedControlSessionIds == [initialConfiguration.activeSessionId])
        #expect(cloud.createdSessionCount == 0)
        #expect(cloud.endpointRegistrationCount == 0)
        #expect(cloud.managedTransportBootstrapRequestCount == 0)
        let persisted = try JSONDecoder().decode(DesktopConfiguration.self, from: Data(contentsOf: configurationURL))
        #expect(persisted.enrolledDeviceId == initialConfiguration.enrolledDeviceId)
        #expect(persisted.activeSessionId == initialConfiguration.activeSessionId)
        #expect(store.authorityBrokerService.snapshot.state != .ready)
        #expect(store.runtimeService.snapshot.state != .running)

        let adminReadbackPayload: [String: Any] = [
            "readback": [
                "authority": "NOT_PROVEN",
                "source": "cloud_control_plane",
                "scope": "STORED_CURRENT_BINDING_PROJECTION",
                "executionAuthority": false,
                "bindingAuthority": "NOT_EVALUATED",
                "organizationId": initialConfiguration.organizationId,
                "workspaceId": initialConfiguration.workspaceId,
                "reason": "REPOSITORY_BINDING_MISMATCH",
                "session": [
                    "sessionId": initialConfiguration.activeSessionId,
                    "status": "ACTIVE",
                    "authorityRevision": 1,
                    "activeGoalRef": NSNull(),
                ],
                "binding": NSNull(),
            ],
        ]
        cloud.workspaceAdminGoalAuthorityReadback = try JSONDecoder().decode(
            GoalAuthorityLocationHistoryEnvelope.self,
            from: JSONSerialization.data(withJSONObject: adminReadbackPayload),
        )
        let adminReadback = try await service.readRecoverableGoalAuthorityDiagnostics(
            configuration: store.configuration,
        )
        #expect(adminReadback.readback.authority == "NOT_PROVEN")
        #expect(adminReadback.readback.reason == "REPOSITORY_BINDING_MISMATCH")
        #expect(service.currentAuthority == nil)
        #expect(service.snapshot.state == .failed)
        #expect(cloud.workspaceAdminGoalAuthorityReadbackRequestCount == 1)
        #expect(cloud.createdSessionCount == 0)
        #expect(cloud.endpointRegistrationCount == 0)
        #expect(cloud.managedTransportBootstrapRequestCount == 0)
    }

    @Test
    func ownerAdminDiagnosticsReadsExactActiveSessionWithoutChangingAuthority() async throws {
        let cloud = MockLifecycleCloud()
        let (service, rootURL) = try await startGenesisAuthorizedLifecycle(
            cloud: cloud,
            integrityIdentity: true,
            includeFilesystemIdentity: true,
        )
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: rootURL)
        }

        let authority = try #require(service.currentAuthority)
        var configuration = Self.configuration()
        configuration.organizationId = authority.organizationId
        configuration.workspaceId = authority.workspaceId
        configuration.membershipId = authority.membershipId
        configuration.projectRef = authority.projectRef ?? authority.activeGoalRef ?? "m2c-active-readback"
        configuration.enrolledDeviceId = authority.deviceId
        configuration.activeSessionId = authority.sessionId

        let detailedDiagnostics: [String: Any] = [
            "authority": "NOT_PROVEN",
            "source": "cloud_control_plane",
            "scope": "WORKSPACE_ADMIN_STALE_BINDING_DIAGNOSTICS",
            "executionAuthority": false,
            "session": [
                "id": authority.sessionId,
                "deviceId": authority.deviceId,
                "membershipId": authority.membershipId,
                "repositoryId": authority.repositoryId ?? "00000000-0000-4000-8000-000000000021",
                "status": "ACTIVE",
                "authorityRevision": authority.authorityRevision,
                "activeGoalRef": authority.activeGoalRef as Any? ?? NSNull(),
            ],
            "coverage": [
                "bindingHistoryTruncated": false,
                "locationHistoryTruncated": false,
                "auditTruncated": false,
                "jobsTruncated": false,
                "writerScope": "SESSION",
                "causeAndRepairEligibility": "NOT_ELIGIBLE",
            ],
            "historicalRunRecovery": [
                "authority": "NOT_PROVEN",
                "executionAuthority": false,
                "automaticContinuation": false,
                "processTermination": "NOT_PROVEN",
                "disposition": "NOT_EVALUATED",
                "runs": [[
                    "authority": "NOT_PROVEN",
                    "executionAuthority": false,
                    "automaticContinuation": false,
                    "processTermination": "NOT_PROVEN",
                    "disposition": "NOT_EVALUATED",
                    "job": [
                        "id": "m2c-running-job",
                        "executionRunId": "m2c-running-run",
                        "writerLeaseId": "m2c-expired-lease",
                        "status": "RUNNING",
                    ],
                    "terminalResultPresent": false,
                    "admission": [
                        "matchingRequestCount": 1,
                        "recordMatchesOriginalJob": true,
                    ],
                    "custody": [
                        "resolutionStatus": "EXPIRED",
                        "writerAuthority": "UNPROVEN",
                        "reason": "LEASE_EXPIRED_REQUIRES_FENCING",
                        "matchesJob": true,
                        "matchesOriginalAdmission": true,
                    ],
                    "evidence": [
                        "dispatchedRunEvidenceClear": false,
                        "competingRunningJobId": NSNull(),
                        "terminalLedgerEventCount": 0,
                        "terminalEventsTruncated": false,
                    ],
                ]],
                "coverage": [
                    "runningJobsTruncated": false,
                    "bindingScope": "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY",
                ],
            ],
        ]
        let adminReadbackPayload: [String: Any] = [
            "readback": [
                "authority": "NOT_PROVEN",
                "source": "cloud_control_plane",
                "scope": "WORKSPACE_ADMIN_STALE_BINDING_DIAGNOSTICS",
                "executionAuthority": false,
                "organizationId": authority.organizationId,
                "workspaceId": authority.workspaceId,
                "reason": "ATTESTATION_STALE",
                "session": [
                    "sessionId": authority.sessionId,
                    "status": "ACTIVE",
                    "authorityRevision": authority.authorityRevision,
                    "activeGoalRef": authority.activeGoalRef as Any? ?? NSNull(),
                ],
                "binding": NSNull(),
                "staleBindingDiagnostics": detailedDiagnostics,
            ],
            "staleBindingDiagnostics": detailedDiagnostics,
        ]
        cloud.workspaceAdminGoalAuthorityReadback = try JSONDecoder().decode(
            GoalAuthorityLocationHistoryEnvelope.self,
            from: JSONSerialization.data(withJSONObject: adminReadbackPayload),
        )

        let sessionCount = cloud.createdSessionCount
        let leaseCount = cloud.leaseAcquireCount
        let endpointCount = cloud.endpointRegistrationCount
        let bootstrapCount = cloud.managedTransportBootstrapRequestCount
        let capabilityCount = cloud.readonlyCapabilityIssueCount
        let successorCount = cloud.goalRepoBindingSuccessorCallCount
        let result = try await service.readRecoverableGoalAuthorityDiagnostics(configuration: configuration)

        #expect(result.readback.reason == "ATTESTATION_STALE")
        #expect(result.readback.staleBindingDiagnostics?.session?.id == authority.sessionId)
        #expect(result.staleBindingDiagnostics?.session?.id == authority.sessionId)
        #expect(result.staleBindingDiagnostics?.coverage?.causeAndRepairEligibility == "NOT_ELIGIBLE")
        let runRecovery = try #require(result.readback.staleBindingDiagnostics?.historicalRunRecovery)
        #expect(runRecovery.executionAuthority == false)
        #expect(runRecovery.automaticContinuation == false)
        #expect(runRecovery.processTermination == "NOT_PROVEN")
        let run = try #require(runRecovery.runs?.first)
        #expect(run.job?.status == "RUNNING")
        #expect(run.job?.writerLeaseId == "m2c-expired-lease")
        #expect(run.custody?.resolutionStatus == "EXPIRED")
        #expect(run.custody?.writerAuthority == "UNPROVEN")
        #expect(run.custody?.reason == "LEASE_EXPIRED_REQUIRES_FENCING")
        #expect(run.evidence?.dispatchedRunEvidenceClear == false)
        #expect(runRecovery.coverage?.runningJobsTruncated == false)
        #expect(service.currentAuthority == authority)
        #expect(service.snapshot.state == .active)
        #expect(cloud.workspaceAdminGoalAuthorityReadbackRequestCount == 1)
        #expect(cloud.createdSessionCount == sessionCount)
        #expect(cloud.leaseAcquireCount == leaseCount)
        #expect(cloud.endpointRegistrationCount == endpointCount)
        #expect(cloud.managedTransportBootstrapRequestCount == bootstrapCount)
        #expect(cloud.readonlyCapabilityIssueCount == capabilityCount)
        #expect(cloud.goalRepoBindingSuccessorCallCount == successorCount)
    }

    @Test
    func staleBindingDiagnosticsRequireClosedWriterCustodyBeforeSuccessorRepair() throws {
        let bindingId = "10000000-0000-4000-8000-000000000101"
        let jobId = "10000000-0000-4000-8000-000000000102"
        let runId = "10000000-0000-4000-8000-000000000103"
        let leaseId = "10000000-0000-4000-8000-000000000104"

        func decodeDiagnostics(
            custody: [String: Any],
            evidence: [String: Any],
            jobsTruncated: Bool = false,
            runningJobsTruncated: Bool = false,
        ) throws -> GoalAuthorityLocationHistoryEnvelope.StaleBindingDiagnostics {
            let object: [String: Any] = [
                "authority": "NOT_PROVEN",
                "source": "cloud_control_plane",
                "scope": "STALE_BINDING_DIAGNOSTICS",
                "executionAuthority": false,
                "currentBinding": [
                    "id": bindingId,
                    "goalId": "10000000-0000-4000-8000-000000000105",
                    "goalVersionId": "10000000-0000-4000-8000-000000000106",
                    "goalVersion": 1,
                    "authorityRevision": 4,
                    "boundAt": "2026-11-21T00:00:00.000Z",
                    "inheritedHead": String(repeating: "a", count: 40),
                    "inheritedStatusDigest": String(repeating: "b", count: 64),
                ],
                "jobs": [[
                    "id": jobId,
                    "repositoryBindingId": bindingId,
                    "executionRunId": runId,
                    "writerLeaseId": leaseId,
                    "status": "RUNNING",
                ]],
                "coverage": [
                    "jobsTruncated": jobsTruncated,
                    "writerScope": "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY",
                ],
                "historicalRunRecovery": [
                    "authority": "NOT_PROVEN",
                    "executionAuthority": false,
                    "automaticContinuation": false,
                    "runs": [[
                        "authority": "NOT_PROVEN",
                        "executionAuthority": false,
                        "automaticContinuation": false,
                        "job": [
                            "id": jobId,
                            "repositoryBindingId": bindingId,
                            "executionRunId": runId,
                            "writerLeaseId": leaseId,
                            "status": "RUNNING",
                        ],
                        "terminalResultPresent": false,
                        "admission": [
                            "matchingRequestCount": 1,
                            "recordMatchesOriginalJob": true,
                        ],
                        "custody": custody,
                        "evidence": evidence,
                    ]],
                    "coverage": [
                        "runningJobsTruncated": runningJobsTruncated,
                        "bindingScope": "RETURNED_SESSION_REPOSITORY_BINDINGS_ONLY",
                    ],
                ],
            ]
            return try JSONDecoder().decode(
                GoalAuthorityLocationHistoryEnvelope.StaleBindingDiagnostics.self,
                from: JSONSerialization.data(withJSONObject: object),
            )
        }

        let unfencedCustody: [String: Any] = [
            "resolutionStatus": "EXPIRED",
            "writerAuthority": "UNPROVEN",
            "reason": "LEASE_EXPIRED_REQUIRES_FENCING",
            "matchesJob": true,
            "matchesOriginalAdmission": true,
            "currentEpoch": 5,
            "currentFencingToken": 3,
            "lease": [
                "leaseId": leaseId,
                "executionRunId": runId,
                "epoch": 5,
                "fencingToken": 3,
            ],
        ]
        let unfencedEvidence: [String: Any] = [
            "dispatchedRunEvidenceClear": false,
            "competingRunningJobId": NSNull(),
            "terminalLedgerEventCount": 0,
            "terminalEventsTruncated": false,
        ]
        let unfenced = try decodeDiagnostics(custody: unfencedCustody, evidence: unfencedEvidence)
        #expect(unfenced.permitsGoalRepoBindingSuccessorRepair == false)
        let truncatedJobs = try decodeDiagnostics(custody: unfencedCustody, evidence: unfencedEvidence, jobsTruncated: true)
        #expect(truncatedJobs.permitsGoalRepoBindingSuccessorRepair == nil)
        let truncatedRecovery = try decodeDiagnostics(custody: unfencedCustody, evidence: unfencedEvidence, runningJobsTruncated: true)
        #expect(truncatedRecovery.permitsGoalRepoBindingSuccessorRepair == nil)

        let fenced = try decodeDiagnostics(
            custody: [
                "resolutionStatus": "FENCED",
                "writerAuthority": "RELEASED",
                "reason": "LEASE_EXPIRED_AND_FENCED",
                "recoveryId": "10000000-0000-4000-8000-000000000107",
                "matchesJob": true,
                "matchesOriginalAdmission": true,
                "currentEpoch": 6,
                "currentFencingToken": 4,
                "lease": [
                    "leaseId": leaseId,
                    "executionRunId": runId,
                    "epoch": 5,
                    "fencingToken": 3,
                ],
            ],
            evidence: [
                "dispatchedRunEvidenceClear": true,
                "competingRunningJobId": NSNull(),
                "terminalLedgerEventCount": 0,
                "terminalEventsTruncated": false,
            ],
        )
        #expect(fenced.permitsGoalRepoBindingSuccessorRepair == true)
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
        try await waitUntil { service.snapshot.state == .connectionInterrupted }

        #expect(confirmedRepositoryLocation?.canonicalRepoPathHash == repositoryPathHash(root))
        #expect(confirmedRepositoryLocation?.locationRevision == 5)
        #expect(cloud.createdSessionCount == 1)
        #expect(service.currentAuthority == nil)
        #expect(service.snapshot.isAccountSignedIn)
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
        try await waitUntil { service.snapshot.state == .connectionInterrupted }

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
        #expect(service.snapshot.isAccountSignedIn)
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
    func goalRepoBindingPreflightSurfacesRedactedMissingAuthorityConditionsWithoutCloudCalls() async throws {
        let cloud = MockLifecycleCloud()
        let service = DesktopIdentityLifecycleService(
            identity: FixedLifecycleIdentity(),
            tokenStore: try Self.boundTokenStore(),
            cloudFactory: { _, _ in cloud },
            oauthFactory: { _ in MockLifecycleOAuth() },
            managedRuntimeStore: MockManagedRuntimeStore(),
            runtimeLaunchMode: .m2cIdentityValidationNoWriter,
        )
        defer { service.stop() }

        let root = RepoRoot(
            alias: "planloop",
            path: "/private/tmp/preflight-root-not-read",
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
        )
        let expectedDiagnostics = GoalRepoBindingRepairPreflightDiagnostics(
            passedConditions: [.selectedRootAliasIsPlanloop],
        )
        let expectedDetail = "active-cloud-authority-or-lease; \(expectedDiagnostics.redactedSummary)"
        await #expect(throws: DesktopIdentityLifecycleError.goalRepoBindingRepairPreflightDiagnostic(expectedDetail)) {
            _ = try await service.prepareGoalRepoSessionBindingRepair(root: root)
        }

        let localized = DesktopIdentityLifecycleError.goalRepoBindingRepairPreflightDiagnostic(expectedDetail).errorDescription ?? ""
        #expect(localized.contains("authorityPresent=false"))
        #expect(localized.contains("credentialReusable=false"))
        #expect(!localized.contains(root.path))
        #expect(!localized.contains(MockLifecycleCloud.session))
        #expect(cloud.goalRepoBindingSuccessorCallCount == 0)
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

        let bindingReadback = try await service.readCurrentGoalRepoBindingForActiveSession()
        #expect(bindingReadback == cloud.currentGoalRepoBindingReadback)
        #expect(cloud.goalRepoBindingSuccessorCallCount == 0)
        cloud.currentGoalRepoBindingReadbackError = CloudDeviceClientError.rejectedWithCode(404, "GOAL_REPO_BINDING_NOT_FOUND")
        let missingBindingReadback = try await service.readCurrentGoalRepoBindingForActiveSession()
        #expect(missingBindingReadback == nil)
        #expect(cloud.goalRepoBindingSuccessorCallCount == 0)
        cloud.currentGoalRepoBindingReadbackError = nil

        cloud.goalRepoBindingLocationHistoryReadbackError = CloudDeviceClientError.goalRepoBindingReadbackProjectionRejected("cloud-repository-binding-mismatch")
        await #expect(throws: DesktopIdentityLifecycleError.goalRepoBindingRepairPreflightDiagnostic("location-history-cloud-repository-binding-mismatch")) {
            _ = try await service.prepareGoalRepoSessionBindingRepair(root: configuration.roots[0])
        }
        #expect(cloud.goalRepoBindingSuccessorCallCount == 0)
        cloud.goalRepoBindingLocationHistoryReadbackError = nil

        cloud.goalRepoBindingLocationHistoryReadback = GoalRepoSessionBindingLocationHistoryReadback(
            sessionId: MockLifecycleCloud.session,
            workspaceId: configuration.workspaceId,
            bindingId: previousBindingId,
            repositoryId: repositoryId,
            currentRevision: 2,
            previousRevision: 1,
            changedSincePrevious: false,
            historyAvailable: true,
        )
        await #expect(throws: DesktopIdentityLifecycleError.goalRepoBindingRepairPreflightDiagnostic("immediate-location-path-change-not-proven")) {
            _ = try await service.prepareGoalRepoSessionBindingRepair(root: configuration.roots[0])
        }
        #expect(DesktopIdentityLifecycleError.goalRepoBindingRepairPreflightDiagnostic("immediate-location-path-change-not-proven").errorDescription?.contains("immediate-location-path-change-not-proven") == true)
        #expect(cloud.goalRepoBindingSuccessorCallCount == 0)

        cloud.goalRepoBindingLocationHistoryReadback = GoalRepoSessionBindingLocationHistoryReadback(
            sessionId: MockLifecycleCloud.session,
            workspaceId: configuration.workspaceId,
            bindingId: previousBindingId,
            repositoryId: repositoryId,
            currentRevision: 2,
            previousRevision: 1,
            changedSincePrevious: true,
            historyAvailable: true,
        )

        await #expect(throws: DesktopIdentityLifecycleError.goalRepoBindingRepairPreflightDiagnostic("successor-run-writer-custody-not-closed")) {
            _ = try await service.prepareGoalRepoSessionBindingRepair(root: configuration.roots[0])
        }
        #expect(cloud.goalRepoBindingSuccessorCallCount == 0)

        cloud.goalRepoBindingLocationHistoryReadback = GoalRepoSessionBindingLocationHistoryReadback(
            sessionId: MockLifecycleCloud.session,
            workspaceId: configuration.workspaceId,
            bindingId: previousBindingId,
            repositoryId: repositoryId,
            currentRevision: 2,
            previousRevision: 1,
            changedSincePrevious: true,
            historyAvailable: true,
            successorRunCustodySafe: true,
        )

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
        // Includes the rejected projection, same-path rejection, unresolved
        // Run-custody rejection, preview, and fresh confirmation recheck.
        #expect(cloud.goalRepoBindingLocationHistoryReadbackCount == 5)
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

        cloud.goalRepoBindingLocationHistoryReadback = GoalRepoSessionBindingLocationHistoryReadback(
            sessionId: MockLifecycleCloud.session,
            workspaceId: configuration.workspaceId,
            bindingId: previousBindingId,
            repositoryId: repositoryId,
            currentRevision: 2,
            previousRevision: 1,
            changedSincePrevious: true,
            historyAvailable: true,
            successorRunCustodySafe: true,
        )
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

        await #expect(throws: DesktopIdentityLifecycleError.goalRepoBindingRepairPreflightDiagnostic("current-binding-revision")) {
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
        let tokenStore = try Self.boundTokenStore()
        let oauth = MockLifecycleOAuth()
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
            identity: FixedLifecycleIdentity(), tokenStore: tokenStore,
            cloudFactory: { _, _ in cloud }, oauthFactory: { _ in oauth },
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
        tokenStore.boundValue = try StoredOAuthCredential(
            tokens: OAuthTokens(accessToken: "expired-before-goal-resume", tokenType: "Bearer", expiresIn: 60, refreshToken: "refresh-token"),
            savedAt: Date().addingTimeInterval(-120),
            providerBindingId: "provider-binding-01",
            normalizedIssuer: "https://idp.example",
            canonicalAudience: "https://api.planloop.example",
            clientId: "desktop-client",
            redirectURI: "com.planloop.desktop://oauth/callback",
            organizationId: configuration.organizationId,
        )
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
        #expect(service.currentAuthority?.repositoryId == originalProof.repositoryId)
        #expect(service.currentAuthority?.activeGoalRef == adopted.providerGoalId)
        #expect(service.currentAuthority?.authorityRevision == adopted.authorityRevision)
        #expect(service.approvedFirstWorkGoalID == nil)
        #expect(cloud.adoptionInputs.count == 2)
        #expect(oauth.refreshCount == 1)
        #expect(oauth.authorizeCount == 0)
        #expect(tokenStore.boundValue?.tokens.accessToken == "refreshed-access-token")
        #expect(cloud.lastAccessToken == "refreshed-access-token")
        #expect(cloud.renewalCount == 0)
        #expect(cloud.readonlyCapabilityIssueCount == priorIssueCount + 1)
        #expect(service.currentReadonlyCapabilityGrant() == nil)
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
        actualFilesystemIdentity: Bool = false,
        initializeLocalRepository: Bool = false,
        lifecycleWaitMessage: String = "Timed out waiting for lifecycle state",
    ) async throws -> (DesktopIdentityLifecycleService, URL) {
        let rootURL = try temporaryRepositoryDirectory()
        if initializeLocalRepository {
            try initializeRebindRepository(at: rootURL, remote: "https://github.com/example/planloop")
        }
        let rootAttributes = try FileManager.default.attributesOfItem(atPath: rootURL.path)
        let filesystemDeviceId = (rootAttributes[.systemNumber] as? NSNumber)?.stringValue ?? "1"
        let filesystemInode = (rootAttributes[.systemFileNumber] as? NSNumber)?.stringValue ?? "2"
        let repositoryId = "00000000-0000-4000-8000-000000000021"
        let root = RepoRoot(
            alias: "planloop",
            path: rootURL.path,
            normalizedRemoteIdentity: "https://github.com/example/planloop",
            defaultBranch: "main",
            filesystemDeviceId: includeFilesystemIdentity ? (actualFilesystemIdentity ? filesystemDeviceId : "1") : nil,
            filesystemInode: includeFilesystemIdentity ? (actualFilesystemIdentity ? filesystemInode : "2") : nil,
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
            try await waitUntil(message: lifecycleWaitMessage) { service.snapshot.state == .active }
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
        writerLeaseId: String = "writer-lease-01",
        writerEpoch: Int = 2,
        writerFencingToken: Int = 3,
        ownerBindingId: String? = nil,
        admissionRequestId: String? = nil,
        planVersionId: String? = nil,
        scopeDigest: String? = nil,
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
            writerLeaseId: writerLeaseId,
            writerEpoch: writerEpoch,
            writerFencingToken: writerFencingToken,
            expectedHead: head,
            terminalProofDigest: terminalProofDigest,
            terminalStatus: "COMPLETED",
            canonicalHead: head,
            changedPathsDigest: changedPathsDigest,
            candidateContentDigest: candidateContentDigest,
            retainedAt: formatter.string(from: retainedAt),
            ownerBindingId: ownerBindingId,
            admissionRequestId: admissionRequestId,
            planVersionId: planVersionId,
            scopeDigest: scopeDigest,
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
            acceptedClaimCeiling: "VERIFIED_EVIDENCE",
            decisionDigest: digest,
            auditEventId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            decidedAt: formatter.string(from: Date()),
            verifierId: "planloop.test.readonly.v1",
            verifierVersion: "1.0.0",
            evidenceDigest: digest,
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
            acceptedClaimCeiling: "FRESH_REPO_EVIDENCE",
            decisionDigest: String(repeating: "9", count: 64),
            auditEventId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            decidedAt: formatter.string(from: Date()),
            verifierId: "planloop.test.readonly.v1",
            verifierVersion: "1.0.0",
            evidenceDigest: String(repeating: "9", count: 64),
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
        intentId: String? = nil,
        writerLeaseId: String = "writer-lease-1",
        writerEpoch: Int = 1,
        writerFencingToken: Int = 1,
        writer: EngineeringWorkStatusCloudWriter? = nil,
        currentHead: String = String(repeating: "b", count: 40),
        currentStatusDigest: String = String(repeating: "a", count: 64),
        canonicalRemoteIdentity: String = "https://example.test/repo",
    ) -> EngineeringWorkStatusCloudReadback {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let digest = currentStatusDigest
        let head = currentHead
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
                intentId: intentId ?? authority.projectRef ?? "intent-1",
                intentRevision: 1,
                intentRevisionId: "intent-revision-1",
                intentState: "INTENT_READY",
                frozenScopeDigest: digest,
                terminal: false,
            ),
            repository: EngineeringWorkStatusCloudRepository(
                repositoryId: authority.repositoryId ?? "repo-1",
                repositoryBindingId: authority.goalRepoBindingId ?? "goal-repo-binding-1",
                canonicalRemoteIdentity: canonicalRemoteIdentity,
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
        allowedRelativePaths: [String] = ["Sources/PlanLoopDesktop.swift"],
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
            "allowedRelativePaths": allowedRelativePaths,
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
        message: String = "Timed out waiting for lifecycle state",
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
        try #require(predicate(), Comment(rawValue: message))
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

private class MockLifecycleCloud: DesktopIdentityCloudAPI, DesktopControlSessionResumeCloudAPI, DesktopLeaseCloudAPI, DesktopRepoDiscoveryCloudAPI, DesktopRepositoryDeclarationCloudAPI, DesktopInitialRepositoryLocationCloudAPI, DesktopRepositoryBindingCloudAPI, DesktopGoalRepoSessionBindingCloudAPI, DesktopWorkspaceAdminGoalAuthorityReadbackCloudAPI, DesktopGenesisAdmissionCloudAPI, DesktopFreshSessionWorkContextDiscoveryCloudAPI, DesktopReadonlyCapabilityIssuanceCloudAPI, DesktopMaterialAuthorizationCloudAPI, DesktopAuthoritativeEngineeringWorkStatusCloudAPI, DesktopWriterLeaseAuthorityCloudAPI, CloudDeviceClientTraceConfigurable, @unchecked Sendable {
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
    var fixtureOrganizationId = "00000000-0000-0000-0000-000000000001"
    var fixtureMembershipId = "00000000-0000-0000-0000-000000000003"

    var requestedMembershipId = ""
    var requestedIdempotencyKey = ""
    var createdSessionDeviceId: String?
    var createdSessionCount = 0
    var controlSessionResumeRequestCount = 0
    var managedTransportBootstrapRequestCount = 0
    var expectedControlSessionIds: [String] = []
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
    var providerClientId = "desktop-client"
    var providerScopes = ["openid", "profile"]
    var lastAccessToken: String?
    var humanAuthDiscoveryError: Error?
    var freshSessionRequestCount = 0
    var freshSessionReadback: FreshSessionWorkContextDiscoveryCloudReadback?
    var freshSessionError: Error?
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
    var currentGoalRepoBindingReadbackError: Error?
    var workspaceAdminGoalAuthorityReadback: GoalAuthorityLocationHistoryEnvelope?
    var workspaceAdminGoalAuthorityReadbackError: Error?
    var workspaceAdminGoalAuthorityReadbackRequestCount = 0
    var goalRepoBindingLocationHistoryReadback: GoalRepoSessionBindingLocationHistoryReadback?
    var goalRepoBindingLocationHistoryReadbackError: Error?
    var goalRepoBindingLocationHistoryReadbackCount = 0
    var successorGoalRepoBindingReadback: CurrentGoalRepoBindingReadback?
    var goalRepoBindingSuccessorCallCount = 0
    var lastGoalRepoBindingSuccessorRequest: GoalRepoBindingSuccessorRequest?
    var genesisReceiptForResume: GenesisAdmissionResponse?
    var leaseAcquireCount = 0
    var leaseReleaseCount = 0
    var lastLeaseReleaseAccessToken: String?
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
    var lastEngineeringWorkStatusIntentId: String?
    var lastEngineeringWorkStatusHead: String?
    var lastEngineeringWorkStatusDigest: String?
    var writerLeaseCustodyReadback: DesktopWriterLeaseCustodyReadback?
    var writerLeaseReadbackRequestCount = 0
    var writerLeaseReadbackAccessToken: String?
    var writerLeaseReadbackWorkspaceId: String?
    var writerLeaseReadbackRepositoryBindingId: String?
    var writerLeaseRenewalReadback: DesktopWriterLeaseCustodyReadback?
    var writerLeaseRenewalCallCount = 0
    var writerLeaseRenewalRequest: DesktopWriterLeaseRenewalRequest?
    var writerLeaseRenewalError: Error?
    var renewalOperationOrder: [String] = []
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
        if let humanAuthDiscoveryError { throw humanAuthDiscoveryError }
        return OAuthProviderMetadata(
            providerBindingId: "provider-binding-01",
            authorizationIssuer: providerIssuer,
            canonicalAudience: providerAudience,
            authorizationEndpoint: URL(string: "https://idp.example/authorize")!,
            tokenEndpoint: URL(string: "https://idp.example/token")!,
            clientId: providerClientId,
            scopes: providerScopes,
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
        lastEngineeringWorkStatusIntentId = intentId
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


    func renewWriterLease(
        accessToken: String,
        request: DesktopWriterLeaseRenewalRequest,
    ) async throws -> DesktopWriterLeaseCustodyReadback {
        writerLeaseRenewalCallCount += 1
        writerLeaseRenewalRequest = request
        renewalOperationOrder.append("writerLeaseRenewal")
        if let writerLeaseRenewalError { throw writerLeaseRenewalError }
        guard let writerLeaseRenewalReadback else { throw CloudDeviceClientError.invalidResponse }
        return writerLeaseRenewalReadback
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
        if let freshSessionError { throw freshSessionError }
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

    func resumeControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
        expectedSessionId: String,
    ) async throws -> ControlSessionResponse {
        controlSessionResumeRequestCount += 1
        expectedControlSessionIds.append(expectedSessionId)
        guard expectedSessionId.caseInsensitiveCompare(fixtureSessionId) == .orderedSame else {
            throw CloudDeviceClientError.rejectedWithCode(409, "CONTROL_SESSION_EXPECTED_MISMATCH")
        }
        return try await createControlSession(
            accessToken: accessToken,
            deviceId: deviceId,
            workspaceId: workspaceId,
            projectRef: projectRef,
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
        if let currentGoalRepoBindingReadbackError { throw currentGoalRepoBindingReadbackError }
        guard sessionId == fixtureSessionId, let readback = currentGoalRepoBindingReadback else {
            throw CloudDeviceClientError.invalidResponse
        }
        return readback
    }

    func fetchWorkspaceAdminGoalAuthorityReadback(
        accessToken: String,
        sessionId: String,
        workspaceId: String,
    ) async throws -> GoalAuthorityLocationHistoryEnvelope {
        workspaceAdminGoalAuthorityReadbackRequestCount += 1
        if let workspaceAdminGoalAuthorityReadbackError { throw workspaceAdminGoalAuthorityReadbackError }
        guard let readback = workspaceAdminGoalAuthorityReadback,
              readback.readback.source == "cloud_control_plane",
              (readback.readback.binding?.sessionId ?? readback.readback.session?.sessionId) == sessionId,
              (readback.readback.binding?.workspaceId ?? readback.readback.workspaceId) == workspaceId else {
            throw CloudDeviceClientError.invalidResponse
        }
        return readback
    }

    func fetchGoalRepoBindingLocationHistory(
        accessToken: String,
        expectation: GoalRepoSessionBindingLocationHistoryExpectation,
    ) async throws -> GoalRepoSessionBindingLocationHistoryReadback {
        goalRepoBindingLocationHistoryReadbackCount += 1
        if let goalRepoBindingLocationHistoryReadbackError { throw goalRepoBindingLocationHistoryReadbackError }
        guard expectation.isValid,
              expectation.sessionId == fixtureSessionId,
              expectation.organizationId == fixtureOrganizationId,
              expectation.deviceId == fixtureDeviceId,
              expectation.membershipId == fixtureMembershipId,
              let binding = currentGoalRepoBindingReadback,
              binding == expectation.currentBinding,
              binding.workspaceId == expectation.workspaceId,
              binding.repositoryId == expectation.repositoryId,
              let repository = repositoryDiscoveryEntries.first(where: { $0.logicalRepositoryId == expectation.repositoryId }),
              repository.location.deviceRepositoryLocationId == expectation.deviceRepositoryLocationId,
              repository.location.locationRevision == expectation.locationRevision,
              repository.location.canonicalRepoPathHash == expectation.canonicalRepoPathHash else {
            throw CloudDeviceClientError.invalidResponse
        }
        if let goalRepoBindingLocationHistoryReadback { return goalRepoBindingLocationHistoryReadback }
        let revision = repository.location.locationRevision
        return GoalRepoSessionBindingLocationHistoryReadback(
            sessionId: expectation.sessionId,
            workspaceId: expectation.workspaceId,
            bindingId: binding.bindingId,
            repositoryId: expectation.repositoryId,
            currentRevision: revision,
            previousRevision: revision > 1 ? revision - 1 : nil,
            changedSincePrevious: false,
            historyAvailable: revision > 1,
        )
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
        lastLeaseReleaseAccessToken = accessToken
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

private final class MockLifecycleCandidateVerifierCloud: MockLifecycleCloudWithExecutionJobs, DesktopCandidateVerifierCloudAPI, DesktopCandidateIntegrityEvidenceCloudAPI, @unchecked Sendable {
    var candidateReadCount = 0
    var candidateReadback: CandidateVerifierCloudAuthorityV1?
    private var candidateReadbackObject: [String: Any]?
    var refreshPostWriteDagReadbackOnCandidateReadNumber: Int?
    var onCandidateRead: (@MainActor @Sendable () -> Void)?

    func setCandidateReadback(
        context: DesktopVerifiedTerminalExecutionContext,
        repository: RepoRoot,
        integrity: Bool = false,
        verifierTimeoutMs: Int = 2_000,
    ) throws {
        var object: [String: Any] = ["schemaVersion": 1, "organizationId": context.organizationId, "workspaceId": context.workspaceId,
            "sessionId": context.sessionId, "membershipId": context.membershipId, "deviceId": context.deviceId,
            "goalId": context.goalId, "goalVersionId": context.goalVersionId, "repositoryId": context.repositoryId, "repositoryBindingId": context.repositoryBindingId,
            "authorityRevision": context.authorityRevision, "canonicalRemoteIdentity": repository.normalizedRemoteIdentity!, "branch": repository.defaultBranch!,
            "baselineCommit": context.expectedHead, "jobId": context.engineeringExecutionJobId, "executionRunId": context.executionRunId,
            "writerLeaseId": context.writerLeaseId, "writerEpoch": context.writerEpoch, "writerFencingToken": context.writerFencingToken,
            "allowedRelativePaths": ["README.md"],
            "terminalProofDigest": context.terminalProofDigest, "changedPathsDigest": context.changedPathsDigest,
            "candidateContentDigest": context.candidateContentDigest!, "contractDigest": String(repeating: "d", count: 64), "contractSchemaVersion": 1, "verificationCriteria": [],
            "candidateIntegrityRunEvidenceReadbackV1": [
                "schemaVersion": 1, "state": "NOT_PROVEN",
                "scope": ["organizationId": context.organizationId, "workspaceId": context.workspaceId, "sessionId": context.sessionId,
                    "goalId": context.goalId, "goalVersionId": context.goalVersionId, "repositoryId": context.repositoryId,
                    "repositoryBindingId": context.repositoryBindingId, "authorityRevision": context.authorityRevision,
                    "jobId": context.engineeringExecutionJobId, "executionRunId": context.executionRunId],
                "readbackAt": "2026-09-05T00:00:00.000Z", "sourceSnapshotDigest": NSNull(),
                "candidateIntegrityEvidenceCount": NSNull(), "matchingRunEvidenceCount": NSNull(),
                "producerCompletion": "NOT_PROVEN", "attemptAttribution": "NOT_PROVEN", "evidence": [],
            ],
            "postWriteGoalDagReevaluationV1": [
                "schemaVersion": 1, "state": "NOT_PROVEN", "executionAuthority": "NONE",
                "scope": ["organizationId": context.organizationId, "workspaceId": context.workspaceId, "sessionId": context.sessionId,
                    "membershipId": context.membershipId, "deviceId": context.deviceId, "goalId": context.goalId,
                    "goalVersionId": context.goalVersionId, "repositoryId": context.repositoryId,
                    "repositoryBindingId": context.repositoryBindingId, "authorityRevision": context.authorityRevision,
                    "jobId": context.engineeringExecutionJobId, "executionRunId": context.executionRunId,
                    "writerLeaseId": context.writerLeaseId, "writerEpoch": context.writerEpoch,
                    "writerFencingToken": context.writerFencingToken, "terminalProofDigest": context.terminalProofDigest,
                    "candidateContentDigest": context.candidateContentDigest!],
                "goalVersionDigest": String(repeating: "e", count: 64), "semanticRevision": NSNull(),
                "readbackAt": "2026-09-05T00:00:00.000Z", "sourceGraphDigest": NSNull(),
                "evidenceFreshUntil": NSNull(), "sourceSnapshotDigest": NSNull(), "disposition": "NOT_PROVEN",
                "lanes": [], "laneBlockers": [String: [String]](), "blockers": [], "evidenceReuseEliminations": [],
            ],
        ]
        if integrity {
            object["contractSchemaVersion"] = 2
            object["proofObligationBindings"] = [["obligationId": "candidate-obligation", "claimId": "candidate-claim", "semanticScope": "CANDIDATE_INTEGRITY_V1"]]
            object["verificationCriteria"] = [["criterionId": "candidate-obligation", "description": "candidate integrity only", "required": true, "verification": ["verifierId": RegisteredVerifierV1.qemuReadonlyCandidateId, "verifierVersion": RegisteredVerifierV1.version, "verifierPolicyVersion": RegisteredVerifierV1.policyVersion, "typedParameters": ["timeoutMs": verifierTimeoutMs], "expectedResult": ["status": "PASS"], "freeFormCommand": false]]]
        }
        candidateReadbackObject = object
        candidateReadback = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
    }

    func setCloseoutSemanticRevision(
        _ semanticRevision: Int,
        runState: String = "PROVEN_COMPLETE",
        executionAuthority: String = "NONE",
        readbackAt: String? = nil,
        dagDigest: String = String(repeating: "b", count: 64),
    ) throws {
        guard var object = candidateReadbackObject,
              var runEvidence = object["candidateIntegrityRunEvidenceReadbackV1"] as? [String: Any],
              var goalDag = object["postWriteGoalDagReevaluationV1"] as? [String: Any] else {
            throw CloudDeviceClientError.invalidResponse
        }
        runEvidence["state"] = runState
        if runState == "PROVEN_COMPLETE", runEvidence["sourceSnapshotDigest"] is NSNull {
            runEvidence["sourceSnapshotDigest"] = String(repeating: "c", count: 64)
            runEvidence["candidateIntegrityEvidenceCount"] = 0
            runEvidence["matchingRunEvidenceCount"] = 0
        }
        if let readbackAt { runEvidence["readbackAt"] = readbackAt }
        goalDag["state"] = "COMPILED"
        goalDag["executionAuthority"] = executionAuthority
        goalDag["goalVersionDigest"] = object["contractDigest"]
        goalDag["semanticRevision"] = semanticRevision
        goalDag["sourceGraphDigest"] = String(repeating: "a", count: 64)
        goalDag["sourceSnapshotDigest"] = dagDigest
        goalDag["disposition"] = "ACCEPTANCE_PENDING"
        goalDag["lanes"] = [["laneId": "writer:goal", "mode": "WRITER", "status": "PASS", "dependencies": [] as [String]]]
        if let readbackAt { goalDag["readbackAt"] = readbackAt }
        object["candidateIntegrityRunEvidenceReadbackV1"] = runEvidence
        object["postWriteGoalDagReevaluationV1"] = goalDag
        candidateReadbackObject = object
        candidateReadback = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
    }

    var proofPrepareCount = 0
    var preparedCandidateIntegrityFacts: [CandidateIntegrityEvidenceFactsV1] = []
    var proofSubmitBodies: [Data] = []
    var failFirstProofPost = false
    var nextProofError: CloudDeviceClientError?
    var failFirstProofPrepare = false
    var refreshReusableEvidenceAfterProofPrepare = false
    var refreshReusableEvidenceAfterProofSubmit = false
    var changeAuthorityRevisionAfterProofSubmit = false
    var onProofPrepared: (@MainActor @Sendable () -> Void)?
    func prepareCandidateIntegrityEvidence(facts: CandidateIntegrityEvidenceFactsV1) async throws -> PreparedCandidateIntegrityEvidenceRequestV1 {
        proofPrepareCount += 1
        preparedCandidateIntegrityFacts.append(facts)
        if failFirstProofPrepare && proofPrepareCount == 1 { throw CloudDeviceClientError.rejected(503) }
        let signature = Data(repeating: 0, count: 64).base64EncodedString().replacingOccurrences(of: "=", with: "")
        let envelope = CandidateIntegrityEvidenceEnvelopeV1(schemaVersion: 1, purpose: CandidateIntegrityEvidenceFactsV1.purpose, facts: facts, signature: signature)
        let request = PreparedCandidateIntegrityEvidenceRequestV1(envelope: envelope, encodedBody: try JSONEncoder().encode(envelope))
        if refreshReusableEvidenceAfterProofPrepare { try refreshReusableEvidenceProjection(facts: facts) }
        await onProofPrepared?()
        return request
    }
    func submitCandidateIntegrityEvidence(request: PreparedCandidateIntegrityEvidenceRequestV1) async throws -> CandidateIntegrityEvidenceCloudReceiptV1 {
        proofSubmitBodies.append(request.encodedBody)
        if let error = nextProofError { nextProofError = nil; throw error }
        if failFirstProofPost && proofSubmitBodies.count == 1 { throw CloudDeviceClientError.rejected(503) }
        let facts = request.envelope.facts
        let object: [String: Any] = ["schemaVersion": 1, "purpose": CandidateIntegrityEvidenceFactsV1.purpose, "evidenceClass": "CANDIDATE_INTEGRITY", "producerId": "planloop.cloud.candidate-integrity.v1", "requestId": facts.requestId, "requestDigest": facts.requestDigest!, "evidenceId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "verificationId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "graphClaimId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc", "obligationId": facts.obligationId, "claimId": facts.claimId, "candidateContentDigest": facts.candidateContentDigest, "approvalDigest": String(repeating: "7", count: 64), "observedAt": facts.issuedAt, "freshnessExpiresAt": CandidateIntegrityEvidenceFactsV1.timestamp(CandidateIntegrityEvidenceFactsV1.date(facts.completedAt)!.addingTimeInterval(300))]
        let receipt = try JSONDecoder().decode(CandidateIntegrityEvidenceCloudReceiptV1.self, from: JSONSerialization.data(withJSONObject: object))
        if refreshReusableEvidenceAfterProofSubmit { try refreshReusableEvidenceProjection(facts: facts) }
        if changeAuthorityRevisionAfterProofSubmit { try changeReadbackAuthorityRevision() }
        return receipt
    }

    private func refreshReusableEvidenceProjection(facts: CandidateIntegrityEvidenceFactsV1) throws {
        guard var object = candidateReadbackObject else { throw CloudDeviceClientError.invalidResponse }
        let encoder = JSONEncoder()
        object["reusableCandidateIntegrityEvidence"] = [[
            "schemaVersion": 1,
            "evidenceId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "obligationId": facts.obligationId,
            "claimId": facts.claimId,
            "candidateContentDigest": facts.candidateContentDigest,
            "contractDigest": facts.contractDigest,
            "verifierId": facts.verifierId,
            "verifierVersion": facts.verifierVersion,
            "verifierPolicyVersion": facts.verifierPolicyVersion,
            "runtimeIdentity": try JSONSerialization.jsonObject(with: encoder.encode(facts.runtimeIdentity)),
            "completedAt": facts.completedAt,
            "freshnessExpiresAt": CandidateIntegrityEvidenceFactsV1.timestamp(CandidateIntegrityEvidenceFactsV1.date(facts.completedAt)!.addingTimeInterval(300)),
            "applicabilityDigest": String(repeating: "a", count: 64),
        ]]
        object["candidateIntegrityRunEvidenceReadbackV1"] = [
            "schemaVersion": 1,
            "state": "PROVEN_COMPLETE",
            "scope": ["organizationId": facts.organizationId, "workspaceId": facts.workspaceId, "sessionId": facts.sessionId,
                "goalId": facts.goalId, "goalVersionId": facts.goalVersionId, "repositoryId": facts.repositoryId,
                "repositoryBindingId": facts.repositoryBindingId, "authorityRevision": facts.authorityRevision,
                "jobId": facts.jobId, "executionRunId": facts.executionRunId],
            "readbackAt": facts.issuedAt,
            "sourceSnapshotDigest": String(repeating: "b", count: 64),
            "candidateIntegrityEvidenceCount": 1,
            "matchingRunEvidenceCount": 1,
            "producerCompletion": "NOT_PROVEN",
            "attemptAttribution": "NOT_PROVEN",
            "evidence": [[
                "evidenceId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                "requestId": facts.requestId,
                "laneId": "verifier:\(facts.obligationId)",
                "obligationId": facts.obligationId,
                "claimId": facts.claimId,
                "verifierId": facts.verifierId,
                "verifierVersion": facts.verifierVersion,
                "verifierPolicyVersion": facts.verifierPolicyVersion,
                "candidateContentDigest": facts.candidateContentDigest,
                "payloadDigest": facts.requestDigest!,
                "eventStartedAt": facts.startedAt,
                "eventCompletedAt": facts.completedAt,
                "cloudAcceptedAt": facts.issuedAt,
                "readbackAt": facts.issuedAt,
                "sourceRef": "candidate-integrity-evidence:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                "freshnessExpiresAt": CandidateIntegrityEvidenceFactsV1.timestamp(CandidateIntegrityEvidenceFactsV1.date(facts.completedAt)!.addingTimeInterval(300)),
                "applicability": "REUSABLE",
                "applicabilityReasons": [],
                "applicabilityDigest": String(repeating: "c", count: 64),
                "attemptAttribution": "NOT_PROVEN",
            ]],
        ]
        if var goalDag = object["postWriteGoalDagReevaluationV1"] as? [String: Any] {
            goalDag["readbackAt"] = facts.issuedAt
            object["postWriteGoalDagReevaluationV1"] = goalDag
        }
        candidateReadbackObject = object
        candidateReadback = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func changeReadbackAuthorityRevision() throws {
        guard var object = candidateReadbackObject, let currentRevision = object["authorityRevision"] as? Int else {
            throw CloudDeviceClientError.invalidResponse
        }
        object["authorityRevision"] = currentRevision + 1
        candidateReadbackObject = object
        candidateReadback = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func refreshPostWriteDagReadbackTimestamp() throws {
        guard var object = candidateReadbackObject,
              var dag = object["postWriteGoalDagReevaluationV1"] as? [String: Any] else {
            throw CloudDeviceClientError.invalidResponse
        }
        dag["readbackAt"] = "2026-09-05T00:00:03.000Z"
        object["postWriteGoalDagReevaluationV1"] = dag
        candidateReadbackObject = object
        candidateReadback = try JSONDecoder().decode(CandidateVerifierCloudAuthorityV1.self, from: JSONSerialization.data(withJSONObject: object))
    }

    func fetchCandidateVerifierAuthority(capability: DesktopReadonlyCapabilityGrant, jobId: String, executionRunId: String) async throws -> CandidateVerifierCloudAuthorityV1 {
        candidateReadCount += 1
        if candidateReadCount == refreshPostWriteDagReadbackOnCandidateReadNumber {
            try refreshPostWriteDagReadbackTimestamp()
        }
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
        renewalOperationOrder.append("attestation")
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

private class MockLifecycleCloudWithExecutionJobs: MockLifecycleCloud, DesktopEngineeringExecutionJobCloudAPI, DesktopExecutionAdmissionCloudAPI, DesktopTrustedExecutionIntentCloudAPI, DesktopDispatchedRunReconciliationCloudAPI, @unchecked Sendable {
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
    var consumeEngineeringJobClaimOnRead = false
    var preparedAdmissionIntentIds: [String] = []
    var allowAdmissionPrepare = false
    var submittedAdmissionBodies: [Data] = []
    var submittedAdmissionReadback: ExecutionAdmissionCloudReadback?
    var trustedIntentRequestIds: [String] = []
    var trustedIntentRequestedPaths: [[String]] = []
    var trustedIntentReadback: DesktopTrustedExecutionIntentReadback?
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
        let claimed = engineeringJobClaim
        if consumeEngineeringJobClaimOnRead { engineeringJobClaim = nil }
        return claimed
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
        guard let trustedIntentReadback, trustedIntentReadback.requestId == requestId,
              trustedIntentReadback.directiveIntent.requestedPaths == requestedPaths else {
            throw CloudDeviceClientError.invalidResponse
        }
        return trustedIntentReadback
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

private final class MockLifecycleCloudWithoutDesktopLease: DesktopIdentityCloudAPI, DesktopControlSessionResumeCloudAPI, @unchecked Sendable {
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

    func resumeControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
        expectedSessionId: String,
    ) async throws -> ControlSessionResponse {
        try await base.resumeControlSession(
            accessToken: accessToken,
            deviceId: deviceId,
            workspaceId: workspaceId,
            projectRef: projectRef,
            expectedSessionId: expectedSessionId,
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

private final class MockLifecycleCloudWithoutRepositoryDiscovery: DesktopIdentityCloudAPI, DesktopControlSessionResumeCloudAPI, DesktopLeaseCloudAPI, @unchecked Sendable {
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

    func resumeControlSession(
        accessToken: String,
        deviceId: String,
        workspaceId: String,
        projectRef: String,
        expectedSessionId: String,
    ) async throws -> ControlSessionResponse {
        try await base.resumeControlSession(
            accessToken: accessToken,
            deviceId: deviceId,
            workspaceId: workspaceId,
            projectRef: projectRef,
            expectedSessionId: expectedSessionId,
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
    var revokeRefreshCount = 0
    var revokeAccessCount = 0
    var refreshedTokenInputs: [String] = []
    var refreshIdempotencyKeys: [String?] = []
    var revokedRefreshTokens: [String] = []
    var revokedAccessTokens: [String] = []
    var refreshError: Error?
    var refreshResponse: OAuthTokens?
    var refreshGate: LifecycleResponseGate?

    func authorize(state: String) async throws -> (code: String, verifier: String) {
        authorizeCount += 1
        return ("code-1", "verifier-1")
    }

    func exchangeCode(_ code: String, verifier: String) async throws -> OAuthTokens {
        OAuthTokens(accessToken: "access-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: "refresh-token")
    }

    func refreshAccessToken(_ refreshToken: String) async throws -> OAuthTokens {
        refreshCount += 1
        refreshedTokenInputs.append(refreshToken)
        await refreshGate?.wait()
        if let refreshError { throw refreshError }
        if let refreshResponse { return refreshResponse }
        return OAuthTokens(accessToken: "refreshed-access-token", tokenType: "Bearer", expiresIn: 3600, refreshToken: refreshToken)
    }

    func refreshAccessToken(_ refreshToken: String, idempotencyKey: String?) async throws -> OAuthTokens {
        refreshIdempotencyKeys.append(idempotencyKey)
        return try await refreshAccessToken(refreshToken)
    }

    func revokeRefreshToken(_ refreshToken: String) async throws {
        revokeRefreshCount += 1
        revokedRefreshTokens.append(refreshToken)
    }

    func revokeAccessToken(_ accessToken: String) async throws {
        revokeAccessCount += 1
        revokedAccessTokens.append(accessToken)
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
    private let readGateLock = NSLock()
    private var nextAsyncReadGate: LifecycleResponseGate?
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

    func readBoundAsync() async throws -> StoredOAuthCredential? {
        let gate = readGateLock.withLock {
            defer { nextAsyncReadGate = nil }
            return nextAsyncReadGate
        }
        await gate?.wait()
        return boundValue
    }

    func gateNextAsyncRead(_ gate: LifecycleResponseGate) {
        readGateLock.withLock { nextAsyncReadGate = gate }
    }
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
