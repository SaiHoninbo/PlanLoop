import Foundation
import Testing
@testable import PlanLoopDesktop

struct CloudflareTunnelServiceTests {
    @Test
    func healthProbeRejectsCloudflareAccessRedirectAsTunnelReachability() {
        let tunnelHost = "pl-469ba32c754508f0d2398e5fcfc0b9b290e5a003.foodiebro.tech"

        #expect(!CloudflareTunnelService.isReachableResponse(
            requestedHost: tunnelHost,
            responseHost: "foodiebrotech.cloudflareaccess.com",
            statusCode: 200,
        ))
        #expect(!CloudflareTunnelService.isReachableResponse(
            requestedHost: tunnelHost,
            responseHost: nil,
            statusCode: 200,
        ))
        #expect(CloudflareTunnelService.isReachableResponse(
            requestedHost: tunnelHost,
            responseHost: tunnelHost.uppercased(),
            statusCode: 404,
        ))
        #expect(!CloudflareTunnelService.isReachableResponse(
            requestedHost: tunnelHost,
            responseHost: tunnelHost,
            statusCode: 502,
        ))
    }
}
