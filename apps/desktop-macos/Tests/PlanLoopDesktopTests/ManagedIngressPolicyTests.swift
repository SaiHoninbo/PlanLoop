import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct ManagedIngressPolicyTests {
    @Test
    func missingBindingKeepsPublicTunnelClosedEvenWhenLocalRuntimeIsReady() {
        let authority = authority()
        let runtime = runtime()
        #expect(!ManagedIngressPolicy.isProven(
            nil,
            authority: authority,
            configuration: configuration(),
            managedRuntime: runtime,
        ))
    }

    @Test
    func matchingBindingMustNameCurrentDeviceEndpointHostnameAnd8888() {
        let authority = authority()
        let runtime = runtime()
        let binding = ManagedIngressBinding(
            provenance: .cloudAuthority,
            deviceId: authority.deviceId,
            endpointIdentity: runtime.endpointIdentity,
            hostname: "mcp.foodiebro.tech",
            originPort: DesktopConfiguration.managedMCPPort,
        )

        #expect(ManagedIngressPolicy.isProven(
            binding,
            authority: authority,
            configuration: configuration(),
            managedRuntime: runtime,
        ))
    }

    @Test
    func wrongOriginPortOrEndpointDoesNotPassIngressProof() {
        let authority = authority()
        let runtime = runtime()
        let binding = ManagedIngressBinding(
            provenance: .cloudAuthority,
            deviceId: authority.deviceId,
            endpointIdentity: "different-endpoint",
            hostname: "mcp.foodiebro.tech",
            originPort: 8787,
        )

        #expect(!ManagedIngressPolicy.isProven(
            binding,
            authority: authority,
            configuration: configuration(),
            managedRuntime: runtime,
        ))
    }

    @Test
    func wrongDeviceDoesNotPassIngressProof() {
        let authority = authority()
        let runtime = runtime()
        let binding = ManagedIngressBinding(
            provenance: .cloudAuthority,
            deviceId: "different-device",
            endpointIdentity: runtime.endpointIdentity,
            hostname: "mcp.foodiebro.tech",
            originPort: DesktopConfiguration.managedMCPPort,
        )

        #expect(!ManagedIngressPolicy.isProven(
            binding,
            authority: authority,
            configuration: configuration(),
            managedRuntime: runtime,
        ))
    }

    @Test
    func wrongHostnameDoesNotPassIngressProof() {
        let authority = authority()
        let runtime = runtime()
        let binding = ManagedIngressBinding(
            provenance: .cloudAuthority,
            deviceId: authority.deviceId,
            endpointIdentity: runtime.endpointIdentity,
            hostname: "other.example.test",
            originPort: DesktopConfiguration.managedMCPPort,
        )

        #expect(!ManagedIngressPolicy.isProven(
            binding,
            authority: authority,
            configuration: configuration(),
            managedRuntime: runtime,
        ))
    }

    private func configuration() -> DesktopConfiguration {
        DesktopConfiguration(
            roots: [RepoRoot(alias: "planloop", path: "/tmp/planloop")],
            tunnelHostname: "mcp.foodiebro.tech",
            localPort: DesktopConfiguration.managedMCPPort,
        )
    }

    private func runtime() -> ManagedMCPRuntimeConfiguration {
        ManagedMCPRuntimeConfiguration(
            endpointIdentity: "endpoint_identity_123456",
            endpointIdentityURL: URL(fileURLWithPath: "/tmp/endpoint-identity"),
            mappingsURL: URL(fileURLWithPath: "/tmp/mappings.json"),
            approvalsURL: URL(fileURLWithPath: "/tmp/approvals.json"),
            descriptorURL: URL(fileURLWithPath: "/tmp/descriptor.json"),
            rootAlias: "planloop",
            rootPath: "/tmp/planloop",
            port: DesktopConfiguration.managedMCPPort,
            controlPlaneURL: URL(string: "https://planloop-cloud.foodiebro.tech")!,
        )
    }

    private func authority() -> DesktopIdentityAuthority {
        DesktopIdentityAuthority(
            deviceId: "device-1",
            sessionId: "session-1",
            organizationId: "org-1",
            workspaceId: "workspace-1",
            membershipId: "membership-1",
            deviceStatus: "ACTIVE",
            sessionStatus: "ACTIVE",
            repositoryId: "repo-1",
            activeGoalRef: nil,
            authorityRevision: 1,
            endpointIdentity: "endpoint_identity_123456",
            managedRuntime: runtime(),
            repositoryBindings: [],
        )
    }
}
