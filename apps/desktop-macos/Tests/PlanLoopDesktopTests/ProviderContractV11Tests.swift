import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct ProviderContractV11Tests {
    @Test
    func deviceProofGoldenVector() {
        let bytes = ProviderContractV11.deviceProofBytes(
            organizationId: "org-1",
            workspaceId: "workspace-1",
            deviceId: "device-1",
            challengeId: "challenge-1",
            nonce: "nonce-1",
            issuedAt: "2026-07-17T00:00:00.000Z",
        )
        #expect(bytes.base64EncodedString() == "UExBTkxPT1BfREVWSUNFX1BST09GX1YxLjEKMTU6b3JnYW5pemF0aW9uX2lkNTpvcmctMTEyOndvcmtzcGFjZV9pZDExOndvcmtzcGFjZS0xOTpkZXZpY2VfaWQ4OmRldmljZS0xMTI6Y2hhbGxlbmdlX2lkMTE6Y2hhbGxlbmdlLTE1Om5vbmNlNzpub25jZS0xOTppc3N1ZWRfYXQyNDoyMDI2LTA3LTE3VDAwOjAwOjAwLjAwMFo=")
    }

    @Test
    func heartbeatRequestDoesNotUseHumanBearerToken() throws {
        let client = CloudDeviceClient(baseURL: URL(string: "https://cloud.example")!, identity: TestSigner())
        let request = try client.makeHeartbeatRequest(
            deviceId: "device-1",
            organizationId: "org-1",
            issuedAt: "2026-07-17T00:00:00.000Z",
            nonce: "nonce-1",
            status: "ONLINE",
            runtimeVersion: "1.0.0",
        )
        #expect(request.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(request.httpMethod == "POST")
    }
}

private struct TestSigner: DeviceProofSigner {
    func publicKeyPEM() throws -> String { "test-public-key" }
    func sign(_ data: Data) throws -> String { "signature" }
}
