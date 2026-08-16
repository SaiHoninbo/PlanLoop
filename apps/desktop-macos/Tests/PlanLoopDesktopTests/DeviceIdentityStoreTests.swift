import Foundation
import Security
import Testing
@testable import PlanLoopDesktop

@Suite
struct DeviceIdentityStoreTests {
    @Test
    func storesAndReusesDeviceIdentityAndEnrollmentKey() throws {
        let security = TestKeychainSecurityAPI()
        let identity = DeviceIdentityStore(keychain: KeychainStore(security: security))

        let firstDeviceId = try identity.deviceId()
        let secondDeviceId = try identity.deviceId()
        let firstPublicKey = try identity.publicKeyPEM()
        let secondPublicKey = try identity.publicKeyPEM()
        let firstEnrollmentKey = try identity.enrollmentIdempotencyKey(membershipId: "membership-1")
        let secondEnrollmentKey = try identity.enrollmentIdempotencyKey(membershipId: "membership-1")

        #expect(UUID(uuidString: firstDeviceId) != nil)
        #expect(firstDeviceId == secondDeviceId)
        #expect(firstPublicKey == secondPublicKey)
        #expect(firstPublicKey.contains("BEGIN PUBLIC KEY"))
        #expect(!firstEnrollmentKey.isEmpty)
        #expect(firstEnrollmentKey == secondEnrollmentKey)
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

        let deviceId = try await identity.deviceIdAsync()
        let publicKey = try await identity.publicKeyPEMAsync()
        let idempotencyKey = try await identity.enrollmentIdempotencyKeyAsync(membershipId: "membership-async")

        #expect(UUID(uuidString: deviceId) != nil)
        #expect(publicKey.contains("BEGIN PUBLIC KEY"))
        #expect(!idempotencyKey.isEmpty)
        #expect(executor.executeCount >= 3)
        #expect(security.copyAuthenticationContextCount >= 3)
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
