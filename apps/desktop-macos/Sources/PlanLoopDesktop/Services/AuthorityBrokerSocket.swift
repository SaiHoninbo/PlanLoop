import CodexUsageStatusCore
import Darwin
import Foundation

enum AuthorityBrokerSocketError: Error, Equatable, LocalizedError {
    case invalidPath
    case insecureParent
    case existingPathNotOwned
    case existingPathNotSocket
    case alreadyRunning
    case staleSocketUncertain
    case requestTooLarge
    case system(Int32)

    var errorDescription: String? {
        switch self {
        case .invalidPath: return "authority broker socket path 無效"
        case .insecureParent: return "authority broker socket parent 權限不安全"
        case .existingPathNotOwned: return "authority broker socket 不屬於目前使用者"
        case .existingPathNotSocket: return "authority broker socket path 不是 Unix socket"
        case .alreadyRunning: return "authority broker 已在執行中"
        case .staleSocketUncertain: return "authority broker stale socket 無法安全判定"
        case .requestTooLarge: return "authority broker request 超過大小限制"
        case .system(let code): return "authority broker socket system error \(code)"
        }
    }
}

/// Authority Broker's existing protocol adapter over the reusable secure Unix
/// request/response transport. Protocol response envelopes remain here.
final class AuthorityBrokerSocket: @unchecked Sendable {
    static let maximumFrameSize = SecureUnixRequestResponseTransport.defaultMaximumFrameSize

    let path: URL
    private let transport: SecureUnixRequestResponseTransport

    init(path: URL) {
        self.path = path
        self.transport = SecureUnixRequestResponseTransport(path: path)
    }

    func start(handler: @escaping @Sendable (Data) async -> Data) throws {
        do {
            try transport.start(
                handler: handler,
                failureResponse: Self.failureResponse,
            )
        } catch let error as SecureUnixRequestResponseTransportError {
            throw Self.authorityBrokerError(error)
        }
    }

    func stop() {
        transport.stop()
    }

    func fileMode() throws -> UInt16 {
        do {
            return try transport.fileMode()
        } catch let error as SecureUnixRequestResponseTransportError {
            throw Self.authorityBrokerError(error)
        }
    }

    func isOwnedByCurrentUser() throws -> Bool {
        do {
            return try transport.isOwnedByCurrentUser()
        } catch let error as SecureUnixRequestResponseTransportError {
            throw Self.authorityBrokerError(error)
        }
    }

    private static func failureResponse(
        _ failure: SecureUnixRequestResponseTransportFailure,
    ) -> Data {
        switch failure {
        case .frameTooLarge:
            return Data("{\"brokerProtocolVersion\":1,\"requestId\":\"invalid-request\",\"result\":\"REJECTED\",\"errorCode\":\"INVALID_REQUEST\"}".utf8)
        case .handlerUnavailable:
            return Data("{\"brokerProtocolVersion\":1,\"requestId\":\"invalid-request\",\"result\":\"REJECTED\",\"errorCode\":\"BROKER_NOT_READY\"}".utf8)
        }
    }

    private static func authorityBrokerError(
        _ error: SecureUnixRequestResponseTransportError,
    ) -> AuthorityBrokerSocketError {
        switch error {
        case .invalidPath: return .invalidPath
        case .insecureParent: return .insecureParent
        case .existingPathNotOwned: return .existingPathNotOwned
        case .existingPathNotSocket: return .existingPathNotSocket
        case .alreadyRunning: return .alreadyRunning
        case .staleSocketUncertain: return .staleSocketUncertain
        case .peerUserMismatch: return .system(EACCES)
        case .requestTooLarge, .responseTooLarge, .invalidFrame: return .requestTooLarge
        case .timedOut: return .system(ETIMEDOUT)
        case .system(let code): return .system(code)
        }
    }
}
