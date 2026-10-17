import Foundation
import Testing
@testable import PlanLoopDesktop

@Suite
struct NativeDesktopVerifierProtocolTests {
    @Test
    func requestRoundTripKeepsExactCandidateAndStagingArguments() throws {
        let runnerID = UUID().uuidString.lowercased()
        let profileID = UUID().uuidString.lowercased()
        let candidatePath = "/private/tmp/PlanLoop Candidate.app"
        let request = NativeDesktopVerifierProtocol.Request(
            runnerInstanceID: runnerID,
            exactBundlePath: candidatePath,
            expectedBundleID: "com.planloop.desktop",
            launchArguments: [
                "--planloop-staging-profile-id", profileID,
                "--planloop-staging-cloud-url", "https://staging.example.test",
            ],
        )

        let data = try NativeDesktopVerifierProtocol.encode(request)
        let decoded = try NativeDesktopVerifierProtocol.decodeRequest(data, expectedRunnerInstanceID: runnerID)
        #expect(decoded == request)
    }

    @Test
    func requestRejectsUnknownFieldsAndUnsupportedVersions() throws {
        let runnerID = UUID().uuidString.lowercased()
        let request = NativeDesktopVerifierProtocol.Request(
            runnerInstanceID: runnerID,
            exactBundlePath: "/private/tmp/Candidate.app",
            expectedBundleID: "com.example.candidate",
        )
        let encoded = try NativeDesktopVerifierProtocol.encode(request)
        var object = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        object["unexpected"] = true
        let withUnknownField = try JSONSerialization.data(withJSONObject: object)
        #expect(throws: NativeDesktopVerifierProtocol.ValidationError.unexpectedSchema) {
            try NativeDesktopVerifierProtocol.decodeRequest(withUnknownField, expectedRunnerInstanceID: runnerID)
        }

        object.removeValue(forKey: "unexpected")
        object["protocolVersion"] = 99
        let unsupported = try JSONSerialization.data(withJSONObject: object)
        #expect(throws: NativeDesktopVerifierProtocol.ValidationError.unsupportedVersion) {
            try NativeDesktopVerifierProtocol.decodeRequest(unsupported, expectedRunnerInstanceID: runnerID)
        }
    }

    @Test
    func responseRequiresMatchingRequestAndDoesNotClaimMenuBarSmoke() throws {
        let runnerID = UUID().uuidString.lowercased()
        let request = NativeDesktopVerifierProtocol.Request(
            runnerInstanceID: runnerID,
            exactBundlePath: "/private/tmp/PlanLoop.app",
            expectedBundleID: "com.planloop.desktop",
        )
        let evidence = NativeDesktopVerifierProtocol.Evidence(
            targetProcess: "PROVEN",
            exactBundlePath: request.exactBundlePath,
            targetBundleId: request.expectedBundleID,
            pid: 4242,
            processArchitecture: "arm64",
            processLiveness: "PROVEN",
            activationPolicy: "ACCESSORY",
            processStable: "PROVEN",
            crashLoop: "ABSENT",
            legacyMainWindowAbsent: "PROVEN",
            staleProcessesTerminated: 0,
            stabilitySamples: NativeDesktopVerifierProtocol.requiredStabilitySamples,
            launchStarted: true,
            menuBarItemVisible: "NOT_PROVEN",
            menuBarPopover: "NOT_PROVEN",
            durationSeconds: 3.0,
        )
        let data = try NativeDesktopVerifierProtocol.encode(
            NativeDesktopVerifierProtocol.Response.completed(request: request, evidence: evidence),
        )

        let decoded = try NativeDesktopVerifierProtocol.decodeResponse(
            data,
            expectedRunnerInstanceID: runnerID,
            expectedRequestID: request.requestID,
            expectedBundlePath: request.exactBundlePath,
            expectedBundleID: request.expectedBundleID,
        )
        #expect(decoded == evidence)
        #expect(decoded.menuBarItemVisible == "NOT_PROVEN")
        #expect(decoded.menuBarPopover == "NOT_PROVEN")

        #expect(throws: NativeDesktopVerifierProtocol.ValidationError.mismatchedResponse) {
            try NativeDesktopVerifierProtocol.decodeResponse(
                data,
                expectedRunnerInstanceID: runnerID,
                expectedRequestID: UUID().uuidString.lowercased(),
                expectedBundlePath: request.exactBundlePath,
                expectedBundleID: request.expectedBundleID,
            )
        }
    }

    @Test
    func responseRejectsUnprovenOrOverstatedEvidence() throws {
        let runnerID = UUID().uuidString.lowercased()
        let request = NativeDesktopVerifierProtocol.Request(
            runnerInstanceID: runnerID,
            exactBundlePath: "/private/tmp/PlanLoop.app",
            expectedBundleID: "com.planloop.desktop",
        )
        let invalidEvidence = NativeDesktopVerifierProtocol.Evidence(
            targetProcess: "PROVEN",
            exactBundlePath: request.exactBundlePath,
            targetBundleId: request.expectedBundleID,
            pid: 4242,
            processArchitecture: "arm64",
            processLiveness: "PROVEN",
            activationPolicy: "ACCESSORY",
            processStable: "PROVEN",
            crashLoop: "ABSENT",
            legacyMainWindowAbsent: "PROVEN",
            staleProcessesTerminated: 0,
            stabilitySamples: NativeDesktopVerifierProtocol.requiredStabilitySamples,
            launchStarted: true,
            menuBarItemVisible: "PROVEN",
            menuBarPopover: "NOT_PROVEN",
            durationSeconds: 3.0,
        )
        let data = try NativeDesktopVerifierProtocol.encode(
            NativeDesktopVerifierProtocol.Response.completed(request: request, evidence: invalidEvidence),
        )

        #expect(throws: NativeDesktopVerifierProtocol.ValidationError.invalidEvidence) {
            try NativeDesktopVerifierProtocol.decodeResponse(
                data,
                expectedRunnerInstanceID: runnerID,
                expectedRequestID: request.requestID,
                expectedBundlePath: request.exactBundlePath,
                expectedBundleID: request.expectedBundleID,
            )
        }
    }
}
