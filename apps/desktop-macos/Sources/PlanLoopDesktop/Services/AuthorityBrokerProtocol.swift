import Foundation

enum AuthorityBrokerProtocolError: Error, Equatable, LocalizedError, Sendable {
    case invalidShape
    case unsupportedVersion
    case invalidIdentifier
    case invalidPurpose
    case invalidRevision

    var errorDescription: String? {
        switch self {
        case .invalidShape: return "authority broker request 資料結構無效"
        case .unsupportedVersion: return "authority broker protocol version 不支援"
        case .invalidIdentifier: return "authority broker identifier 無效"
        case .invalidPurpose: return "authority broker purpose 無效"
        case .invalidRevision: return "authority broker revision 無效"
        }
    }
}

struct AuthorityBrokerRequest: Codable, Equatable, Sendable {
    let brokerProtocolVersion: Int
    let requestId: String
    let runId: String
    let purpose: AuthoritySnapshotPurpose
    let expectedSessionId: String
    let expectedAuthorityRevision: Int?

    init(
        requestId: String,
        runId: String,
        purpose: AuthoritySnapshotPurpose,
        expectedSessionId: String,
        expectedAuthorityRevision: Int?,
    ) {
        self.brokerProtocolVersion = 1
        self.requestId = requestId
        self.runId = runId
        self.purpose = purpose
        self.expectedSessionId = expectedSessionId
        self.expectedAuthorityRevision = expectedAuthorityRevision
    }

    private enum CodingKeys: String, CodingKey {
        case brokerProtocolVersion
        case requestId
        case runId
        case purpose
        case expectedSessionId
        case expectedAuthorityRevision
    }

    static func decodeStrict(_ data: Data) throws -> AuthorityBrokerRequest {
        guard let object = try? JSONSerialization.jsonObject(with: data), let dictionary = object as? [String: Any] else {
            throw AuthorityBrokerProtocolError.invalidShape
        }
        let expectedKeys: Set<String> = ["brokerProtocolVersion", "requestId", "runId", "purpose", "expectedSessionId", "expectedAuthorityRevision"]
        guard Set(dictionary.keys) == expectedKeys else { throw AuthorityBrokerProtocolError.invalidShape }
        let request = try JSONDecoder().decode(AuthorityBrokerRequest.self, from: data)
        guard request.brokerProtocolVersion == 1 else { throw AuthorityBrokerProtocolError.unsupportedVersion }
        guard validBrokerIdentifier(request.requestId), validBrokerIdentifier(request.runId), validBrokerIdentifier(request.expectedSessionId) else { throw AuthorityBrokerProtocolError.invalidIdentifier }
        guard request.expectedAuthorityRevision == nil || request.expectedAuthorityRevision! >= 1 else { throw AuthorityBrokerProtocolError.invalidRevision }
        return request
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(brokerProtocolVersion, forKey: .brokerProtocolVersion)
        try container.encode(requestId, forKey: .requestId)
        try container.encode(runId, forKey: .runId)
        try container.encode(purpose, forKey: .purpose)
        try container.encode(expectedSessionId, forKey: .expectedSessionId)
        try container.encode(expectedAuthorityRevision, forKey: .expectedAuthorityRevision)
    }
}

enum AuthorityBrokerErrorCode: String, Codable, Equatable, Sendable {
    case brokerNotReady = "BROKER_NOT_READY"
    case invalidRequest = "INVALID_REQUEST"
    case sessionMismatch = "SESSION_MISMATCH"
    case activeSessionChanged = "ACTIVE_SESSION_CHANGED"
    case cloudUnreachable = "CLOUD_UNREACHABLE"
    case cloudTimeout = "CLOUD_TIMEOUT"
    case cloudNon2xx = "CLOUD_NON_2XX"
    case cloudResponseInvalid = "CLOUD_RESPONSE_INVALID"
    case authorityRejected = "AUTHORITY_REJECTED"
}

struct AuthorityBrokerErrorResponse: Codable, Equatable, Sendable {
    let brokerProtocolVersion: Int
    let requestId: String
    let result: String
    let errorCode: AuthorityBrokerErrorCode

    init(requestId: String, errorCode: AuthorityBrokerErrorCode) {
        self.brokerProtocolVersion = 1
        self.requestId = requestId
        self.result = "REJECTED"
        self.errorCode = errorCode
    }
}

enum AuthorityBrokerResult: Equatable, Sendable {
    case snapshot(SessionAuthoritySnapshot)
    case rejected(AuthorityBrokerErrorResponse)
}

private let brokerIdentifierPattern = "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"

private func validBrokerIdentifier(_ value: String) -> Bool {
    value.range(of: brokerIdentifierPattern, options: .regularExpression) != nil
}
