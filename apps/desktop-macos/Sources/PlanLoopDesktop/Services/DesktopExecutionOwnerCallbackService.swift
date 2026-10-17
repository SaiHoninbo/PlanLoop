import CodexUsageStatusCore
import Foundation

/// V2 execution-owner callbacks share the secure Unix socket mechanics with
/// material-only V1, while keeping an independent strict wire contract.
final class DesktopExecutionOwnerCallbackService: @unchecked Sendable {
    typealias Handler = @Sendable (DesktopExecutionOwnerProtocolV2.Request) async throws -> Data

    private let handler: Handler
    private let now: @Sendable () -> Date

    init(handler: @escaping Handler, now: @escaping @Sendable () -> Date = Date.init) {
        self.handler = handler
        self.now = now
    }

    func handle(_ data: Data) async -> Data {
        let request: DesktopExecutionOwnerProtocolV2.Request
        do {
            request = try DesktopExecutionOwnerProtocolV2.decodeRequest(data, now: now())
        } catch let error as DesktopExecutionOwnerProtocolV2.ParseError {
            let code: String
            switch error {
            case .unsupportedVersion: code = "UNSUPPORTED_VERSION"
            case .unsupportedOperation: code = "UNSUPPORTED_OPERATION"
            case .invalidRequest: code = "INVALID_REQUEST"
            }
            return DesktopExecutionOwnerProtocolV2.encodeUncorrelatedRejection(code: code)
        } catch {
            return DesktopExecutionOwnerProtocolV2.encodeUncorrelatedRejection(code: "INVALID_REQUEST")
        }

        do {
            let payload = try await handler(request)
            let response = DesktopExecutionOwnerProtocolV2.encodeSuccess(request: request, payloadData: payload)
            guard response.count < SecureUnixRequestResponseTransport.defaultMaximumFrameSize else {
                return DesktopExecutionOwnerProtocolV2.encodeRejection(
                    requestId: request.requestId,
                    operation: request.operation,
                    code: "OWNER_NOT_READY",
                )
            }
            return response
        } catch let error as DesktopExecutionOwnerCallbackError {
            return DesktopExecutionOwnerProtocolV2.encodeRejection(
                requestId: request.requestId,
                operation: request.operation,
                code: error.code,
            )
        } catch {
            // Keep Cloud/client details, URLs, bearer tokens and raw errors out
            // of the local wire response.
            return DesktopExecutionOwnerProtocolV2.encodeRejection(
                requestId: request.requestId,
                operation: request.operation,
                code: "OWNER_NOT_READY",
            )
        }
    }
}

struct DesktopExecutionOwnerCallbackError: Error, Sendable {
    let code: String

    init(_ code: String) {
        self.code = DesktopExecutionOwnerProtocolV2.rejectionCodes.contains(code) ? code : "OWNER_NOT_READY"
    }
}
