import CoreFoundation
import Foundation

/// Wire-only mirror of Owner Capability Protocol V1.
///
/// Parsing establishes shape and timestamp validity only. It does not verify
/// the active run/owner binding, authenticate a same-UID process, or establish
/// that a material authorization is currently usable. The `authenticated`
/// context flag describes the claimed Cloud callback context, not IPC peer identity.
enum OwnerCapabilityProtocolV1 {
    static let version = 1
    static let materialAuthorizationReference = "cloud.material-authorization"
    /// Used when a transport failure occurs before request correlation is available.
    static let fallbackRequestId = "invalid-request"
    static let fallbackOperation = "unknown"
    static let operations: Set<String> = [
        "material.authorization.context.read",
        "material.authorization.read",
        "material.authorization.consume",
        "material.authorization.request",
    ]

    enum RejectionCode: String, CaseIterable {
        case invalidRequest = "INVALID_REQUEST"
        case unsupportedVersion = "UNSUPPORTED_VERSION"
        case unsupportedOperation = "UNSUPPORTED_OPERATION"
        case capabilityReferenceMismatch = "CAPABILITY_REFERENCE_MISMATCH"
        case runMismatch = "RUN_MISMATCH"
        case bindingMismatch = "BINDING_MISMATCH"
        case sessionMismatch = "SESSION_MISMATCH"
        case repositoryMismatch = "REPOSITORY_MISMATCH"
        case goalMismatch = "GOAL_MISMATCH"
        case authorityRevisionMismatch = "AUTHORITY_REVISION_MISMATCH"
        case requestExpired = "REQUEST_EXPIRED"
        case ownerNotReady = "OWNER_NOT_READY"
    }

    enum ParseError: Error, Equatable {
        case rejected(RejectionCode)

        var code: RejectionCode {
            switch self {
            case let .rejected(code): code
            }
        }
    }

    struct RequestEnvelope: Equatable {
        let protocolVersion: Int
        let requestId: String
        let runId: String
        let bindingId: String
        let sessionId: String
        let repositoryId: String
        let goalId: String
        let authorityRevision: Int
        let capabilityReference: String
        let requestedAt: String
        let requestExpiresAt: String
    }

    /// Exact wire snapshot of the existing Companion MaterialAuthorizationGrant.
    /// organizationId remains in owner/Cloud context and is not a grant field.
    struct MaterialAuthorizationGrant: Codable, Equatable, Sendable {
        enum Status: String, Codable, Sendable {
            case active = "ACTIVE"
            case consumed = "CONSUMED"
            case expired = "EXPIRED"
            case revoked = "REVOKED"
        }

        enum ReplayPolicy: String, Codable, Sendable {
            case replayableUntilConsumed = "REPLAYABLE_UNTIL_CONSUMED"
            case singleUse = "SINGLE_USE"
        }

        let contractVersion: Int
        let approvalRef: String
        let goalId: String
        /// Material action authorized by the grant; distinct from request.operation.
        let operation: String
        let scopeDigest: String
        let targetDigest: String?
        let planDigest: String?
        let authorityRevision: Int
        let approvedAt: String
        let expiresAt: String?
        let status: Status
        let replayPolicy: ReplayPolicy
        let replayCount: Int
        let lastReplayedAt: String?
        let consumedAt: String?
        let consumedBy: String?
        let consumptionRef: String?

        private enum CodingKeys: String, CodingKey {
            case contractVersion
            case approvalRef
            case goalId
            case operation
            case scopeDigest
            case targetDigest
            case planDigest
            case authorityRevision
            case approvedAt
            case expiresAt
            case status
            case replayPolicy
            case replayCount
            case lastReplayedAt
            case consumedAt
            case consumedBy
            case consumptionRef
        }

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(contractVersion, forKey: .contractVersion)
            try container.encode(approvalRef, forKey: .approvalRef)
            try container.encode(goalId, forKey: .goalId)
            try container.encode(operation, forKey: .operation)
            try container.encode(scopeDigest, forKey: .scopeDigest)
            try Self.encodeNullable(targetDigest, forKey: .targetDigest, to: &container)
            try Self.encodeNullable(planDigest, forKey: .planDigest, to: &container)
            try container.encode(authorityRevision, forKey: .authorityRevision)
            try container.encode(approvedAt, forKey: .approvedAt)
            try Self.encodeNullable(expiresAt, forKey: .expiresAt, to: &container)
            try container.encode(status, forKey: .status)
            try container.encode(replayPolicy, forKey: .replayPolicy)
            try container.encode(replayCount, forKey: .replayCount)
            try Self.encodeNullable(lastReplayedAt, forKey: .lastReplayedAt, to: &container)
            try Self.encodeNullable(consumedAt, forKey: .consumedAt, to: &container)
            try Self.encodeNullable(consumedBy, forKey: .consumedBy, to: &container)
            try Self.encodeNullable(consumptionRef, forKey: .consumptionRef, to: &container)
        }

        private static func encodeNullable<T: Encodable>(
            _ value: T?,
            forKey key: CodingKeys,
            to container: inout KeyedEncodingContainer<CodingKeys>,
        ) throws {
            if let value {
                try container.encode(value, forKey: key)
            } else {
                try container.encodeNil(forKey: key)
            }
        }
    }

    struct MaterialAuthorizationContext: Codable, Equatable, Sendable {
        let authenticated: Bool
        let organizationId: String
        let workspaceId: String
        let sessionId: String
        let deviceId: String
        let repositoryId: String
        let goalId: String
        let authorityRevision: Int
        let contextExpiresAt: String
        let capabilityReference: String
    }

    enum Request: Equatable {
        case contextRead(RequestEnvelope)
        case read(RequestEnvelope, MaterialAuthorizationGrant)
        case consume(RequestEnvelope, MaterialAuthorizationGrant, consumptionRef: String, consumedBy: String, consumedAt: String)
        case request(RequestEnvelope, MaterialOperationProposal)
    }

    enum Response: Equatable {
        case contextRead(requestId: String, MaterialAuthorizationContext)
        case read(requestId: String, MaterialAuthorizationGrant)
        case consume(requestId: String, MaterialAuthorizationGrant)
        case request(requestId: String, PendingMaterialOperationEvent)
        case rejected(requestId: String, operation: String, code: RejectionCode)
    }

    /// The protocol's only response serializer. Keep transport and service
    /// failures on this path so they cannot drift into hand-built envelopes.
    static func encodeResponse(_ response: Response) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = try encoder.encode(EncodedResponse(response: response))
        _ = try decodeResponse(data)
        return data
    }

    private struct EncodedResponse: Encodable {
        private enum CodingKeys: String, CodingKey {
            case protocolVersion
            case requestId
            case operation
            case result
            case context
            case grant
            case event
            case errorCode
        }

        let response: Response

        func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(OwnerCapabilityProtocolV1.version, forKey: .protocolVersion)

            switch response {
            case let .contextRead(requestId, context):
                try container.encode(requestId, forKey: .requestId)
                try container.encode("material.authorization.context.read", forKey: .operation)
                try container.encode("OK", forKey: .result)
                try container.encode(context, forKey: .context)
            case let .read(requestId, grant):
                try container.encode(requestId, forKey: .requestId)
                try container.encode("material.authorization.read", forKey: .operation)
                try container.encode("OK", forKey: .result)
                try container.encode(grant, forKey: .grant)
            case let .consume(requestId, grant):
                try container.encode(requestId, forKey: .requestId)
                try container.encode("material.authorization.consume", forKey: .operation)
                try container.encode("OK", forKey: .result)
                try container.encode(grant, forKey: .grant)
            case let .request(requestId, event):
                try container.encode(requestId, forKey: .requestId)
                try container.encode("material.authorization.request", forKey: .operation)
                try container.encode("OK", forKey: .result)
                try container.encode(event, forKey: .event)
            case let .rejected(requestId, operation, code):
                try container.encode(requestId, forKey: .requestId)
                try container.encode(operation, forKey: .operation)
                try container.encode("REJECTED", forKey: .result)
                try container.encode(code.rawValue, forKey: .errorCode)
            }
        }
    }

    private static let envelopeKeys: Set<String> = [
        "protocolVersion", "requestId", "runId", "bindingId", "sessionId", "repositoryId", "goalId",
        "authorityRevision", "capabilityReference", "requestedAt", "requestExpiresAt", "operation",
    ]
    private static let grantKeys: Set<String> = [
        "contractVersion", "approvalRef", "goalId", "operation", "scopeDigest", "targetDigest", "planDigest",
        "authorityRevision", "approvedAt", "expiresAt", "status", "replayPolicy", "replayCount",
        "lastReplayedAt", "consumedAt", "consumedBy", "consumptionRef",
    ]
    private static let contextKeys: Set<String> = [
        "authenticated", "organizationId", "workspaceId", "sessionId", "deviceId", "repositoryId", "goalId",
        "authorityRevision", "contextExpiresAt", "capabilityReference",
    ]
    private static let identifierPattern = "^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$"
    private static let timestampPattern = "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$"
    private static let digestPattern = "^[A-Fa-f0-9]{64}$"
    private static let materialOperations: Set<String> = [
        "PUSH", "PR", "MERGE", "RELEASE", "DEPLOY", "PRODUCTION_MUTATION", "PRODUCTION_DB_MUTATION",
        "SCHEMA_MIGRATION", "SECRET_ACCESS", "EXTERNAL_INFRASTRUCTURE_MUTATION",
        "CLOUDFLARE_TUNNEL_DNS_MUTATION", "NEW_AUTHORITY_SCOPE", "NEW_CAPABILITY_AUTHORITY",
        "PRIVILEGED_SYSTEM_INTEGRATION", "TRUSTED_OPERATOR_RUNTIME_PROVISIONING", "NATIVE_ACCOUNT_ACTIVATION",
        "PASSWORD_CREDENTIAL_MATERIALIZATION",
    ]
    private static let safeIntegerMaximum = 9_007_199_254_740_991.0

    /// `now` is injected so request-deadline checks use the same fixed fixture time in both languages.
    static func decodeRequest(_ data: Data, now: Date) throws -> Request {
        guard now.timeIntervalSince1970.isFinite else { throw rejected(.invalidRequest) }
        let object = try jsonObject(data)
        let requestVersion = try integer(required("protocolVersion", from: object), minimum: 1)
        guard requestVersion == version else { throw rejected(.unsupportedVersion) }
        guard let operationValue = object["operation"], let operation = operationValue as? String,
              matches(operation, pattern: identifierPattern) else { throw rejected(.invalidRequest) }
        let knownOperation = operations.contains(operation)
        var expectedKeys = envelopeKeys
        if operation == "material.authorization.read" { expectedKeys.insert("grant") }
        if operation == "material.authorization.consume" {
            expectedKeys.formUnion(["grant", "consumptionRef", "consumedBy", "consumedAt"])
        }
        if operation == "material.authorization.request" { expectedKeys.insert("materialOperation") }
        try exactKeys(object, expected: expectedKeys)
        let envelope = try parseEnvelope(object)
        guard try timestamp(envelope.requestExpiresAt).date > now else { throw rejected(.requestExpired) }
        guard knownOperation else { throw rejected(.unsupportedOperation) }

        switch operation {
        case "material.authorization.context.read":
            return .contextRead(envelope)
        case "material.authorization.read":
            return .read(envelope, try parseGrant(required("grant", from: object)))
        case "material.authorization.consume":
            return .consume(
                envelope,
                try parseGrant(required("grant", from: object)),
                consumptionRef: try identifier(required("consumptionRef", from: object)),
                consumedBy: try identifier(required("consumedBy", from: object)),
                consumedAt: try timestamp(required("consumedAt", from: object)).value
            )
        case "material.authorization.request":
            return .request(envelope, try parseProposal(required("materialOperation", from: object)))
        default:
            throw rejected(.unsupportedOperation)
        }
    }

    static func decodeResponse(_ data: Data) throws -> Response {
        let object = try jsonObject(data)
        let version = try integer(required("protocolVersion", from: object), minimum: 1)
        guard version == versionConstant else { throw rejected(.unsupportedVersion) }
        let requestId = try identifier(required("requestId", from: object))
        let operation = try identifier(required("operation", from: object))
        guard let result = try required("result", from: object) as? String else { throw rejected(.invalidRequest) }

        if result == "REJECTED" {
            try exactKeys(object, expected: ["protocolVersion", "requestId", "operation", "result", "errorCode"])
            guard let codeValue = try required("errorCode", from: object) as? String,
                  let code = RejectionCode(rawValue: codeValue) else { throw rejected(.invalidRequest) }
            return .rejected(requestId: requestId, operation: operation, code: code)
        }
        guard result == "OK" else { throw rejected(.invalidRequest) }
        guard operations.contains(operation) else { throw rejected(.unsupportedOperation) }

        switch operation {
        case "material.authorization.context.read":
            try exactKeys(object, expected: ["protocolVersion", "requestId", "operation", "result", "context"])
            return .contextRead(requestId: requestId, try parseContext(required("context", from: object)))
        case "material.authorization.read":
            try exactKeys(object, expected: ["protocolVersion", "requestId", "operation", "result", "grant"])
            return .read(requestId: requestId, try parseGrant(required("grant", from: object)))
        case "material.authorization.consume":
            try exactKeys(object, expected: ["protocolVersion", "requestId", "operation", "result", "grant"])
            return .consume(requestId: requestId, try parseGrant(required("grant", from: object)))
        case "material.authorization.request":
            try exactKeys(object, expected: ["protocolVersion", "requestId", "operation", "result", "event"])
            return .request(requestId: requestId, try parseEvent(required("event", from: object)))
        default:
            throw rejected(.unsupportedOperation)
        }
    }

    private static var versionConstant: Int { version }

    private static func parseEnvelope(_ object: [String: Any]) throws -> RequestEnvelope {
        let protocolVersion = try integer(required("protocolVersion", from: object), minimum: 1)
        guard protocolVersion == version else { throw rejected(.unsupportedVersion) }
        let reference = try string(required("capabilityReference", from: object))
        guard reference == materialAuthorizationReference else { throw rejected(.capabilityReferenceMismatch) }
        let requestedAt = try timestamp(required("requestedAt", from: object)).value
        let deadline = try timestamp(required("requestExpiresAt", from: object))
        return RequestEnvelope(
            protocolVersion: version,
            requestId: try identifier(required("requestId", from: object)),
            runId: try identifier(required("runId", from: object)),
            bindingId: try identifier(required("bindingId", from: object)),
            sessionId: try identifier(required("sessionId", from: object)),
            repositoryId: try identifier(required("repositoryId", from: object)),
            goalId: try identifier(required("goalId", from: object)),
            authorityRevision: try integer(required("authorityRevision", from: object), minimum: 1),
            capabilityReference: materialAuthorizationReference,
            requestedAt: requestedAt,
            requestExpiresAt: deadline.value
        )
    }

    private static func parseGrant(_ value: Any) throws -> MaterialAuthorizationGrant {
        guard let object = value as? [String: Any] else { throw rejected(.invalidRequest) }
        try exactKeys(object, expected: grantKeys)
        let contractVersion = try integer(required("contractVersion", from: object), minimum: 1)
        guard contractVersion == 1 else { throw rejected(.invalidRequest) }
        guard let status = MaterialAuthorizationGrant.Status(rawValue: try string(required("status", from: object))),
              let replayPolicy = MaterialAuthorizationGrant.ReplayPolicy(rawValue: try string(required("replayPolicy", from: object))) else {
            throw rejected(.invalidRequest)
        }
        let consumedAt = try nullableTimestamp(required("consumedAt", from: object))
        let consumedBy = try nullableIdentifier(required("consumedBy", from: object))
        let consumptionRef = try nullableIdentifier(required("consumptionRef", from: object))
        if status == .consumed && (consumedAt == nil || consumedBy == nil || consumptionRef == nil) {
            throw rejected(.invalidRequest)
        }
        if status != .consumed && (consumedAt != nil || consumedBy != nil || consumptionRef != nil) {
            throw rejected(.invalidRequest)
        }
        return MaterialAuthorizationGrant(
            contractVersion: 1,
            approvalRef: try identifier(required("approvalRef", from: object)),
            goalId: try identifier(required("goalId", from: object)),
            operation: try oneOfString(required("operation", from: object), values: materialOperations),
            scopeDigest: try digest(required("scopeDigest", from: object), nullable: false)!,
            targetDigest: try digest(required("targetDigest", from: object), nullable: true),
            planDigest: try digest(required("planDigest", from: object), nullable: true),
            authorityRevision: try integer(required("authorityRevision", from: object), minimum: 1),
            approvedAt: try timestamp(required("approvedAt", from: object)).value,
            expiresAt: try nullableTimestamp(required("expiresAt", from: object)),
            status: status,
            replayPolicy: replayPolicy,
            replayCount: try integer(required("replayCount", from: object), minimum: 0),
            lastReplayedAt: try nullableTimestamp(required("lastReplayedAt", from: object)),
            consumedAt: consumedAt,
            consumedBy: consumedBy,
            consumptionRef: consumptionRef
        )
    }

    private static func parseProposal(_ value: Any) throws -> MaterialOperationProposal {
        guard let object = value as? [String: Any] else { throw rejected(.invalidRequest) }
        try exactKeys(object, expected: ["operation", "targetDescription", "scopeDescription", "planDescription"])
        guard let operation = MaterialApprovalOperation(rawValue: try string(required("operation", from: object))) else {
            throw rejected(.invalidRequest)
        }
        let target = try string(required("targetDescription", from: object))
        let scope = try string(required("scopeDescription", from: object))
        let plan = try string(required("planDescription", from: object))
        guard [target, scope, plan].allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && $0.count <= 2_048 }) else {
            throw rejected(.invalidRequest)
        }
        return MaterialOperationProposal(
            operation: operation,
            targetDescription: target,
            scopeDescription: scope,
            planDescription: plan,
        )
    }

    private static func parseEvent(_ value: Any) throws -> PendingMaterialOperationEvent {
        guard let object = value as? [String: Any] else { throw rejected(.invalidRequest) }
        try exactKeys(object, expected: [
            "eventId", "organizationId", "workspaceId", "sessionId", "deviceId", "repositoryId", "goalId",
            "operation", "scopeDigest", "targetDigest", "planDigest", "authorityRevision",
            "targetDescription", "scopeDescription", "planDescription", "createdAt", "expiresAt", "source",
        ])
        do {
            let data = try JSONSerialization.data(withJSONObject: object)
            return try JSONDecoder().decode(PendingMaterialOperationEvent.self, from: data)
        } catch {
            throw rejected(.invalidRequest)
        }
    }

    private static func parseContext(_ value: Any) throws -> MaterialAuthorizationContext {
        guard let object = value as? [String: Any] else { throw rejected(.invalidRequest) }
        try exactKeys(object, expected: contextKeys)
        guard let authenticatedValue = object["authenticated"], isTrue(authenticatedValue) else {
            throw rejected(.invalidRequest)
        }
        let reference = try string(required("capabilityReference", from: object))
        guard reference == materialAuthorizationReference else { throw rejected(.capabilityReferenceMismatch) }
        return MaterialAuthorizationContext(
            authenticated: true,
            organizationId: try identifier(required("organizationId", from: object)),
            workspaceId: try identifier(required("workspaceId", from: object)),
            sessionId: try identifier(required("sessionId", from: object)),
            deviceId: try identifier(required("deviceId", from: object)),
            repositoryId: try identifier(required("repositoryId", from: object)),
            goalId: try identifier(required("goalId", from: object)),
            authorityRevision: try integer(required("authorityRevision", from: object), minimum: 1),
            contextExpiresAt: try timestamp(required("contextExpiresAt", from: object)).value,
            capabilityReference: materialAuthorizationReference
        )
    }

    private static func jsonObject(_ data: Data) throws -> [String: Any] {
        guard let object = try? JSONSerialization.jsonObject(with: data), let dictionary = object as? [String: Any] else {
            throw rejected(.invalidRequest)
        }
        return dictionary
    }

    private static func required(_ key: String, from object: [String: Any]) throws -> Any {
        guard let value = object[key] else { throw rejected(.invalidRequest) }
        return value
    }

    private static func exactKeys(_ object: [String: Any], expected: Set<String>) throws {
        guard Set(object.keys) == expected else { throw rejected(.invalidRequest) }
    }

    private static func string(_ value: Any) throws -> String {
        guard let value = value as? String else { throw rejected(.invalidRequest) }
        return value
    }

    private static func identifier(_ value: Any) throws -> String {
        let value = try string(value)
        guard matches(value, pattern: identifierPattern) else { throw rejected(.invalidRequest) }
        return value
    }

    private static func nullableIdentifier(_ value: Any) throws -> String? {
        if value is NSNull { return nil }
        return try identifier(value)
    }

    private static func integer(_ value: Any, minimum: Int) throws -> Int {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else {
            throw rejected(.invalidRequest)
        }
        let double = number.doubleValue
        guard double.isFinite, double.rounded(.towardZero) == double, double <= safeIntegerMaximum,
              double >= -safeIntegerMaximum else { throw rejected(.invalidRequest) }
        let integer = number.intValue
        guard integer >= minimum else { throw rejected(.invalidRequest) }
        return integer
    }

    private static func isTrue(_ value: Any) -> Bool {
        guard let number = value as? NSNumber else { return false }
        return CFGetTypeID(number) == CFBooleanGetTypeID() && number.boolValue
    }

    private static func oneOfString(_ value: Any, values: Set<String>) throws -> String {
        let value = try string(value)
        guard values.contains(value) else { throw rejected(.invalidRequest) }
        return value
    }

    private static func digest(_ value: Any, nullable: Bool) throws -> String? {
        if value is NSNull, nullable { return nil }
        let value = try string(value)
        guard matches(value, pattern: digestPattern) else { throw rejected(.invalidRequest) }
        return value.lowercased()
    }

    private static func nullableTimestamp(_ value: Any) throws -> String? {
        if value is NSNull { return nil }
        return try timestamp(value).value
    }

    private static func timestamp(_ value: Any) throws -> (value: String, date: Date) {
        let value = try string(value)
        guard matches(value, pattern: timestampPattern) else { throw rejected(.invalidRequest) }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.isLenient = false
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'"
        guard let date = formatter.date(from: value), formatter.string(from: date) == value else {
            throw rejected(.invalidRequest)
        }
        return (value, date)
    }

    private static func matches(_ value: String, pattern: String) -> Bool {
        guard let range = value.range(of: pattern, options: .regularExpression) else { return false }
        return range == value.startIndex..<value.endIndex
    }

    private static func rejected(_ code: RejectionCode) -> ParseError {
        .rejected(code)
    }
}
