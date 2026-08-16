import Foundation
import LocalAuthentication
import Security

enum KeychainOperation: String, Sendable {
    case copy
    case update
    case add
    case delete
}

struct KeychainOperationDiagnostic: Equatable, Sendable {
    let operation: KeychainOperation
    let service: String
    let account: String
    let osStatus: OSStatus
    let securityMessage: String
}

enum KeychainStoreError: LocalizedError, Equatable {
    case unexpectedStatus(OSStatus)
    case operationFailed(KeychainOperationDiagnostic)

    var diagnostic: KeychainOperationDiagnostic? {
        guard case .operationFailed(let diagnostic) = self else { return nil }
        return diagnostic
    }

    var errorDescription: String? {
        switch self {
        case .unexpectedStatus(let status):
            return "Keychain 操作失敗（OSStatus: \(status)）"
        case .operationFailed(let diagnostic):
            return "Keychain \(diagnostic.operation.rawValue) 失敗（service: \(diagnostic.service), account: \(diagnostic.account), OSStatus: \(diagnostic.osStatus), security: \(diagnostic.securityMessage)）"
        }
    }
}

final class KeychainAuthenticationContext: @unchecked Sendable {
    let context: LAContext
    let localizedReason: String

    init(localizedReason: String) {
        self.context = LAContext()
        self.localizedReason = localizedReason
        self.context.localizedReason = localizedReason
        self.context.interactionNotAllowed = false
    }
}

protocol KeychainSecurityAPI: AnyObject, Sendable {
    func update(
        data: Data,
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus
    func add(
        data: Data,
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus
    func copy(
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> (status: OSStatus, data: Data?)
    func delete(
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus
}

protocol KeychainAsyncExecutor: AnyObject, Sendable {
    func execute<T: Sendable>(_ operation: @escaping @Sendable () throws -> T) async throws -> T
}

final class DetachedKeychainExecutor: KeychainAsyncExecutor, @unchecked Sendable {
    func execute<T: Sendable>(_ operation: @escaping @Sendable () throws -> T) async throws -> T {
        try await Task.detached(priority: nil, operation: operation).value
    }
}

final class SystemKeychainSecurityAPI: KeychainSecurityAPI, @unchecked Sendable {
    func update(
        data: Data,
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus {
        var query = keyQuery(service: service, account: account)
        addAuthenticationContext(authenticationContext, to: &query)
        return SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
    }

    func add(
        data: Data,
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus {
        var query = keyQuery(service: service, account: account)
        query[kSecValueData as String] = data
        addAuthenticationContext(authenticationContext, to: &query)
        return SecItemAdd(query as CFDictionary, nil)
    }

    func copy(
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> (status: OSStatus, data: Data?) {
        var query = keyQuery(service: service, account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        addAuthenticationContext(authenticationContext, to: &query)
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        return (status, result as? Data)
    }

    func delete(
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus {
        var query = keyQuery(service: service, account: account)
        addAuthenticationContext(authenticationContext, to: &query)
        return SecItemDelete(query as CFDictionary)
    }

    private func keyQuery(service: String, account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    private func addAuthenticationContext(
        _ authenticationContext: KeychainAuthenticationContext?,
        to query: inout [String: Any],
    ) {
        guard let authenticationContext else { return }
        query[kSecUseAuthenticationContext as String] = authenticationContext.context
    }
}

final class KeychainStore: @unchecked Sendable {
    private let service = "com.planloop.desktop.cloudflare"
    private let account = "tunnel-token"
    private let security: any KeychainSecurityAPI
    private let executor: any KeychainAsyncExecutor

    init(
        security: any KeychainSecurityAPI = SystemKeychainSecurityAPI(),
        executor: any KeychainAsyncExecutor = DetachedKeychainExecutor(),
    ) {
        self.security = security
        self.executor = executor
    }

    func saveTunnelToken(_ token: String) throws {
        try saveData(Data(token.utf8), service: service, account: account)
    }

    func readTunnelToken() throws -> String? {
        guard let data = try readData(service: service, account: account) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func deleteTunnelToken() throws {
        try deleteData(service: service, account: account)
    }

    func saveData(_ data: Data, service: String, account: String) throws {
        try saveData(data, service: service, account: account, authenticationContext: nil)
    }

    func saveDataAsync(
        _ data: Data,
        service: String,
        account: String,
        localizedReason: String = KeychainStore.defaultLocalizedReason,
    ) async throws {
        try await executor.execute { [self] in
            let authenticationContext = KeychainAuthenticationContext(localizedReason: localizedReason)
            try saveData(data, service: service, account: account, authenticationContext: authenticationContext)
        }
    }

    private func saveData(
        _ data: Data,
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) throws {
        let updateStatus = security.update(
            data: data,
            service: service,
            account: account,
            authenticationContext: authenticationContext,
        )
        if updateStatus == errSecItemNotFound {
            let addStatus = security.add(
                data: data,
                service: service,
                account: account,
                authenticationContext: authenticationContext,
            )
            if addStatus == errSecDuplicateItem {
                let retryStatus = security.update(
                    data: data,
                    service: service,
                    account: account,
                    authenticationContext: authenticationContext,
                )
                guard retryStatus == errSecSuccess else {
                    throw operationError(.update, service: service, account: account, status: retryStatus)
                }
                return
            }
            guard addStatus == errSecSuccess else {
                throw operationError(.add, service: service, account: account, status: addStatus)
            }
            return
        }
        guard updateStatus == errSecSuccess else {
            throw operationError(.update, service: service, account: account, status: updateStatus)
        }
    }

    func readData(service: String, account: String) throws -> Data? {
        try readData(service: service, account: account, authenticationContext: nil)
    }

    func readDataAsync(
        service: String,
        account: String,
        localizedReason: String = KeychainStore.defaultLocalizedReason,
    ) async throws -> Data? {
        try await executor.execute { [self] in
            let authenticationContext = KeychainAuthenticationContext(localizedReason: localizedReason)
            return try readData(service: service, account: account, authenticationContext: authenticationContext)
        }
    }

    private func readData(
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) throws -> Data? {
        let result = security.copy(
            service: service,
            account: account,
            authenticationContext: authenticationContext,
        )
        if result.status == errSecItemNotFound { return nil }
        guard result.status == errSecSuccess else {
            throw operationError(.copy, service: service, account: account, status: result.status)
        }
        return result.data
    }

    func deleteData(service: String, account: String) throws {
        try deleteData(service: service, account: account, authenticationContext: nil)
    }

    func deleteDataAsync(
        service: String,
        account: String,
        localizedReason: String = KeychainStore.defaultLocalizedReason,
    ) async throws {
        try await executor.execute { [self] in
            let authenticationContext = KeychainAuthenticationContext(localizedReason: localizedReason)
            try deleteData(service: service, account: account, authenticationContext: authenticationContext)
        }
    }

    private func deleteData(
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) throws {
        let status = security.delete(
            service: service,
            account: account,
            authenticationContext: authenticationContext,
        )
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw operationError(.delete, service: service, account: account, status: status)
        }
    }

    static let defaultLocalizedReason = "PlanLoop Desktop needs access to its local identity to establish the approved workspace connection."

    private func operationError(
        _ operation: KeychainOperation,
        service: String,
        account: String,
        status: OSStatus,
    ) -> KeychainStoreError {
        KeychainStoreError.operationFailed(KeychainOperationDiagnostic(
            operation: operation,
            service: service,
            account: account,
            osStatus: status,
            securityMessage: redactedSecurityMessage(status),
        ))
    }

    private func redactedSecurityMessage(_ status: OSStatus) -> String {
        guard let message = SecCopyErrorMessageString(status, nil) as String? else {
            return "unavailable"
        }
        return message.replacingOccurrences(of: "\n", with: " ").prefix(160).description
    }
}

struct StoredOAuthTokens: Codable {
    let tokens: OAuthTokens
    let savedAt: Date

    var isExpired: Bool {
        guard let expiresIn = tokens.expiresIn else { return false }
        return savedAt.addingTimeInterval(TimeInterval(expiresIn)) <= Date()
    }
}

final class OAuthTokenStore: @unchecked Sendable {
    private let keychain: KeychainStore
    private let service: String
    private let account: String

    init(
        keychain: KeychainStore = KeychainStore(),
        service: String = "com.planloop.desktop.oauth",
        account: String = "human-access-token-v1",
    ) {
        self.keychain = keychain
        self.service = service
        self.account = account
    }

    func save(_ tokens: OAuthTokens, savedAt: Date = Date()) throws {
        let data = try JSONEncoder().encode(StoredOAuthTokens(tokens: tokens, savedAt: savedAt))
        try keychain.saveData(data, service: service, account: account)
    }

    func saveAsync(_ tokens: OAuthTokens, savedAt: Date = Date()) async throws {
        let data = try JSONEncoder().encode(StoredOAuthTokens(tokens: tokens, savedAt: savedAt))
        try await keychain.saveDataAsync(data, service: service, account: account)
    }

    func read() throws -> StoredOAuthTokens? {
        guard let data = try keychain.readData(service: service, account: account) else { return nil }
        return try JSONDecoder().decode(StoredOAuthTokens.self, from: data)
    }

    func readAsync() async throws -> StoredOAuthTokens? {
        guard let data = try await keychain.readDataAsync(service: service, account: account) else { return nil }
        return try JSONDecoder().decode(StoredOAuthTokens.self, from: data)
    }

    func delete() throws {
        try keychain.deleteData(service: service, account: account)
    }

    func deleteAsync() async throws {
        try await keychain.deleteDataAsync(service: service, account: account)
    }
}
