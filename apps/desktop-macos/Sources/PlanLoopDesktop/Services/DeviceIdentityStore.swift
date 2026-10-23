import CryptoKit
import Foundation

enum DeviceIdentityStoreError: LocalizedError {
    case invalidStoredKey

    var errorDescription: String? {
        switch self {
        case .invalidStoredKey: return "裝置簽章金鑰無法從 Keychain 還原"
        }
    }
}

protocol DeviceProofSigner {
    func publicKeyPEM() throws -> String
    func sign(_ data: Data) throws -> String
}

protocol AsyncDeviceProofSigner: Sendable {
    func publicKeyPEMAsync() async throws -> String
    func signAsync(_ data: Data) async throws -> String
}

final class DeviceIdentityStore: DeviceProofSigner, AsyncDeviceProofSigner, @unchecked Sendable {
    private let keychain: KeychainStore
    private let service: String
    private let account = "ed25519-signing-key-v1"
    private let deviceIdAccount = "device-id-v1"

    init(
        keychain: KeychainStore = KeychainStore(),
        service: String = "com.planloop.desktop.device",
    ) {
        self.keychain = keychain
        self.service = service
    }

    func privateKey() throws -> Curve25519.Signing.PrivateKey {
        if let raw = try keychain.readData(service: service, account: account) {
            guard let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw) else {
                throw DeviceIdentityStoreError.invalidStoredKey
            }
            return key
        }
        let key = Curve25519.Signing.PrivateKey()
        try keychain.saveData(key.rawRepresentation, service: service, account: account)
        return key
    }

    func publicKeyPEM() throws -> String {
        try Self.publicKeyPEM(for: privateKey())
    }

    func publicKeyPEMAsync() async throws -> String {
        let key = try await privateKeyAsync()
        return Self.publicKeyPEM(for: key)
    }

    private static func publicKeyPEM(for privateKey: Curve25519.Signing.PrivateKey) -> String {
        let key = privateKey.publicKey.rawRepresentation
        let derPrefix = Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
        let der = derPrefix + key
        let encoded = der.base64EncodedString().chunked(into: 64).joined(separator: "\n")
        return "-----BEGIN PUBLIC KEY-----\n\(encoded)\n-----END PUBLIC KEY-----"
    }

    func sign(_ data: Data) throws -> String {
        try privateKey().signature(for: data).base64URL
    }

    func signAsync(_ data: Data) async throws -> String {
        let key = try await privateKeyAsync()
        return try key.signature(for: data).base64URL
    }

    private func privateKeyAsync() async throws -> Curve25519.Signing.PrivateKey {
        if let raw = try await keychain.readDataAsync(service: service, account: account) {
            guard let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: raw) else {
                throw DeviceIdentityStoreError.invalidStoredKey
            }
            return key
        }
        let key = Curve25519.Signing.PrivateKey()
        try await keychain.saveDataAsync(key.rawRepresentation, service: service, account: account)
        return key
    }

    func deviceId() throws -> String {
        if let data = try keychain.readData(service: service, account: deviceIdAccount),
           let value = String(data: data, encoding: .utf8),
           UUID(uuidString: value) != nil {
            return value.lowercased()
        }
        let value = UUID().uuidString.lowercased()
        try keychain.saveData(Data(value.utf8), service: service, account: deviceIdAccount)
        return value
    }

    func deviceIdAsync() async throws -> String {
        if let data = try await keychain.readDataAsync(service: service, account: deviceIdAccount),
           let value = String(data: data, encoding: .utf8),
           UUID(uuidString: value) != nil {
            return value.lowercased()
        }
        let value = UUID().uuidString.lowercased()
        try await keychain.saveDataAsync(Data(value.utf8), service: service, account: deviceIdAccount)
        return value
    }

    func enrollmentIdempotencyKey(membershipId: String) throws -> String {
        let account = "enrollment-idempotency-\(membershipId)"
        if let data = try keychain.readData(service: service, account: account),
           let value = String(data: data, encoding: .utf8),
           !value.isEmpty {
            return value
        }
        let value = UUID().uuidString.lowercased()
        try keychain.saveData(Data(value.utf8), service: service, account: account)
        return value
    }

    func enrollmentIdempotencyKeyAsync(membershipId: String) async throws -> String {
        let account = "enrollment-idempotency-\(membershipId)"
        if let data = try await keychain.readDataAsync(service: service, account: account),
           let value = String(data: data, encoding: .utf8),
           !value.isEmpty {
            return value
        }
        let value = UUID().uuidString.lowercased()
        try await keychain.saveDataAsync(Data(value.utf8), service: service, account: account)
        return value
    }
}

private extension String {
    func chunked(into size: Int) -> [String] {
        stride(from: 0, to: count, by: size).map { index in
            let start = self.index(startIndex, offsetBy: index)
            let end = self.index(start, offsetBy: min(size, distance(from: start, to: endIndex)))
            return String(self[start..<end])
        }
    }
}
