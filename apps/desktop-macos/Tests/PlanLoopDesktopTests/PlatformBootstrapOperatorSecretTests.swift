import CryptoKit
import Foundation
import Security
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct PlatformBootstrapOperatorSecretTests {
    private let operationId = "11111111-1111-4111-8111-111111111111"

    @Test
    func createIsPurposeBoundRedactedAndNeverOverwrites() async throws {
        let security = PlatformBootstrapTestKeychainSecurityAPI()
        let scope = try makeScope()
        let custody = KeychainPlatformBootstrapOperatorSecretCustody(
            scope: scope,
            security: security,
            executor: TestKeychainAsyncExecutor(),
        )

        let evidence = try custody.create()

        #expect(evidence.secretPresent)
        #expect(evidence.custodyReference == scope.custodyReference)
        #expect(evidence.sha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil)
        #expect(try custody.status())
        #expect(try custody.digest() == evidence.sha256)

        let storedRaw = try #require(security.storedValue(
            service: PlatformBootstrapOperatorSecretScope.keychainService,
            account: scope.keychainAccount,
        ))
        #expect(!String(describing: evidence).contains(storedRaw))

        do {
            _ = try custody.create()
            Issue.record("Expected create-only custody to reject an existing item")
        } catch let error as PlatformBootstrapOperatorSecretError {
            #expect(error == .alreadyPresent)
        }
    }

    @Test
    func scopesRemainIsolatedAcrossOperationIds() throws {
        let security = PlatformBootstrapTestKeychainSecurityAPI()
        let first = KeychainPlatformBootstrapOperatorSecretCustody(
            scope: try makeScope(operationId: operationId),
            security: security,
        )
        let second = KeychainPlatformBootstrapOperatorSecretCustody(
            scope: try makeScope(operationId: "22222222-2222-4222-8222-222222222222"),
            security: security,
        )

        _ = try first.create()

        #expect(try first.status())
        #expect(try second.status() == false)
        #expect(first.scope.custodyReference != second.scope.custodyReference)
    }

    @Test
    func malformedStoredSecretFailsClosedBeforeBootstrapUse() throws {
        let security = PlatformBootstrapTestKeychainSecurityAPI()
        let scope = try makeScope()
        security.seed(
            Data("contains whitespace".utf8),
            service: PlatformBootstrapOperatorSecretScope.keychainService,
            account: scope.keychainAccount,
        )
        let custody = KeychainPlatformBootstrapOperatorSecretCustody(scope: scope, security: security)

        do {
            _ = try custody.digest()
            Issue.record("Expected malformed custody to fail closed")
        } catch let error as PlatformBootstrapOperatorSecretError {
            #expect(error == .malformedStoredSecret)
        }
    }

    @Test
    func directBootstrapRequestInjectsSecretOnlyAtTransportBoundary() async throws {
        PlatformBootstrapURLProtocol.reset()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PlatformBootstrapURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://planloop.foodiebro.tech")!,
            session: URLSession(configuration: configuration),
        )
        let custody = FixedPlatformBootstrapSecretCustody(
            scope: try makeScope(),
            secret: "operator-key-fixture",
        )
        let operatorSurface = PlatformBootstrapOperator(custody: custody, cloud: client)
        let request = PlatformBootstrapRequest(
            operationId: operationId,
            organizationSlug: "foodiebro",
            organizationDisplayName: "Foodiebro",
            workspaceSlug: "main",
            workspaceDisplayName: "Main",
        )

        let status = try operatorSurface.status()
        #expect(status.secretPresent)
        #expect(status.sha256?.count == 64)
        let readback = try await operatorSurface.bootstrapUse(
            accessToken: "provider-token-fixture",
            request: request,
        )

        #expect(readback.status == "CONSUMED")
        let captured = try #require(PlatformBootstrapURLProtocol.lastRequest)
        #expect(captured.url?.path == "/v1/operator/platform-authority-bootstrap")
        #expect(captured.value(forHTTPHeaderField: "Authorization") == "Bearer provider-token-fixture")
        #expect(captured.value(forHTTPHeaderField: "x-planloop-operator-key") == "operator-key-fixture")
        let body = try #require(captured.httpBody)
        let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: String])
        #expect(json["operationId"] == operationId)
        #expect(json["organizationSlug"] == "foodiebro")
        #expect(json["workspaceSlug"] == "main")
        #expect(custody.withSecretCallCount == 1)
    }

    @Test
    func firstUserEligibilityUsesPurposeBoundCustodyWithoutHumanBearer() async throws {
        PlatformBootstrapURLProtocol.reset(payload: Data("""
        {"schemaVersion":1,"scope":"FIRST_USER_BOOTSTRAP_ELIGIBILITY","classification":"EMPTY_ELIGIBLE_GRAPH","target":{"organizationId":"44444444-4444-4444-8444-444444444444","organizationSlug":"foodiebro","workspaceSlug":"main"},"components":{"organization":"ABSENT","workspace":"ABSENT","providerBinding":"ABSENT","platformGuard":"ABSENT","bootstrapAudit":"ABSENT","user":"ABSENT","membership":"ABSENT"},"globalRowCardinality":{"organizations":"NONE","workspaces":"NONE","providerBindings":"NONE","users":"NONE","memberships":"NONE"},"reasonCodes":["CANONICAL_GRAPH_EMPTY"],"writesPerformed":0}
        """.utf8))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PlatformBootstrapURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://planloop.foodiebro.tech")!,
            session: URLSession(configuration: configuration),
        )
        let custody = FixedPlatformBootstrapSecretCustody(
            scope: try makeScope(),
            secret: "operator-key-fixture",
        )
        let operatorSurface = PlatformBootstrapOperator(custody: custody, cloud: client)

        let readback = try await operatorSurface.readFirstUserEligibility()

        #expect(readback.classification == "EMPTY_ELIGIBLE_GRAPH")
        #expect(readback.writesPerformed == 0)
        let captured = try #require(PlatformBootstrapURLProtocol.lastRequest)
        #expect(captured.url?.path == "/v1/operator/first-user/eligibility")
        #expect(captured.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(captured.value(forHTTPHeaderField: "x-planloop-operator-key") == "operator-key-fixture")
        #expect(captured.value(forHTTPHeaderField: "x-planloop-operator-operation-id") == operationId)
        #expect(custody.withSecretCallCount == 1)
    }

    @Test
    func rejectedBootstrapTraceDoesNotContainCredentials() async throws {
        PlatformBootstrapURLProtocol.reset(statusCode: 403, payload: Data("{\"error\":\"OPERATOR_KEY_INVALID\"}".utf8))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PlatformBootstrapURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://planloop.foodiebro.tech")!,
            session: URLSession(configuration: configuration),
        )
        let collector = PlatformBootstrapTraceCollector()
        client.setTraceHandler { collector.append($0) }
        let operatorSurface = PlatformBootstrapOperator(
            custody: FixedPlatformBootstrapSecretCustody(scope: try makeScope(), secret: "operator-key-fixture"),
            cloud: client,
        )

        do {
            _ = try await operatorSurface.bootstrapUse(
                accessToken: "provider-token-fixture",
                request: PlatformBootstrapRequest(
                    operationId: operationId,
                    organizationSlug: "foodiebro",
                    organizationDisplayName: "Foodiebro",
                    workspaceSlug: "main",
                    workspaceDisplayName: "Main",
                ),
            )
            Issue.record("Expected bootstrap rejection")
        } catch {}

        #expect(collector.events.allSatisfy { !$0.detail.contains("operator-key-fixture") })
        #expect(collector.events.allSatisfy { !$0.detail.contains("provider-token-fixture") })
    }

    @Test
    func operationScopeMismatchFailsBeforeSecretRetrieval() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PlatformBootstrapURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://planloop.foodiebro.tech")!,
            session: URLSession(configuration: configuration),
        )
        let custody = FixedPlatformBootstrapSecretCustody(
            scope: try makeScope(),
            secret: "operator-key-fixture",
        )

        do {
            _ = try await client.admitPlatformBootstrap(
                accessToken: "provider-token-fixture",
                request: PlatformBootstrapRequest(
                    operationId: "22222222-2222-4222-8222-222222222222",
                    organizationSlug: "foodiebro",
                    organizationDisplayName: "Foodiebro",
                    workspaceSlug: "main",
                    workspaceDisplayName: "Main",
                ),
                custody: custody,
            )
            Issue.record("Expected scope mismatch to fail closed")
        } catch let error as PlatformBootstrapOperatorSecretError {
            #expect(error == .invalidScope)
        }
        #expect(custody.withSecretCallCount == 0)
    }

    @Test
    func operatorKeyIsNeverSentToAnUnapprovedOrigin() async throws {
        PlatformBootstrapURLProtocol.reset()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [PlatformBootstrapURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://attacker.example")!,
            session: URLSession(configuration: configuration),
        )
        let custody = FixedPlatformBootstrapSecretCustody(
            scope: try makeScope(),
            secret: "operator-key-fixture",
        )

        do {
            _ = try await client.admitPlatformBootstrap(
                accessToken: "provider-token-fixture",
                request: PlatformBootstrapRequest(
                    operationId: operationId,
                    organizationSlug: "foodiebro",
                    organizationDisplayName: "Foodiebro",
                    workspaceSlug: "main",
                    workspaceDisplayName: "Main",
                ),
                custody: custody,
            )
            Issue.record("Expected unapproved origin to fail closed")
        } catch {}

        #expect(custody.withSecretCallCount == 0)
        #expect(PlatformBootstrapURLProtocol.lastRequest == nil)
    }

    @Test
    func operatorInvocationSurfaceAcceptsOnlyBoundedActions() throws {
        #expect(try PlatformBootstrapOperatorInvocation.action(arguments: ["PlanLoopDesktop"]) == nil)
        #expect(try PlatformBootstrapOperatorInvocation.action(arguments: [
            "PlanLoopDesktop",
            PlatformBootstrapOperatorInvocation.commandFlag,
            "status",
        ]) == .status)
        #expect(try PlatformBootstrapOperatorInvocation.action(arguments: [
            "PlanLoopDesktop",
            PlatformBootstrapOperatorInvocation.commandFlag,
            "create",
        ]) == .create)
        #expect(try PlatformBootstrapOperatorInvocation.action(arguments: [
            "PlanLoopDesktop",
            PlatformBootstrapOperatorInvocation.commandFlag,
            "eligibility",
        ]) == .eligibility)

        do {
            _ = try PlatformBootstrapOperatorInvocation.action(arguments: [
                "PlanLoopDesktop",
                PlatformBootstrapOperatorInvocation.commandFlag,
                "get-secret",
            ])
            Issue.record("Expected raw-secret action to be rejected")
        } catch let error as PlatformBootstrapOperatorInvocation.InvocationError {
            #expect(error == .unsupportedAction)
        }
    }

    @Test
    func operatorInvocationReturnsOnlyNonSecretEvidence() async throws {
        let custody = FixedPlatformBootstrapSecretCustody(
            scope: try makeScope(operationId: PlatformBootstrapOperatorScopeFixture.operationId),
            secret: "operator-key-fixture",
        )
        let status = try await PlatformBootstrapOperatorInvocation.execute(.status, custody: custody)
        let create = try await PlatformBootstrapOperatorInvocation.execute(.create, custody: custody)
        let statusText = String(decoding: status, as: UTF8.self)
        let createText = String(decoding: create, as: UTF8.self)

        #expect(statusText.contains("secretPresent"))
        #expect(statusText.contains(PlatformBootstrapOperatorSecretScope.keychainService))
        #expect(!statusText.contains("operator-key-fixture"))
        #expect(createText.contains("sha256"))
        #expect(createText.contains(PlatformBootstrapOperatorSecretScope.pendingOperationId))
        #expect(!createText.contains("operator-key-fixture"))
    }

    @Test
    func interactiveKeychainExecutorRunsOnForegroundQueue() async throws {
        let executor = ForegroundKeychainExecutor()
        let isMainThread = try await executor.execute { Thread.isMainThread }
        #expect(isMainThread)
    }

    @Test
    func pendingOperationIsExactAndPurposeBound() throws {
        let operation = try PlatformBootstrapOperatorOperation()
        #expect(operation.operationId == "3ae3d203-57d6-4d16-92dc-2b1fee8c814c")
        #expect(operation.scope.keychainAccount == "PLATFORM_BOOTSTRAP_OPERATOR|production|6a59dc909ae692d1d8d96d72|6a59ddf59ae692d1d8d96e60|3ae3d203-57d6-4d16-92dc-2b1fee8c814c")
        #expect(operation.custodyReference == "keychain://com.planloop.desktop.operator/\(operation.scope.keychainAccount)")
    }

    private func makeScope(operationId: String? = nil) throws -> PlatformBootstrapOperatorSecretScope {
        try PlatformBootstrapOperatorSecretScope(operationId: operationId ?? self.operationId)
    }

}

private enum PlatformBootstrapOperatorScopeFixture {
    static let operationId = "3ae3d203-57d6-4d16-92dc-2b1fee8c814c"
}

private final class FixedPlatformBootstrapSecretCustody: PlatformBootstrapOperatorSecretCustody, @unchecked Sendable {
    let scope: PlatformBootstrapOperatorSecretScope
    private let secret: String
    private(set) var withSecretCallCount = 0

    init(scope: PlatformBootstrapOperatorSecretScope, secret: String) {
        self.scope = scope
        self.secret = secret
    }

    func status() throws -> Bool { true }

    func create() throws -> PlatformBootstrapOperatorSecretEvidence {
        PlatformBootstrapOperatorSecretEvidence(
            secretPresent: true,
            sha256: SHA256.hash(data: Data(secret.utf8)).map { String(format: "%02x", $0) }.joined(),
            custodyReference: scope.custodyReference,
        )
    }

    func digest() throws -> String { try create().sha256 }

    func withSecret(
        _ operation: @escaping @Sendable (String) async throws -> PlatformBootstrapReadback,
    ) async throws -> PlatformBootstrapReadback {
        withSecretCallCount += 1
        return try await operation(secret)
    }

    func withSecretForEligibility(
        _ operation: @escaping @Sendable (String) async throws -> FirstUserEligibilityReadback,
    ) async throws -> FirstUserEligibilityReadback {
        withSecretCallCount += 1
        return try await operation(secret)
    }
}

private final class PlatformBootstrapTestKeychainSecurityAPI: KeychainSecurityAPI, @unchecked Sendable {
    private var values: [String: Data] = [:]

    func update(
        data: Data,
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus {
        let itemKey = key(service: service, account: account)
        guard values[itemKey] != nil else { return errSecItemNotFound }
        values[itemKey] = data
        return errSecSuccess
    }

    func add(
        data: Data,
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus {
        let itemKey = key(service: service, account: account)
        guard values[itemKey] == nil else { return errSecDuplicateItem }
        values[itemKey] = data
        return errSecSuccess
    }

    func copy(
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> (status: OSStatus, data: Data?) {
        let itemKey = key(service: service, account: account)
        guard let value = values[itemKey] else { return (errSecItemNotFound, nil) }
        return (errSecSuccess, value)
    }

    func delete(
        service: String,
        account: String,
        authenticationContext: KeychainAuthenticationContext?,
    ) -> OSStatus {
        let itemKey = key(service: service, account: account)
        guard values.removeValue(forKey: itemKey) != nil else { return errSecItemNotFound }
        return errSecSuccess
    }

    func storedValue(service: String, account: String) -> String? {
        guard let data = values[key(service: service, account: account)] else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func seed(_ data: Data, service: String, account: String) {
        values[key(service: service, account: account)] = data
    }

    private func key(service: String, account: String) -> String {
        "\(service)\u{001F}\(account)"
    }
}

private final class PlatformBootstrapURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedLastRequest: URLRequest?
    nonisolated(unsafe) private static var storedStatusCode = 201
    nonisolated(unsafe) private static var storedPayload: Data?

    static var lastRequest: URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return storedLastRequest
    }

    static func reset(statusCode: Int = 201, payload: Data? = nil) {
        lock.lock()
        storedLastRequest = nil
        storedStatusCode = statusCode
        storedPayload = payload
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var capturedRequest = request
        if capturedRequest.httpBody == nil, let stream = capturedRequest.httpBodyStream {
            stream.open()
            var body = Data()
            let bufferSize = 4_096
            var buffer = [UInt8](repeating: 0, count: bufferSize)
            while stream.hasBytesAvailable {
                let count = buffer.withUnsafeMutableBytes { pointer in
                    stream.read(pointer.bindMemory(to: UInt8.self).baseAddress!, maxLength: bufferSize)
                }
                guard count > 0 else { break }
                body.append(buffer, count: count)
            }
            stream.close()
            capturedRequest.httpBody = body
        }
        Self.lock.lock()
        Self.storedLastRequest = capturedRequest
        Self.lock.unlock()
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: Self.statusCode, httpVersion: nil, headerFields: ["Content-Type": "application/json"]) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        let payload = Self.payload ?? Data("""
        {"created":true,"guardId":"33333333-3333-4333-8333-333333333333","operationId":"11111111-1111-4111-8111-111111111111","organizationId":"44444444-4444-4444-8444-444444444444","workspaceId":"55555555-5555-4555-8555-555555555555","providerId":"66666666-6666-4666-8666-666666666666","userId":"77777777-7777-4777-8777-777777777777","membershipId":"88888888-8888-4888-8888-888888888888","requestDigest":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","resultDigest":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","auditDigest":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","status":"CONSUMED","createdAt":"2026-09-24T00:00:00.000Z","consumedAt":"2026-09-24T00:00:00.000Z"}
        """.utf8)
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static var statusCode: Int {
        lock.lock()
        defer { lock.unlock() }
        return storedStatusCode
    }

    private static var payload: Data? {
        lock.lock()
        defer { lock.unlock() }
        return storedPayload
    }
}

private final class PlatformBootstrapTraceCollector: @unchecked Sendable {
    private let lock = NSLock()
    private var storedEvents: [CloudDeviceClientTraceEvent] = []

    func append(_ event: CloudDeviceClientTraceEvent) {
        lock.lock()
        storedEvents.append(event)
        lock.unlock()
    }

    var events: [CloudDeviceClientTraceEvent] {
        lock.lock()
        defer { lock.unlock() }
        return storedEvents
    }
}
