import Foundation
import Testing
import Darwin
@testable import PlanLoopDesktop

@Suite
struct AuthorityBrokerSocketTests {
    @Test
    func unixSocketRoundTripAndOwnerOnlyPermissions() throws {
        let path = try makeSocketPath()
        let socket = AuthorityBrokerSocket(path: path)
        try socket.start { data in
            #expect(String(data: data, encoding: .utf8) == "ping")
            return Data("pong\n".utf8)
        }
        defer {
            socket.stop()
            try? FileManager.default.removeItem(at: path.deletingLastPathComponent())
        }

        #expect(try socket.fileMode() == 0o600)
        #expect(try socket.isOwnedByCurrentUser())
        let response = try send("ping\n", to: path)
        #expect(String(data: response, encoding: .utf8) == "pong\n")
    }

    @Test
    func secondBrokerRefusesAnActiveSocket() throws {
        let path = try makeSocketPath()
        let first = AuthorityBrokerSocket(path: path)
        try first.start { _ in Data("ok\n".utf8) }
        defer {
            first.stop()
            try? FileManager.default.removeItem(at: path.deletingLastPathComponent())
        }

        let second = AuthorityBrokerSocket(path: path)
        do {
            try second.start { _ in Data("unexpected\n".utf8) }
            Issue.record("Expected a second broker to refuse the active socket")
        } catch let error as AuthorityBrokerSocketError {
            #expect(error == .alreadyRunning)
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
    }

    @Test
    func stopRemovesSocket() throws {
        let path = try makeSocketPath()
        let socket = AuthorityBrokerSocket(path: path)
        try socket.start { _ in Data("ok\n".utf8) }
        defer { try? FileManager.default.removeItem(at: path.deletingLastPathComponent()) }
        #expect(FileManager.default.fileExists(atPath: path.path))
        socket.stop()
        #expect(!FileManager.default.fileExists(atPath: path.path))
    }

    @Test
    func rejectsSymlinkParent() throws {
        let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
            .appendingPathComponent("planloop-authority-symlink-\(UUID().uuidString)", isDirectory: true)
        let target = root.appendingPathComponent("target", isDirectory: true)
        let link = root.appendingPathComponent("link", isDirectory: true)
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true, attributes: [.posixPermissions: NSNumber(value: 0o700)])
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        defer { try? FileManager.default.removeItem(at: root) }

        let socket = AuthorityBrokerSocket(path: link.appendingPathComponent("authority.sock"))
        do {
            try socket.start { _ in Data("unexpected\n".utf8) }
            Issue.record("Expected a symlink parent to be rejected")
        } catch let error as AuthorityBrokerSocketError {
            #expect(error == .insecureParent)
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
    }

    private func send(_ value: String, to path: URL) throws -> Data {
        let descriptor = try UnixSocketTestClient.connect(path: path)
        defer { close(descriptor) }
        let bytes = Array(value.utf8)
        _ = bytes.withUnsafeBytes { write(descriptor, $0.baseAddress, $0.count) }
        var result = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while true {
            let count = read(descriptor, &buffer, buffer.count)
            if count <= 0 { break }
            result.append(contentsOf: buffer.prefix(count))
            if result.last == 0x0A { break }
        }
        return result
    }

    private func makeSocketPath() throws -> URL {
        let cacheDirectory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .resolvingSymlinksInPath()
        let parent = cacheDirectory
            // Keep the fixture well below Darwin's sockaddr_un.sun_path
            // limit. The production socket keeps its invalidPath guard; this
            // test must only avoid manufacturing an overlong path.
            .appendingPathComponent("pl-\(UUID().uuidString.prefix(8))", isDirectory: true)
        try FileManager.default.createDirectory(
            at: parent,
            withIntermediateDirectories: false,
            attributes: [.posixPermissions: NSNumber(value: 0o700)],
        )
        return parent.appendingPathComponent("authority.sock")
    }
}

private enum UnixSocketTestClient {
    static func connect(path: URL) throws -> Int32 {
        let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
        guard descriptor >= 0 else { throw POSIXError(.EIO) }
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(path.path.utf8) + [0]
        guard pathBytes.count <= MemoryLayout.size(ofValue: address.sun_path) else {
            close(descriptor)
            throw POSIXError(.ENAMETOOLONG)
        }
        withUnsafeMutableBytes(of: &address.sun_path) { destination in
            destination.copyBytes(from: pathBytes)
        }
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard result == 0 else {
            let error = POSIXErrorCode(rawValue: errno) ?? .EIO
            close(descriptor)
            throw POSIXError(error)
        }
        return descriptor
    }
}
