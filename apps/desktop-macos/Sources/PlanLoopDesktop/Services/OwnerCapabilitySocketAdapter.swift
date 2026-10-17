import CodexUsageStatusCore
import Foundation

/// Owner Capability Protocol V1 adapter over the reusable secure local
/// request/response transport. Framing failures are converted by the protocol
/// encoder without attempting to parse an uncorrelated frame.
final class OwnerCapabilitySocketAdapter: @unchecked Sendable {
    let path: URL
    private let transport: SecureUnixRequestResponseTransport
    private let service: DesktopOwnerCapabilityService
    private let executionOwnerService: DesktopExecutionOwnerCallbackService?

    init(
        path: URL,
        service: DesktopOwnerCapabilityService,
        executionOwnerService: DesktopExecutionOwnerCallbackService? = nil,
        maximumFrameSize: Int = SecureUnixRequestResponseTransport.defaultMaximumFrameSize,
    ) {
        self.path = path
        self.service = service
        self.executionOwnerService = executionOwnerService
        self.transport = SecureUnixRequestResponseTransport(path: path, maximumFrameSize: maximumFrameSize)
    }

    static func defaultSocketPath() -> URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
            .appendingPathComponent("runtime", isDirectory: true)
            .appendingPathComponent("owner-capability.sock", isDirectory: false)
    }

    func start() throws {
        let service = self.service
        let executionOwnerService = self.executionOwnerService
        try transport.start(
            handler: { data in
                if DesktopExecutionOwnerProtocolV2.isV2Frame(data) {
                    return await executionOwnerService?.handle(data)
                        ?? DesktopExecutionOwnerProtocolV2.encodeUncorrelatedRejection(code: "OWNER_NOT_READY")
                }
                return await service.handle(data)
            },
            failureResponse: DesktopOwnerCapabilityService.transportFailureResponse,
        )
    }

    func stop() {
        transport.stop()
    }

    func fileMode() throws -> UInt16 {
        try transport.fileMode()
    }

    func isOwnedByCurrentUser() throws -> Bool {
        try transport.isOwnedByCurrentUser()
    }
}
