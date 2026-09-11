import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct FreshSessionWorkContextDiscoveryTests {
    @Test
    func clientReadsBoundedCandidatesWithoutExecutionAuthority() async throws {
        FreshSessionDiscoveryURLProtocol.reset(payload: Self.validPayload())
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FreshSessionDiscoveryURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: TestDiscoverySigner(),
        )

        let readback = try await client.fetchFreshSessionWorkContext(
            accessToken: "discovery-token",
            workspaceId: "00000000-0000-0000-0000-000000000002",
            repositoryId: nil,
            projectRef: nil,
        )

        #expect(readback.executionAuthorized == false)
        #expect(readback.workspaceResolution == "AUTO_BOUND_SINGLE_WORKSPACE")
        #expect(readback.intentResolution == "AUTO_BOUND_SINGLE_INTENT")
        #expect(readback.selectedIntentId == "intent-1")
        #expect(FreshSessionDiscoveryURLProtocol.lastRequest?.url?.path == "/v1/fresh-session-work-context")
        #expect(FreshSessionDiscoveryURLProtocol.lastRequest?.value(forHTTPHeaderField: "Authorization") == "Bearer discovery-token")
        #expect(FreshSessionDiscoveryURLProtocol.lastRequest?.url?.query?.contains("workspaceId=00000000-0000-0000-0000-000000000002") == true)
    }

    @Test
    func clientRejectsAnyResponseThatClaimsExecutionAuthority() async throws {
        var payload = Self.validPayloadObject()
        payload["executionAuthorized"] = true
        FreshSessionDiscoveryURLProtocol.reset(payload: try JSONSerialization.data(withJSONObject: payload))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FreshSessionDiscoveryURLProtocol.self]
        let client = CloudDeviceClient(
            baseURL: URL(string: "https://cloud.example")!,
            session: URLSession(configuration: configuration),
            identity: TestDiscoverySigner(),
        )

        await #expect(throws: CloudDeviceClientError.self) {
            _ = try await client.fetchFreshSessionWorkContext(
                accessToken: "discovery-token",
                workspaceId: nil,
                repositoryId: nil,
                projectRef: nil,
            )
        }
    }

    private static func validPayload() -> Data {
        (try? JSONSerialization.data(withJSONObject: validPayloadObject())) ?? Data()
    }

    private static func validPayloadObject() -> [String: Any] {
        [
            "kind": "planloop.fresh-session-work-context-discovery",
            "version": 1,
            "authority": "CLOUD_AUTHORITATIVE",
            "source": "CLOUD_CONTROL_PLANE",
            "observedAt": "2026-09-11T00:00:00.000Z",
            "identityResolution": "NEW_ONLY",
            "workspaceResolution": "AUTO_BOUND_SINGLE_WORKSPACE",
            "workspaceCandidates": [[
                "organizationId": "00000000-0000-0000-0000-000000000001",
                "workspaceId": "00000000-0000-0000-0000-000000000002",
                "membershipId": "00000000-0000-0000-0000-000000000003",
                "role": "OWNER",
                "status": "ACTIVE",
                "displayName": "PlanLoop",
            ]],
            "selectedWorkspaceId": "00000000-0000-0000-0000-000000000002",
            "workspaceScopeCompleteness": "COMPLETE",
            "repositoryResolution": "FIRST_USE_ZERO_REPOSITORY",
            "repositoryCandidates": [],
            "selectedRepositoryId": NSNull(),
            "repositoryScopeCompleteness": "COMPLETE",
            "repositoryId": NSNull(),
            "intentResolution": "AUTO_BOUND_SINGLE_INTENT",
            "candidates": [[
                "intentId": "intent-1",
                "revision": 1,
                "state": "INTENT_READY",
                "goalLinked": false,
                "goalId": NSNull(),
                "updatedAt": "2026-09-11T00:00:00.000Z",
            ]],
            "selectedIntentId": "intent-1",
            "intentScopeCompleteness": "COMPLETE",
            "conflicts": [],
            "executionAuthorized": false,
            "contentDigest": String(repeating: "a", count: 64),
        ]
    }
}

private final class FreshSessionDiscoveryURLProtocol: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var storedPayload = Data()
    nonisolated(unsafe) private static var storedRequest: URLRequest?

    static var lastRequest: URLRequest? {
        lock.lock()
        defer { lock.unlock() }
        return storedRequest
    }

    static func reset(payload: Data) {
        lock.lock()
        storedPayload = payload
        storedRequest = nil
        lock.unlock()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lock.lock()
        let payload = Self.storedPayload
        Self.storedRequest = request
        Self.lock.unlock()
        guard let url = request.url,
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: 200,
                  httpVersion: nil,
                  headerFields: ["Content-Type": "application/json"],
              ) else {
            client?.urlProtocol(self, didFailWithError: CloudDeviceClientError.invalidResponse)
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private struct TestDiscoverySigner: DeviceProofSigner, @unchecked Sendable {
    func publicKeyPEM() throws -> String { "test-key" }
    func sign(_ data: Data) throws -> String { "test-signature" }
}
