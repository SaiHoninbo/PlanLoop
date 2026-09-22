import CryptoKit
import Foundation

/// The Google account is an external provider credential, not a PlanLoop
/// identity.  This record is intentionally kept in the Desktop Keychain and
/// is never sent to MCP or written to the binding readback file.
struct GoogleAccountOAuthConfiguration: Sendable {
    static let authorizationEndpoint = URL(string: "https://accounts.google.com/o/oauth2/v2/auth")!
    static let tokenEndpoint = URL(string: "https://oauth2.googleapis.com/token")!
    static let userInfoEndpoint = URL(string: "https://openidconnect.googleapis.com/v1/userinfo")!
    static let redirectURI = "com.planloop.desktop://oauth/callback"
    static let defaultScopes = ["openid", "email", "profile"]

    let clientId: String
    let scopes: [String]
    let redirectURI: String

    init(
        clientId: String,
        scopes: [String] = GoogleAccountOAuthConfiguration.defaultScopes,
        redirectURI: String = GoogleAccountOAuthConfiguration.redirectURI,
    ) throws {
        let normalizedClientId = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalizedScopes = scopes.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard !normalizedClientId.isEmpty,
              normalizedClientId.count <= 256,
              normalizedClientId.rangeOfCharacter(from: .controlCharacters) == nil,
              !normalizedScopes.isEmpty,
              normalizedScopes.count <= 16,
              normalizedScopes.allSatisfy({ !$0.isEmpty && $0.count <= 128 && $0.rangeOfCharacter(from: .whitespacesAndNewlines) == nil }),
              redirectURI == Self.redirectURI else {
            throw GoogleAccountAuthorizationError.invalidConfiguration
        }
        self.clientId = normalizedClientId
        self.scopes = Array(NSOrderedSet(array: normalizedScopes)) as? [String] ?? normalizedScopes
        self.redirectURI = redirectURI
    }

    var oauthConfiguration: OAuthConfiguration {
        OAuthConfiguration(
            authorizationEndpoint: Self.authorizationEndpoint,
            tokenEndpoint: Self.tokenEndpoint,
            clientId: clientId,
            redirectURI: redirectURI,
            scopes: scopes,
            additionalAuthorizationParameters: [
                URLQueryItem(name: "access_type", value: "offline"),
                URLQueryItem(name: "prompt", value: "consent"),
            ],
        )
    }
}

struct GoogleAccountProfile: Equatable, Sendable {
    let subject: String
    let email: String
    let emailVerified: Bool
    let displayName: String?
}

protocol GoogleAccountProfileFetching: Sendable {
    func fetch(accessToken: String) async throws -> GoogleAccountProfile
}

enum GoogleAccountProfileError: Error, Equatable {
    case invalidEndpoint
    case requestFailed
    case responseInvalid
    case emailNotVerified
}

final class GoogleAccountProfileClient: GoogleAccountProfileFetching, @unchecked Sendable {
    private let session: URLSession
    private let endpoint: URL

    init(
        session: URLSession = .shared,
        endpoint: URL = GoogleAccountOAuthConfiguration.userInfoEndpoint,
    ) {
        self.session = session
        self.endpoint = endpoint
    }

    func fetch(accessToken: String) async throws -> GoogleAccountProfile {
        guard endpoint.scheme?.lowercased() == "https",
              endpoint.host != nil,
              endpoint.user == nil,
              endpoint.password == nil,
              !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw GoogleAccountProfileError.invalidEndpoint
        }
        var request = URLRequest(url: endpoint)
        request.httpMethod = "GET"
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw GoogleAccountProfileError.requestFailed
        }
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode), data.count <= 64 * 1024 else {
            throw GoogleAccountProfileError.requestFailed
        }
        struct WireProfile: Decodable {
            let sub: String
            let email: String
            let email_verified: Bool?
            let name: String?
        }
        guard let wire = try? JSONDecoder().decode(WireProfile.self, from: data) else {
            throw GoogleAccountProfileError.responseInvalid
        }
        let subject = wire.sub.trimmingCharacters(in: .whitespacesAndNewlines)
        let email = wire.email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !subject.isEmpty, subject.count <= 512, !email.isEmpty, email.count <= 320, email.contains("@") else {
            throw GoogleAccountProfileError.responseInvalid
        }
        guard wire.email_verified == true else {
            throw GoogleAccountProfileError.emailNotVerified
        }
        let displayName = wire.name?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        return GoogleAccountProfile(subject: subject, email: email, emailVerified: true, displayName: displayName)
    }
}

struct StoredGoogleOAuthCredential: Codable, Equatable, Sendable {
    static let currentSchemaVersion = 1

    let schemaVersion: Int
    let workspaceId: String
    let clientId: String
    let tokens: OAuthTokens
    let savedAt: Date
    let expiresAt: Date

    init(tokens: OAuthTokens, workspaceId: String, clientId: String, savedAt: Date = Date()) throws {
        let normalizedWorkspaceId = workspaceId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let normalizedClientId = clientId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard UUID(uuidString: normalizedWorkspaceId) != nil,
              !normalizedClientId.isEmpty,
              !tokens.accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              tokens.tokenType.caseInsensitiveCompare("Bearer") == .orderedSame,
              let expiresIn = tokens.expiresIn,
              expiresIn > 0,
              expiresIn <= 604_800,
              savedAt <= Date().addingTimeInterval(30) else {
            throw GoogleAccountAuthorizationError.credentialInvalid
        }
        self.schemaVersion = Self.currentSchemaVersion
        self.workspaceId = normalizedWorkspaceId
        self.clientId = normalizedClientId
        self.tokens = tokens
        self.savedAt = savedAt
        self.expiresAt = savedAt.addingTimeInterval(TimeInterval(expiresIn))
    }

    func isReusable(at now: Date = Date()) -> Bool {
        schemaVersion == Self.currentSchemaVersion &&
        UUID(uuidString: workspaceId) != nil &&
        !clientId.isEmpty &&
        !tokens.accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
        tokens.tokenType.caseInsensitiveCompare("Bearer") == .orderedSame &&
        tokens.expiresIn.map { $0 > 0 && $0 <= 604_800 } == true &&
        expiresAt > now.addingTimeInterval(30) &&
        savedAt <= now.addingTimeInterval(30)
    }
}

protocol GoogleAccountCredentialStoring: Sendable {
    func read(workspaceId: String) throws -> StoredGoogleOAuthCredential?
    func save(_ credential: StoredGoogleOAuthCredential) throws
    func delete(workspaceId: String) throws
}

final class GoogleAccountCredentialStore: GoogleAccountCredentialStoring, @unchecked Sendable {
    private let keychain: KeychainStore
    private let service: String

    init(
        keychain: KeychainStore = KeychainStore(),
        service: String = "com.planloop.desktop.google.oauth",
    ) {
        self.keychain = keychain
        self.service = service
    }

    func read(workspaceId: String) throws -> StoredGoogleOAuthCredential? {
        guard let data = try keychain.readData(service: service, account: account(workspaceId)) else { return nil }
        return try JSONDecoder().decode(StoredGoogleOAuthCredential.self, from: data)
    }

    func save(_ credential: StoredGoogleOAuthCredential) throws {
        try keychain.saveData(try JSONEncoder().encode(credential), service: service, account: account(credential.workspaceId))
    }

    func delete(workspaceId: String) throws {
        try keychain.deleteData(service: service, account: account(workspaceId))
    }

    private func account(_ workspaceId: String) -> String {
        "workspace.\(workspaceId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())"
    }
}

struct GoogleAccountBindingReadback: Codable, Equatable, Sendable {
    static let currentSchemaVersion = 1

    let schemaVersion: Int
    let provider: String
    let status: String
    let workspaceId: String
    let planloopAlias: String
    let accountEmail: String
    let accountSubjectHash: String
    let emailVerified: Bool
    let scopes: [String]
    let authorizedAt: String
    let expiresAt: String
}

protocol GoogleAccountBindingFileStoring: Sendable {
    func write(_ binding: GoogleAccountBindingReadback) throws
    func delete() throws
}

final class GoogleAccountBindingFileStore: GoogleAccountBindingFileStoring, @unchecked Sendable {
    static func defaultURL(fileManager: FileManager = .default) -> URL {
        fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            .appendingPathComponent("runtime", isDirectory: true)
            .appendingPathComponent("google-account-binding.json", isDirectory: false)
    }

    private let fileManager: FileManager
    private let fileURL: URL

    init(fileURL: URL? = nil, fileManager: FileManager = .default) {
        self.fileManager = fileManager
        self.fileURL = fileURL ?? Self.defaultURL(fileManager: fileManager)
    }

    func write(_ binding: GoogleAccountBindingReadback) throws {
        let directory = fileURL.deletingLastPathComponent()
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: NSNumber(value: 0o700)])
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: directory.path)
        let data = try JSONEncoder().encode(binding)
        try data.write(to: fileURL, options: .atomic)
        try fileManager.setAttributes([.posixPermissions: 0o600], ofItemAtPath: fileURL.path)
    }

    func delete() throws {
        guard fileManager.fileExists(atPath: fileURL.path) else { return }
        try fileManager.removeItem(at: fileURL)
    }
}

enum GoogleAccountAuthorizationStatus: String, Equatable, Sendable {
    case notConfigured = "NOT_CONFIGURED"
    case authorizing = "AUTHORIZING"
    case authorized = "AUTHORIZED"
    case needsReauthorization = "NEEDS_REAUTHORIZATION"
    case failed = "FAILED"

    var title: String {
        switch self {
        case .notConfigured: return "尚未授權"
        case .authorizing: return "授權中"
        case .authorized: return "已授權"
        case .needsReauthorization: return "需要重新授權"
        case .failed: return "授權失敗"
        }
    }
}

@MainActor
final class GoogleAccountAuthorizationService: ObservableObject {
    @Published private(set) var snapshot = GoogleAccountAuthorizationSnapshot()

    private let oauthFactory: @MainActor (GoogleAccountOAuthConfiguration) -> any DesktopOAuthAPI
    private let profileFetcher: any GoogleAccountProfileFetching
    private let credentialStore: any GoogleAccountCredentialStoring
    private let bindingStore: any GoogleAccountBindingFileStoring

    init(
        oauthFactory: @escaping @MainActor (GoogleAccountOAuthConfiguration) -> any DesktopOAuthAPI = { configuration in
            OAuthPKCEClient(configuration: configuration.oauthConfiguration)
        },
        profileFetcher: any GoogleAccountProfileFetching = GoogleAccountProfileClient(),
        credentialStore: any GoogleAccountCredentialStoring = GoogleAccountCredentialStore(),
        bindingStore: any GoogleAccountBindingFileStoring = GoogleAccountBindingFileStore(),
    ) {
        self.oauthFactory = oauthFactory
        self.profileFetcher = profileFetcher
        self.credentialStore = credentialStore
        self.bindingStore = bindingStore
    }

    func authorize(
        planloopAlias: String,
        workspaceId: String,
        clientId: String,
        scopes: [String] = GoogleAccountOAuthConfiguration.defaultScopes,
    ) async throws {
        let alias = try Self.validAlias(planloopAlias)
        let workspace = try Self.validWorkspace(workspaceId)
        let configuration = try GoogleAccountOAuthConfiguration(clientId: clientId, scopes: scopes)
        snapshot = GoogleAccountAuthorizationSnapshot(status: .authorizing, workspaceId: workspace, planloopAlias: alias, message: "正在於 Desktop 開啟 Google 授權…")

        let oauth = oauthFactory(configuration)
        var tokens: OAuthTokens
        if let stored = try? credentialStore.read(workspaceId: workspace),
           stored.workspaceId == workspace,
           stored.clientId == configuration.clientId,
           stored.isReusable() {
            tokens = stored.tokens
        } else if let stored = try? credentialStore.read(workspaceId: workspace),
                  stored.workspaceId == workspace,
                  stored.clientId == configuration.clientId,
                  let refreshToken = stored.tokens.refreshToken,
                  !refreshToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let refreshed = try await oauth.refreshAccessToken(refreshToken)
            tokens = OAuthTokens(
                accessToken: refreshed.accessToken,
                tokenType: refreshed.tokenType,
                expiresIn: refreshed.expiresIn,
                refreshToken: refreshed.refreshToken ?? refreshToken,
                idToken: refreshed.idToken,
            )
        } else {
            let authorization = try await oauth.authorize(state: UUID().uuidString)
            tokens = try await oauth.exchangeCode(authorization.code, verifier: authorization.verifier)
        }

        let profile = try await profileFetcher.fetch(accessToken: tokens.accessToken)
        let credential = try StoredGoogleOAuthCredential(tokens: tokens, workspaceId: workspace, clientId: configuration.clientId)
        try credentialStore.save(credential)
        let binding = GoogleAccountBindingReadback(
            schemaVersion: GoogleAccountBindingReadback.currentSchemaVersion,
            provider: "google",
            status: GoogleAccountAuthorizationStatus.authorized.rawValue,
            workspaceId: workspace,
            planloopAlias: alias,
            accountEmail: profile.email,
            accountSubjectHash: Self.subjectHash(profile.subject),
            emailVerified: profile.emailVerified,
            scopes: configuration.scopes,
            authorizedAt: Self.iso8601(credential.savedAt),
            expiresAt: Self.iso8601(credential.expiresAt),
        )
        try bindingStore.write(binding)
        snapshot = GoogleAccountAuthorizationSnapshot(
            status: .authorized,
            workspaceId: workspace,
            planloopAlias: alias,
            accountEmail: profile.email,
            emailVerified: profile.emailVerified,
            scopes: configuration.scopes,
            authorizedAt: binding.authorizedAt,
            expiresAt: binding.expiresAt,
            message: "Google 帳號已綁定此 PlanLoop；token 僅保留在 Desktop Keychain。",
        )
    }

    func clearRuntimeBinding() {
        try? bindingStore.delete()
        snapshot = GoogleAccountAuthorizationSnapshot()
    }

    private static func validAlias(_ value: String) throws -> String {
        let alias = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard alias == "planloop" else { throw GoogleAccountAuthorizationError.invalidConfiguration }
        return alias
    }

    private static func validWorkspace(_ value: String) throws -> String {
        let workspace = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard UUID(uuidString: workspace) != nil else { throw GoogleAccountAuthorizationError.invalidConfiguration }
        return workspace
    }

    private static func subjectHash(_ subject: String) -> String {
        SHA256.hash(data: Data(subject.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func iso8601(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }
}

struct GoogleAccountAuthorizationSnapshot: Equatable, Sendable {
    var status: GoogleAccountAuthorizationStatus = .notConfigured
    var workspaceId: String = ""
    var planloopAlias: String = "planloop"
    var accountEmail: String = ""
    var emailVerified: Bool = false
    var scopes: [String] = []
    var authorizedAt: String = ""
    var expiresAt: String = ""
    var message: String = "尚未在 Desktop 綁定 Google 帳號"
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}

enum GoogleAccountAuthorizationError: Error, Equatable, LocalizedError {
    case invalidConfiguration
    case credentialInvalid
    case authorizationFailed
    case profileFetchFailed
    case bindingWriteFailed

    var errorDescription: String? {
        switch self {
        case .invalidConfiguration: return "Google 授權設定無效或尚未設定 OAuth client ID"
        case .credentialInvalid: return "Google credential 無法安全驗證"
        case .authorizationFailed: return "Google OAuth 授權失敗"
        case .profileFetchFailed: return "Google 帳號 readback 失敗"
        case .bindingWriteFailed: return "Google 帳號 binding readback 保存失敗"
        }
    }
}
