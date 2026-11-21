import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite(.serialized)
struct GenesisAdmissionCarrierTests {
    @Test
    func strictReceiverRoundTripsIntentAndComputesStableDigest() throws {
        let intent = makeIntent()
        let encoded = try GenesisAdmissionIntentCanonicalizer.base64URL(for: intent)
        let url = try #require(URL(string: "planloop://genesis/admit?intent=\(encoded)"))
        let receiver = GenesisAdmissionDeepLinkReceiver(now: { Date("2026-09-05T00:01:00.000Z") })
        let pending = try receiver.receive(url)

        #expect(pending.intent == intent)
        #expect(pending.intentDigest.count == 64)
        #expect(pending.intentDigest == (try GenesisAdmissionIntentCanonicalizer.digest(for: intent)))
        #expect(pending.intentDigest == "0a6932c18a5bff01970f21244fbb8339f68211c4b07efe749a361804dfdfb16a")
    }

    @Test
    func malformedExpiredAndUnknownIntentFailsClosed() throws {
        let receiver = GenesisAdmissionDeepLinkReceiver(now: { Date("2026-09-05T00:01:00.000Z") })
        let intent = makeIntent()
        let encoded = try GenesisAdmissionIntentCanonicalizer.base64URL(for: intent)
        #expect(throws: GenesisAdmissionCarrierError.self) { try receiver.receive(URL(string: "https://genesis/admit?intent=\(encoded)")!) }
        #expect(throws: GenesisAdmissionCarrierError.self) { try receiver.receive(URL(string: "planloop://other/admit?intent=\(encoded)")!) }
        #expect(throws: GenesisAdmissionCarrierError.self) { try receiver.receive(URL(string: "planloop://genesis/admit?intent=\(encoded)&extra=1")!) }

        var raw = try #require(JSONSerialization.jsonObject(with: try JSONEncoder().encode(intent)) as? [String: Any])
        raw["unexpected"] = true
        let unknownData = try JSONSerialization.data(withJSONObject: raw)
        let unknownEncoded = unknownData.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        #expect(throws: GenesisAdmissionCarrierError.self) { try receiver.receive(URL(string: "planloop://genesis/admit?intent=\(unknownEncoded)")!) }

        let expired = makeIntent(expiresAt: "2026-09-05T00:00:30.000Z")
        let expiredEncoded = try GenesisAdmissionIntentCanonicalizer.base64URL(for: expired)
        #expect(throws: GenesisAdmissionCarrierError.self) { try receiver.receive(URL(string: "planloop://genesis/admit?intent=\(expiredEncoded)")!) }
    }

    @Test
    @MainActor
    func expiredHandoffShowsFeedbackInOverview() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("PlanLoopGenesisFeedback-\(UUID().uuidString)")
        let store = DesktopStore(
            tunnelService: CloudflareTunnelService(tokenFileStore: EphemeralTokenFileStore(applicationSupportDirectory: directory)),
            identityLifecycleService: DesktopIdentityLifecycleService(lifecycleTraceFileChannel: nil),
            configurationURL: directory.appendingPathComponent("configuration.json"),
        )
        let expired = makeIntent(expiresAt: "2026-09-05T00:00:30.000Z")
        let encoded = try GenesisAdmissionIntentCanonicalizer.base64URL(for: expired)
        let url = try #require(URL(string: "planloop://genesis/admit?intent=\(encoded)"))

        store.receiveGenesisDeepLink(url)

        #expect(store.pendingGenesisAdmission == nil)
        #expect(store.genesisAdmissionFeedback == GenesisAdmissionCarrierError.expired.localizedDescription)
    }

    @Test
    func duplicateSameDigestIsIdempotentButChangedDigestConflicts() throws {
        let receiver = GenesisAdmissionDeepLinkReceiver(now: { Date("2026-09-05T00:01:00.000Z") })
        let first = makeIntent()
        let firstURL = URL(string: "planloop://genesis/admit?intent=\(try GenesisAdmissionIntentCanonicalizer.base64URL(for: first))")!
        let firstPending = try receiver.receive(firstURL)
        let secondPending = try receiver.receive(firstURL)
        #expect(firstPending == secondPending)

        let changed = makeIntent(goalRef: "goal/changed")
        let changedURL = URL(string: "planloop://genesis/admit?intent=\(try GenesisAdmissionIntentCanonicalizer.base64URL(for: changed))")!
        #expect(throws: GenesisAdmissionCarrierError.replayConflict) { try receiver.receive(changedURL) }
    }

    @Test
    func expiryIsEvaluatedAtReceiptTimeInsteadOfAppStartup() throws {
        let clock = CarrierTestClock(Date("2026-09-05T00:01:00.000Z"))
        let receiver = GenesisAdmissionDeepLinkReceiver(now: { clock.read() })
        let encoded = try GenesisAdmissionIntentCanonicalizer.base64URL(for: makeIntent())
        let url = try #require(URL(string: "planloop://genesis/admit?intent=\(encoded)"))
        _ = try receiver.receive(url)

        clock.set(Date("2026-09-05T00:11:00.000Z"))
        #expect(throws: GenesisAdmissionCarrierError.expired) { try receiver.receive(url) }
    }

    @Test
    func emptyAcceptanceCriteriaMatchesSharedContract() throws {
        let intent = makeIntent(acceptanceCriteria: [])
        let encoded = try GenesisAdmissionIntentCanonicalizer.base64URL(for: intent)
        let url = try #require(URL(string: "planloop://genesis/admit?intent=\(encoded)"))
        let receiver = GenesisAdmissionDeepLinkReceiver(now: { Date("2026-09-05T00:01:00.000Z") })
        let pending = try receiver.receive(url)

        guard case .legacy(let payload) = pending.intent.goalContractPayload else {
            Issue.record("Expected an unchanged V1 carrier")
            return
        }
        #expect(payload.acceptanceCriteria.isEmpty)
    }

    @Test
    func preservesGoalV2PolicyThroughTheExistingCarrier() throws {
        let receiver = GenesisAdmissionDeepLinkReceiver(now: { Date("2026-09-05T00:01:00.000Z") })
        var raw = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(makeIntent())) as? [String: Any])
        raw["contractSchemaVersion"] = 2
        let semantic: [String: Any] = [
            "objective": "Carry an explicitly bound verifier",
            "acceptanceClaims": [],
            "proofObligations": [],
            "constraints": [],
            "nonGoals": [],
            "stopConditions": [],
            "verificationPolicy": ["source": "planloop.engineering-intent", "intentId": "existing-intent", "intentRevisionId": "revision-2"],
        ]
        raw["goalContractPayload"] = semantic
        func url(for body: [String: Any]) throws -> URL {
            let encoded = try JSONSerialization.data(withJSONObject: body).base64EncodedString()
                .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
                .replacingOccurrences(of: "=", with: "")
            return try #require(URL(string: "planloop://genesis/admit?intent=\(encoded)"))
        }

        let intent = try receiver.receive(url(for: raw)).intent
        #expect(intent.goalContractPayload.schemaVersion == 2)
        #expect(intent.goalContractPayload.objective == "Carry an explicitly bound verifier")
        let json = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(intent.goalContractPayload)) as? NSDictionary)
        #expect(json == semantic as NSDictionary)

        var wrong = raw
        wrong["contractSchemaVersion"] = 1
        #expect(throws: GenesisAdmissionCarrierError.self) { try receiver.receive(url(for: wrong)) }
        wrong["contractSchemaVersion"] = 2
        wrong["goalContractPayload"] = semantic.filter { $0.key != "proofObligations" }
        #expect(throws: GenesisAdmissionCarrierError.self) { try receiver.receive(url(for: wrong)) }
    }

    @Test
    func repositoryClaimComparisonRequiresAllFreshFields() throws {
        let intent = makeIntent()
        let claim = intent.repositoryClaim
        try GenesisAdmissionDeepLinkReceiver.compareRepositoryClaim(intent, against: claim)
        let mismatch = GenesisAdmissionRepositoryClaim(
            repositoryAlias: claim.repositoryAlias,
            canonicalRemoteIdentity: claim.canonicalRemoteIdentity,
            branch: claim.branch,
            inheritedHead: "b".repeating(40),
            inheritedStatusDigest: claim.inheritedStatusDigest,
        )
        #expect(throws: GenesisAdmissionCarrierError.repositoryClaimMismatch("inheritedHead")) {
            try GenesisAdmissionDeepLinkReceiver.compareRepositoryClaim(intent, against: mismatch)
        }
    }

    private func makeIntent(
        goalRef: String = "goal/genesis-1",
        expiresAt: String = "2026-09-05T00:10:00.000Z",
        acceptanceCriteria: [GoalAcceptanceCriterion] = [GoalAcceptanceCriterion(
            criterionId: "criterion-1",
            description: "Desktop confirmation remains mandatory",
            required: true,
            verification: GoalVerificationContract(
                verifierId: "desktop.genesis",
                verifierVersion: "1.0.0",
                verifierPolicyVersion: "policy-1",
                typedParameters: ["threshold": .number(1e-7)],
                expectedResult: ["status": .string("ACTIVE")],
            ),
        )],
    ) -> GenesisAdmissionIntent {
        GenesisAdmissionIntent(
            messageId: "message-1",
            correlationId: "correlation-1",
            idempotencyKey: "idem-1",
            issuedAt: "2026-09-05T00:00:00.000Z",
            expiresAt: expiresAt,
            goalRef: goalRef,
            goalContractPayload: .legacy(GoalContractPayload(
                objective: "Create the first Goal",
                acceptanceCriteria: acceptanceCriteria,
                constraints: ["readonly-source-evidence"],
                nonGoals: ["provider-adoption"],
                stopConditions: ["authority-mismatch"],
                verificationPolicy: ["mode": .string("strict")],
            )),
            contractSchemaVersion: 1,
            repositoryClaim: GenesisAdmissionRepositoryClaim(
                repositoryAlias: "planloop",
                canonicalRemoteIdentity: "https://github.com/example/planloop",
                branch: "main",
                inheritedHead: String(repeating: "a", count: 40),
                inheritedStatusDigest: String(repeating: "b", count: 64),
            ),
        )
    }
}

private final class CarrierTestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Date

    init(_ value: Date) { self.value = value }

    func read() -> Date {
        lock.lock()
        defer { lock.unlock() }
        return value
    }

    func set(_ value: Date) {
        lock.lock()
        self.value = value
        lock.unlock()
    }
}

private extension Date {
    init(_ iso8601: String) {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        self = formatter.date(from: iso8601) ?? ISO8601DateFormatter().date(from: iso8601)!
    }
}

private extension String {
    func repeating(_ count: Int) -> String { String(repeating: self, count: count) }
}
