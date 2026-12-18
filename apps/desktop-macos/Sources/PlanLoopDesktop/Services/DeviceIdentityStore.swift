import CryptoKit
import Foundation

enum DeviceIdentityStoreError: LocalizedError, Equatable {
    case invalidStoredKey
    case missingStoredIdentity
    case incompleteStoredIdentity
    case invalidStoredDeviceId
    case storedDeviceIdMismatch
    case invalidStoredEnrollmentIdempotencyKey
    case enrollmentIdentityNotPrepared
    case enrollmentIdentityRollbackFailed
    case pendingEnrollmentCleanupFailed

    var errorDescription: String? {
        switch self {
        case .invalidStoredKey: return "裝置簽章金鑰無法從 Keychain 還原"
        case .missingStoredIdentity: return "Keychain 中沒有既有裝置身分；恢復流程不會自動建立新身分"
        case .incompleteStoredIdentity: return "Keychain 中的裝置身分資料不完整；為避免建立第二套身分，已停止 Enrollment"
        case .invalidStoredDeviceId: return "Keychain 中的 Device ID 格式無效；未覆寫或建立新識別碼"
        case .storedDeviceIdMismatch: return "Keychain Device ID 與既有 Desktop 權威不一致"
        case .invalidStoredEnrollmentIdempotencyKey: return "Enrollment 冪等識別資料不存在或格式無效；未建立新註冊識別碼"
        case .enrollmentIdentityNotPrepared: return "沒有等待持久化的 Cloud Enrollment 身分材料"
        case .enrollmentIdentityRollbackFailed: return "Enrollment 身分持久化失敗，且部分 Keychain 清理無法確認；後續恢復必須先確認資料完整性"
        case .pendingEnrollmentCleanupFailed: return "Enrollment 身分已建立，但暫存材料清理尚未確認；重試時會沿用同一身分"
        }
    }
}

enum DeviceIdentityEnrollmentMode: Equatable, Sendable {
    case restoreExisting(expectedDeviceId: String)
    case newEnrollment
}

enum DeviceIdentityEnrollmentMaterialOrigin: Codable, Equatable, Sendable {
    case existing
    case pendingNew
}

struct DeviceIdentityEnrollmentMaterial: Codable, Equatable, Sendable {
    let deviceId: String
    let idempotencyKey: String
    let origin: DeviceIdentityEnrollmentMaterialOrigin
}

struct PreparedEnrollmentChallenge: Codable, Equatable, Sendable {
    let deviceId: String
    let organizationId: String
    let workspaceId: String
    let challengeId: String
    let nonce: String
    let issuedAt: String
    let expiresAt: String
}

/// Existing identity reads are always restore-only. A new identity is stored
/// first as a non-authoritative, membership-bound enrollment journal so a
/// challenge timeout or process restart reuses the same key and identifiers.
/// It becomes the canonical local identity only after Cloud accepts the
/// signed enrollment request and the matching request/device status is read back.
protocol DesktopDeviceEnrollmentIdentity: AsyncDesktopDeviceIdentity {
    func prepareEnrollmentIdentity(
        membershipId: String,
        mode: DeviceIdentityEnrollmentMode,
    ) async throws -> DeviceIdentityEnrollmentMaterial
    func enrollmentProofSigner(
        material: DeviceIdentityEnrollmentMaterial,
        membershipId: String,
    ) async throws -> any AsyncDeviceProofSigner
    func preparedEnrollmentChallenge(
        material: DeviceIdentityEnrollmentMaterial,
        membershipId: String,
        organizationId: String,
        workspaceId: String,
    ) async throws -> PreparedEnrollmentChallenge?
    func recordPreparedEnrollmentChallenge(
        _ challenge: PreparedEnrollmentChallenge,
        material: DeviceIdentityEnrollmentMaterial,
        membershipId: String,
    ) async throws
    func clearPreparedEnrollmentChallenge(
        material: DeviceIdentityEnrollmentMaterial,
        membershipId: String,
    ) async throws
    func commitPreparedEnrollmentIdentity(
        material: DeviceIdentityEnrollmentMaterial,
        membershipId: String,
    ) async throws
    func discardPreparedEnrollmentIdentity() async
}

private final class PreparedEnrollmentProofSigner: AsyncDeviceProofSigner, @unchecked Sendable {
    private let key: Curve25519.Signing.PrivateKey

    init(key: Curve25519.Signing.PrivateKey) {
        self.key = key
    }

    func publicKeyPEMAsync() async throws -> String {
        DeviceIdentityStore.publicKeyPEM(for: key)
    }

    func signAsync(_ data: Data) async throws -> String {
        try key.signature(for: data).base64URL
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

final class DeviceIdentityStore: DeviceProofSigner, AsyncDeviceProofSigner, DesktopDeviceEnrollmentIdentity, @unchecked Sendable {
    private let keychain: KeychainStore
    private let service = "com.planloop.desktop.device"
    private let account = "ed25519-signing-key-v1"
    private let deviceIdAccount = "device-id-v1"
    private let pendingEnrollmentAccount = "pending-enrollment-v1"
    private let pendingEnrollmentLock = NSLock()
    private var pendingEnrollment: PendingEnrollment?

    private struct PendingEnrollment: Codable, Equatable, Sendable {
        let formatVersion: Int
        let membershipId: String
        let material: DeviceIdentityEnrollmentMaterial
        let privateKeyData: Data
        var challenge: PreparedEnrollmentChallenge?
    }

    init(keychain: KeychainStore = KeychainStore()) {
        self.keychain = keychain
    }

    func privateKey() throws -> Curve25519.Signing.PrivateKey {
        try Self.signingKey(from: loadCompleteStoredIdentity().privateKeyData)
    }

    func publicKeyPEM() throws -> String {
        try Self.publicKeyPEM(for: privateKey())
    }

    func publicKeyPEMAsync() async throws -> String {
        let key = try await privateKeyAsync()
        return Self.publicKeyPEM(for: key)
    }

    fileprivate static func publicKeyPEM(for privateKey: Curve25519.Signing.PrivateKey) -> String {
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
        try Self.signingKey(from: try await loadCompleteStoredIdentityAsync().privateKeyData)
    }

    func deviceId() throws -> String {
        try loadCompleteStoredIdentity().deviceId
    }

    func deviceIdAsync() async throws -> String {
        try await loadCompleteStoredIdentityAsync().deviceId
    }

    func enrollmentIdempotencyKey(membershipId: String) throws -> String {
        let account = "enrollment-idempotency-\(membershipId)"
        _ = try loadCompleteStoredIdentity()
        return try Self.idempotencyValue(from: keychain.readData(service: service, account: account))
    }

    func enrollmentIdempotencyKeyAsync(membershipId: String) async throws -> String {
        let account = "enrollment-idempotency-\(membershipId)"
        _ = try await loadCompleteStoredIdentityAsync()
        return try Self.idempotencyValue(from: await keychain.readDataAsync(service: service, account: account))
    }

    func prepareEnrollmentIdentity(
        membershipId: String,
        mode: DeviceIdentityEnrollmentMode,
    ) async throws -> DeviceIdentityEnrollmentMaterial {
        let normalizedMembershipId = membershipId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedMembershipId.isEmpty else { throw DeviceIdentityStoreError.incompleteStoredIdentity }
        if let pending = pendingEnrollmentSnapshot() {
            guard pending.membershipId == normalizedMembershipId,
                  mode == .newEnrollment else {
                throw DeviceIdentityStoreError.incompleteStoredIdentity
            }
            return pending.material
        }

        let stored = try await readStoredIdentityAndEnrollmentKey(membershipId: normalizedMembershipId)
        let persistedPending = try await readPendingEnrollment()
        switch mode {
        case .restoreExisting(let expectedDeviceId):
            let identity = try Self.requireCompleteStoredIdentity(stored)
            let expected = expectedDeviceId.lowercased()
            guard identity.deviceId == expected else { throw DeviceIdentityStoreError.storedDeviceIdMismatch }
            let idempotencyKey = try Self.idempotencyValue(from: stored.idempotencyKey)
            if let persistedPending {
                guard persistedPending.membershipId == normalizedMembershipId,
                      Self.matches(persistedPending, identity: identity, idempotencyKey: idempotencyKey) else {
                    throw DeviceIdentityStoreError.incompleteStoredIdentity
                }
                try await removePendingEnrollment()
            }
            return DeviceIdentityEnrollmentMaterial(
                deviceId: identity.deviceId,
                idempotencyKey: idempotencyKey,
                origin: .existing,
            )
        case .newEnrollment:
            if let persistedPending {
                guard persistedPending.membershipId == normalizedMembershipId else {
                    throw DeviceIdentityStoreError.incompleteStoredIdentity
                }
                try Self.validate(persistedPending)
                if let privateKeyData = stored.privateKeyData,
                   let deviceIdData = stored.deviceIdData,
                   stored.idempotencyKey != nil {
                    let identity = try Self.requireCompleteStoredIdentity(StoredIdentityAndEnrollmentKey(
                        privateKeyData: privateKeyData,
                        deviceIdData: deviceIdData,
                        idempotencyKey: stored.idempotencyKey,
                    ))
                    let idempotencyKey = try Self.idempotencyValue(from: stored.idempotencyKey)
                    guard Self.matches(persistedPending, identity: identity, idempotencyKey: idempotencyKey) else {
                        throw DeviceIdentityStoreError.incompleteStoredIdentity
                    }
                    try await removePendingEnrollment()
                    return DeviceIdentityEnrollmentMaterial(
                        deviceId: identity.deviceId,
                        idempotencyKey: idempotencyKey,
                        origin: .existing,
                    )
                }
                // A crash or failed compensating cleanup can leave matching
                // canonical slots behind. They remain unusable to identity
                // readers until complete, but the journal lets the exact same
                // enrollment finish without overwriting or minting a second ID.
                try Self.validateCanonicalSlots(stored, pending: persistedPending)
                return try installPendingEnrollmentIfAbsent(persistedPending).material
            }

            if let identity = try Self.optionalCompleteStoredIdentity(stored) {
                let idempotencyKey = try Self.idempotencyValue(from: stored.idempotencyKey)
                return DeviceIdentityEnrollmentMaterial(
                    deviceId: identity.deviceId,
                    idempotencyKey: idempotencyKey,
                    origin: .existing,
                )
            }

            let key = Curve25519.Signing.PrivateKey()
            let deviceId = UUID().uuidString.lowercased()
            let idempotencyKey = UUID().uuidString.lowercased()
            let material = DeviceIdentityEnrollmentMaterial(
                deviceId: deviceId,
                idempotencyKey: idempotencyKey,
                origin: .pendingNew,
            )
            let candidate = PendingEnrollment(
                formatVersion: 1,
                membershipId: normalizedMembershipId,
                material: material,
                privateKeyData: key.rawRepresentation,
                challenge: nil,
            )
            let encoded = try Self.encode(candidate)
            do {
                try await keychain.addDataAsync(encoded, service: service, account: pendingEnrollmentAccount)
                return try installPendingEnrollmentIfAbsent(candidate).material
            } catch let addError {
                // A competing bootstrap may have created the single pending
                // journal first. Reuse it only when it is valid and belongs to
                // the same membership; never replace it with a second identity.
                do {
                    guard let existing = try await readPendingEnrollment(),
                          existing.membershipId == normalizedMembershipId else {
                        throw addError
                    }
                    return try installPendingEnrollmentIfAbsent(existing).material
                } catch {
                    throw addError
                }
            }
        }
    }

    func enrollmentProofSigner(
        material: DeviceIdentityEnrollmentMaterial,
        membershipId: String,
    ) async throws -> any AsyncDeviceProofSigner {
        let normalizedMembershipId = membershipId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalizedMembershipId.isEmpty else { throw DeviceIdentityStoreError.incompleteStoredIdentity }

        switch material.origin {
        case .pendingNew:
            let pending: PendingEnrollment?
            if let cached = pendingEnrollmentSnapshot() {
                pending = cached
            } else {
                pending = try await readPendingEnrollment()
            }
            guard let pending,
                  pending.membershipId == normalizedMembershipId,
                  pending.material == material else {
                throw DeviceIdentityStoreError.enrollmentIdentityNotPrepared
            }
            return PreparedEnrollmentProofSigner(key: try Self.signingKey(from: pending.privateKeyData))
        case .existing:
            let stored = try await readStoredIdentityAndEnrollmentKey(membershipId: normalizedMembershipId)
            let identity = try Self.requireCompleteStoredIdentity(stored)
            let idempotencyKey = try Self.idempotencyValue(from: stored.idempotencyKey)
            guard material.deviceId == identity.deviceId,
                  material.idempotencyKey == idempotencyKey else {
                throw DeviceIdentityStoreError.storedDeviceIdMismatch
            }
            return PreparedEnrollmentProofSigner(key: try Self.signingKey(from: identity.privateKeyData))
        }
    }

    func preparedEnrollmentChallenge(
        material: DeviceIdentityEnrollmentMaterial,
        membershipId: String,
        organizationId: String,
        workspaceId: String,
    ) async throws -> PreparedEnrollmentChallenge? {
        guard material.origin == .pendingNew else { return nil }
        let pending: PendingEnrollment?
        if let cached = pendingEnrollmentSnapshot() {
            pending = cached
        } else {
            pending = try await readPendingEnrollment()
        }
        guard let pending,
              pending.membershipId == membershipId,
              pending.material == material else {
            throw DeviceIdentityStoreError.enrollmentIdentityNotPrepared
        }
        guard let challenge = pending.challenge else { return nil }
        guard challenge.deviceId == material.deviceId,
              challenge.organizationId == organizationId,
              challenge.workspaceId == workspaceId else {
            throw DeviceIdentityStoreError.incompleteStoredIdentity
        }
        return challenge
    }

    func recordPreparedEnrollmentChallenge(
        _ challenge: PreparedEnrollmentChallenge,
        material: DeviceIdentityEnrollmentMaterial,
        membershipId: String,
    ) async throws {
        guard material.origin == .pendingNew,
              challenge.deviceId == material.deviceId,
              !challenge.challengeId.isEmpty,
              !challenge.nonce.isEmpty,
              !challenge.issuedAt.isEmpty,
              !challenge.expiresAt.isEmpty else {
            throw DeviceIdentityStoreError.incompleteStoredIdentity
        }
        let pending: PendingEnrollment?
        if let cached = pendingEnrollmentSnapshot() {
            pending = cached
        } else {
            pending = try await readPendingEnrollment()
        }
        guard let pending,
              pending.membershipId == membershipId,
              pending.material == material else {
            throw DeviceIdentityStoreError.enrollmentIdentityNotPrepared
        }
        if let existing = pending.challenge, existing != challenge {
            throw DeviceIdentityStoreError.incompleteStoredIdentity
        }
        var updated = pending
        updated.challenge = challenge
        try await savePendingEnrollment(updated)
    }

    func clearPreparedEnrollmentChallenge(
        material: DeviceIdentityEnrollmentMaterial,
        membershipId: String,
    ) async throws {
        guard material.origin == .pendingNew else {
            throw DeviceIdentityStoreError.enrollmentIdentityNotPrepared
        }
        let pending: PendingEnrollment?
        if let cached = pendingEnrollmentSnapshot() {
            pending = cached
        } else {
            pending = try await readPendingEnrollment()
        }
        guard let pending,
              pending.membershipId == membershipId,
              pending.material == material else {
            throw DeviceIdentityStoreError.enrollmentIdentityNotPrepared
        }
        guard pending.challenge != nil else { return }
        var updated = pending
        updated.challenge = nil
        try await savePendingEnrollment(updated)
    }

    func commitPreparedEnrollmentIdentity(
        material: DeviceIdentityEnrollmentMaterial,
        membershipId: String,
    ) async throws {
        guard let pending = pendingEnrollmentSnapshot() else {
            // A restart after canonical commit but before the Cloud enrollment
            // request retries the same existing identity. Commit is idempotent
            // only when the exact prepared device and membership match.
            let stored = try await readStoredIdentityAndEnrollmentKey(membershipId: membershipId)
            let identity = try Self.requireCompleteStoredIdentity(stored)
            let idempotencyKey = try Self.idempotencyValue(from: stored.idempotencyKey)
            guard material.origin == .existing,
                  material.deviceId == identity.deviceId,
                  material.idempotencyKey == idempotencyKey else {
                throw DeviceIdentityStoreError.enrollmentIdentityNotPrepared
            }
            return
        }
        guard pending.membershipId == membershipId,
              pending.material == material,
              material.origin == .pendingNew else {
            throw DeviceIdentityStoreError.enrollmentIdentityNotPrepared
        }
        guard try await readPendingEnrollment() == pending else {
            throw DeviceIdentityStoreError.incompleteStoredIdentity
        }
        let idempotencyAccount = "enrollment-idempotency-\(pending.membershipId)"
        var insertedAccounts: [String] = []
        do {
            let stored = try await readStoredIdentityAndEnrollmentKey(membershipId: pending.membershipId)
            try Self.validateCanonicalSlots(stored, pending: pending)

            if try await persistIfMissing(
                Data(pending.material.deviceId.utf8),
                service: service,
                account: deviceIdAccount,
                current: stored.deviceIdData,
            ) { insertedAccounts.append(deviceIdAccount) }
            try Task.checkCancellation()
            if try await persistIfMissing(
                Data(pending.material.idempotencyKey.utf8),
                service: service,
                account: idempotencyAccount,
                current: stored.idempotencyKey,
            ) { insertedAccounts.append(idempotencyAccount) }
            try Task.checkCancellation()
            // The signing key is the final insert and therefore the local
            // completeness marker: normal identity readers require both key
            // and Device ID. The recovery journal remains until all canonical
            // values have been committed.
            if try await persistIfMissing(
                pending.privateKeyData,
                service: service,
                account: account,
                current: stored.privateKeyData,
            ) { insertedAccounts.append(account) }
            try Task.checkCancellation()
        } catch {
            var rollbackSucceeded = true
            for insertedAccount in insertedAccounts.reversed() {
                do {
                    try await keychain.deleteDataAsync(service: service, account: insertedAccount)
                } catch {
                    rollbackSucceeded = false
                }
            }
            if !rollbackSucceeded { throw DeviceIdentityStoreError.enrollmentIdentityRollbackFailed }
            throw error
        }

        // At this point the complete canonical identity is committed. A
        // journal deletion failure must not roll that identity back or permit
        // another one to be minted; the next prepare call reconciles it.
        do {
            try await removePendingEnrollment()
            clearPendingEnrollment()
        } catch {
            throw DeviceIdentityStoreError.pendingEnrollmentCleanupFailed
        }
    }

    func discardPreparedEnrollmentIdentity() async {
        // The journal intentionally survives challenge timeouts, cancellation,
        // and process restart. Clearing only this cache cannot create a second
        // identity: the next attempt reloads the same membership-bound data.
        clearPendingEnrollment()
    }

    private struct StoredIdentityAndEnrollmentKey {
        let privateKeyData: Data?
        let deviceIdData: Data?
        let idempotencyKey: Data?
    }

    private struct CompleteStoredIdentity {
        let privateKeyData: Data
        let deviceId: String
    }

    private func readStoredIdentityAndEnrollmentKey(membershipId: String) async throws -> StoredIdentityAndEnrollmentKey {
        StoredIdentityAndEnrollmentKey(
            privateKeyData: try await keychain.readDataAsync(service: service, account: account),
            deviceIdData: try await keychain.readDataAsync(service: service, account: deviceIdAccount),
            idempotencyKey: try await keychain.readDataAsync(
                service: service,
                account: "enrollment-idempotency-\(membershipId)",
            ),
        )
    }

    private func readPendingEnrollment() async throws -> PendingEnrollment? {
        guard let data = try await keychain.readDataAsync(service: service, account: pendingEnrollmentAccount) else {
            return nil
        }
        guard let pending = try? JSONDecoder().decode(PendingEnrollment.self, from: data) else {
            throw DeviceIdentityStoreError.incompleteStoredIdentity
        }
        try Self.validate(pending)
        return pending
    }

    private func removePendingEnrollment() async throws {
        try await keychain.deleteDataAsync(service: service, account: pendingEnrollmentAccount)
    }

    private func savePendingEnrollment(_ pending: PendingEnrollment) async throws {
        try Self.validate(pending)
        try await keychain.saveDataAsync(
            try Self.encode(pending),
            service: service,
            account: pendingEnrollmentAccount,
        )
        pendingEnrollmentLock.withLock { pendingEnrollment = pending }
    }

    private func persistIfMissing(
        _ value: Data,
        service: String,
        account: String,
        current: Data?,
    ) async throws -> Bool {
        if let current {
            guard current == value else { throw DeviceIdentityStoreError.incompleteStoredIdentity }
            return false
        }
        try Task.checkCancellation()
        do {
            try await keychain.addDataAsync(value, service: service, account: account)
            return true
        } catch {
            // Another same-identity commit may have won the create-only race.
            // Read back and accept only the byte-identical value.
            guard let raced = try? await keychain.readDataAsync(service: service, account: account),
                  raced == value else {
                throw error
            }
            return false
        }
    }

    private func loadCompleteStoredIdentity() throws -> CompleteStoredIdentity {
        try Self.requireCompleteStoredIdentity(StoredIdentityAndEnrollmentKey(
            privateKeyData: try keychain.readData(service: service, account: account),
            deviceIdData: try keychain.readData(service: service, account: deviceIdAccount),
            idempotencyKey: nil,
        ))
    }

    private func loadCompleteStoredIdentityAsync() async throws -> CompleteStoredIdentity {
        try Self.requireCompleteStoredIdentity(StoredIdentityAndEnrollmentKey(
            privateKeyData: try await keychain.readDataAsync(service: service, account: account),
            deviceIdData: try await keychain.readDataAsync(service: service, account: deviceIdAccount),
            idempotencyKey: nil,
        ))
    }

    private static func optionalCompleteStoredIdentity(_ stored: StoredIdentityAndEnrollmentKey) throws -> CompleteStoredIdentity? {
        switch (stored.privateKeyData, stored.deviceIdData) {
        case (nil, nil):
            guard stored.idempotencyKey == nil else { throw DeviceIdentityStoreError.incompleteStoredIdentity }
            return nil
        case let (privateKeyData?, deviceIdData?):
            return try requireCompleteStoredIdentity(StoredIdentityAndEnrollmentKey(
                privateKeyData: privateKeyData,
                deviceIdData: deviceIdData,
                idempotencyKey: stored.idempotencyKey,
            ))
        default:
            throw DeviceIdentityStoreError.incompleteStoredIdentity
        }
    }

    private static func requireCompleteStoredIdentity(_ stored: StoredIdentityAndEnrollmentKey) throws -> CompleteStoredIdentity {
        guard let privateKeyData = stored.privateKeyData,
              let deviceIdData = stored.deviceIdData else {
            if stored.privateKeyData == nil && stored.deviceIdData == nil {
                throw DeviceIdentityStoreError.missingStoredIdentity
            }
            throw DeviceIdentityStoreError.incompleteStoredIdentity
        }
        guard let deviceId = String(data: deviceIdData, encoding: .utf8),
              UUID(uuidString: deviceId) != nil else {
            throw DeviceIdentityStoreError.invalidStoredDeviceId
        }
        _ = try signingKey(from: privateKeyData)
        return CompleteStoredIdentity(privateKeyData: privateKeyData, deviceId: deviceId.lowercased())
    }

    private static func signingKey(from data: Data) throws -> Curve25519.Signing.PrivateKey {
        guard let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: data) else {
            throw DeviceIdentityStoreError.invalidStoredKey
        }
        return key
    }

    private static func idempotencyValue(from data: Data?) throws -> String {
        guard let data,
              let value = String(data: data, encoding: .utf8),
              !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw DeviceIdentityStoreError.invalidStoredEnrollmentIdempotencyKey
        }
        return value
    }

    private static func validate(_ pending: PendingEnrollment) throws {
        guard pending.formatVersion == 1,
              !pending.membershipId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              UUID(uuidString: pending.material.deviceId) != nil,
              UUID(uuidString: pending.material.idempotencyKey) != nil,
              pending.material.origin == .pendingNew else {
            throw DeviceIdentityStoreError.incompleteStoredIdentity
        }
        if let challenge = pending.challenge {
            guard challenge.deviceId == pending.material.deviceId,
                  UUID(uuidString: challenge.organizationId) != nil,
                  UUID(uuidString: challenge.workspaceId) != nil,
                  !challenge.challengeId.isEmpty,
                  !challenge.nonce.isEmpty,
                  !challenge.issuedAt.isEmpty,
                  !challenge.expiresAt.isEmpty else {
                throw DeviceIdentityStoreError.incompleteStoredIdentity
            }
        }
        _ = try signingKey(from: pending.privateKeyData)
    }

    private static func encode(_ pending: PendingEnrollment) throws -> Data {
        try JSONEncoder().encode(pending)
    }

    private static func matches(
        _ pending: PendingEnrollment,
        identity: CompleteStoredIdentity,
        idempotencyKey: String,
    ) -> Bool {
        pending.material.deviceId == identity.deviceId &&
        pending.material.idempotencyKey == idempotencyKey &&
        pending.privateKeyData == identity.privateKeyData
    }

    private static func validateCanonicalSlots(
        _ stored: StoredIdentityAndEnrollmentKey,
        pending: PendingEnrollment,
    ) throws {
        let expectedDeviceId = Data(pending.material.deviceId.utf8)
        let expectedIdempotencyKey = Data(pending.material.idempotencyKey.utf8)
        for (actual, expected) in [
            (stored.deviceIdData, expectedDeviceId),
            (stored.idempotencyKey, expectedIdempotencyKey),
            (stored.privateKeyData, pending.privateKeyData),
        ] {
            if let actual, actual != expected {
                throw DeviceIdentityStoreError.incompleteStoredIdentity
            }
        }
    }

    private func pendingEnrollmentSnapshot() -> PendingEnrollment? {
        pendingEnrollmentLock.withLock { pendingEnrollment }
    }

    private func installPendingEnrollmentIfAbsent(_ value: PendingEnrollment) throws -> PendingEnrollment {
        try pendingEnrollmentLock.withLock {
            if let pendingEnrollment {
                guard pendingEnrollment.membershipId == value.membershipId else {
                    throw DeviceIdentityStoreError.incompleteStoredIdentity
                }
                return pendingEnrollment
            }
            pendingEnrollment = value
            return value
        }
    }

    private func clearPendingEnrollment() {
        pendingEnrollmentLock.withLock { pendingEnrollment = nil }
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
