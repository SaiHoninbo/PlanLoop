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

final class AuthorityBrokerSocket: @unchecked Sendable {
    static let maximumFrameSize = 64 * 1024

    let path: URL
    private let lock = NSLock()
    private let queue: DispatchQueue
    private var descriptor: Int32 = -1
    private var running = false
    private var handler: (@Sendable (Data) async -> Data)?

    init(path: URL) {
        self.path = path
        self.queue = DispatchQueue(label: "com.planloop.desktop.authority-broker-socket", qos: .userInitiated)
    }

    func start(handler: @escaping @Sendable (Data) async -> Data) throws {
        lock.lock()
        defer { lock.unlock() }
        guard !running else { throw AuthorityBrokerSocketError.alreadyRunning }
        try prepareParent()
        try prepareExistingSocket()

        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(path.path.utf8) + [0]
        guard pathBytes.count <= MemoryLayout.size(ofValue: address.sun_path) else { throw AuthorityBrokerSocketError.invalidPath }
        withUnsafeMutableBytes(of: &address.sun_path) { destination in
            destination.copyBytes(from: pathBytes)
        }

        let socketDescriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        guard socketDescriptor >= 0 else { throw AuthorityBrokerSocketError.system(errno) }
        let bindResult = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(socketDescriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bindResult == 0 else {
            let code = errno
            close(socketDescriptor)
            throw AuthorityBrokerSocketError.system(code)
        }
        guard listen(socketDescriptor, 8) == 0 else {
            let code = errno
            close(socketDescriptor)
            unlink(path.path)
            throw AuthorityBrokerSocketError.system(code)
        }
        guard chmod(path.path, mode_t(0o600)) == 0 else {
            let code = errno
            close(socketDescriptor)
            unlink(path.path)
            throw AuthorityBrokerSocketError.system(code)
        }
        self.descriptor = socketDescriptor
        self.handler = handler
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
        guard lstat(path.path, &info) == 0 else { throw AuthorityBrokerSocketError.system(errno) }
        return UInt16(info.st_mode & 0o777)
    }

    func isOwnedByCurrentUser() throws -> Bool {
        var info = stat()
        guard lstat(path.path, &info) == 0 else { throw AuthorityBrokerSocketError.system(errno) }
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
        guard lstat(parent.path, &info) == 0 else { throw AuthorityBrokerSocketError.system(errno) }
        guard (info.st_mode & S_IFMT) == S_IFDIR, info.st_uid == getuid() else {
            throw AuthorityBrokerSocketError.insecureParent
        }
        guard chmod(parent.path, mode_t(0o700)) == 0 else { throw AuthorityBrokerSocketError.system(errno) }
        var securedInfo = stat()
        guard lstat(parent.path, &securedInfo) == 0,
              (securedInfo.st_mode & S_IFMT) == S_IFDIR,
              securedInfo.st_uid == getuid(),
              (securedInfo.st_mode & 0o077) == 0 else {
            throw AuthorityBrokerSocketError.insecureParent
        }
    }

    private func rejectSymlinkComponents(in directory: URL) throws {
        let standardized = directory.standardizedFileURL
        guard standardized.path.hasPrefix("/") else { throw AuthorityBrokerSocketError.insecureParent }
        let components = standardized.pathComponents
        var current = URL(fileURLWithPath: "/", isDirectory: true)
        for component in components.dropFirst() {
            current.appendPathComponent(component, isDirectory: true)
            var info = stat()
            guard lstat(current.path, &info) == 0 else {
                guard errno == ENOENT else { throw AuthorityBrokerSocketError.system(errno) }
                return
            }
            if (info.st_mode & S_IFMT) == S_IFLNK { throw AuthorityBrokerSocketError.insecureParent }
        }
    }

    private func prepareExistingSocket() throws {
        var info = stat()
        guard lstat(path.path, &info) == 0 else {
            guard errno == ENOENT else { throw AuthorityBrokerSocketError.system(errno) }
            return
        }
        guard info.st_uid == getuid() else { throw AuthorityBrokerSocketError.existingPathNotOwned }
        guard (info.st_mode & S_IFMT) == S_IFSOCK else { throw AuthorityBrokerSocketError.existingPathNotSocket }
        switch probeExistingSocket() {
        case .active:
            throw AuthorityBrokerSocketError.alreadyRunning
        case .stale:
            guard unlink(path.path) == 0 else { throw AuthorityBrokerSocketError.system(errno) }
        case .uncertain:
            throw AuthorityBrokerSocketError.staleSocketUncertain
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
        while data.count < Self.maximumFrameSize {
            let count = read(client, &byte, 1)
            if count <= 0 { break }
            if byte == 0x0A { break }
            data.append(byte)
        }
        guard data.count < Self.maximumFrameSize else {
            writeAll(Data("{\"brokerProtocolVersion\":1,\"requestId\":\"invalid-request\",\"result\":\"REJECTED\",\"errorCode\":\"INVALID_REQUEST\"}\n".utf8), to: client)
            return
        }
        let responseBox = SocketResponseBox()
        let signal = DispatchSemaphore(value: 0)
        let handler = currentHandler()
        Task {
            if let handler {
                responseBox.set(await handler(data))
            } else {
                responseBox.set(Data("{\"brokerProtocolVersion\":1,\"requestId\":\"invalid-request\",\"result\":\"REJECTED\",\"errorCode\":\"BROKER_NOT_READY\"}\n".utf8))
            }
            signal.signal()
        }
        signal.wait()
        var response = responseBox.get()
        if response.last != 0x0A { response.append(0x0A) }
        writeAll(response, to: client)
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
