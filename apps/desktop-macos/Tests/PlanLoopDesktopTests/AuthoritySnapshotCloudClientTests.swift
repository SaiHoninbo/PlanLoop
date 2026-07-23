import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct AuthoritySnapshotCloudClientTests {
    @Test
    func buildsDeviceProofRequestWithoutHumanBearerAndAcceptsStrictSnapshot() async throws {
        let now = try #require(Self.date("2026-07-20T00:00:00.000Z"))
        let expectedObservedAt = "2026-07-20T00:00:00.000Z"
        let expectedExpiresAt = "2026-07-20T00:01:00.000Z"
        let signer = FixedAuthoritySigner()
        let protocolClass = AuthoritySnapshotURLProtocol.self
        protocolClass.handler = { request in
            #expect(request.httpMethod == "POST")
            #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
            #expect(request.url?.path == "/v1/control-sessions/session-1/authority-snapshot")
            let body = try Self.requestBody(for: request)
            let signed = try JSONDecoder().decode(AuthoritySnapshotRequest.self, from: body)
            #expect(signed.requestId == "request-1")
            #expect(signed.runId == "run-1")
            #expect(signed.purpose == .handoffCompile)
            #expect(signed.expectedAuthorityRevision == 7)
            #expect(signed.deviceKeySignature == signer.signature)
            return (200, Self.activeSnapshotJSON(
                requestId: signed.requestId,
                runId: signed.runId,
                purpose: signed.purpose,
                sessionId: signed.sessionId,
                deviceId: signed.deviceId,
                expectedAuthorityRevision: signed.expectedAuthorityRevision,
                observedAt: expectedObservedAt,
                expiresAt: expectedExpiresAt,
            ))
        }
        defer { protocolClass.handler = nil }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [protocolClass]
        let client = AuthoritySnapshotCloudClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: signer,
            now: { now },
            nonce: { "nonce-12345678" },
        )

        let snapshot = try await client.fetch(AuthoritySnapshotFetchInput(
            deviceId: "device-1",
            sessionId: "session-1",
            requestId: "request-1",
            runId: "run-1",
            purpose: .handoffCompile,
            expectedAuthorityRevision: 7,
        ))

        #expect(snapshot.snapshotKind == .activeAuthority)
        #expect(snapshot.sessionId == "session-1")
    }

    @Test
    func rejectsResponseBindingMismatch() async throws {
        AuthoritySnapshotURLProtocol.handler = { request in
            let body = try Self.requestBody(for: request)
            let signed = try JSONDecoder().decode(AuthoritySnapshotRequest.self, from: body)
            return (200, Self.activeSnapshotJSON(
                requestId: "wrong-request",
                runId: signed.runId,
                purpose: signed.purpose,
                sessionId: signed.sessionId,
                deviceId: signed.deviceId,
                expectedAuthorityRevision: signed.expectedAuthorityRevision,
                observedAt: "2026-07-20T00:00:00.000Z",
                expiresAt: "2026-07-20T00:01:00.000Z",
            ))
        }
        defer { AuthoritySnapshotURLProtocol.handler = nil }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AuthoritySnapshotURLProtocol.self]
        let client = AuthoritySnapshotCloudClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: FixedAuthoritySigner(),
            now: { Self.date("2026-07-20T00:00:00.000Z")! },
            nonce: { "nonce-12345679" },
        )

        do {
            _ = try await client.fetch(AuthoritySnapshotFetchInput(
                deviceId: "device-1",
                sessionId: "session-1",
                requestId: "request-1",
                runId: "run-1",
                purpose: .handoffCompile,
                expectedAuthorityRevision: 7,
            ))
            Issue.record("Expected a response binding mismatch")
        } catch let error as AuthoritySnapshotCloudClientError {
            #expect(error == .responseBindingMismatch)
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
    }

    @Test
    func rejectsExpiredSnapshot() async throws {
        AuthoritySnapshotURLProtocol.handler = { request in
            let body = try Self.requestBody(for: request)
            let signed = try JSONDecoder().decode(AuthoritySnapshotRequest.self, from: body)
            return (200, Self.activeSnapshotJSON(
                requestId: signed.requestId,
                runId: signed.runId,
                purpose: signed.purpose,
                sessionId: signed.sessionId,
                deviceId: signed.deviceId,
                expectedAuthorityRevision: signed.expectedAuthorityRevision,
                observedAt: "2026-07-20T00:00:00.000Z",
                expiresAt: "2026-07-20T00:01:00.000Z",
            ))
        }
        defer { AuthoritySnapshotURLProtocol.handler = nil }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AuthoritySnapshotURLProtocol.self]
        let client = AuthoritySnapshotCloudClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: FixedAuthoritySigner(),
            now: { Self.date("2026-07-20T00:02:00.000Z")! },
            nonce: { "nonce-12345680" },
        )

        do {
            _ = try await client.fetch(AuthoritySnapshotFetchInput(
                deviceId: "device-1",
                sessionId: "session-1",
                requestId: "request-1",
                runId: "run-1",
                purpose: .handoffCompile,
                expectedAuthorityRevision: 7,
            ))
            Issue.record("Expected an expired snapshot")
        } catch let error as AuthoritySnapshotCloudClientError {
            #expect(error == .expiredSnapshot)
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
    }

    @Test
    func mapsNon2xxMalformedTimeoutAndUnreachableResponses() async throws {
        try await assertClientError(.non2xx(409)) { _ in (409, Data()) }
        try await assertClientError(.responseInvalid) { _ in (200, Data("{}".utf8)) }
        try await assertClientError(.timeout) { _ in throw URLError(.timedOut) }
        try await assertClientError(.unreachable) { _ in throw URLError(.cannotConnectToHost) }
    }

    private func assertClientError(
        _ expected: AuthoritySnapshotCloudClientError,
        handler: @escaping (URLRequest) throws -> (Int, Data),
    ) async throws {
        AuthoritySnapshotURLProtocol.handler = handler
        defer { AuthoritySnapshotURLProtocol.handler = nil }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AuthoritySnapshotURLProtocol.self]
        let client = AuthoritySnapshotCloudClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: FixedAuthoritySigner(),
            now: { Self.date("2026-07-20T00:00:00.000Z")! },
            nonce: { "nonce-12345681" },
        )

        do {
            _ = try await client.fetch(AuthoritySnapshotFetchInput(
                deviceId: "device-1",
                sessionId: "session-1",
                requestId: "request-1",
                runId: "run-1",
                purpose: .handoffCompile,
                expectedAuthorityRevision: 7,
            ))
            Issue.record("Expected client error: \(expected)")
        } catch let error as AuthoritySnapshotCloudClientError {
            #expect(error == expected)
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
    }

    private static func activeSnapshotJSON(
        requestId: String,
        runId: String,
        purpose: AuthoritySnapshotPurpose,
        sessionId: String,
        deviceId: String,
        expectedAuthorityRevision: Int?,
        observedAt: String,
        expiresAt: String,
    ) -> Data {
        let value: [String: Any] = [
            "snapshotVersion": 1,
            "snapshotKind": "ACTIVE_AUTHORITY",
            "requestId": requestId,
            "runId": runId,
            "purpose": purpose.rawValue,
            "sessionId": sessionId,
            "workspaceId": "workspace-1",
            "deviceId": deviceId,
            "projectId": "project_ref-01",
            "repositoryId": "repo-1",
            "activeGoalRef": "PL_CONTROL_PLANE_G1",
            "authorityRevision": 7,
            "expectedAuthorityRevision": expectedAuthorityRevision as Any,
            "sessionStatus": "ACTIVE",
            "deviceStatus": "ACTIVE",
            "observedAt": observedAt,
            "expiresAt": expiresAt,
            "classificationReasons": [],
        ]
        return try! JSONSerialization.data(withJSONObject: value)
    }

    private static func requestBody(for request: URLRequest) throws -> Data {
        if let body = request.httpBody {
            return body
        }
        guard let stream = request.httpBodyStream else {
            throw URLError(.badServerResponse)
        }
        stream.open()
        defer { stream.close() }
        var body = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count < 0 {
                throw stream.streamError ?? URLError(.badServerResponse)
            }
            if count == 0 {
                break
            }
            body.append(contentsOf: buffer.prefix(count))
        }
        return body
    }

    private static func date(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: value)
    }
}

private final class FixedAuthoritySigner: DeviceProofSigner {
    let signature = String(repeating: "A", count: 86)

    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { signature }
}

private final class AuthoritySnapshotURLProtocol: URLProtocol {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (Int, Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        do {
            let handler = try #require(Self.handler)
            let (status, data) = try handler(request)
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
