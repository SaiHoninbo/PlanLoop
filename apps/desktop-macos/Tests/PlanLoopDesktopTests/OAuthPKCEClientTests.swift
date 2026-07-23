import Foundation
import Testing
@testable import PlanLoopDesktop

@MainActor
@Suite
struct OAuthPKCEClientTests {
    @Test
    func rfc7636S256Challenge() {
        let pair = PKCEPair(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        #expect(pair.challenge == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    @Test
    func authorizationRequestUsesS256AndNoClientSecret() {
        let config = OAuthConfiguration(
            authorizationEndpoint: URL(string: "https://idp.example/authorize")!,
            tokenEndpoint: URL(string: "https://idp.example/token")!,
            clientId: "planloop-desktop",
            redirectURI: "planloop://oauth/callback",
            scopes: ["openid", "profile"],
        )
        let request = OAuthPKCEClient(configuration: config).authorizationRequest(
            state: "state-1",
            pkce: PKCEPair(verifier: "verifier-1"),
        )
        let query = URLComponents(url: request.url, resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(query.first(where: { $0.name == "code_challenge_method" })?.value == "S256")
        #expect(query.first(where: { $0.name == "client_secret" }) == nil)
    }
}
