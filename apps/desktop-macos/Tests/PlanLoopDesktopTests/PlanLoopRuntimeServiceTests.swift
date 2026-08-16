import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct PlanLoopRuntimeServiceTests {
    @Test
    func decodesManagedStatusPayloadWithSnakeCaseActiveProfile() throws {
        let payload = Data("""
        {
          "status": "ok",
          "mode": "controlled_readonly",
          "server": { "name": "readonly-filesystem-mcp", "version": "0.1.0" },
          "active_profile": { "name": "default", "root_label": "BOUND_REPOSITORY" },
          "transport": { "host": "127.0.0.1", "port": 8788, "mcp_path": "/mcp" }
        }
        """.utf8)

        let decoded = try JSONDecoder().decode(ManagedRuntimeStatusResponse.self, from: payload)

        #expect(decoded.status == "ok")
        #expect(decoded.mode == "controlled_readonly")
        #expect(decoded.activeProfile.rootLabel == "BOUND_REPOSITORY")
        #expect(decoded.transport.port == 8788)
    }
}
