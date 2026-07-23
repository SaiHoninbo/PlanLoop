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

final class DeviceIdentityStore: DeviceProofSigner, @unchecked Sendable {
    private let keychain: KeychainStore
    private let service = "com.planloop.desktop.device"
    private let account = "ed25519-signing-key-v1"
    private let deviceIdAccount = "device-id-v1"

    init(keychain: KeychainStore = KeychainStore()) {
        self.keychain = keychain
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
        let key = try privateKey().publicKey.rawRepresentation
        let derPrefix = Data([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00])
        let der = derPrefix + key
        let encoded = der.base64EncodedString().chunked(into: 64).joined(separator: "\n")
        return "-----BEGIN PUBLIC KEY-----\n\(encoded)\n-----END PUBLIC KEY-----"
    }

    func sign(_ data: Data) throws -> String {
        try privateKey().signature(for: data).base64URL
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
