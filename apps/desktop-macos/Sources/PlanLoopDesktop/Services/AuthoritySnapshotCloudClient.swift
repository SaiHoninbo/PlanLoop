import Foundation

struct AuthoritySnapshotFetchInput: Equatable, Sendable {
    let deviceId: String
    let sessionId: String
    let requestId: String
    let runId: String
    let purpose: AuthoritySnapshotPurpose
    let expectedAuthorityRevision: Int?
}

protocol AuthoritySnapshotFetching: AnyObject, Sendable {
    func fetch(_ input: AuthoritySnapshotFetchInput) async throws -> SessionAuthoritySnapshot
}

enum AuthoritySnapshotCloudClientError: Error, Equatable, LocalizedError, Sendable {
    case invalidBaseURL
    case timeout
    case unreachable
    case non2xx(Int)
    case responseInvalid
    case responseBindingMismatch
    case expiredSnapshot

    var errorDescription: String? {
        switch self {
        case .invalidBaseURL: return "Cloud base URL 無效"
        case .timeout: return "Cloud authority snapshot request timeout"
        case .unreachable: return "Cloud authority snapshot 無法連線"
        case .non2xx(let status): return "Cloud authority snapshot 被拒絕（HTTP \(status)）"
        case .responseInvalid: return "Cloud authority snapshot 回應無效"
        case .responseBindingMismatch: return "Cloud authority snapshot binding 不一致"
        case .expiredSnapshot: return "Cloud authority snapshot 已過期"
        }
    }
}

final class AuthoritySnapshotCloudClient: AuthoritySnapshotFetching, @unchecked Sendable {
    private let baseURL: URL
    private let session: URLSession
    private let identity: any DeviceProofSigner
    private let now: () -> Date
    private let nonce: () -> String

    init(
        baseURL: URL,
        session: URLSession = .shared,
        identity: any DeviceProofSigner,
        now: @escaping () -> Date = Date.init,
        nonce: @escaping () -> String = { UUID().uuidString },
    ) {
        self.baseURL = baseURL
        self.session = session
        self.identity = identity
        self.now = now
        self.nonce = nonce
    }

    func fetch(_ input: AuthoritySnapshotFetchInput) async throws -> SessionAuthoritySnapshot {
        guard baseURL.scheme?.lowercased() == "https",
              baseURL.host != nil,
              baseURL.user == nil,
              baseURL.password == nil else {
            throw AuthoritySnapshotCloudClientError.invalidBaseURL
        }
        guard validClientIdentifier(input.deviceId), validClientIdentifier(input.sessionId), validClientIdentifier(input.requestId), validClientIdentifier(input.runId), input.expectedAuthorityRevision == nil || input.expectedAuthorityRevision! >= 1 else {
            throw AuthoritySnapshotCloudClientError.responseInvalid
        }

        let currentDate = now()
        let issuedAt = authorityISO8601String(currentDate)
        let requestPath = "/v1/control-sessions/\(input.sessionId)/authority-snapshot"
        let requestNonce = nonce()
        guard validClientNonce(requestNonce) else {
            throw AuthoritySnapshotCloudClientError.responseInvalid
        }
        let unsigned = AuthoritySnapshotRequest(
            deviceId: input.deviceId,
            sessionId: input.sessionId,
            requestId: input.requestId,
            runId: input.runId,
            purpose: input.purpose,
            expectedAuthorityRevision: input.expectedAuthorityRevision,
            issuedAt: issuedAt,
            nonce: requestNonce,
            requestPath: requestPath,
            deviceKeySignature: "",
        )
        let signature = try identity.sign(ProviderContractV11.authoritySnapshotBytes(request: unsigned))
        guard validClientSignature(signature) else {
            throw AuthoritySnapshotCloudClientError.responseInvalid
        }
        let request = AuthoritySnapshotRequest(
            deviceId: unsigned.deviceId,
            sessionId: unsigned.sessionId,
            requestId: unsigned.requestId,
            runId: unsigned.runId,
            purpose: unsigned.purpose,
            expectedAuthorityRevision: unsigned.expectedAuthorityRevision,
            issuedAt: unsigned.issuedAt,
            nonce: unsigned.nonce,
            requestPath: unsigned.requestPath,
            deviceKeySignature: signature,
        )

        var url = baseURL
        url.appendPathComponent("v1")
        url.appendPathComponent("control-sessions")
        url.appendPathComponent(input.sessionId)
        url.appendPathComponent("authority-snapshot")
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = "POST"
        urlRequest.timeoutInterval = 10
        urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        urlRequest.setValue(nil, forHTTPHeaderField: "Authorization")
        urlRequest.httpBody = try JSONEncoder().encode(request)

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: urlRequest)
        } catch let error as URLError where error.code == .timedOut {
            throw AuthoritySnapshotCloudClientError.timeout
        } catch {
            throw AuthoritySnapshotCloudClientError.unreachable
        }
        guard let http = response as? HTTPURLResponse else { throw AuthoritySnapshotCloudClientError.responseInvalid }
        guard (200..<300).contains(http.statusCode) else { throw AuthoritySnapshotCloudClientError.non2xx(http.statusCode) }
        guard data.count <= 256 * 1024 else { throw AuthoritySnapshotCloudClientError.responseInvalid }

        let snapshot: SessionAuthoritySnapshot
        do {
            snapshot = try SessionAuthoritySnapshot.decodeStrict(data)
        } catch {
            throw AuthoritySnapshotCloudClientError.responseInvalid
        }
        guard snapshot.requestId == input.requestId,
              snapshot.runId == input.runId,
              snapshot.purpose == input.purpose,
              snapshot.sessionId == input.sessionId,
              snapshot.deviceId == input.deviceId,
              snapshot.expectedAuthorityRevision == input.expectedAuthorityRevision else {
            throw AuthoritySnapshotCloudClientError.responseBindingMismatch
        }
        guard let expiresAt = authorityISO8601Date(snapshot.expiresAt), expiresAt > now() else {
            throw AuthoritySnapshotCloudClientError.expiredSnapshot
        }
        return snapshot
    }
}

private let clientIdentifierPattern = "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$"
private let clientNoncePattern = "^[A-Za-z0-9_-]{8,256}$"
private let clientSignaturePattern = "^[A-Za-z0-9_-]{86}$"

private func validClientIdentifier(_ value: String) -> Bool {
    value.range(of: clientIdentifierPattern, options: .regularExpression) != nil
}

private func validClientNonce(_ value: String) -> Bool {
    value.range(of: clientNoncePattern, options: .regularExpression) != nil
}

private func validClientSignature(_ value: String) -> Bool {
    value.range(of: clientSignaturePattern, options: .regularExpression) != nil
}

private func authorityISO8601String(_ date: Date) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
}

private func authorityISO8601Date(_ value: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.date(from: value)
}
