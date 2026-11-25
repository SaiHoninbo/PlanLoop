import Darwin
import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct DesktopOwnerCapabilityServiceTests {
    private static let now = Date(timeIntervalSince1970: 1_788_998_400)

    @Test
    func contextReadUsesCurrentBindingFreshExecutionSnapshotAndEarliestExpiry() async throws {
        let binding = Self.makeBinding()
        let capability = Self.makeCapability(expiresAt: Self.now.addingTimeInterval(40))
        let authority = AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot(
            expiresAt: Self.now.addingTimeInterval(90),
            activeGoalRef: "cloud-goal-ref-in-a-different-namespace",
        ))
        let backend = MaterialAuthorizationBackendFake()
        let service = Self.makeService(binding: binding, capability: capability, authority: authority, backend: backend)

        let responseData = await service.handle(Self.request(operation: "material.authorization.context.read"))
        let response = try OwnerCapabilityProtocolV1.decodeResponse(responseData)
        guard case let .contextRead(requestId, context) = response else {
            Issue.record("Expected context-read success, got \(response)")
            return
        }

        #expect(requestId == "request-1")
        #expect(context.authenticated)
        #expect(context.organizationId == binding.organizationId)
        #expect(context.workspaceId == binding.workspaceId)
        #expect(context.sessionId == binding.sessionId)
        #expect(context.deviceId == binding.deviceId)
        #expect(context.repositoryId == binding.repositoryId)
        #expect(context.goalId == binding.goalId)
        #expect(context.authorityRevision == binding.authorityRevision)
        #expect(context.capabilityReference == "cloud.material-authorization")
        #expect(context.contextExpiresAt == Self.timestamp(capability.expiresAt))
        #expect(!String(decoding: responseData, as: UTF8.self).contains(capability.token))

        let fetched = await authority.lastInput
        #expect(fetched?.runId == "run-1")
        #expect(fetched?.sessionId == binding.sessionId)
        #expect(fetched?.deviceId == binding.deviceId)
        #expect(fetched?.purpose == .executionGate)
        #expect(fetched?.expectedAuthorityRevision == binding.authorityRevision)
        #expect(await backend.readCallCount == 0)
        #expect(await backend.consumeCallCount == 0)
    }

    @Test
    func companionRequestCreatesAndReturnsOnlyTheCloudPendingEvent() async throws {
        let binding = Self.makeBinding()
        let capability = Self.makeCapability()
        let authority = AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot())
        let backend = MaterialAuthorizationBackendFake()
        let proposal = MaterialOperationProposal(
            operation: .schemaMigration,
            targetDescription: "PlanLoop production PostgreSQL",
            scopeDescription: "Apply migration 0036 only",
            planDescription: "Use the reviewed migration artifact",
        )
        let event = try Self.makeMaterialEvent(binding: binding, proposal: proposal)
        let requests = MaterialOperationRequestFake(event: event)
        let observer = PendingMaterialOperationObserverFake()
        let service = DesktopOwnerCapabilityService(
            currentOwnerBinding: { binding },
            currentReadonlyCapabilityGrant: { capability },
            runAuthorityVerifier: authority,
            materialAuthorizationBackend: backend,
            requestMaterialOperation: { envelope, requestedProposal in
                try await requests.create(envelope: envelope, proposal: requestedProposal)
            },
            observePendingMaterialOperation: { pending in await observer.record(pending) },
            now: { Self.now },
        )
        let baseRequest = Self.request(operation: "material.authorization.request")
        var requestObject = try #require(JSONSerialization.jsonObject(with: baseRequest) as? [String: Any])
        requestObject["materialOperation"] = [
            "operation": proposal.operation.rawValue,
            "targetDescription": proposal.targetDescription,
            "scopeDescription": proposal.scopeDescription,
            "planDescription": proposal.planDescription,
        ]
        let responseData = await service.handle(try JSONSerialization.data(withJSONObject: requestObject))
        let response = try OwnerCapabilityProtocolV1.decodeResponse(responseData)
        guard case let .request(requestId, returnedEvent) = response else {
            Issue.record("Expected Cloud pending event response, got \(response)")
            return
        }
        #expect(requestId == "request-1")
        #expect(returnedEvent == event)
        #expect(await requests.requestCount == 1)
        #expect(await requests.lastProposal == proposal)
        #expect(await observer.event == event)
        #expect(await backend.readCallCount == 0)
        #expect(await backend.consumeCallCount == 0)
        #expect(!String(decoding: responseData, as: UTF8.self).contains(capability.token))
    }

    @Test
    func companionRequestRejectsEventFromDifferentRepository() async throws {
        let binding = Self.makeBinding()
        let proposal = MaterialOperationProposal(
            operation: .schemaMigration,
            targetDescription: "PlanLoop production PostgreSQL",
            scopeDescription: "Apply migration 0036 only",
            planDescription: "Use the reviewed migration artifact",
        )
        let wrongBinding = Self.makeBinding()
        let wrongEvent = try Self.makeMaterialEvent(binding: wrongBinding, proposal: proposal, repositoryId: "other-repository")
        let requests = MaterialOperationRequestFake(event: wrongEvent)
        let observer = PendingMaterialOperationObserverFake()
        let backend = MaterialAuthorizationBackendFake()
        let service = DesktopOwnerCapabilityService(
            currentOwnerBinding: { binding },
            currentReadonlyCapabilityGrant: { Self.makeCapability() },
            runAuthorityVerifier: AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot()),
            materialAuthorizationBackend: backend,
            requestMaterialOperation: { envelope, requestedProposal in
                try await requests.create(envelope: envelope, proposal: requestedProposal)
            },
            observePendingMaterialOperation: { pending in await observer.record(pending) },
            now: { Self.now },
        )
        let baseRequest = Self.request(operation: "material.authorization.request")
        var requestObject = try #require(JSONSerialization.jsonObject(with: baseRequest) as? [String: Any])
        requestObject["materialOperation"] = [
            "operation": proposal.operation.rawValue,
            "targetDescription": proposal.targetDescription,
            "scopeDescription": proposal.scopeDescription,
            "planDescription": proposal.planDescription,
        ]
        let response = try OwnerCapabilityProtocolV1.decodeResponse(
            await service.handle(try JSONSerialization.data(withJSONObject: requestObject)),
        )
        guard case let .rejected(_, _, code) = response else {
            Issue.record("Expected Cloud event binding rejection, got \(response)")
            return
        }
        #expect(code == .bindingMismatch)
        #expect(await observer.event == nil)
    }

    @Test
    func runMismatchIsRejectedWithoutMaterialAuthorizationCall() async throws {
        let binding = Self.makeBinding()
        let authority = AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot(runId: "other-run"))
        let backend = MaterialAuthorizationBackendFake()
        let service = Self.makeService(
            binding: binding,
            capability: Self.makeCapability(),
            authority: authority,
            backend: backend,
        )

        let response = try OwnerCapabilityProtocolV1.decodeResponse(
            await service.handle(Self.request(operation: "material.authorization.context.read")),
        )
        guard case let .rejected(requestId, operation, code) = response else {
            Issue.record("Expected run mismatch rejection, got \(response)")
            return
        }
        #expect(requestId == "request-1")
        #expect(operation == "material.authorization.context.read")
        #expect(code == .runMismatch)
        #expect(await backend.readCallCount == 0)
        #expect(await backend.consumeCallCount == 0)
    }

    @Test
    func authoritySnapshotMustMatchSessionWorkspaceDeviceRepositoryAndRevision() async throws {
        let mismatches: [(SessionAuthoritySnapshot, OwnerCapabilityProtocolV1.RejectionCode)] = [
            (Self.makeSnapshot(sessionId: "other-session"), .sessionMismatch),
            (Self.makeSnapshot(workspaceId: "other-workspace"), .bindingMismatch),
            (Self.makeSnapshot(deviceId: "other-device"), .bindingMismatch),
            (Self.makeSnapshot(repositoryId: "other-repository"), .repositoryMismatch),
            (Self.makeSnapshot(authorityRevision: 9, expectedAuthorityRevision: 9), .authorityRevisionMismatch),
            (Self.makeSnapshot(expiresAt: Self.now.addingTimeInterval(-1)), .ownerNotReady),
        ]

        for (snapshot, expectedCode) in mismatches {
            let backend = MaterialAuthorizationBackendFake()
            let authority = AuthoritySnapshotVerifierFake(snapshot: snapshot)
            let service = Self.makeService(
                binding: Self.makeBinding(),
                capability: Self.makeCapability(),
                authority: authority,
                backend: backend,
            )
            let response = try OwnerCapabilityProtocolV1.decodeResponse(
                await service.handle(Self.request(operation: "material.authorization.context.read")),
            )
            guard case let .rejected(_, _, code) = response else {
                Issue.record("Expected snapshot mismatch rejection, got \(response)")
                continue
            }
            #expect(code == expectedCode)
            #expect(await backend.readCallCount == 0)
            #expect(await backend.consumeCallCount == 0)
        }
    }

    @Test
    func bindingAndCapabilityCustodyMismatchesFailClosed() async throws {
        let binding = Self.makeBinding()
        let authority = AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot())
        let backend = MaterialAuthorizationBackendFake()
        let service = Self.makeService(
            binding: binding,
            capability: Self.makeCapability(sessionId: "other-session"),
            authority: authority,
            backend: backend,
        )

        let mismatchedBinding = try OwnerCapabilityProtocolV1.decodeResponse(
            await service.handle(Self.request(operation: "material.authorization.context.read", bindingId: "other-binding")),
        )
        guard case let .rejected(_, _, bindingCode) = mismatchedBinding else {
            Issue.record("Expected binding mismatch rejection, got \(mismatchedBinding)")
            return
        }
        #expect(bindingCode == .bindingMismatch)

        let mismatchedCapabilitySession = try OwnerCapabilityProtocolV1.decodeResponse(
            await service.handle(Self.request(operation: "material.authorization.context.read")),
        )
        guard case let .rejected(_, _, sessionCode) = mismatchedCapabilitySession else {
            Issue.record("Expected capability session mismatch rejection, got \(mismatchedCapabilitySession)")
            return
        }
        #expect(sessionCode == .sessionMismatch)
        #expect(await authority.fetchCount == 0)
        #expect(await backend.readCallCount == 0)

        let goalMismatch = try OwnerCapabilityProtocolV1.decodeResponse(
            await service.handle(Self.request(operation: "material.authorization.context.read", goalId: "other-goal")),
        )
        guard case let .rejected(_, _, goalCode) = goalMismatch else {
            Issue.record("Expected Goal mismatch rejection, got \(goalMismatch)")
            return
        }
        #expect(goalCode == .goalMismatch)

        let revisionMismatch = try OwnerCapabilityProtocolV1.decodeResponse(
            await service.handle(Self.request(operation: "material.authorization.context.read", authorityRevision: 9)),
        )
        guard case let .rejected(_, _, revisionCode) = revisionMismatch else {
            Issue.record("Expected authority revision rejection, got \(revisionMismatch)")
            return
        }
        #expect(revisionCode == .authorityRevisionMismatch)
        #expect(await authority.fetchCount == 0)

        let expiredCapabilityBackend = MaterialAuthorizationBackendFake()
        let expiredCapabilityAuthority = AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot())
        let expiredCapabilityService = Self.makeService(
            binding: binding,
            capability: Self.makeCapability(expiresAt: Self.now.addingTimeInterval(-1)),
            authority: expiredCapabilityAuthority,
            backend: expiredCapabilityBackend,
        )
        let expiredCapabilityResponse = try OwnerCapabilityProtocolV1.decodeResponse(
            await expiredCapabilityService.handle(Self.request(operation: "material.authorization.context.read")),
        )
        guard case let .rejected(_, _, expiredCapabilityCode) = expiredCapabilityResponse else {
            Issue.record("Expected expired capability rejection, got \(expiredCapabilityResponse)")
            return
        }
        #expect(expiredCapabilityCode == .ownerNotReady)
        #expect(await expiredCapabilityAuthority.fetchCount == 0)
    }

    @Test
    func readUsesGrantIdentityAsCloudExpectationAndReturnsAuthoritativeMutableState() async throws {
        let binding = Self.makeBinding()
        let requestData = try Self.sharedMaterialRequest(named: "read-request-expired-grant-remains-shape-only")
        let parsedRequest = try OwnerCapabilityProtocolV1.decodeRequest(requestData, now: Self.now)
        guard case let .read(_, requestedGrant) = parsedRequest else {
            Issue.record("Expected shared read request fixture")
            return
        }
        let cloudReadback = Self.makeAuthorizationGrant(status: .expired, replayCount: 1)
        let capability = Self.makeCapability()
        let backend = MaterialAuthorizationBackendFake(readResult: cloudReadback)
        let service = Self.makeService(
            binding: binding,
            capability: capability,
            authority: AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot()),
            backend: backend,
        )

        let rawResponse = await service.handle(requestData)
        let response = try OwnerCapabilityProtocolV1.decodeResponse(rawResponse)
        guard case let .read(requestId, grant) = response else {
            Issue.record("Expected material read success, got \(response)")
            return
        }
        #expect(requestId == "request-1")
        #expect(grant.status == .expired)
        #expect(grant.replayCount == 1)

        let readCall = await backend.lastReadCall
        #expect(readCall?.owner == DesktopMaterialAuthorizationOwnerContext(
            organizationId: binding.organizationId,
            workspaceId: binding.workspaceId,
            sessionId: binding.sessionId,
            deviceId: binding.deviceId,
        ))
        #expect(readCall?.expectation == DesktopMaterialAuthorizationExpectation(grant: requestedGrant))
        #expect(Self.sameCapabilityGrant(readCall?.capability, capability))
        #expect(String(data: rawResponse, encoding: .utf8)?.contains(capability.token) == false)
        #expect(await backend.consumeCallCount == 0)
    }

    @Test
    func ownerBindingAndCapabilityRotationsDuringBackendCallFailClosed() async throws {
        let requestData = try Self.sharedMaterialRequest(named: "read-request-expired-grant-remains-shape-only")
        guard case .read = try OwnerCapabilityProtocolV1.decodeRequest(requestData, now: Self.now) else {
            Issue.record("Expected shared read request fixture")
            return
        }

        let originalBinding = Self.makeBinding()
        let originalCapability = Self.makeCapability()
        let rotatedBindingState = OwnerCapabilityStateFake(binding: originalBinding, capability: originalCapability)
        let rotatedBindingBackend = MaterialAuthorizationBackendFake(
            readResult: Self.makeAuthorizationGrant(),
            onRead: { await rotatedBindingState.rotateBinding(to: Self.makeBinding(authorityRevision: 9)) },
        )
        let rotatedBindingService = Self.makeService(
            binding: originalBinding,
            capability: originalCapability,
            authority: AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot()),
            backend: rotatedBindingBackend,
            state: rotatedBindingState,
        )

        let rotatedBindingResponse = try OwnerCapabilityProtocolV1.decodeResponse(
            await rotatedBindingService.handle(requestData),
        )
        guard case let .rejected(_, _, bindingCode) = rotatedBindingResponse else {
            Issue.record("Expected rotated owner binding rejection, got \(rotatedBindingResponse)")
            return
        }
        #expect(bindingCode == .bindingMismatch)
        #expect(await rotatedBindingBackend.readCallCount == 1)
        #expect(Self.sameCapabilityGrant(await rotatedBindingBackend.lastReadCall?.capability, originalCapability))

        let rotatedCapabilityState = OwnerCapabilityStateFake(binding: originalBinding, capability: originalCapability)
        let rotatedCapability = Self.makeCapability(token: "rotated-desktop-memory-only-capability-secret")
        let rotatedCapabilityBackend = MaterialAuthorizationBackendFake(
            readResult: Self.makeAuthorizationGrant(),
            onRead: { await rotatedCapabilityState.rotateCapability(to: rotatedCapability) },
        )
        let rotatedCapabilityService = Self.makeService(
            binding: originalBinding,
            capability: originalCapability,
            authority: AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot()),
            backend: rotatedCapabilityBackend,
            state: rotatedCapabilityState,
        )

        let rotatedCapabilityResponse = try OwnerCapabilityProtocolV1.decodeResponse(
            await rotatedCapabilityService.handle(requestData),
        )
        guard case let .rejected(_, _, capabilityCode) = rotatedCapabilityResponse else {
            Issue.record("Expected rotated capability rejection, got \(rotatedCapabilityResponse)")
            return
        }
        #expect(capabilityCode == .ownerNotReady)
        #expect(await rotatedCapabilityBackend.readCallCount == 1)
        #expect(Self.sameCapabilityGrant(await rotatedCapabilityBackend.lastReadCall?.capability, originalCapability))
    }

    @Test
    func ownerBindingAndCapabilityRotationsDuringConsumeFailClosed() async throws {
        // The backend may already have committed the consume. This only proves
        // Desktop will not report success after its binding or capability rotates.
        let requestData = try Self.sharedMaterialRequest(named: "consume-request-has-distinct-correlation-and-idempotency-ids")
        guard case let .consume(_, requestedGrant, consumptionRef, consumedBy, _) =
            try OwnerCapabilityProtocolV1.decodeRequest(requestData, now: Self.now)
        else {
            Issue.record("Expected shared consume request fixture")
            return
        }

        let originalBinding = Self.makeBinding()
        let originalCapability = Self.makeCapability()
        let consumedGrant = Self.makeAuthorizationGrant(
            status: .consumed,
            planDigest: requestedGrant.planDigest,
            consumedAt: Self.timestamp(Self.now.addingTimeInterval(2)),
            consumedBy: consumedBy,
            consumptionRef: consumptionRef,
        )

        let rotatedBindingState = OwnerCapabilityStateFake(binding: originalBinding, capability: originalCapability)
        let rotatedBindingBackend = MaterialAuthorizationBackendFake(
            consumeResult: consumedGrant,
            onConsume: { await rotatedBindingState.rotateBinding(to: Self.makeBinding(authorityRevision: 9)) },
        )
        let rotatedBindingService = Self.makeService(
            binding: originalBinding,
            capability: originalCapability,
            authority: AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot()),
            backend: rotatedBindingBackend,
            state: rotatedBindingState,
        )

        let rotatedBindingResponse = try OwnerCapabilityProtocolV1.decodeResponse(
            await rotatedBindingService.handle(requestData),
        )
        guard case let .rejected(_, _, bindingCode) = rotatedBindingResponse else {
            Issue.record("Expected post-consume owner binding rejection, got \(rotatedBindingResponse)")
            return
        }
        #expect(bindingCode == .bindingMismatch)
        #expect(await rotatedBindingBackend.consumeCallCount == 1)
        #expect(Self.sameCapabilityGrant(await rotatedBindingBackend.lastConsumeCall?.capability, originalCapability))
        #expect(await rotatedBindingBackend.lastConsumeCall?.consumptionRef == consumptionRef)

        let rotatedCapabilityState = OwnerCapabilityStateFake(binding: originalBinding, capability: originalCapability)
        let rotatedCapability = Self.makeCapability(token: "rotated-desktop-memory-only-capability-secret")
        let rotatedCapabilityBackend = MaterialAuthorizationBackendFake(
            consumeResult: consumedGrant,
            onConsume: { await rotatedCapabilityState.rotateCapability(to: rotatedCapability) },
        )
        let rotatedCapabilityService = Self.makeService(
            binding: originalBinding,
            capability: originalCapability,
            authority: AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot()),
            backend: rotatedCapabilityBackend,
            state: rotatedCapabilityState,
        )

        let rotatedCapabilityResponse = try OwnerCapabilityProtocolV1.decodeResponse(
            await rotatedCapabilityService.handle(requestData),
        )
        guard case let .rejected(_, _, capabilityCode) = rotatedCapabilityResponse else {
            Issue.record("Expected post-consume capability rejection, got \(rotatedCapabilityResponse)")
            return
        }
        #expect(capabilityCode == .ownerNotReady)
        #expect(await rotatedCapabilityBackend.consumeCallCount == 1)
        #expect(Self.sameCapabilityGrant(await rotatedCapabilityBackend.lastConsumeCall?.capability, originalCapability))
        #expect(await rotatedCapabilityBackend.lastConsumeCall?.consumptionRef == consumptionRef)
    }

    @Test
    func materialGrantGoalAndRevisionMustMatchOwnerBinding() async throws {
        for (grantGoalId, grantRevision, expectedCode) in [
            ("other-goal", 8, OwnerCapabilityProtocolV1.RejectionCode.goalMismatch),
            ("goal-1", 9, OwnerCapabilityProtocolV1.RejectionCode.authorityRevisionMismatch),
        ] {
            let requestData = try Self.sharedMaterialRequest(
                named: "read-request-expired-grant-remains-shape-only",
                grantGoalId: grantGoalId,
                grantAuthorityRevision: grantRevision,
            )
            let backend = MaterialAuthorizationBackendFake(readResult: Self.makeAuthorizationGrant())
            let service = Self.makeService(
                binding: Self.makeBinding(),
                capability: Self.makeCapability(),
                authority: AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot()),
                backend: backend,
            )
            let response = try OwnerCapabilityProtocolV1.decodeResponse(await service.handle(requestData))
            guard case let .rejected(_, _, code) = response else {
                Issue.record("Expected grant binding rejection, got \(response)")
                continue
            }
            #expect(code == expectedCode)
            #expect(await backend.readCallCount == 0)
        }
    }

    @Test
    func consumeKeepsStableCloudIdempotencyReferenceAndAcceptsCloudLedgerTime() async throws {
        let requestData = try Self.sharedMaterialRequest(named: "consume-request-has-distinct-correlation-and-idempotency-ids")
        guard case let .consume(_, requestedGrant, _, _, _) = try OwnerCapabilityProtocolV1.decodeRequest(requestData, now: Self.now) else {
            Issue.record("Expected shared consume request fixture")
            return
        }
        let authoritativeTime = Self.timestamp(Self.now.addingTimeInterval(2))
        let consumedGrant = Self.makeAuthorizationGrant(
            status: .consumed,
            planDigest: requestedGrant.planDigest,
            consumedAt: authoritativeTime,
            consumedBy: "companion-1",
            consumptionRef: "cloud-consumption-1",
        )
        let capability = Self.makeCapability()
        let backend = MaterialAuthorizationBackendFake(consumeResult: consumedGrant)
        let service = Self.makeService(
            binding: Self.makeBinding(),
            capability: capability,
            authority: AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot()),
            backend: backend,
        )

        let response = try OwnerCapabilityProtocolV1.decodeResponse(await service.handle(requestData))
        guard case let .consume(requestId, grant) = response else {
            Issue.record("Expected material consume success, got \(response)")
            return
        }
        #expect(requestId == "request-1")
        #expect(grant.consumptionRef == "cloud-consumption-1")
        #expect(grant.consumedBy == "companion-1")
        #expect(grant.consumedAt == authoritativeTime)
        #expect(grant.consumedAt != Self.timestamp(Self.now))

        let consumeCall = await backend.lastConsumeCall
        #expect(consumeCall?.consumptionRef == "cloud-consumption-1")
        #expect(consumeCall?.consumedBy == "companion-1")
        #expect(consumeCall?.expectation == DesktopMaterialAuthorizationExpectation(grant: requestedGrant))
        #expect(Self.sameCapabilityGrant(consumeCall?.capability, capability))
    }

    @Test
    func parseAndTransportFailuresUseTheProtocolEncoderFallbackEnvelope() async throws {
        let service = Self.makeService(
            binding: Self.makeBinding(),
            capability: Self.makeCapability(),
            authority: AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot()),
            backend: MaterialAuthorizationBackendFake(),
        )

        let parseFailure = try OwnerCapabilityProtocolV1.decodeResponse(await service.handle(Data("{".utf8)))
        guard case let .rejected(requestId, operation, code) = parseFailure else {
            Issue.record("Expected bounded parse rejection, got \(parseFailure)")
            return
        }
        #expect(requestId == OwnerCapabilityProtocolV1.fallbackRequestId)
        #expect(operation == OwnerCapabilityProtocolV1.fallbackOperation)
        #expect(code == .invalidRequest)

        let tooLarge = try OwnerCapabilityProtocolV1.decodeResponse(
            DesktopOwnerCapabilityService.transportFailureResponse(.frameTooLarge),
        )
        guard case let .rejected(largeId, largeOperation, largeCode) = tooLarge else {
            Issue.record("Expected bounded oversized-frame rejection, got \(tooLarge)")
            return
        }
        #expect(largeId == OwnerCapabilityProtocolV1.fallbackRequestId)
        #expect(largeOperation == OwnerCapabilityProtocolV1.fallbackOperation)
        #expect(largeCode == .invalidRequest)

        let unavailable = try OwnerCapabilityProtocolV1.decodeResponse(
            DesktopOwnerCapabilityService.transportFailureResponse(.handlerUnavailable),
        )
        guard case let .rejected(unavailableId, unavailableOperation, unavailableCode) = unavailable else {
            Issue.record("Expected bounded unavailable-handler rejection, got \(unavailable)")
            return
        }
        #expect(unavailableId == OwnerCapabilityProtocolV1.fallbackRequestId)
        #expect(unavailableOperation == OwnerCapabilityProtocolV1.fallbackOperation)
        #expect(unavailableCode == .ownerNotReady)
    }

    @Test
    func socketAdapterRoutesServiceAndBoundsOversizedFrameFailure() async throws {
        let path = try Self.makeSocketPath()
        let service = Self.makeService(
            binding: Self.makeBinding(),
            capability: Self.makeCapability(),
            authority: AuthoritySnapshotVerifierFake(snapshot: Self.makeSnapshot()),
            backend: MaterialAuthorizationBackendFake(),
        )
        let adapter = OwnerCapabilitySocketAdapter(path: path, service: service, maximumFrameSize: 1_024)
        try adapter.start()
        defer {
            adapter.stop()
            try? FileManager.default.removeItem(at: path.deletingLastPathComponent())
        }

        #expect(try adapter.fileMode() == 0o600)
        #expect(try adapter.isOwnedByCurrentUser())

        var contextRequest = Self.request(operation: "material.authorization.context.read")
        contextRequest.append(0x0A)
        let contextBytes = try AuthorityBrokerUnixSocketTestClient.roundTrip(contextRequest, to: path)
        let contextResponse = try OwnerCapabilityProtocolV1.decodeResponse(Data(contextBytes.dropLast()))
        guard case .contextRead = contextResponse else {
            Issue.record("Expected owner capability service response through socket, got \(contextResponse)")
            return
        }
        #expect(!String(decoding: contextBytes, as: UTF8.self).contains("desktop-memory-only-capability-secret"))

        let oversized = try AuthorityBrokerUnixSocketTestClient.roundTrip(
            Data(repeating: 0x61, count: 1_024),
            to: path,
        )
        let decoded = try OwnerCapabilityProtocolV1.decodeResponse(Data(oversized.dropLast()))
        guard case let .rejected(requestId, operation, code) = decoded else {
            Issue.record("Expected adapter transport rejection, got \(decoded)")
            return
        }
        #expect(requestId == OwnerCapabilityProtocolV1.fallbackRequestId)
        #expect(operation == OwnerCapabilityProtocolV1.fallbackOperation)
        #expect(code == .invalidRequest)
        #expect(oversized.count < 256)
    }

    private static func makeMaterialEvent(
        binding: DesktopCompanionOwnerBinding,
        proposal: MaterialOperationProposal,
        repositoryId: String? = nil,
    ) throws -> PendingMaterialOperationEvent {
        try PendingMaterialOperationEvent(
            eventId: "event-1",
            organizationId: binding.organizationId,
            workspaceId: binding.workspaceId,
            sessionId: binding.sessionId,
            deviceId: binding.deviceId,
            repositoryId: repositoryId ?? binding.repositoryId,
            goalId: binding.goalId,
            operation: proposal.operation,
            scopeDigest: String(repeating: "a", count: 64),
            targetDigest: String(repeating: "b", count: 64),
            planDigest: String(repeating: "c", count: 64),
            authorityRevision: binding.authorityRevision,
            targetDescription: proposal.targetDescription,
            scopeDescription: proposal.scopeDescription,
            planDescription: proposal.planDescription,
            createdAt: Self.timestamp(Self.now),
            expiresAt: Self.timestamp(Self.now.addingTimeInterval(300)),
        )
    }

    private static func makeService(
        binding: DesktopCompanionOwnerBinding,
        capability: DesktopReadonlyCapabilityGrant,
        authority: AuthoritySnapshotVerifierFake,
        backend: MaterialAuthorizationBackendFake,
        state suppliedState: OwnerCapabilityStateFake? = nil,
    ) -> DesktopOwnerCapabilityService {
        let state = suppliedState ?? OwnerCapabilityStateFake(binding: binding, capability: capability)
        return DesktopOwnerCapabilityService(
            currentOwnerBinding: { await state.binding() },
            currentReadonlyCapabilityGrant: { await state.capability() },
            runAuthorityVerifier: authority,
            materialAuthorizationBackend: backend,
            now: { Self.now },
        )
    }

    private static func makeBinding(authorityRevision: Int = 8) -> DesktopCompanionOwnerBinding {
        let now = Self.now
        let digest = String(repeating: "a", count: 64)
        let head = String(repeating: "b", count: 40)
        let authority = DesktopIdentityAuthority(
            deviceId: "device-1",
            sessionId: "session-1",
            organizationId: "org-1",
            workspaceId: "workspace-1",
            membershipId: "membership-1",
            deviceStatus: "ACTIVE",
            sessionStatus: "ACTIVE",
            repositoryId: "repo-1",
            activeGoalRef: "active-goal-ref-in-cloud-namespace",
            goalId: "goal-1",
            goalVersionId: "goal-version-1",
            goalRepoBindingId: "goal-repo-binding-1",
            authorityRevision: authorityRevision,
            endpointIdentity: nil,
            managedRuntime: nil,
            repositoryBindings: [],
        )
        let readback = EngineeringWorkStatusCloudReadback(
            contractVersion: 1,
            authority: "CLOUD_AUTHORITATIVE",
            source: "CLOUD_CONTROL_PLANE",
            observedAt: Self.timestamp(now),
            freshness: "FRESH",
            identity: EngineeringWorkStatusCloudIdentity(
                organizationId: "org-1",
                workspaceId: "workspace-1",
                sessionId: "session-1",
                deviceId: "device-1",
                membershipId: "membership-1",
                authorityRevision: authorityRevision,
                sessionStatus: "ACTIVE",
            ),
            goal: EngineeringWorkStatusCloudGoal(
                goalId: "goal-1",
                goalRef: "active-goal-ref-in-cloud-namespace",
                goalVersionId: "goal-version-1",
                goalVersion: 1,
                intentId: "intent-1",
                intentRevision: 1,
                intentRevisionId: "intent-revision-1",
                intentState: "INTENT_READY",
                frozenScopeDigest: digest,
                terminal: false,
            ),
            repository: EngineeringWorkStatusCloudRepository(
                repositoryId: "repo-1",
                repositoryBindingId: "goal-repo-binding-1",
                canonicalRemoteIdentity: "https://example.test/repo",
                branch: "main",
                inheritedHead: head,
                inheritedStatusDigest: digest,
                currentBranch: "main",
                currentHead: head,
                currentStatusDigest: digest,
            ),
            writer: EngineeringWorkStatusCloudWriter(
                status: "ACTIVE",
                writerAuthority: "ACTIVE",
                leaseId: "lease-1",
                epoch: 1,
                fencingToken: 1,
                expiresAt: Self.timestamp(now.addingTimeInterval(600)),
                reason: "fixture",
            ),
            authorityRevision: EngineeringWorkStatusCloudAuthorityRevision(value: authorityRevision, status: "MATCH", reason: "fixture"),
            runtime: EngineeringWorkStatusCloudRuntime(status: "NOT_PROVEN", reason: "fixture"),
            localObservationAttestation: EngineeringWorkStatusCloudObservationAttestation(
                status: "ATTESTED",
                requestId: "observation-1",
                issuedAt: Self.timestamp(now),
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
        return DesktopCompanionOwnerBinding(authority: authority, readback: readback, now: now)!
    }

    private static func makeSnapshot(
        runId: String = "run-1",
        sessionId: String = "session-1",
        deviceId: String = "device-1",
        repositoryId: String = "repo-1",
        authorityRevision: Int = 8,
        expectedAuthorityRevision: Int? = 8,
        workspaceId: String = "workspace-1",
        expiresAt: Date = Self.now.addingTimeInterval(120),
        activeGoalRef: String = "different-cloud-goal-ref",
    ) -> SessionAuthoritySnapshot {
        .active(ActiveAuthoritySnapshot(
            snapshotVersion: 1,
            snapshotKind: .activeAuthority,
            requestId: "request-1",
            runId: runId,
            purpose: .executionGate,
            sessionId: sessionId,
            workspaceId: workspaceId,
            deviceId: deviceId,
            projectId: "project-1",
            repositoryId: repositoryId,
            activeGoalRef: activeGoalRef,
            authorityRevision: authorityRevision,
            expectedAuthorityRevision: expectedAuthorityRevision,
            sessionStatus: .active,
            deviceStatus: .active,
            observedAt: Self.timestamp(Self.now),
            expiresAt: Self.timestamp(expiresAt),
            classificationReasons: [],
        ))
    }

    private static func makeCapability(
        sessionId: String = "session-1",
        token: String = "desktop-memory-only-capability-secret",
        expiresAt: Date = Self.now.addingTimeInterval(60),
    ) -> DesktopReadonlyCapabilityGrant {
        DesktopReadonlyCapabilityGrant(
            capabilityId: "capability-1",
            sessionId: sessionId,
            token: token,
            scope: .readonlyFilesystem,
            expiresAt: expiresAt,
        )
    }

    private static func sameCapabilityGrant(
        _ lhs: DesktopReadonlyCapabilityGrant?,
        _ rhs: DesktopReadonlyCapabilityGrant,
    ) -> Bool {
        guard let lhs else { return false }
        return lhs.capabilityId == rhs.capabilityId
            && lhs.sessionId == rhs.sessionId
            && lhs.token == rhs.token
            && lhs.scope == rhs.scope
            && lhs.expiresAt == rhs.expiresAt
    }

    private static func makeAuthorizationGrant(
        status: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant.Status = .active,
        replayCount: Int = 0,
        planDigest: String? = String(repeating: "b", count: 64),
        consumedAt: String? = nil,
        consumedBy: String? = nil,
        consumptionRef: String? = nil,
    ) -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant {
        OwnerCapabilityProtocolV1.MaterialAuthorizationGrant(
            contractVersion: 1,
            approvalRef: "approval-1",
            goalId: "goal-1",
            operation: "PRODUCTION_MUTATION",
            scopeDigest: String(repeating: "a", count: 64),
            targetDigest: nil,
            planDigest: planDigest,
            authorityRevision: 8,
            approvedAt: Self.timestamp(Self.now.addingTimeInterval(-30)),
            expiresAt: nil,
            status: status,
            replayPolicy: .singleUse,
            replayCount: replayCount,
            lastReplayedAt: nil,
            consumedAt: consumedAt,
            consumedBy: consumedBy,
            consumptionRef: consumptionRef,
        )
    }

    private static func request(
        operation: String,
        bindingId: String = "owner-binding-session-1-8",
        sessionId: String = "session-1",
        repositoryId: String = "repo-1",
        goalId: String = "goal-1",
        authorityRevision: Int = 8,
        grant: [String: Any]? = nil,
        consumptionRef: String? = nil,
        consumedBy: String? = nil,
        consumedAt: String? = nil,
    ) -> Data {
        var object: [String: Any] = [
            "protocolVersion": 1,
            "requestId": "request-1",
            "runId": "run-1",
            "bindingId": bindingId,
            "sessionId": sessionId,
            "repositoryId": repositoryId,
            "goalId": goalId,
            "authorityRevision": authorityRevision,
            "capabilityReference": "cloud.material-authorization",
            "requestedAt": Self.timestamp(Self.now),
            "requestExpiresAt": Self.timestamp(Self.now.addingTimeInterval(30)),
            "operation": operation,
        ]
        if let grant { object["grant"] = grant }
        if let consumptionRef { object["consumptionRef"] = consumptionRef }
        if let consumedBy { object["consumedBy"] = consumedBy }
        if let consumedAt { object["consumedAt"] = consumedAt }
        return try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    }

    private static func sharedMaterialRequest(
        named name: String,
        grantGoalId: String = "goal-1",
        grantAuthorityRevision: Int = 8,
    ) throws -> Data {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var fixtureURL: URL?
        while directory.path != "/" {
            let candidate = directory
                .appendingPathComponent("packages/shared-contracts/tests/fixtures/ownerCapabilityProtocolV1.json")
            if FileManager.default.fileExists(atPath: candidate.path) {
                fixtureURL = candidate
                break
            }
            let parent = directory.deletingLastPathComponent()
            if parent == directory { break }
            directory = parent
        }
        let url = try #require(fixtureURL)
        let fixtureData = try Data(contentsOf: url)
        let fixtures = try #require(JSONSerialization.jsonObject(with: fixtureData) as? [String: Any])
        let requests = try #require(fixtures["requests"] as? [[String: Any]])
        let fixture = try #require(requests.first { $0["name"] as? String == name })
        var request = try #require(fixture["json"] as? [String: Any])
        request["requestId"] = "request-1"
        request["runId"] = "run-1"
        request["bindingId"] = "owner-binding-session-1-8"
        request["sessionId"] = "session-1"
        request["repositoryId"] = "repo-1"
        request["goalId"] = "goal-1"
        request["authorityRevision"] = 8
        request["requestedAt"] = timestamp(now)
        request["requestExpiresAt"] = timestamp(now.addingTimeInterval(30))
        if var grant = request["grant"] as? [String: Any] {
            grant["goalId"] = grantGoalId
            grant["authorityRevision"] = grantAuthorityRevision
            request["grant"] = grant
        }
        if request["operation"] as? String == "material.authorization.consume" {
            request["consumptionRef"] = "cloud-consumption-1"
            request["consumedBy"] = "companion-1"
            request["consumedAt"] = timestamp(now)
        }
        return try JSONSerialization.data(withJSONObject: request, options: [.sortedKeys])
    }

    private static func timestamp(_ date: Date) -> String {
        OwnerCapabilityProtocolV1DateFormatter.make().string(from: date)
    }

    private static func makeSocketPath() throws -> URL {
        let cacheDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .resolvingSymlinksInPath()
        let parent = cacheDirectory.appendingPathComponent("pl-owner-\(UUID().uuidString.prefix(8))", isDirectory: true)
        try FileManager.default.createDirectory(
            at: parent,
            withIntermediateDirectories: false,
            attributes: [.posixPermissions: NSNumber(value: 0o700)],
        )
        return parent.appendingPathComponent("owner.sock")
    }
}

private actor MaterialOperationRequestFake {
    private let event: PendingMaterialOperationEvent
    private(set) var requestCount = 0
    private(set) var lastProposal: MaterialOperationProposal?

    init(event: PendingMaterialOperationEvent) {
        self.event = event
    }

    func create(
        envelope: OwnerCapabilityProtocolV1.RequestEnvelope,
        proposal: MaterialOperationProposal,
    ) throws -> PendingMaterialOperationEvent {
        requestCount += 1
        lastProposal = proposal
        guard envelope.goalId == event.goalId,
              envelope.authorityRevision == event.authorityRevision else {
            throw MaterialApprovalContractError.readbackMismatch
        }
        return event
    }
}

private actor PendingMaterialOperationObserverFake {
    private(set) var event: PendingMaterialOperationEvent?
    func record(_ event: PendingMaterialOperationEvent) { self.event = event }
}

private actor OwnerCapabilityStateFake {
    private var currentBinding: DesktopCompanionOwnerBinding?
    private var currentGrant: DesktopReadonlyCapabilityGrant?

    init(binding: DesktopCompanionOwnerBinding?, capability: DesktopReadonlyCapabilityGrant?) {
        currentBinding = binding
        currentGrant = capability
    }

    func binding() -> DesktopCompanionOwnerBinding? { currentBinding }
    func capability() -> DesktopReadonlyCapabilityGrant? { currentGrant }
    func rotateBinding(to binding: DesktopCompanionOwnerBinding?) { currentBinding = binding }
    func rotateCapability(to capability: DesktopReadonlyCapabilityGrant?) { currentGrant = capability }
}

private actor AuthoritySnapshotVerifierFake: AuthoritySnapshotFetching {
    private let snapshot: SessionAuthoritySnapshot
    private(set) var lastInput: AuthoritySnapshotFetchInput?
    private(set) var fetchCount = 0

    init(snapshot: SessionAuthoritySnapshot) {
        self.snapshot = snapshot
    }

    func fetch(_ input: AuthoritySnapshotFetchInput) async throws -> SessionAuthoritySnapshot {
        lastInput = input
        fetchCount += 1
        return snapshot
    }
}

private actor MaterialAuthorizationBackendFake: DesktopMaterialAuthorizationCloudAPI {
    struct ReadCall: Sendable {
        let capability: DesktopReadonlyCapabilityGrant
        let owner: DesktopMaterialAuthorizationOwnerContext
        let expectation: DesktopMaterialAuthorizationExpectation
    }

    struct ConsumeCall: Sendable {
        let capability: DesktopReadonlyCapabilityGrant
        let owner: DesktopMaterialAuthorizationOwnerContext
        let expectation: DesktopMaterialAuthorizationExpectation
        let consumptionRef: String
        let consumedBy: String
    }

    private enum FakeError: Error {
        case missingConsumeResult
    }

    private let readResult: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant?
    private let consumeResult: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant?
    private let onRead: (@Sendable () async -> Void)?
    private let onConsume: (@Sendable () async -> Void)?
    private(set) var lastReadCall: ReadCall?
    private(set) var lastConsumeCall: ConsumeCall?
    private(set) var readCallCount = 0
    private(set) var consumeCallCount = 0

    init(
        readResult: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant? = nil,
        consumeResult: OwnerCapabilityProtocolV1.MaterialAuthorizationGrant? = nil,
        onRead: (@Sendable () async -> Void)? = nil,
        onConsume: (@Sendable () async -> Void)? = nil,
    ) {
        self.readResult = readResult
        self.consumeResult = consumeResult
        self.onRead = onRead
        self.onConsume = onConsume
    }

    func read(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant? {
        readCallCount += 1
        lastReadCall = ReadCall(capability: capability, owner: owner, expectation: expectation)
        await onRead?()
        return readResult
    }

    func consume(
        capability: DesktopReadonlyCapabilityGrant,
        owner: DesktopMaterialAuthorizationOwnerContext,
        expectation: DesktopMaterialAuthorizationExpectation,
        consumptionRef: String,
        consumedBy: String,
    ) async throws -> OwnerCapabilityProtocolV1.MaterialAuthorizationGrant {
        consumeCallCount += 1
        lastConsumeCall = ConsumeCall(
            capability: capability,
            owner: owner,
            expectation: expectation,
            consumptionRef: consumptionRef,
            consumedBy: consumedBy,
        )
        await onConsume?()
        guard let consumeResult else { throw FakeError.missingConsumeResult }
        return consumeResult
    }
}
