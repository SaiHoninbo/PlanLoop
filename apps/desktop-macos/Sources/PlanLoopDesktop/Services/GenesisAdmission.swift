import Foundation
import CoreFoundation

/// JSON values accepted inside a Goal contract's typed verification fields.
/// Keeping this type explicit prevents callers from smuggling arbitrary Swift
/// values into the signed Genesis request.
enum GenesisJSONValue: Codable, Equatable, Sendable {
    case object([String: GenesisJSONValue])
    case array([GenesisJSONValue])
    case string(String)
    case number(Double)
    case boolean(Bool)
    case null

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        if value.decodeNil() {
            self = .null
        } else if let boolean = try? value.decode(Bool.self) {
            self = .boolean(boolean)
        } else if let integer = try? value.decode(Int.self) {
            self = .number(Double(integer))
        } else if let number = try? value.decode(Double.self) {
            self = .number(number)
        } else if let string = try? value.decode(String.self) {
            self = .string(string)
        } else if let array = try? value.decode([GenesisJSONValue].self) {
            self = .array(array)
        } else {
            self = .object(try value.decode([String: GenesisJSONValue].self))
        }
    }

    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .object(let object): try value.encode(object)
        case .array(let array): try value.encode(array)
        case .string(let string): try value.encode(string)
        case .number(let number):
            guard number.isFinite else { throw EncodingError.invalidValue(number, .init(codingPath: encoder.codingPath, debugDescription: "Genesis JSON numbers must be finite")) }
            try value.encode(number)
        case .boolean(let boolean): try value.encode(boolean)
        case .null: try value.encodeNil()
        }
    }
}

struct GoalVerificationContract: Codable, Equatable, Sendable {
    let verifierId: String
    let verifierVersion: String
    let verifierPolicyVersion: String
    let typedParameters: [String: GenesisJSONValue]
    let expectedResult: [String: GenesisJSONValue]
    let freeFormCommand: Bool

    init(
        verifierId: String,
        verifierVersion: String,
        verifierPolicyVersion: String,
        typedParameters: [String: GenesisJSONValue],
        expectedResult: [String: GenesisJSONValue],
        freeFormCommand: Bool = false,
    ) {
        self.verifierId = verifierId
        self.verifierVersion = verifierVersion
        self.verifierPolicyVersion = verifierPolicyVersion
        self.typedParameters = typedParameters
        self.expectedResult = expectedResult
        self.freeFormCommand = freeFormCommand
    }
}

struct GoalAcceptanceCriterion: Codable, Equatable, Sendable {
    let criterionId: String
    let description: String
    let required: Bool
    let verification: GoalVerificationContract
}

/// The caller-supplied Goal contract for zero-to-one Genesis admission.
/// This mirrors `packages/shared-contracts` and deliberately has no inferred
/// fields from prompts, branches, AGENTS.md, or PM text.
struct GoalContractPayload: Codable, Equatable, Sendable {
    let objective: String
    let acceptanceCriteria: [GoalAcceptanceCriterion]
    let constraints: [String]
    let nonGoals: [String]
    let stopConditions: [String]
    let verificationPolicy: [String: GenesisJSONValue]
}

/// Keep the Cloud-validated V2 fields intact for signed Genesis requests.
/// The carrier validates the wire shape. Cloud validates claim and proof semantics.
enum GenesisGoalContractPayload: Codable, Equatable, Sendable {
    case legacy(GoalContractPayload)
    case semantic([String: GenesisJSONValue])

    var schemaVersion: Int {
        switch self {
        case .legacy: return 1
        case .semantic: return 2
        }
    }

    var objective: String {
        switch self {
        case .legacy(let payload): return payload.objective
        case .semantic(let payload):
            if case .string(let text) = payload["objective"] { return text }
            return ""
        }
    }

    var engineeringIntentRef: String? {
        guard case .semantic(let payload) = self,
              case .object(let policy) = payload["verificationPolicy"],
              case .string("planloop.engineering-intent") = policy["source"],
              case .string(let intentId) = policy["intentId"], !intentId.isEmpty,
              case .string(let revisionId) = policy["intentRevisionId"], !revisionId.isEmpty else { return nil }
        return intentId
    }

    var isValidForSubmission: Bool {
        guard !objective.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        switch self {
        case .legacy(let payload):
            return payload.acceptanceCriteria.allSatisfy { criterion in
                [
                    criterion.criterionId, criterion.description, criterion.verification.verifierId,
                    criterion.verification.verifierVersion, criterion.verification.verifierPolicyVersion,
                ].allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
                    && !criterion.verification.freeFormCommand
            }
        case .semantic(let payload):
            return Self.hasSemanticShape(payload)
        }
    }

    init(from decoder: Decoder) throws {
        let payload = try [String: GenesisJSONValue](from: decoder)
        if payload["acceptanceClaims"] != nil || payload["proofObligations"] != nil {
            guard Self.hasSemanticShape(payload) else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Invalid Goal V2 payload"))
            }
            self = .semantic(payload)
        } else {
            self = .legacy(try GoalContractPayload(from: decoder))
        }
    }

    func encode(to encoder: Encoder) throws {
        switch self {
        case .legacy(let payload): try payload.encode(to: encoder)
        case .semantic(let payload): try payload.encode(to: encoder)
        }
    }

    private static func hasSemanticShape(_ payload: [String: GenesisJSONValue]) -> Bool {
        let requiredStrings = ["constraints", "nonGoals", "stopConditions"]
        let optionalStrings = [
            "invariants", "forbiddenEffects", "realityRequirements", "capabilityRequirements",
            "authorityRequirements", "assumptions", "uncertainties",
        ]
        let requiredObjects = ["acceptanceClaims", "proofObligations"]
        let optionalObjects = ["semanticDeclarations", "uiSemanticIdentities"]
        let keys = Set(requiredStrings + optionalStrings + requiredObjects + optionalObjects
                       + ["objective", "verificationPolicy", "uiSourceSemanticBinding"])
        guard Set(payload.keys).isSubset(of: keys),
              case .string(let objective) = payload["objective"], !objective.isEmpty, objective.count <= 4096,
              case .object = payload["verificationPolicy"] else { return false }
        if let binding = payload["uiSourceSemanticBinding"] {
            guard case .object = binding else { return false }
        }
        if case .object(let policy) = payload["verificationPolicy"],
           case .string("planloop.engineering-intent") = policy["source"] {
            guard case .string(let intentId) = policy["intentId"], !intentId.isEmpty,
                  case .string(let revisionId) = policy["intentRevisionId"], !revisionId.isEmpty else { return false }
        }
        let isStringList: (String) -> Bool = { key in
            guard case .array(let values) = payload[key] else { return false }
            return values.count <= 512 && values.allSatisfy { if case .string = $0 { return true }; return false }
        }
        let isObjectList: (String) -> Bool = { key in
            guard case .array(let values) = payload[key] else { return false }
            return values.count <= 512 && values.allSatisfy { if case .object = $0 { return true }; return false }
        }
        return requiredStrings.allSatisfy(isStringList) && optionalStrings.filter { payload[$0] != nil }.allSatisfy(isStringList)
            && requiredObjects.allSatisfy(isObjectList) && optionalObjects.filter { payload[$0] != nil }.allSatisfy(isObjectList)
    }
}

/// Explicit, bounded input for creating the first Cloud-authoritative Goal
/// chain. Operation/proof identifiers are injectable for idempotent retries;
/// defaults only generate opaque protocol identifiers and never infer a Goal.
struct InitialGenesisAdmissionInput: Equatable, Sendable {
    let operationId: String
    let organizationId: String
    let workspaceId: String
    let repositoryId: String
    let sessionId: String
    let deviceId: String
    let membershipId: String
    let expectedAuthorityRevision: Int
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
    let deviceRepositoryLocationId: String
    let deviceRepositoryLocationRevision: Int
    let deviceRepositoryPathDigest: String
    let deviceRepositoryObservedAt: String
    let proofRequestId: String
    let proofNonce: String
    let proofIssuedAt: String
    let goalRef: String
    let goalContractPayload: GenesisGoalContractPayload
    let goalContractSchemaVersion: Int
    let linkReadyIntent: Bool?

    init(
        organizationId: String,
        workspaceId: String,
        repositoryId: String,
        sessionId: String,
        deviceId: String,
        membershipId: String,
        expectedAuthorityRevision: Int,
        canonicalRemoteIdentity: String,
        branch: String,
        inheritedHead: String,
        inheritedStatusDigest: String,
        deviceRepositoryLocationId: String,
        deviceRepositoryLocationRevision: Int,
        deviceRepositoryPathDigest: String,
        deviceRepositoryObservedAt: String,
        goalRef: String,
        goalContractPayload: GenesisGoalContractPayload,
        goalContractSchemaVersion: Int,
        linkReadyIntent: Bool? = nil,
        operationId: String = UUID().uuidString.lowercased(),
        proofRequestId: String = UUID().uuidString.lowercased(),
        proofNonce: String = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased(),
        proofIssuedAt: String = ISO8601DateFormatter().string(from: Date()),
    ) {
        self.operationId = operationId
        self.organizationId = organizationId
        self.workspaceId = workspaceId
        self.repositoryId = repositoryId
        self.sessionId = sessionId
        self.deviceId = deviceId
        self.membershipId = membershipId
        self.expectedAuthorityRevision = expectedAuthorityRevision
        self.canonicalRemoteIdentity = canonicalRemoteIdentity
        self.branch = branch
        self.inheritedHead = inheritedHead
        self.inheritedStatusDigest = inheritedStatusDigest
        self.deviceRepositoryLocationId = deviceRepositoryLocationId
        self.deviceRepositoryLocationRevision = deviceRepositoryLocationRevision
        self.deviceRepositoryPathDigest = deviceRepositoryPathDigest
        self.deviceRepositoryObservedAt = deviceRepositoryObservedAt
        self.proofRequestId = proofRequestId
        self.proofNonce = proofNonce
        self.proofIssuedAt = proofIssuedAt
        self.goalRef = goalRef
        self.goalContractPayload = goalContractPayload
        self.goalContractSchemaVersion = goalContractSchemaVersion
        self.linkReadyIntent = linkReadyIntent
    }
}

/// Exact wire body for the zero-to-one branch of `/v1/genesis`.
struct GenesisAdmissionRequestBody: Encodable, Sendable {
    let operationId: String
    let organizationId: String
    let workspaceId: String
    let repositoryId: String
    let sessionId: String
    let deviceId: String
    let membershipId: String
    let goalContractPayload: GenesisGoalContractPayload
    let goalContractSchemaVersion: Int
    let linkReadyIntent: Bool?
    let goalRef: String
    let expectedAuthorityRevision: Int
    let canonicalRemoteIdentity: String
    let branch: String
    let inheritedHead: String
    let inheritedStatusDigest: String
    let deviceRepositoryLocationId: String
    let deviceRepositoryLocationRevision: Int
    let deviceRepositoryPathDigest: String
    let deviceRepositoryObservedAt: String
    let proofRequestId: String
    let proofNonce: String
    let proofIssuedAt: String
    let deviceProofDigest: String?
    let deviceKeySignature: String?
    let requestDigest: String?

    init(input: InitialGenesisAdmissionInput, deviceProofDigest: String? = nil, deviceKeySignature: String? = nil, requestDigest: String? = nil) {
        operationId = input.operationId
        organizationId = input.organizationId
        workspaceId = input.workspaceId
        repositoryId = input.repositoryId
        sessionId = input.sessionId
        deviceId = input.deviceId
        membershipId = input.membershipId
        goalContractPayload = input.goalContractPayload
        goalContractSchemaVersion = input.goalContractSchemaVersion
        linkReadyIntent = input.linkReadyIntent
        goalRef = input.goalRef
        expectedAuthorityRevision = input.expectedAuthorityRevision
        canonicalRemoteIdentity = input.canonicalRemoteIdentity
        branch = input.branch
        inheritedHead = input.inheritedHead
        inheritedStatusDigest = input.inheritedStatusDigest
        deviceRepositoryLocationId = input.deviceRepositoryLocationId
        deviceRepositoryLocationRevision = input.deviceRepositoryLocationRevision
        deviceRepositoryPathDigest = input.deviceRepositoryPathDigest
        deviceRepositoryObservedAt = input.deviceRepositoryObservedAt
        proofRequestId = input.proofRequestId
        proofNonce = input.proofNonce
        proofIssuedAt = input.proofIssuedAt
        self.deviceProofDigest = deviceProofDigest
        self.deviceKeySignature = deviceKeySignature
        self.requestDigest = requestDigest
    }
}

/// Cloud's Genesis proof canonicalization is stable JSON with recursively
/// sorted object keys. This is intentionally separate from ProviderContractV11:
/// Cloud's Genesis service uses this JSON contract, not the length-prefix one.
enum GenesisProofCanonicalizer {
    static func proofBytes(for input: InitialGenesisAdmissionInput) throws -> Data {
        try GenesisCanonicalJSON.canonicalBytes(for: GenesisAdmissionRequestBody(input: input)) { object in
            object.removeValue(forKey: "requestDigest")
            object.removeValue(forKey: "deviceProofDigest")
            object.removeValue(forKey: "deviceKeySignature")
        }
    }

    static func requestBytes(for body: GenesisAdmissionRequestBody) throws -> Data {
        try GenesisCanonicalJSON.canonicalBytes(for: body) { object in
            object.removeValue(forKey: "requestDigest")
        }
    }

    /// Exposed for deterministic cross-language contract tests. Production
    /// callers normally reach this through `proofBytes(for:)`.
    static func canonicalNumber(_ value: Double) throws -> String {
        try GenesisCanonicalJSON.number(value)
    }
}

// Internal so the companion deep-link carrier can reuse the exact same
// canonical JSON implementation for deterministic intent digests.
enum GenesisCanonicalJSON {
    static func canonicalBytes<T: Encodable>(for value: T, mutate: (inout [String: Any]) -> Void) throws -> Data {
        let encoded = try JSONEncoder().encode(value)
        guard var object = try JSONSerialization.jsonObject(with: encoded) as? [String: Any] else {
            throw CloudDeviceClientError.invalidResponse
        }
        mutate(&object)
        return Data(try serialize(object).utf8)
    }

    private static func serialize(_ value: Any) throws -> String {
        if value is NSNull { return "null" }
        if let value = value as? String {
            return quote(value)
        }
        if let value = value as? NSNumber {
            if CFGetTypeID(value) == CFBooleanGetTypeID() { return value.boolValue ? "true" : "false" }
            return try number(value.doubleValue)
        }
        if let value = value as? [Any] {
            let items = try value.map(serialize).joined(separator: ",")
            return "[" + items + "]"
        }
        if let value = value as? [String: Any] {
            let locale = Locale(identifier: "en_US")
            let keys = value.keys.sorted { $0.compare($1, options: [], range: nil, locale: locale) == .orderedAscending }
            let items = try keys.map { "\(try serialize($0)):\(try serialize(value[$0] as Any))" }.joined(separator: ",")
            return "{" + items + "}"
        }
        throw CloudDeviceClientError.invalidResponse
    }

    /// Formats a finite IEEE-754 Double with the same decimal/exponent rules
    /// as ECMAScript's JSON.stringify: decimal notation for 1e-6...1e20,
    /// scientific notation outside that interval, no exponent zero padding,
    /// and `-0` serialized as `0`.
    static func number(_ value: Double) throws -> String {
        guard value.isFinite else { throw CloudDeviceClientError.invalidResponse }
        if value == 0 { return "0" }

        var raw = String(value).replacingOccurrences(of: "E", with: "e")
        let negative = raw.first == "-"
        if negative { raw.removeFirst() }

        let exponentParts = raw.split(separator: "e", maxSplits: 1, omittingEmptySubsequences: false)
        let mantissa = String(exponentParts[0])
        let explicitExponent = exponentParts.count == 2 ? Int(exponentParts[1]) ?? 0 : 0
        let mantissaParts = mantissa.split(separator: ".", maxSplits: 1, omittingEmptySubsequences: false)
        let integerPart = String(mantissaParts[0])
        var fractionPart = mantissaParts.count == 2 ? String(mantissaParts[1]) : ""
        while fractionPart.last == "0" { fractionPart.removeLast() }
        var digits = integerPart + fractionPart

        let leadingZeros = digits.prefix { $0 == "0" }.count
        if leadingZeros == digits.count { return "0" }
        digits.removeFirst(leadingZeros)

        let scientificExponent: Int
        if integerPart.drop(while: { $0 == "0" }).isEmpty {
            let fractionalLeadingZeros = fractionPart.prefix { $0 == "0" }.count
            scientificExponent = -(fractionalLeadingZeros + 1)
        } else {
            scientificExponent = integerPart.count - integerPart.prefix { $0 == "0" }.count - 1
        }
        let normalizedExponent = exponentParts.count == 2 ? explicitExponent : scientificExponent

        let signedPrefix = negative ? "-" : ""
        if (-6...20).contains(normalizedExponent) {
            let decimalPosition = normalizedExponent + 1
            let decimal: String
            if decimalPosition <= 0 {
                decimal = "0." + String(repeating: "0", count: -decimalPosition) + digits
            } else if decimalPosition >= digits.count {
                decimal = digits + String(repeating: "0", count: decimalPosition - digits.count)
            } else {
                let split = digits.index(digits.startIndex, offsetBy: decimalPosition)
                decimal = String(digits[..<split]) + "." + String(digits[split...])
            }
            return signedPrefix + decimal
        }

        while digits.last == "0" { digits.removeLast() }
        let mantissaText = digits.count == 1 ? digits : "\(digits.first!).\(digits.dropFirst())"
        let exponentText = normalizedExponent >= 0 ? "+\(normalizedExponent)" : "\(normalizedExponent)"
        return signedPrefix + mantissaText + "e" + exponentText
    }

    /// JSON.stringify escapes quotes, backslashes, and control characters but
    /// does not escape ordinary `/` characters. Foundation's JSON encoder may
    /// emit `\/`, so strings are quoted explicitly for cross-language parity.
    private static func quote(_ value: String) -> String {
        var result = "\""
        for scalar in value.unicodeScalars {
            switch scalar.value {
            case 0x08: result += "\\b"
            case 0x09: result += "\\t"
            case 0x0A: result += "\\n"
            case 0x0C: result += "\\f"
            case 0x0D: result += "\\r"
            case 0x22: result += "\\\""
            case 0x5C: result += "\\\\"
            case 0x00...0x1F: result += String(format: "\\u%04x", scalar.value)
            default: result.unicodeScalars.append(scalar)
            }
        }
        result += "\""
        return result
    }
}

struct GenesisAdmissionResponse: Decodable, Equatable, Sendable {
    let created: Bool
    let genesisId: String
    let guardId: String
    let operationId: String
    let organizationId: String
    let workspaceId: String
    let repositoryId: String
    let actorUserId: String
    let status: String
    let goalId: String
    let goalVersionId: String
    let goalVersion: Int
    let goalContractDigest: String?
    let goalRepoBindingId: String
    let authorityRevision: Int
    let capabilityPolicyV2: CapabilityPolicyV2Snapshot?
    let requestDigest: String
    let resultDigest: String
    let auditDigest: String
    let createdAt: String

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case created, genesisId, guardId, operationId, organizationId, workspaceId, repositoryId,
             actorUserId, status, goalId, goalVersionId, goalVersion, goalContractDigest, goalRepoBindingId,
             authorityRevision, capabilityPolicyV2, requestDigest, resultDigest, auditDigest, createdAt
    }

    init(from decoder: Decoder) throws {
        try rejectUnknownDiscoveryKeys(decoder, allowed: Set(CodingKeys.allCases.map(\.rawValue)))
        let value = try decoder.container(keyedBy: CodingKeys.self)
        created = try value.decode(Bool.self, forKey: .created)
        genesisId = try value.decode(String.self, forKey: .genesisId)
        guardId = try value.decode(String.self, forKey: .guardId)
        operationId = try value.decode(String.self, forKey: .operationId)
        organizationId = try value.decode(String.self, forKey: .organizationId)
        workspaceId = try value.decode(String.self, forKey: .workspaceId)
        repositoryId = try value.decode(String.self, forKey: .repositoryId)
        actorUserId = try value.decode(String.self, forKey: .actorUserId)
        status = try value.decode(String.self, forKey: .status)
        goalId = try value.decode(String.self, forKey: .goalId)
        goalVersionId = try value.decode(String.self, forKey: .goalVersionId)
        goalVersion = try value.decode(Int.self, forKey: .goalVersion)
        goalContractDigest = try value.decodeIfPresent(String.self, forKey: .goalContractDigest)
        goalRepoBindingId = try value.decode(String.self, forKey: .goalRepoBindingId)
        authorityRevision = try value.decode(Int.self, forKey: .authorityRevision)
        capabilityPolicyV2 = try value.decodeIfPresent(CapabilityPolicyV2Snapshot.self, forKey: .capabilityPolicyV2)
        requestDigest = try value.decode(String.self, forKey: .requestDigest)
        resultDigest = try value.decode(String.self, forKey: .resultDigest)
        auditDigest = try value.decode(String.self, forKey: .auditDigest)
        createdAt = try value.decode(String.self, forKey: .createdAt)
    }
}
