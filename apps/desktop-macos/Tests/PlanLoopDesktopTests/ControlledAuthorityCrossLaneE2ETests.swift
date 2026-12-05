import CryptoKit
import Darwin
import Foundation
import Security
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite(.serialized)
struct ControlledAuthorityCrossLaneE2ETests {
    @Test(
        .enabled(
            if: CrossLaneE2ETestSupport.hasRequiredEnvironment,
            "Cloud orchestration prerequisite missing; set the documented fixture environment variables",
        ),
    )
    func liveCloudSnapshotReachesDesktopBrokerSocket() async throws {
        let fixture = try CrossLaneE2ETestSupport.load()
        let signer = try FixedEd25519DeviceProofSigner(base64URLPrivateKey: fixture.privateKey)
        let cloudSession = try Self.makeCloudSession(for: fixture.cloudURL)
        defer { cloudSession.invalidateAndCancel() }
        let cloudClient = AuthoritySnapshotCloudClient(
            baseURL: fixture.cloudURL,
            session: cloudSession,
            identity: signer,
        )
        let socketPath = try Self.makeSocketPath()
        let service = AuthorityBrokerService(
            snapshotFetcher: cloudClient,
            socketPath: socketPath,
        )
        service.start(configuration: fixture.desktopConfiguration)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        if service.snapshot.state != .ready {
            Issue.record("Authority broker failed to start: \(service.snapshot.message)")
        }
        #expect(service.snapshot.state == .ready)
        let request = fixture.request(suffix: "accepted")
        let observationTime = Date()
        let response = try await Self.send(request, to: socketPath)

        guard case .snapshot(let snapshot) = try Self.decode(response) else {
            Issue.record("Expected the live Cloud authority snapshot to be accepted by the Desktop broker")
            return
        }
        guard case .active(let active) = snapshot else {
            Issue.record("Expected an ACTIVE_AUTHORITY snapshot from the live Cloud fixture")
            return
        }

        #expect(active.requestId == request.requestId)
        #expect(active.runId == request.runId)
        #expect(active.purpose == request.purpose)
        #expect(active.deviceId == fixture.deviceId)
        #expect(active.sessionId == fixture.sessionId)
        #expect(active.expectedAuthorityRevision == fixture.authorityRevision)
        #expect(active.authorityRevision == fixture.authorityRevision)
        #expect(active.workspaceId == fixture.workspaceId)
        #expect(active.repositoryId == fixture.repositoryId)
        #expect(active.activeGoalRef == fixture.activeGoalRef)
        #expect(active.sessionStatus == .active)
        #expect(active.deviceStatus == .active)

        let observedAt = try #require(Self.date(active.observedAt))
        let expiresAt = try #require(Self.date(active.expiresAt))
        #expect(expiresAt > observedAt)
        #expect(expiresAt > observationTime)
    }

    @Test(
        .enabled(
            if: CrossLaneE2ETestSupport.hasRequiredEnvironment,
            "Cloud orchestration prerequisite missing; set the documented fixture environment variables",
        ),
    )
    func sessionMismatchFailsClosedBeforeCloudAuthority() async throws {
        let fixture = try CrossLaneE2ETestSupport.load()
        let signer = try FixedEd25519DeviceProofSigner(base64URLPrivateKey: fixture.privateKey)
        let cloudSession = try Self.makeCloudSession(for: fixture.cloudURL)
        defer { cloudSession.invalidateAndCancel() }
        let cloudClient = AuthoritySnapshotCloudClient(
            baseURL: fixture.cloudURL,
            session: cloudSession,
            identity: signer,
        )
        let socketPath = try Self.makeSocketPath()
        let service = AuthorityBrokerService(
            snapshotFetcher: cloudClient,
            socketPath: socketPath,
        )
        service.start(configuration: fixture.desktopConfiguration)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        let request = fixture.request(suffix: "session-mismatch", expectedSessionId: "mismatch-\(fixture.sessionId)")
        let response = try await Self.send(request, to: socketPath)
        try Self.expectRejection(response, requestId: request.requestId, errorCode: .sessionMismatch)
    }

    @Test(
        .enabled(
            if: CrossLaneE2ETestSupport.hasRequiredEnvironment,
            "Cloud orchestration prerequisite missing; set the documented fixture environment variables",
        ),
    )
    func staleRevisionFailsClosedByCloud() async throws {
        let fixture = try CrossLaneE2ETestSupport.load()
        let signer = try FixedEd25519DeviceProofSigner(base64URLPrivateKey: fixture.privateKey)
        let cloudSession = try Self.makeCloudSession(for: fixture.cloudURL)
        defer { cloudSession.invalidateAndCancel() }
        let cloudClient = AuthoritySnapshotCloudClient(
            baseURL: fixture.cloudURL,
            session: cloudSession,
            identity: signer,
        )
        let socketPath = try Self.makeSocketPath()
        let service = AuthorityBrokerService(
            snapshotFetcher: cloudClient,
            socketPath: socketPath,
        )
        service.start(configuration: fixture.desktopConfiguration)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        let staleRevision = max(1, fixture.authorityRevision - 1)
        guard staleRevision < fixture.authorityRevision else {
            Issue.record("Orchestration prerequisite AUTHORITY_REVISION must be greater than 1 to exercise stale revision")
            return
        }
        let request = fixture.request(suffix: "stale-revision", expectedAuthorityRevision: staleRevision)
        let response = try await Self.send(request, to: socketPath)
        try Self.expectRejection(response, requestId: request.requestId, errorCode: .cloudNon2xx)
    }

    @Test(
        .enabled(
            if: CrossLaneE2ETestSupport.hasRequiredEnvironment,
            "Cloud orchestration prerequisite missing; set the documented fixture environment variables",
        ),
    )
    func authorityRevisionMismatchFailsClosedAtDesktopBoundary() async throws {
        let fixture = try CrossLaneE2ETestSupport.load()
        let signer = try FixedEd25519DeviceProofSigner(base64URLPrivateKey: fixture.privateKey)
        let cloudSession = try Self.makeCloudSession(for: fixture.cloudURL)
        defer { cloudSession.invalidateAndCancel() }
        let realCloudClient = AuthoritySnapshotCloudClient(
            baseURL: fixture.cloudURL,
            session: cloudSession,
            identity: signer,
        )
        let mismatchingFetcher = AuthorityRevisionMismatchFetcher(
            upstream: realCloudClient,
            returnedAuthorityRevision: fixture.authorityRevision + 1,
        )
        let socketPath = try Self.makeSocketPath()
        let service = AuthorityBrokerService(
            snapshotFetcher: mismatchingFetcher,
            socketPath: socketPath,
        )
        service.start(configuration: fixture.desktopConfiguration)
        defer {
            service.stop()
            try? FileManager.default.removeItem(at: socketPath.deletingLastPathComponent())
        }

        let request = fixture.request(suffix: "authority-revision-mismatch")
        let response = try await Self.send(request, to: socketPath)

        // This is intentionally a source-boundary regression test. The upstream
        // request is real; the test adapter changes only authorityRevision to
        // isolate the missing fail-closed assertion from Cloud stale-revision
        // rejection. It is expected to fail until the approved conditional
        // Desktop source repair validates authorityRevision as well.
        try Self.expectRejection(response, requestId: request.requestId, errorCode: .cloudResponseInvalid)
    }

    private nonisolated static func send(_ request: AuthorityBrokerRequest, to path: URL) async throws -> Data {
        try await Task.detached {
            let descriptor = try UnixSocketTestClient.connect(path: path)
            defer { close(descriptor) }

            let bytes = try JSONEncoder().encode(request) + Data([0x0A])
            _ = bytes.withUnsafeBytes { write(descriptor, $0.baseAddress, $0.count) }

            var result = Data()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while true {
                let count = read(descriptor, &buffer, buffer.count)
                if count <= 0 { break }
                result.append(contentsOf: buffer.prefix(count))
                if result.last == 0x0A { break }
            }
            return result
        }.value
    }

    private static func makeCloudSession(for cloudURL: URL) throws -> URLSession {
        guard let certificatePath = ProcessInfo.processInfo.environment["PLANLOOP_CROSS_LANE_TEST_CA_CERTIFICATE"]?.trimmingCharacters(in: .whitespacesAndNewlines),
              !certificatePath.isEmpty else {
            throw NSError(domain: "ControlledAuthorityCrossLaneE2ETests", code: 1)
        }
        let pem = try String(contentsOfFile: certificatePath, encoding: .utf8)
        let encodedCertificate = pem
            .replacingOccurrences(of: "-----BEGIN CERTIFICATE-----", with: "")
            .replacingOccurrences(of: "-----END CERTIFICATE-----", with: "")
            .components(separatedBy: .whitespacesAndNewlines)
            .joined()
        guard let certificateData = Data(base64Encoded: encodedCertificate),
              let anchorCertificate = SecCertificateCreateWithData(kCFAllocatorDefault, certificateData as CFData) else {
            throw NSError(domain: "ControlledAuthorityCrossLaneE2ETests", code: 2)
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.waitsForConnectivity = false
        return URLSession(
            configuration: configuration,
            delegate: LocalhostHTTPSDelegate(host: cloudURL.host, anchorCertificate: anchorCertificate),
            delegateQueue: nil,
        )
    }

    private static func decode(_ data: Data) throws -> AuthorityBrokerResult {
        if let snapshot = try? SessionAuthoritySnapshot.decodeStrict(data) {
            return .snapshot(snapshot)
        }
        return .rejected(try JSONDecoder().decode(AuthorityBrokerErrorResponse.self, from: data))
    }

    private static func expectRejection(
        _ data: Data,
        requestId: String,
        errorCode: AuthorityBrokerErrorCode,
    ) throws {
        switch try decode(data) {
        case .snapshot:
            Issue.record("Expected broker rejection \(errorCode.rawValue), but received an accepted snapshot")
        case .rejected(let error):
            #expect(error.requestId == requestId)
            #expect(error.errorCode == errorCode)
        }
    }

    private static func makeSocketPath() throws -> URL {
        let cacheDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .resolvingSymlinksInPath()
        let parent = cacheDirectory
            // Keep the fixture below Darwin's sockaddr_un.sun_path limit.
            // Match the existing AuthorityBrokerSocketTests helper.
            .appendingPathComponent("pl-cross-\(UUID().uuidString.prefix(8))", isDirectory: true)
        try FileManager.default.createDirectory(
            at: parent,
            withIntermediateDirectories: false,
            attributes: [.posixPermissions: NSNumber(value: 0o700)],
        )
        return parent.appendingPathComponent("authority.sock", isDirectory: false)
    }

    private static func date(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: value)
    }
}

private struct CrossLaneFixture {
    let cloudURL: URL
    let deviceId: String
    let sessionId: String
    let authorityRevision: Int
    let workspaceId: String
    let repositoryId: String
    let activeGoalRef: String
    let privateKey: String

    var desktopConfiguration: DesktopConfiguration {
        DesktopConfiguration(
            roots: [],
            tunnelHostname: "localhost",
            localPort: 0,
            cloudBaseURL: cloudURL.absoluteString,
            workspaceId: workspaceId,
            enrolledDeviceId: deviceId,
            activeSessionId: sessionId,
        )
    }

    func request(
        suffix: String,
        expectedSessionId: String? = nil,
        expectedAuthorityRevision: Int? = nil,
    ) -> AuthorityBrokerRequest {
        AuthorityBrokerRequest(
            requestId: "cross-lane-\(suffix)-\(UUID().uuidString.lowercased())",
            runId: "cross-lane-run-\(UUID().uuidString.lowercased())",
            purpose: .handoffCompile,
            expectedSessionId: expectedSessionId ?? sessionId,
            expectedAuthorityRevision: expectedAuthorityRevision ?? authorityRevision,
        )
    }
}

private enum CrossLaneE2ETestSupport {
    private static let requiredValues = [
        "cloudURL",
        "deviceId",
        "sessionId",
        "authorityRevision",
        "workspaceId",
        "repositoryId",
        "activeGoalRef",
    ]

    private static let environmentAliases: [String: [String]] = [
        "cloudURL": ["PLANLOOP_CROSS_LANE_CLOUD_URL"],
        "deviceId": ["PLANLOOP_CROSS_LANE_DEVICE_ID", "DEVICE_ID"],
        "sessionId": ["PLANLOOP_CROSS_LANE_SESSION_ID", "SESSION_ID"],
        "authorityRevision": ["PLANLOOP_CROSS_LANE_AUTHORITY_REVISION", "AUTHORITY_REVISION"],
        "workspaceId": ["PLANLOOP_CROSS_LANE_WORKSPACE_ID", "WORKSPACE_ID"],
        "repositoryId": ["PLANLOOP_CROSS_LANE_REPOSITORY_ID", "REPOSITORY_ID"],
        "activeGoalRef": ["PLANLOOP_CROSS_LANE_ACTIVE_GOAL_REF", "ACTIVE_GOAL_REF"],
        "readyFile": ["PLANLOOP_CROSS_LANE_READY_FILE"],
    ]

    static var hasRequiredEnvironment: Bool {
        let environment = ProcessInfo.processInfo.environment
        return requiredValues.allSatisfy { value(for: $0, in: environment) != nil }
            && privateKeyValue(in: environment) != nil
    }

    static func load() throws -> CrossLaneFixture {
        let environment = ProcessInfo.processInfo.environment
        guard let cloudString = value(for: "cloudURL", in: environment),
              let cloudURL = URL(string: cloudString),
              cloudURL.scheme?.lowercased() == "https",
              cloudURL.host != nil,
              cloudURL.user == nil,
              cloudURL.password == nil else {
            throw CrossLaneFixtureError.invalidHTTPSCloudURL
        }
        guard let deviceId = value(for: "deviceId", in: environment),
              let sessionId = value(for: "sessionId", in: environment),
              let authorityRevisionString = value(for: "authorityRevision", in: environment),
              let authorityRevision = Int(authorityRevisionString),
              authorityRevision >= 1,
              let workspaceId = value(for: "workspaceId", in: environment),
              let repositoryId = value(for: "repositoryId", in: environment),
              let activeGoalRef = value(for: "activeGoalRef", in: environment),
              let privateKey = privateKeyValue(in: environment) else {
            throw CrossLaneFixtureError.invalidEnvironment
        }
        let fixture = CrossLaneFixture(
            cloudURL: cloudURL,
            deviceId: deviceId,
            sessionId: sessionId,
            authorityRevision: authorityRevision,
            workspaceId: workspaceId,
            repositoryId: repositoryId,
            activeGoalRef: activeGoalRef,
            privateKey: privateKey,
        )
        if let readyFile = value(for: "readyFile", in: environment) {
            FileManager.default.createFile(
                atPath: readyFile,
                contents: Data("desktop-ready\n".utf8),
                attributes: [.posixPermissions: NSNumber(value: 0o600)],
            )
        }
        return fixture
    }

    private static func value(for logicalName: String, in environment: [String: String]) -> String? {
        guard let names = environmentAliases[logicalName] else { return nil }
        guard let value = names.lazy.compactMap({ environment[$0] }).first?.trimmingCharacters(in: .whitespacesAndNewlines),
              !value.isEmpty else {
            return nil
        }
        return value
    }

    private static func privateKeyValue(in environment: [String: String]) -> String? {
        [
            "PLANLOOP_CROSS_LANE_FIXTURE_PRIVATE_KEY_B64URL",
            "FIXTURE_PRIVATE_KEY_B64URL",
            "PLANLOOP_CROSS_LANE_PRIVATE_KEY_B64URL",
            "PLANLOOP_DEVICE_PRIVATE_KEY_B64URL",
        ].compactMap { environment[$0]?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
    }
}

private enum CrossLaneFixtureError: Error, LocalizedError {
    case invalidHTTPSCloudURL
    case invalidEnvironment

    var errorDescription: String? {
        switch self {
        case .invalidHTTPSCloudURL:
            return "PLANLOOP_CROSS_LANE_CLOUD_URL must be an HTTPS URL without userinfo"
        case .invalidEnvironment:
            return "Cloud cross-lane fixture environment is incomplete or invalid"
        }
    }
}

private final class FixedEd25519DeviceProofSigner: DeviceProofSigner, @unchecked Sendable {
    private let privateKey: Curve25519.Signing.PrivateKey

    init(base64URLPrivateKey value: String) throws {
        var normalized = value
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        normalized += String(repeating: "=", count: (4 - normalized.count % 4) % 4)
        guard let raw = Data(base64Encoded: normalized) else {
            throw CrossLaneFixtureError.invalidEnvironment
        }
        do {
            privateKey = try Curve25519.Signing.PrivateKey(rawRepresentation: raw)
        } catch {
            throw CrossLaneFixtureError.invalidEnvironment
        }
    }

    func publicKeyPEM() throws -> String {
        let derPrefix = Data([0x30, 0x2A, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70, 0x03, 0x21, 0x00])
        let der = derPrefix + privateKey.publicKey.rawRepresentation
        let encoded = der.base64EncodedString()
        let lines = stride(from: 0, to: encoded.count, by: 64).map { offset in
            let start = encoded.index(encoded.startIndex, offsetBy: offset)
            let end = encoded.index(start, offsetBy: min(64, encoded.distance(from: start, to: encoded.endIndex)))
            return String(encoded[start..<end])
        }
        return "-----BEGIN PUBLIC KEY-----\n" + lines.joined(separator: "\n") + "\n-----END PUBLIC KEY-----"
    }

    func sign(_ data: Data) throws -> String {
        try privateKey.signature(for: data).base64URL
    }
}

private final class AuthorityRevisionMismatchFetcher: AuthoritySnapshotFetching, @unchecked Sendable {
    private let upstream: AuthoritySnapshotFetching
    private let returnedAuthorityRevision: Int

    init(upstream: AuthoritySnapshotFetching, returnedAuthorityRevision: Int) {
        self.upstream = upstream
        self.returnedAuthorityRevision = returnedAuthorityRevision
    }

    func fetch(_ input: AuthoritySnapshotFetchInput) async throws -> SessionAuthoritySnapshot {
        let snapshot = try await upstream.fetch(input)
        guard case .active(let active) = snapshot else { return snapshot }
        return .active(ActiveAuthoritySnapshot(
            snapshotVersion: active.snapshotVersion,
            snapshotKind: active.snapshotKind,
            requestId: active.requestId,
            runId: active.runId,
            purpose: active.purpose,
            sessionId: active.sessionId,
            workspaceId: active.workspaceId,
            deviceId: active.deviceId,
            projectId: active.projectId,
            repositoryId: active.repositoryId,
            activeGoalRef: active.activeGoalRef,
            authorityRevision: returnedAuthorityRevision,
            expectedAuthorityRevision: active.expectedAuthorityRevision,
            sessionStatus: active.sessionStatus,
            deviceStatus: active.deviceStatus,
            observedAt: active.observedAt,
            expiresAt: active.expiresAt,
            classificationReasons: active.classificationReasons,
        ))
    }
}

private final class LocalhostHTTPSDelegate: NSObject, URLSessionDelegate, @unchecked Sendable {
    private let host: String?
    private let anchorCertificate: SecCertificate

    init(host: String?, anchorCertificate: SecCertificate) {
        self.host = host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        self.anchorCertificate = anchorCertificate
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void,
    ) {
        let challengeHost = challenge.protectionSpace.host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        let isLoopbackHost = challengeHost == "localhost"
            || challengeHost == "127.0.0.1"
            || challengeHost == "::1"
        guard isLoopbackHost,
              challengeHost == host,
              challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust else {
            completionHandler(.performDefaultHandling, nil)
            return
        }

        let policiesResult = SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, challengeHost as CFString))
        let anchorsResult = SecTrustSetAnchorCertificates(trust, [anchorCertificate] as CFArray)
        let anchorsOnlyResult = SecTrustSetAnchorCertificatesOnly(trust, true)
        guard policiesResult == errSecSuccess,
              anchorsResult == errSecSuccess,
              anchorsOnlyResult == errSecSuccess else {
            FileHandle.standardError.write(Data("Fixture TLS trust configuration failed: policies=\(policiesResult), anchors=\(anchorsResult), anchorsOnly=\(anchorsOnlyResult)\n".utf8))
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        var trustError: CFError?
        guard SecTrustEvaluateWithError(trust, &trustError) else {
            let error = trustError as NSError?
            FileHandle.standardError.write(Data("Fixture TLS trust evaluation failed: domain=\(error?.domain ?? "unknown"), code=\(error?.code ?? -1)\n".utf8))
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

private enum UnixSocketTestClient {
    static func connect(path: URL) throws -> Int32 {
        let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        guard descriptor >= 0 else { throw POSIXError(.EIO) }
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(path.path.utf8) + [0]
        guard pathBytes.count <= MemoryLayout.size(ofValue: address.sun_path) else {
            close(descriptor)
            throw POSIXError(.ENAMETOOLONG)
        }
        withUnsafeMutableBytes(of: &address.sun_path) { destination in
            destination.copyBytes(from: pathBytes)
        }
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard result == 0 else {
            let error = POSIXErrorCode(rawValue: errno) ?? .EIO
            close(descriptor)
            throw POSIXError(error)
        }
        var timeout = timeval(tv_sec: 10, tv_usec: 0)
        let timeoutSize = socklen_t(MemoryLayout<timeval>.size)
        guard setsockopt(descriptor, SOL_SOCKET, SO_RCVTIMEO, &timeout, timeoutSize) == 0,
              setsockopt(descriptor, SOL_SOCKET, SO_SNDTIMEO, &timeout, timeoutSize) == 0 else {
            let error = POSIXErrorCode(rawValue: errno) ?? .EIO
            close(descriptor)
            throw POSIXError(error)
        }
        return descriptor
    }
}
