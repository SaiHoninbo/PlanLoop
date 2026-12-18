import Foundation
import CryptoKit
import Security
import Testing
@testable import PlanLoopDesktop

@Suite
struct DeviceIdentityStoreTests {
    @Test
    func storesAndReusesDeviceIdentityOnlyAfterAcceptedEnrollmentStatusReadback() async throws {
        let security = TestKeychainSecurityAPI()
        let identity = DeviceIdentityStore(keychain: KeychainStore(security: security))

        let prepared = try await identity.prepareEnrollmentIdentity(
            membershipId: "membership-1",
            mode: .newEnrollment,
        )
        #expect(prepared.origin == .pendingNew)
        #expect(security.addCount == 1)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "pending-enrollment-v1") != nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "device-id-v1") == nil)

        // The lifecycle calls commit only after Cloud returns the enrollment
        // challenge. This store-only boundary represents an already accepted
        // Cloud EnrollmentRequest and a matching status readback.
        try await identity.commitPreparedEnrollmentIdentity(material: prepared, membershipId: "membership-1")
        #expect(security.addCount == 4)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "pending-enrollment-v1") == nil)

        let secondAttempt = try await identity.prepareEnrollmentIdentity(
            membershipId: "membership-1",
            mode: .restoreExisting(expectedDeviceId: prepared.deviceId),
        )
        try await identity.commitPreparedEnrollmentIdentity(
            material: secondAttempt,
            membershipId: "membership-1",
        )
        let firstPublicKey = try identity.publicKeyPEM()
        let secondPublicKey = try identity.publicKeyPEM()
        let firstDeviceId = try identity.deviceId()
        let secondDeviceId = try identity.deviceId()
        let firstEnrollmentKey = try identity.enrollmentIdempotencyKey(membershipId: "membership-1")
        let secondEnrollmentKey = try identity.enrollmentIdempotencyKey(membershipId: "membership-1")

        #expect(UUID(uuidString: firstDeviceId) != nil)
        #expect(firstDeviceId == secondDeviceId)
        #expect(firstDeviceId == prepared.deviceId)
        #expect(secondAttempt.deviceId == prepared.deviceId)
        #expect(secondAttempt.idempotencyKey == prepared.idempotencyKey)
        #expect(secondAttempt.origin == .existing)
        #expect(firstPublicKey == secondPublicKey)
        #expect(firstPublicKey.contains("BEGIN PUBLIC KEY"))
        #expect(!firstEnrollmentKey.isEmpty)
        #expect(firstEnrollmentKey == secondEnrollmentKey)
        #expect(security.addCount == 4)
    }

    @Test
    func restoreOnlyRejectsAllMissingIdentityWithoutWrites() async {
        let security = TestKeychainSecurityAPI()
        let identity = DeviceIdentityStore(keychain: KeychainStore(security: security))

        do {
            _ = try await identity.prepareEnrollmentIdentity(
                membershipId: "membership-restore",
                mode: .restoreExisting(expectedDeviceId: UUID().uuidString.lowercased()),
            )
            Issue.record("Expected restore-only mode to reject a missing identity")
        } catch let error as DeviceIdentityStoreError {
            #expect(error == .missingStoredIdentity)
        } catch {
            Issue.record("Unexpected error: \(error.localizedDescription)")
        }
        #expect(security.addCount == 0)
        #expect(security.updateCount == 0)
    }

    @Test
    func restoreOnlyRejectsPartialMalformedOrUnboundIdentityWithoutWrites() async throws {
        let service = "com.planloop.desktop.device"
        let keyAccount = "ed25519-signing-key-v1"
        let deviceIdAccount = "device-id-v1"
        let expectedDeviceId = UUID().uuidString.lowercased()

        let keyOnly = TestKeychainSecurityAPI()
        keyOnly.seedData(Curve25519.Signing.PrivateKey().rawRepresentation, service: service, account: keyAccount)
        let idOnly = TestKeychainSecurityAPI()
        idOnly.seedData(Data(expectedDeviceId.utf8), service: service, account: deviceIdAccount)
        let malformedId = TestKeychainSecurityAPI()
        malformedId.seedData(Curve25519.Signing.PrivateKey().rawRepresentation, service: service, account: keyAccount)
        malformedId.seedData(Data("malformed-device-id".utf8), service: service, account: deviceIdAccount)
        let malformedKey = TestKeychainSecurityAPI()
        malformedKey.seedData(Data("malformed-key".utf8), service: service, account: keyAccount)
        malformedKey.seedData(Data(expectedDeviceId.utf8), service: service, account: deviceIdAccount)
        let missingMembershipIdempotency = TestKeychainSecurityAPI()
        missingMembershipIdempotency.seedData(Curve25519.Signing.PrivateKey().rawRepresentation, service: service, account: keyAccount)
        missingMembershipIdempotency.seedData(Data(expectedDeviceId.utf8), service: service, account: deviceIdAccount)

        let cases: [(TestKeychainSecurityAPI, DeviceIdentityStoreError)] = [
            (keyOnly, .incompleteStoredIdentity),
            (idOnly, .incompleteStoredIdentity),
            (malformedId, .invalidStoredDeviceId),
            (malformedKey, .invalidStoredKey),
            (missingMembershipIdempotency, .invalidStoredEnrollmentIdempotencyKey),
        ]
        for (security, expectedError) in cases {
            let identity = DeviceIdentityStore(keychain: KeychainStore(security: security))
            do {
                _ = try await identity.prepareEnrollmentIdentity(
                    membershipId: "membership-restore",
                    mode: .restoreExisting(expectedDeviceId: expectedDeviceId),
                )
                Issue.record("Expected restore-only state to fail closed")
            } catch let error as DeviceIdentityStoreError {
                #expect(error == expectedError)
            }
            #expect(security.addCount == 0)
            #expect(security.updateCount == 0)
        }
    }

    @Test
    func newEnrollmentRejectsPartialIdentityWithoutMintingTheOtherHalf() async throws {
        let service = "com.planloop.desktop.device"
        let keyAccount = "ed25519-signing-key-v1"
        let deviceIdAccount = "device-id-v1"

        let keyOnly = TestKeychainSecurityAPI()
        let originalKey = Curve25519.Signing.PrivateKey().rawRepresentation
        keyOnly.seedData(originalKey, service: service, account: keyAccount)
        let keyOnlyIdentity = DeviceIdentityStore(keychain: KeychainStore(security: keyOnly))
        do {
            _ = try await keyOnlyIdentity.prepareEnrollmentIdentity(membershipId: "membership-partial", mode: .newEnrollment)
            Issue.record("Expected key-only state to fail closed")
        } catch let error as DeviceIdentityStoreError {
            #expect(error == .incompleteStoredIdentity)
        }
        #expect(keyOnly.addCount == 0)
        #expect(keyOnly.storedData(service: service, account: keyAccount) == originalKey)
        #expect(keyOnly.storedData(service: service, account: deviceIdAccount) == nil)

        let deviceIdOnly = TestKeychainSecurityAPI()
        let originalDeviceId = UUID().uuidString.lowercased()
        deviceIdOnly.seedData(Data(originalDeviceId.utf8), service: service, account: deviceIdAccount)
        let deviceIdOnlyIdentity = DeviceIdentityStore(keychain: KeychainStore(security: deviceIdOnly))
        do {
            _ = try await deviceIdOnlyIdentity.prepareEnrollmentIdentity(membershipId: "membership-partial", mode: .newEnrollment)
            Issue.record("Expected Device-ID-only state to fail closed")
        } catch let error as DeviceIdentityStoreError {
            #expect(error == .incompleteStoredIdentity)
        }
        #expect(deviceIdOnly.addCount == 0)
        #expect(deviceIdOnly.storedData(service: service, account: deviceIdAccount) == Data(originalDeviceId.utf8))
        #expect(deviceIdOnly.storedData(service: service, account: keyAccount) == nil)
    }

    @Test
    func pendingIdentityCannotBeReusedForAnotherMembership() async throws {
        let security = TestKeychainSecurityAPI()
        let identity = DeviceIdentityStore(keychain: KeychainStore(security: security))
        let first = try await identity.prepareEnrollmentIdentity(membershipId: "membership-first", mode: .newEnrollment)
        #expect(first.origin == .pendingNew)

        let otherMembershipIdentity = DeviceIdentityStore(keychain: KeychainStore(security: security))
        do {
            _ = try await otherMembershipIdentity.prepareEnrollmentIdentity(membershipId: "membership-other", mode: .newEnrollment)
            Issue.record("Expected the pending enrollment identity to remain bound to its original membership")
        } catch let error as DeviceIdentityStoreError {
            #expect(error == .incompleteStoredIdentity)
        }
        #expect(security.addCount == 1)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "pending-enrollment-v1") != nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "device-id-v1") == nil)
        await identity.discardPreparedEnrollmentIdentity()
    }

    @Test
    func retryAfterProcessRestartReusesSamePendingEnrollmentIdentity() async throws {
        let security = TestKeychainSecurityAPI()
        let firstProcessIdentity = DeviceIdentityStore(keychain: KeychainStore(security: security))
        let first = try await firstProcessIdentity.prepareEnrollmentIdentity(
            membershipId: "membership-retry",
            mode: .newEnrollment,
        )
        await firstProcessIdentity.discardPreparedEnrollmentIdentity()

        // Constructing a new store models a process restart. The pending
        // journal is recovery state, not a formal identity or a second mint.
        let restartedIdentity = DeviceIdentityStore(keychain: KeychainStore(security: security))
        let retry = try await restartedIdentity.prepareEnrollmentIdentity(
            membershipId: "membership-retry",
            mode: .newEnrollment,
        )
        #expect(retry.deviceId == first.deviceId)
        #expect(retry.idempotencyKey == first.idempotencyKey)
        #expect(retry.origin == .pendingNew)
        #expect(security.addCount == 1)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "device-id-v1") == nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "ed25519-signing-key-v1") == nil)

        try await restartedIdentity.commitPreparedEnrollmentIdentity(material: retry, membershipId: "membership-retry")
        #expect(try restartedIdentity.deviceId() == first.deviceId)
        #expect(try restartedIdentity.enrollmentIdempotencyKey(membershipId: "membership-retry") == first.idempotencyKey)
        #expect(security.addCount == 4)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "pending-enrollment-v1") == nil)
    }

    @Test
    func preparedEnrollmentSignerUsesPendingKeyWithoutCanonicalKeychainWrites() async throws {
        let security = TestKeychainSecurityAPI()
        let identity = DeviceIdentityStore(keychain: KeychainStore(security: security))
        let material = try await identity.prepareEnrollmentIdentity(
            membershipId: "membership-proof",
            mode: .newEnrollment,
        )
        let signer = try await identity.enrollmentProofSigner(
            material: material,
            membershipId: "membership-proof",
        )
        let publicKeyPEM = try await signer.publicKeyPEMAsync()
        let signature = try await signer.signAsync(Data("cloud-enrollment-proof".utf8))
        let derText = publicKeyPEM
            .replacingOccurrences(of: "-----BEGIN PUBLIC KEY-----", with: "")
            .replacingOccurrences(of: "-----END PUBLIC KEY-----", with: "")
            .replacingOccurrences(of: "\n", with: "")
        let der = try #require(Data(base64Encoded: derText))
        let publicKey = try Curve25519.Signing.PublicKey(rawRepresentation: Data(der.suffix(32)))
        let normalizedSignature = signature
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let paddedSignature = normalizedSignature + String(repeating: "=", count: (4 - normalizedSignature.count % 4) % 4)
        let signatureData = try #require(Data(base64Encoded: paddedSignature))

        #expect(publicKey.isValidSignature(signatureData, for: Data("cloud-enrollment-proof".utf8)))
        #expect(security.addCount == 1)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "device-id-v1") == nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "ed25519-signing-key-v1") == nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "pending-enrollment-v1") != nil)
    }

    @Test
    func savedChallengeSurvivesStoreRestartAndRemainsBoundToEnrollmentMaterial() async throws {
        let security = TestKeychainSecurityAPI()
        let firstStore = DeviceIdentityStore(keychain: KeychainStore(security: security))
        let material = try await firstStore.prepareEnrollmentIdentity(
            membershipId: "membership-challenge-retry",
            mode: .newEnrollment,
        )
        let challenge = PreparedEnrollmentChallenge(
            deviceId: material.deviceId,
            organizationId: "00000000-0000-0000-0000-000000000001",
            workspaceId: "00000000-0000-0000-0000-000000000002",
            challengeId: "00000000-0000-0000-0000-000000000003",
            nonce: "nonce-bound-to-the-enrollment-request",
            issuedAt: "2026-12-08T00:00:00Z",
            expiresAt: "2026-12-08T00:05:00Z",
        )
        try await firstStore.recordPreparedEnrollmentChallenge(
            challenge,
            material: material,
            membershipId: "membership-challenge-retry",
        )
        await firstStore.discardPreparedEnrollmentIdentity()

        let restartedStore = DeviceIdentityStore(keychain: KeychainStore(security: security))
        let reloaded = try await restartedStore.prepareEnrollmentIdentity(
            membershipId: "membership-challenge-retry",
            mode: .newEnrollment,
        )
        let savedChallenge = try await restartedStore.preparedEnrollmentChallenge(
            material: reloaded,
            membershipId: "membership-challenge-retry",
            organizationId: challenge.organizationId,
            workspaceId: challenge.workspaceId,
        )

        #expect(reloaded == material)
        #expect(savedChallenge == challenge)
        #expect(security.addCount == 1)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "device-id-v1") == nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "ed25519-signing-key-v1") == nil)
    }

    @Test
    func newEnrollmentRejectsMalformedDeviceIdWithoutOverwritingIt() async throws {
        let security = TestKeychainSecurityAPI()
        let key = Curve25519.Signing.PrivateKey().rawRepresentation
        let malformed = Data("device-id-corrupt".utf8)
        security.seedData(key, service: "com.planloop.desktop.device", account: "ed25519-signing-key-v1")
        security.seedData(malformed, service: "com.planloop.desktop.device", account: "device-id-v1")
        let identity = DeviceIdentityStore(keychain: KeychainStore(security: security))

        do {
            _ = try await identity.prepareEnrollmentIdentity(membershipId: "membership-malformed", mode: .newEnrollment)
            Issue.record("Expected malformed Device ID to fail closed")
        } catch let error as DeviceIdentityStoreError {
            #expect(error == .invalidStoredDeviceId)
        }
        #expect(security.addCount == 0)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "device-id-v1") == malformed)
    }

    @Test
    func enrollmentIdentityCreationRollsBackPartialKeychainAdd() async throws {
        let security = TestKeychainSecurityAPI()
        security.addStatuses = [errSecSuccess, errSecSuccess, errSecSuccess, errSecUserCanceled]
        let identity = DeviceIdentityStore(keychain: KeychainStore(security: security))
        let prepared = try await identity.prepareEnrollmentIdentity(membershipId: "membership-rollback", mode: .newEnrollment)

        do {
            try await identity.commitPreparedEnrollmentIdentity(material: prepared, membershipId: "membership-rollback")
            Issue.record("Expected the signing-key insert to fail")
        } catch let error as KeychainStoreError {
            #expect(error.diagnostic?.operation == .add)
            #expect(error.diagnostic?.osStatus == errSecUserCanceled)
        }
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "ed25519-signing-key-v1") == nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "device-id-v1") == nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "enrollment-idempotency-membership-rollback") == nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "pending-enrollment-v1") != nil)
        #expect(security.deleteAttempts.count == 2)

        // No Cloud challenge or enrollment request is made by this store-only
        // test. A fresh process retries the same staged identity and challenge
        // payload through the existing enrollment/idempotency path.
        let restartedIdentity = DeviceIdentityStore(keychain: KeychainStore(security: security))
        let retry = try await restartedIdentity.prepareEnrollmentIdentity(
            membershipId: "membership-rollback",
            mode: .newEnrollment,
        )
        #expect(retry.deviceId == prepared.deviceId)
        #expect(retry.idempotencyKey == prepared.idempotencyKey)
        try await restartedIdentity.commitPreparedEnrollmentIdentity(material: retry, membershipId: "membership-rollback")
        #expect(try restartedIdentity.deviceId() == prepared.deviceId)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "pending-enrollment-v1") == nil)
        #expect(UUID(uuidString: prepared.deviceId) != nil)
    }

    @Test
    func rollbackUncertaintyKeepsJournalAndRecoversOnlyMatchingCanonicalSlots() async throws {
        let security = TestKeychainSecurityAPI()
        security.addStatuses = [errSecSuccess, errSecSuccess, errSecSuccess, errSecUserCanceled]
        security.deleteStatuses = [errSecUserCanceled, errSecSuccess]
        let identity = DeviceIdentityStore(keychain: KeychainStore(security: security))
        let prepared = try await identity.prepareEnrollmentIdentity(
            membershipId: "membership-rollback-uncertain",
            mode: .newEnrollment,
        )

        do {
            try await identity.commitPreparedEnrollmentIdentity(
                material: prepared,
                membershipId: "membership-rollback-uncertain",
            )
            Issue.record("Expected an unconfirmed rollback to fail closed")
        } catch let error as DeviceIdentityStoreError {
            #expect(error == .enrollmentIdentityRollbackFailed)
        }
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "pending-enrollment-v1") != nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "device-id-v1") == nil)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "enrollment-idempotency-membership-rollback-uncertain") == Data(prepared.idempotencyKey.utf8))
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "ed25519-signing-key-v1") == nil)

        let restartedIdentity = DeviceIdentityStore(keychain: KeychainStore(security: security))
        let retry = try await restartedIdentity.prepareEnrollmentIdentity(
            membershipId: "membership-rollback-uncertain",
            mode: .newEnrollment,
        )
        #expect(retry.deviceId == prepared.deviceId)
        #expect(retry.idempotencyKey == prepared.idempotencyKey)
        try await restartedIdentity.commitPreparedEnrollmentIdentity(
            material: retry,
            membershipId: "membership-rollback-uncertain",
        )
        #expect(try restartedIdentity.deviceId() == prepared.deviceId)
        #expect(security.storedData(service: "com.planloop.desktop.device", account: "pending-enrollment-v1") == nil)
    }

    @Test
    func keychainReadFailureRemainsFailClosedAndLocalized() {
        let security = TestKeychainSecurityAPI()
        security.copyStatuses = [errSecUserCanceled]
        let identity = DeviceIdentityStore(keychain: KeychainStore(security: security))

        do {
            _ = try identity.deviceId()
            Issue.record("Expected Keychain failure")
        } catch let error as KeychainStoreError {
            #expect(error.diagnostic?.operation == .copy)
            #expect(error.diagnostic?.osStatus == errSecUserCanceled)
        } catch {
            Issue.record("Unexpected error: \(error.localizedDescription)")
        }
    }

    @Test
    func asyncIdentityUsesBackgroundKeychainBoundaryForIdentitySequence() async throws {
        let security = TestKeychainSecurityAPI()
        let executor = TestKeychainAsyncExecutor()
        let identity = DeviceIdentityStore(
            keychain: KeychainStore(security: security, executor: executor),
        )

        let material = try await identity.prepareEnrollmentIdentity(
            membershipId: "membership-async",
            mode: .newEnrollment,
        )
        #expect(security.addCount == 1)
        try await identity.commitPreparedEnrollmentIdentity(material: material, membershipId: "membership-async")
        let deviceId = try await identity.deviceIdAsync()
        let publicKey = try await identity.publicKeyPEMAsync()
        let idempotencyKey = try await identity.enrollmentIdempotencyKeyAsync(membershipId: "membership-async")

        #expect(deviceId == material.deviceId)
        #expect(UUID(uuidString: deviceId) != nil)
        #expect(publicKey.contains("BEGIN PUBLIC KEY"))
        #expect(idempotencyKey == material.idempotencyKey)
        #expect(security.addCount == 4)
        #expect(executor.executeCount >= 10)
        #expect(security.copyAuthenticationContextCount >= 8)
    }

    @Test
    func asyncIdentityUserCanceledReadFailsClosedWithoutRetry() async {
        let security = TestKeychainSecurityAPI()
        security.copyStatuses = [errSecUserCanceled, errSecSuccess]
        let identity = DeviceIdentityStore(
            keychain: KeychainStore(security: security, executor: TestKeychainAsyncExecutor()),
        )

        do {
            _ = try await identity.deviceIdAsync()
            Issue.record("Expected async device ID read failure")
        } catch let error as KeychainStoreError {
            #expect(error.diagnostic?.operation == .copy)
            #expect(error.diagnostic?.osStatus == errSecUserCanceled)
            #expect(security.copyCount == 1)
        } catch {
            Issue.record("Unexpected error: \(error.localizedDescription)")
        }
    }
}
