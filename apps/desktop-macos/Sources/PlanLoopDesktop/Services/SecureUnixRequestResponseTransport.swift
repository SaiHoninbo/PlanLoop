import Darwin
import Foundation

enum SecureUnixRequestResponseTransportFailure: Sendable {
    case frameTooLarge
    case handlerUnavailable
}

enum SecureUnixRequestResponseTransportError: Error {
    case invalidPath
    case insecureParent
    case existingPathNotOwned
    case existingPathNotSocket
    case alreadyRunning
    case staleSocketUncertain
    case system(Int32)
}

/// Protocol-neutral newline-framed request/response transport over a protected
/// Unix domain socket.
///
/// Local threat model V1: socket and parent permissions restrict access across
/// macOS users. They do not authenticate a process against another process
/// running as the same UID. Request binding fields are protocol authority checks,
/// not operating-system process identity proof.
final class SecureUnixRequestResponseTransport: @unchecked Sendable {
    static let defaultMaximumFrameSize = 64 * 1024

    let path: URL
    private let maximumFrameSize: Int
    private let lock = NSLock()
    private let queue: DispatchQueue
    private var descriptor: Int32 = -1
    private var running = false
    private var handler: (@Sendable (Data) async -> Data)?
    private var failureResponse: (@Sendable (SecureUnixRequestResponseTransportFailure) -> Data)?

    init(path: URL, maximumFrameSize: Int = SecureUnixRequestResponseTransport.defaultMaximumFrameSize) {
        precondition(maximumFrameSize > 0)
        self.path = path
        self.maximumFrameSize = maximumFrameSize
        self.queue = DispatchQueue(label: "com.planloop.desktop.secure-unix-request-response", qos: .userInitiated)
    }

    func start(
        handler: @escaping @Sendable (Data) async -> Data,
        failureResponse: @escaping @Sendable (SecureUnixRequestResponseTransportFailure) -> Data,
    ) throws {
        lock.lock()
        defer { lock.unlock() }
        guard !running else { throw SecureUnixRequestResponseTransportError.alreadyRunning }
        try prepareParent()
        try prepareExistingSocket()

        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(path.path.utf8) + [0]
        guard pathBytes.count <= MemoryLayout.size(ofValue: address.sun_path) else {
            throw SecureUnixRequestResponseTransportError.invalidPath
        }
        withUnsafeMutableBytes(of: &address.sun_path) { destination in
            destination.copyBytes(from: pathBytes)
        }

        let socketDescriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        guard socketDescriptor >= 0 else { throw SecureUnixRequestResponseTransportError.system(errno) }
        let bindResult = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(socketDescriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bindResult == 0 else {
            let code = errno
            close(socketDescriptor)
            throw SecureUnixRequestResponseTransportError.system(code)
        }
        guard listen(socketDescriptor, 8) == 0 else {
            let code = errno
            close(socketDescriptor)
            unlink(path.path)
            throw SecureUnixRequestResponseTransportError.system(code)
        }
        guard chmod(path.path, mode_t(0o600)) == 0 else {
            let code = errno
            close(socketDescriptor)
            unlink(path.path)
            throw SecureUnixRequestResponseTransportError.system(code)
        }
        self.descriptor = socketDescriptor
        self.handler = handler
        self.failureResponse = failureResponse
        self.running = true
        queue.async { [weak self] in self?.acceptLoop() }
    }

    func stop() {
        lock.lock()
        let socketDescriptor = descriptor
        descriptor = -1
        running = false
        handler = nil
        lock.unlock()

        if socketDescriptor >= 0 {
            shutdown(socketDescriptor, SHUT_RDWR)
            close(socketDescriptor)
        }
        removeSocketIfOwned()
    }

    func fileMode() throws -> UInt16 {
        var info = stat()
        guard lstat(path.path, &info) == 0 else {
            throw SecureUnixRequestResponseTransportError.system(errno)
        }
        return UInt16(info.st_mode & 0o777)
    }

    func isOwnedByCurrentUser() throws -> Bool {
        var info = stat()
        guard lstat(path.path, &info) == 0 else {
            throw SecureUnixRequestResponseTransportError.system(errno)
        }
        return info.st_uid == getuid()
    }

    private func prepareParent() throws {
        let parent = path.deletingLastPathComponent()
        try rejectSymlinkComponents(in: parent)
        try FileManager.default.createDirectory(
            at: parent,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: NSNumber(value: 0o700)],
        )
        try rejectSymlinkComponents(in: parent)
        var info = stat()
        guard lstat(parent.path, &info) == 0 else {
            throw SecureUnixRequestResponseTransportError.system(errno)
        }
        guard (info.st_mode & S_IFMT) == S_IFDIR, info.st_uid == getuid() else {
            throw SecureUnixRequestResponseTransportError.insecureParent
        }
        guard chmod(parent.path, mode_t(0o700)) == 0 else {
            throw SecureUnixRequestResponseTransportError.system(errno)
        }
        var securedInfo = stat()
        guard lstat(parent.path, &securedInfo) == 0,
              (securedInfo.st_mode & S_IFMT) == S_IFDIR,
              securedInfo.st_uid == getuid(),
              (securedInfo.st_mode & 0o077) == 0 else {
            throw SecureUnixRequestResponseTransportError.insecureParent
        }
    }

    private func rejectSymlinkComponents(in directory: URL) throws {
        let standardized = directory.standardizedFileURL
        guard standardized.path.hasPrefix("/") else {
            throw SecureUnixRequestResponseTransportError.insecureParent
        }
        let components = standardized.pathComponents
        var current = URL(fileURLWithPath: "/", isDirectory: true)
        for component in components.dropFirst() {
            current.appendPathComponent(component, isDirectory: true)
            var info = stat()
            guard lstat(current.path, &info) == 0 else {
                guard errno == ENOENT else {
                    throw SecureUnixRequestResponseTransportError.system(errno)
                }
                return
            }
            if (info.st_mode & S_IFMT) == S_IFLNK {
                throw SecureUnixRequestResponseTransportError.insecureParent
            }
        }
    }

    private func prepareExistingSocket() throws {
        var info = stat()
        guard lstat(path.path, &info) == 0 else {
            guard errno == ENOENT else {
                throw SecureUnixRequestResponseTransportError.system(errno)
            }
            return
        }
        guard info.st_uid == getuid() else {
            throw SecureUnixRequestResponseTransportError.existingPathNotOwned
        }
        guard (info.st_mode & S_IFMT) == S_IFSOCK else {
            throw SecureUnixRequestResponseTransportError.existingPathNotSocket
        }
        switch probeExistingSocket() {
        case .active:
            throw SecureUnixRequestResponseTransportError.alreadyRunning
        case .stale:
            guard unlink(path.path) == 0 else {
                throw SecureUnixRequestResponseTransportError.system(errno)
            }
        case .uncertain:
            throw SecureUnixRequestResponseTransportError.staleSocketUncertain
        }
    }

    private enum ExistingSocketProbe {
        case active
        case stale
        case uncertain
    }

    private func probeExistingSocket() -> ExistingSocketProbe {
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(path.path.utf8) + [0]
        guard pathBytes.count <= MemoryLayout.size(ofValue: address.sun_path) else { return .uncertain }
        withUnsafeMutableBytes(of: &address.sun_path) { destination in
            destination.copyBytes(from: pathBytes)
        }
        let probeDescriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        guard probeDescriptor >= 0 else { return .uncertain }
        defer { close(probeDescriptor) }
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(probeDescriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        if result == 0 { return .active }
        if errno == ECONNREFUSED || errno == ENOENT { return .stale }
        return .uncertain
    }

    private func acceptLoop() {
        while isRunning() {
            let client = accept(currentDescriptor(), nil, nil)
            guard client >= 0 else {
                if isRunning() { continue }
                return
            }
            handle(client)
        }
    }

    private func handle(_ client: Int32) {
        var noSigPipe: Int32 = 1
        let socketOptionResult = withUnsafePointer(to: &noSigPipe) {
            setsockopt(
                client,
                SOL_SOCKET,
                SO_NOSIGPIPE,
                $0,
                socklen_t(MemoryLayout<Int32>.size),
            )
        }
        guard socketOptionResult == 0 else {
            shutdown(client, SHUT_RDWR)
            close(client)
            return
        }
        defer { shutdown(client, SHUT_RDWR); close(client) }

        var data = Data()
        var byte: UInt8 = 0
        while data.count < maximumFrameSize {
            let count = read(client, &byte, 1)
            if count <= 0 { break }
            if byte == 0x0A { break }
            data.append(byte)
        }
        guard data.count < maximumFrameSize else {
            writeResponse(failureResponse(for: .frameTooLarge), to: client)
            return
        }

        let responseBox = SocketResponseBox()
        let signal = DispatchSemaphore(value: 0)
        let handler = currentHandler()
        let failureResponse = currentFailureResponse()
        Task {
            if let handler {
                responseBox.set(await handler(data))
            } else if let failureResponse {
                responseBox.set(failureResponse(.handlerUnavailable))
            }
            signal.signal()
        }
        signal.wait()
        writeResponse(responseBox.get(), to: client)
    }

    private func failureResponse(for failure: SecureUnixRequestResponseTransportFailure) -> Data {
        currentFailureResponse()?(failure) ?? Data()
    }

    private func writeResponse(_ payload: Data, to descriptor: Int32) {
        var data = payload
        if data.last != 0x0A { data.append(0x0A) }
        writeAll(data, to: descriptor)
    }

    private func writeAll(_ data: Data, to descriptor: Int32) {
        data.withUnsafeBytes { buffer in
            guard let baseAddress = buffer.baseAddress else { return }
            var offset = 0
            while offset < buffer.count {
                let count = write(descriptor, baseAddress.advanced(by: offset), buffer.count - offset)
                if count <= 0 {
                    if errno == EPIPE { return }
                    return
                }
                offset += count
            }
        }
    }

    private func currentDescriptor() -> Int32 {
        lock.lock(); defer { lock.unlock() }
        return descriptor
    }

    private func currentHandler() -> (@Sendable (Data) async -> Data)? {
        lock.lock(); defer { lock.unlock() }
        return handler
    }

    private func currentFailureResponse() -> (@Sendable (SecureUnixRequestResponseTransportFailure) -> Data)? {
        lock.lock(); defer { lock.unlock() }
        return failureResponse
    }

    private func isRunning() -> Bool {
        lock.lock(); defer { lock.unlock() }
        return running
    }

    private func removeSocketIfOwned() {
        var info = stat()
        guard lstat(path.path, &info) == 0,
              info.st_uid == getuid(),
              (info.st_mode & S_IFMT) == S_IFSOCK else { return }
        _ = unlink(path.path)
    }
}

private final class SocketResponseBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value = Data()

    func set(_ data: Data) { lock.lock(); value = data; lock.unlock() }
    func get() -> Data { lock.lock(); defer { lock.unlock() }; return value }
}
