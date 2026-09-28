import Foundation

/// Owner Capability Protocol V1 adapter over the reusable secure local
/// request/response transport. Framing failures are converted by the protocol
/// encoder without attempting to parse an uncorrelated frame.
final class OwnerCapabilitySocketAdapter: @unchecked Sendable {
    let path: URL
    private let transport: SecureUnixRequestResponseTransport
    private let service: DesktopOwnerCapabilityService

    init(
        path: URL,
        service: DesktopOwnerCapabilityService,
        maximumFrameSize: Int = SecureUnixRequestResponseTransport.defaultMaximumFrameSize,
    ) {
        self.path = path
        self.service = service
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
        try transport.start(
            handler: { data in await service.handle(data) },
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
