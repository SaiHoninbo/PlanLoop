import Foundation

struct ManagedTransportBootstrapBinding: Equatable, Sendable {
    let organizationId: String
    let deviceId: String
    let workspaceId: String
    let membershipId: String
    let sessionId: String
    let endpointIdentity: String
}

enum ManagedTransportBootstrapError: LocalizedError, Equatable {
    case invalidResponse
    case expired
    case replayed
    case bindingMismatch

    var errorDescription: String? {
        switch self {
        case .invalidResponse: return "Cloud managed transport bootstrap 回應無效"
        case .expired: return "Cloud managed transport bootstrap 已過期"
        case .replayed: return "Cloud managed transport bootstrap 已使用"
        case .bindingMismatch: return "Cloud managed transport bootstrap 與目前 Desktop authority 不一致"
        }
    }
}

/// The Cloud-issued credential used once to start the existing low-level
/// cloudflared adapter. It is deliberately not Codable or persisted: the
/// token must remain in memory until the ephemeral token file is written, and
/// must never become Desktop configuration or UI state.
struct ManagedTransportBootstrapResponse: Decodable, Equatable, Sendable {
    let kind: String
    let version: Int
    let transport: String
    let bootstrapId: String
    let organizationId: String
    let deviceId: String
    let workspaceId: String
    let membershipId: String
    let sessionId: String
    let endpointIdentity: String
    let tunnelHostname: String
    let token: String
    let issuedAt: String
    let expiresAt: String
    let oneShot: Bool

    private enum CodingKeys: String, CodingKey, CaseIterable {
        case kind, version, transport, bootstrapId, organizationId, deviceId, workspaceId,
             membershipId, sessionId, endpointIdentity, tunnelHostname,
             token, issuedAt, expiresAt, oneShot
    }

    /// A keyed container restricted to `CodingKeys` cannot report unknown JSON
    /// members: `allKeys` only contains keys representable by that key type.
    /// Decode the envelope once with a dynamic key so shape validation covers
    /// the complete raw object before reading the typed fields.
    private struct AnyCodingKey: CodingKey {
        let stringValue: String
        let intValue: Int?

        init?(stringValue: String) {
            self.stringValue = stringValue
            self.intValue = nil
        }

        init?(intValue: Int) {
            self.stringValue = String(intValue)
            self.intValue = intValue
        }
    }

    init(from decoder: Decoder) throws {
        let rawContainer = try decoder.container(keyedBy: AnyCodingKey.self)
        let allKeys = Set(rawContainer.allKeys.map(\.stringValue))
        let allowedKeys = Set(CodingKeys.allCases.map(\.stringValue))
        guard allKeys == allowedKeys else { throw ManagedTransportBootstrapError.invalidResponse }
        let container = try decoder.container(keyedBy: CodingKeys.self)
        kind = try container.decode(String.self, forKey: .kind)
        version = try container.decode(Int.self, forKey: .version)
        transport = try container.decode(String.self, forKey: .transport)
        bootstrapId = try container.decode(String.self, forKey: .bootstrapId)
        organizationId = try container.decode(String.self, forKey: .organizationId)
        deviceId = try container.decode(String.self, forKey: .deviceId)
        workspaceId = try container.decode(String.self, forKey: .workspaceId)
        membershipId = try container.decode(String.self, forKey: .membershipId)
        sessionId = try container.decode(String.self, forKey: .sessionId)
        endpointIdentity = try container.decode(String.self, forKey: .endpointIdentity)
        tunnelHostname = try container.decode(String.self, forKey: .tunnelHostname)
        token = try container.decode(String.self, forKey: .token)
        issuedAt = try container.decode(String.self, forKey: .issuedAt)
        expiresAt = try container.decode(String.self, forKey: .expiresAt)
        oneShot = try container.decode(Bool.self, forKey: .oneShot)
    }

    func validate(for binding: ManagedTransportBootstrapBinding, now: Date = Date()) throws {
        try validateShape(now: now)
        guard organizationId == binding.organizationId,
              endpointIdentity == binding.endpointIdentity,
              deviceId == binding.deviceId,
              workspaceId == binding.workspaceId,
              membershipId == binding.membershipId,
              sessionId == binding.sessionId else {
            throw ManagedTransportBootstrapError.bindingMismatch
        }
    }

    /// Shape/time validation used immediately before the token is handed to
    /// cloudflared. Binding validation is performed by the lifecycle owner.
    func validateShape(now: Date = Date()) throws {
        guard kind == "planloop.managed-transport-bootstrap",
              version == 1,
              transport == "cloudflared",
              oneShot,
              uuidV4(bootstrapId),
              uuidV4(organizationId),
              uuidV4(deviceId),
              uuidV4(workspaceId),
              uuidV4(membershipId),
              uuidV4(sessionId),
              Self.isValidTransportToken(token),
              tunnelHostname.range(of: "^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$", options: .regularExpression) != nil,
              tunnelHostname.count <= 253,
              !tunnelHostname.contains("/"),
              !tunnelHostname.contains("?"),
              !tunnelHostname.contains("#"),
              let issued = parseISO8601(issuedAt),
              let expires = parseISO8601(expiresAt),
              issued <= now.addingTimeInterval(30),
              expires > now,
              expires > issued,
              expires.timeIntervalSince(issued) <= 300 else {
            if let expires = Self.parseISO8601(expiresAt), expires <= now {
                throw ManagedTransportBootstrapError.expired
            }
            throw ManagedTransportBootstrapError.invalidResponse
        }
    }

    private static func isValidTransportToken(_ token: String) -> Bool {
        guard (32...512).contains(token.utf8.count) else { return false }
        if token.range(of: "\\A[A-Za-z0-9_-]+\\z", options: .regularExpression) != nil { return true }
        guard let bytes = Data(base64Encoded: token) else { return false }
        return bytes.base64EncodedString() == token
    }

    private func uuidV4(_ value: String) -> Bool {
        guard let uuid = UUID(uuidString: value) else { return false }
        let bytes = uuid.uuid
        return (bytes.6 & 0xF0) == 0x40 && (bytes.8 & 0xC0) == 0x80
    }

    private static func parseISO8601(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = fractional.date(from: value) { return date }
        return ISO8601DateFormatter().date(from: value)
    }

    private func parseISO8601(_ value: String) -> Date? {
        Self.parseISO8601(value)
    }
}
