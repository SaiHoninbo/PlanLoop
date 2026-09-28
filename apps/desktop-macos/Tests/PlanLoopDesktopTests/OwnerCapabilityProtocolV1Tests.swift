import Foundation
import XCTest
@testable import PlanLoopDesktop

final class OwnerCapabilityProtocolV1Tests: XCTestCase {
    func testSharedRequestFixturesHaveExpectedClassification() throws {
        let fixtures = try loadFixtures()
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let nowString = try XCTUnwrap(fixtures["now"] as? String)
        let now = try XCTUnwrap(formatter.date(from: nowString))

        for fixture in try cases("requests", from: fixtures) {
            let name = try XCTUnwrap(fixture["name"] as? String)
            let expected = try XCTUnwrap(fixture["expected"] as? String)
            let json = try XCTUnwrap(fixture["json"])
            let data = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
            do {
                _ = try OwnerCapabilityProtocolV1.decodeRequest(data, now: now)
                XCTAssertEqual(expected, "ACCEPT", "request fixture: \(name)")
            } catch let error as OwnerCapabilityProtocolV1.ParseError {
                XCTAssertEqual(error.code.rawValue, expected, "request fixture: \(name)")
            } catch {
                XCTFail("unexpected error for request fixture \(name): \(error)")
            }
        }
    }

    func testSharedResponseFixturesHaveExpectedClassification() throws {
        let fixtures = try loadFixtures()
        for fixture in try cases("responses", from: fixtures) {
            let name = try XCTUnwrap(fixture["name"] as? String)
            let expected = try XCTUnwrap(fixture["expected"] as? String)
            let json = try XCTUnwrap(fixture["json"])
            let data = try JSONSerialization.data(withJSONObject: json, options: [.sortedKeys])
            do {
                let response = try OwnerCapabilityProtocolV1.decodeResponse(data)
                XCTAssertEqual(expected, "ACCEPT", "response fixture: \(name)")
                if expected == "ACCEPT" {
                    let encoded = try OwnerCapabilityProtocolV1.encodeResponse(response)
                    XCTAssertEqual(try OwnerCapabilityProtocolV1.decodeResponse(encoded), response, "response encoder round trip: \(name)")
                }
            } catch let error as OwnerCapabilityProtocolV1.ParseError {
                XCTAssertEqual(error.code.rawValue, expected, "response fixture: \(name)")
            } catch {
                XCTFail("unexpected error for response fixture \(name): \(error)")
            }
        }
    }

    func testUncorrelatedTransportRejectionsUseFixedFallbackIdentity() throws {
        let fixtures = try loadFixtures()
        let uncorrelated = try cases("responses", from: fixtures).filter {
            ($0["name"] as? String)?.hasPrefix("uncorrelated-") == true
        }
        XCTAssertEqual(
            uncorrelated.compactMap { $0["name"] as? String },
            ["uncorrelated-frame-too-large-rejection", "uncorrelated-handler-unavailable-rejection"]
        )

        for fixture in uncorrelated {
            let name = try XCTUnwrap(fixture["name"] as? String)
            let json = try XCTUnwrap(fixture["json"] as? [String: Any], "response fixture: \(name)")
            XCTAssertEqual(json["requestId"] as? String, OwnerCapabilityProtocolV1.fallbackRequestId, "response fixture: \(name)")
            XCTAssertEqual(json["operation"] as? String, OwnerCapabilityProtocolV1.fallbackOperation, "response fixture: \(name)")
        }
    }

    private func cases(_ key: String, from fixtures: [String: Any]) throws -> [[String: Any]] {
        try XCTUnwrap(fixtures[key] as? [[String: Any]])
    }

    private func loadFixtures() throws -> [String: Any] {
        var directory = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while directory.path != "/" {
            let candidate = directory
                .appendingPathComponent("packages/shared-contracts/tests/fixtures/ownerCapabilityProtocolV1.json")
            if FileManager.default.fileExists(atPath: candidate.path) {
                let data = try Data(contentsOf: candidate)
                return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            }
            let parent = directory.deletingLastPathComponent()
            if parent == directory { break }
            directory = parent
        }
        throw CocoaError(.fileNoSuchFile)
    }
}
