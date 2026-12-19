import Foundation
import Security
import Testing
@testable import PlanLoopDesktop

@Suite
struct KeychainStoreTests {
    @Test
    func itemNotFoundThenAddSuccess() throws {
        let security = TestKeychainSecurityAPI()
        security.updateStatuses = [errSecItemNotFound]
        security.addStatuses = [errSecSuccess]
        let store = KeychainStore(security: security)

        try store.saveData(Data("sentinel-value".utf8), service: "test.service", account: "test-account")

        #expect(security.updateCount == 1)
        #expect(security.addCount == 1)
    }

    @Test
    func existingItemUpdateSuccess() throws {
        let security = TestKeychainSecurityAPI()
        security.updateStatuses = [errSecSuccess]
        let store = KeychainStore(security: security)

        try store.saveData(Data("updated-value".utf8), service: "test.service", account: "test-account")

        #expect(security.updateCount == 1)
        #expect(security.addCount == 0)
    }

    @Test
    func updateUserCanceledFailsClosed() {
        let security = TestKeychainSecurityAPI()
        security.updateStatuses = [errSecUserCanceled]
        let store = KeychainStore(security: security)
        let rawValue = "raw-update-secret"

        do {
            try store.saveData(Data(rawValue.utf8), service: "test.service", account: "test-account")
            Issue.record("Expected update failure")
        } catch let error as KeychainStoreError {
            guard let diagnostic = error.diagnostic else {
                Issue.record("Expected an operation diagnostic")
                return
            }
            #expect(diagnostic.operation == .update)
            #expect(diagnostic.osStatus == errSecUserCanceled)
            #expect(!error.localizedDescription.contains(rawValue))
            #expect(security.addCount == 0)
        } catch {
            Issue.record("Unexpected error: \(error.localizedDescription)")
        }
    }

    @Test
    func addUserCanceledFailsClosed() {
        let security = TestKeychainSecurityAPI()
        security.updateStatuses = [errSecItemNotFound]
        security.addStatuses = [errSecUserCanceled]
        let store = KeychainStore(security: security)
        let rawValue = "raw-add-secret"

        do {
            try store.saveData(Data(rawValue.utf8), service: "test.service", account: "test-account")
            Issue.record("Expected add failure")
        } catch let error as KeychainStoreError {
            guard let diagnostic = error.diagnostic else {
                Issue.record("Expected an operation diagnostic")
                return
            }
            #expect(diagnostic.operation == .add)
            #expect(diagnostic.osStatus == errSecUserCanceled)
            #expect(!error.localizedDescription.contains(rawValue))
        } catch {
            Issue.record("Unexpected error: \(error.localizedDescription)")
        }
    }

    @Test
    func duplicateItemRaceRetriesUpdate() throws {
        let security = TestKeychainSecurityAPI()
        security.updateStatuses = [errSecItemNotFound, errSecSuccess]
        security.addStatuses = [errSecDuplicateItem]
        let store = KeychainStore(security: security)

        try store.saveData(Data("race-safe-value".utf8), service: "test.service", account: "test-account")

        #expect(security.updateCount == 2)
        #expect(security.addCount == 1)
    }

    @Test
    func readUserCanceledFailsClosed() {
        let security = TestKeychainSecurityAPI()
        security.copyStatuses = [errSecUserCanceled]
        let store = KeychainStore(security: security)

        do {
            _ = try store.readData(service: "test.service", account: "test-account")
            Issue.record("Expected copy failure")
        } catch let error as KeychainStoreError {
            #expect(error.diagnostic?.operation == .copy)
            #expect(error.diagnostic?.osStatus == errSecUserCanceled)
        } catch {
            Issue.record("Unexpected error: \(error.localizedDescription)")
        }
    }

    @Test
    func interactionContextIsAttachedToAsyncCopyWithoutSecretInReason() async throws {
        let security = TestKeychainSecurityAPI()
        let executor = TestKeychainAsyncExecutor()
        let store = KeychainStore(security: security, executor: executor)

        _ = try await store.readDataAsync(
            service: "test.service",
            account: "test-account",
        )

        #expect(executor.executeCount == 1)
        #expect(security.copyAuthenticationContextCount == 1)
        #expect(security.lastCopyAuthenticationContext != nil)
        #expect(!security.lastCopyAuthenticationContext!.localizedReason.contains("sentinel"))
        #expect(!security.lastCopyAuthenticationContext!.localizedReason.contains("secret"))
    }

    @Test
    func asyncUserCanceledFailsClosedOnceWithoutRetry() async {
        let security = TestKeychainSecurityAPI()
        security.copyStatuses = [errSecUserCanceled, errSecSuccess]
        let store = KeychainStore(security: security, executor: TestKeychainAsyncExecutor())

        do {
            _ = try await store.readDataAsync(service: "test.service", account: "test-account")
            Issue.record("Expected async copy failure")
        } catch let error as KeychainStoreError {
            #expect(error.diagnostic?.operation == .copy)
            #expect(error.diagnostic?.osStatus == errSecUserCanceled)
            #expect(security.copyCount == 1)
        } catch {
            Issue.record("Unexpected error: \(error.localizedDescription)")
        }
    }
}

final class TestKeychainAsyncExecutor: KeychainAsyncExecutor, @unchecked Sendable {
    private(set) var executeCount = 0

    func execute<T: Sendable>(_ operation: @escaping @Sendable () throws -> T) async throws -> T {
        executeCount += 1
        return try operation()
    }
}

final class TestKeychainSecurityAPI: KeychainSecurityAPI, @unchecked Sendable {
    var updateStatuses: [OSStatus] = []
    var addStatuses: [OSStatus] = []
    var copyStatuses: [OSStatus] = []
    var deleteStatuses: [OSStatus] = []
    private(set) var updateCount = 0
    private(set) var addCount = 0
    private(set) var copyCount = 0
    private(set) var copyAuthenticationContextCount = 0
    private(set) var lastCopyAuthenticationContext: KeychainAuthenticationContext?
    private(set) var addAttempts: [String] = []
    private(set) var deleteAttempts: [String] = []
    private var values: [String: Data] = [:]

    func seedData(_ data: Data, service: String, account: String) {
        values[key(service: service, account: account)] = data
    }

    func storedData(service: String, account: String) -> Data? {
        values[key(service: service, account: account)]
    }

    func update(
        data: Data,
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus {
        updateCount += 1
        let status = updateStatuses.isEmpty
            ? (values[key(service: service, account: account)] == nil ? errSecItemNotFound : errSecSuccess)
            : updateStatuses.removeFirst()
        if status == errSecSuccess {
            values[key(service: service, account: account)] = data
        }
        return status
    }

    func add(
        data: Data,
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus {
        addCount += 1
        let itemKey = key(service: service, account: account)
        addAttempts.append(itemKey)
        let status = addStatuses.isEmpty
            ? (values[itemKey] == nil ? errSecSuccess : errSecDuplicateItem)
            : addStatuses.removeFirst()
        if status == errSecSuccess {
            values[itemKey] = data
        }
        return status
    }

    func copy(
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> (status: OSStatus, data: Data?) {
        copyCount += 1
        if authenticationContext != nil {
            copyAuthenticationContextCount += 1
            lastCopyAuthenticationContext = authenticationContext
        }
        let itemKey = key(service: service, account: account)
        let status = copyStatuses.isEmpty
            ? (values[itemKey] == nil ? errSecItemNotFound : errSecSuccess)
            : copyStatuses.removeFirst()
        return (status, status == errSecSuccess ? values[itemKey] : nil)
    }

    func delete(
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus {
        let itemKey = key(service: service, account: account)
        deleteAttempts.append(itemKey)
        let status = deleteStatuses.isEmpty
            ? (values[itemKey] == nil ? errSecItemNotFound : errSecSuccess)
            : deleteStatuses.removeFirst()
        if status == errSecSuccess {
            values.removeValue(forKey: itemKey)
        }
        return status
    }

    private func key(service: String, account: String) -> String {
        "\(service)\u{001F}\(account)"
    }
}
