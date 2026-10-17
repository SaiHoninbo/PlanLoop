import CodexUsageStatusCore
import Foundation

enum NativeDesktopVerifierProtocol {
    static let version = 1
    static let maximumFrameSize = 64 * 1024
    static let requiredStabilitySamples = 6

    enum Outcome: String, Codable, Sendable {
        case completed
        case failed
        case rejected
    }

    struct Request: Codable, Equatable, Sendable {
        let protocolVersion: Int
        let runnerInstanceID: String
        let requestID: String
        let operation: String
        let exactBundlePath: String
        let expectedBundleID: String
        let launchArguments: [String]

        init(
            runnerInstanceID: String,
            requestID: String = UUID().uuidString.lowercased(),
            exactBundlePath: String,
            expectedBundleID: String,
            launchArguments: [String] = [],
        ) {
            self.protocolVersion = NativeDesktopVerifierProtocol.version
            self.runnerInstanceID = runnerInstanceID
            self.requestID = requestID
            self.operation = "verifyDesktop"
            self.exactBundlePath = exactBundlePath
            self.expectedBundleID = expectedBundleID
            self.launchArguments = launchArguments
        }

    }

    struct Evidence: Codable, Equatable, Sendable {
        let targetProcess: String
        let exactBundlePath: String
        let targetBundleId: String
        let pid: Int32
        let processArchitecture: String
        let processLiveness: String
        let activationPolicy: String
        let processStable: String
        let crashLoop: String
        let legacyMainWindowAbsent: String
        let staleProcessesTerminated: Int
        let stabilitySamples: Int
        let launchStarted: Bool
        let menuBarItemVisible: String
        let menuBarPopover: String
        let durationSeconds: Double
    }

    struct Response: Codable, Equatable, Sendable {
        let protocolVersion: Int
        let runnerInstanceID: String
        let requestID: String
        let outcome: Outcome
        let evidence: Evidence?
        let errorCode: String?

        static func completed(
            request: Request,
            evidence: Evidence,
        ) -> Response {
            Response(
                protocolVersion: NativeDesktopVerifierProtocol.version,
                runnerInstanceID: request.runnerInstanceID,
                requestID: request.requestID,
                outcome: .completed,
                evidence: evidence,
                errorCode: nil,
            )
        }

        static func failure(
            runnerInstanceID: String,
            requestID: String,
            errorCode: String,
            rejected: Bool = false,
        ) -> Response {
            Response(
                protocolVersion: NativeDesktopVerifierProtocol.version,
                runnerInstanceID: runnerInstanceID,
                requestID: requestID,
                outcome: rejected ? .rejected : .failed,
                evidence: nil,
                errorCode: Self.allowedErrorCodes.contains(errorCode) ? errorCode : "INTERNAL_ERROR",
            )
        }

        private static let allowedErrorCodes: Set<String> = [
            "INVALID_REQUEST",
            "BUNDLE_INVALID",
            "LAUNCH_FAILED",
            "TARGET_IDENTITY_MISMATCH",
            "TARGET_NOT_STABLE",
            "LEGACY_WINDOW_PRESENT",
            "WINDOW_LIST_UNAVAILABLE",
            "INTERNAL_ERROR",
        ]
    }

    enum ValidationError: Error, Equatable {
        case invalidJSON
        case unexpectedSchema
        case unsupportedVersion
        case invalidRequest
        case mismatchedResponse
        case failedResponse(String)
        case invalidEvidence
    }

    static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = try encoder.encode(value)
        guard data.count < maximumFrameSize else { throw SecureUnixRequestResponseTransportError.responseTooLarge }
        return data
    }

    static func decodeRequest(_ data: Data, expectedRunnerInstanceID: String) throws -> Request {
        let fields: Set<String> = [
            "protocolVersion", "runnerInstanceID", "requestID", "operation",
            "exactBundlePath", "expectedBundleID", "launchArguments",
        ]
        try requireExactKeys(data, fields: fields)
        let request: Request
        do {
            request = try JSONDecoder().decode(Request.self, from: data)
        } catch {
            throw ValidationError.invalidJSON
        }
        guard request.protocolVersion == version else { throw ValidationError.unsupportedVersion }
        guard request.runnerInstanceID == expectedRunnerInstanceID,
              UUID(uuidString: request.requestID) != nil,
              request.operation == "verifyDesktop",
              request.exactBundlePath.hasPrefix("/"),
              !request.exactBundlePath.utf8.contains(0),
              !request.expectedBundleID.isEmpty,
              request.expectedBundleID.count <= 255,
              request.launchArguments.count <= 8,
              request.launchArguments.allSatisfy({ !$0.utf8.contains(0) && $0.utf8.count <= 2_048 }),
              request.launchArguments.reduce(0, { $0 + $1.utf8.count }) <= 8_192,
              validLaunchArguments(request.launchArguments) else {
            throw ValidationError.invalidRequest
        }
        return request
    }

    static func decodeResponse(
        _ data: Data,
        expectedRunnerInstanceID: String,
        expectedRequestID: String,
        expectedBundlePath: String,
        expectedBundleID: String,
    ) throws -> Evidence {
        let object: [String: Any]
        do {
            guard let decoded = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                throw ValidationError.invalidJSON
            }
            object = decoded
        } catch let error as ValidationError {
            throw error
        } catch {
            throw ValidationError.invalidJSON
        }

        let outcome = object["outcome"] as? String
        let requiredFields: Set<String>
        switch outcome {
        case Outcome.completed.rawValue:
            requiredFields = ["protocolVersion", "runnerInstanceID", "requestID", "outcome", "evidence"]
        case Outcome.failed.rawValue, Outcome.rejected.rawValue:
            requiredFields = ["protocolVersion", "runnerInstanceID", "requestID", "outcome", "errorCode"]
        default:
            throw ValidationError.unexpectedSchema
        }
        try requireExactKeys(data, fields: requiredFields)

        let response: Response
        do {
            response = try JSONDecoder().decode(Response.self, from: data)
        } catch {
            throw ValidationError.invalidJSON
        }
        guard response.protocolVersion == version else { throw ValidationError.unsupportedVersion }
        guard response.runnerInstanceID == expectedRunnerInstanceID,
              response.requestID == expectedRequestID else {
            throw ValidationError.mismatchedResponse
        }
        guard response.outcome == .completed else {
            throw ValidationError.failedResponse(response.errorCode ?? "INTERNAL_ERROR")
        }
        let evidenceFields: Set<String> = [
            "targetProcess", "exactBundlePath", "targetBundleId", "pid", "processArchitecture",
            "processLiveness", "activationPolicy", "processStable", "crashLoop",
            "legacyMainWindowAbsent", "staleProcessesTerminated", "stabilitySamples",
            "launchStarted", "menuBarItemVisible", "menuBarPopover", "durationSeconds",
        ]
        guard let evidenceObject = object["evidence"] as? [String: Any],
              Set(evidenceObject.keys) == evidenceFields else {
            throw ValidationError.unexpectedSchema
        }
        guard let evidence = response.evidence,
              response.errorCode == nil,
              normalizedBundlePath(evidence.exactBundlePath) == expectedBundlePath,
              evidence.targetBundleId == expectedBundleID,
              evidence.targetProcess == "PROVEN",
              evidence.pid > 0,
              !evidence.processArchitecture.isEmpty,
              evidence.processLiveness == "PROVEN",
              evidence.activationPolicy == "ACCESSORY",
              evidence.processStable == "PROVEN",
              evidence.crashLoop == "ABSENT",
              evidence.legacyMainWindowAbsent == "PROVEN",
              evidence.staleProcessesTerminated >= 0,
              evidence.stabilitySamples == requiredStabilitySamples,
              evidence.launchStarted,
              evidence.menuBarItemVisible == "NOT_PROVEN",
              evidence.menuBarPopover == "NOT_PROVEN",
              evidence.durationSeconds.isFinite,
              evidence.durationSeconds >= 0 else {
            throw ValidationError.invalidEvidence
        }
        return evidence
    }

    private static func requireExactKeys(_ data: Data, fields expected: Set<String>) throws {
        let object: [String: Any]
        do {
            guard let decoded = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                throw ValidationError.invalidJSON
            }
            object = decoded
        } catch let error as ValidationError {
            throw error
        } catch {
            throw ValidationError.invalidJSON
        }
        guard Set(object.keys) == expected else { throw ValidationError.unexpectedSchema }
    }

    private static func normalizedBundlePath(_ path: String) -> String {
        URL(fileURLWithPath: path).standardizedFileURL.resolvingSymlinksInPath().path
    }

    private static func validLaunchArguments(_ arguments: [String]) -> Bool {
        if arguments.isEmpty { return true }
        guard arguments.count == 4,
              arguments[0] == "--planloop-staging-profile-id",
              let profileID = UUID(uuidString: arguments[1]),
              arguments[2] == "--planloop-staging-cloud-url",
              let cloudURL = URL(string: arguments[3]),
              cloudURL.scheme == "https",
              cloudURL.host != nil else {
            return false
        }
        return profileID.uuidString.count == 36
    }
}
