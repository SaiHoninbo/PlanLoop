import Foundation
import XCTest
@testable import PlanLoopDesktop

final class OAuthPKCEClientTests: XCTestCase {
    func testRFC7636S256Challenge() {
        let pair = PKCEPair(verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
        XCTAssertEqual(pair.challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")
    }

    func testAuthorizationRequestUsesS256AndNoClientSecret() {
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
        XCTAssertEqual(query.first(where: { $0.name == "code_challenge_method" })?.value, "S256")
        XCTAssertNil(query.first(where: { $0.name == "client_secret" }))
    }
}
