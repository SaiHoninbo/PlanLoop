import CryptoKit
import Foundation
import CoreFoundation

enum ProductVerifierRuntimeRegistryV1Error: Error, Equatable {
    case artifactAuthorityUnavailable
    case invalidManifest
    case artifactPathRejected
    case dependencyManifestIdentityMismatch
}

struct ProductVerifierDependencyV1: Equatable, Sendable {
    let url: URL
    let sha256: String
}

/// Packaging-owned identity. Manifest v2 pins the complete direct-kernel boot
/// chain and private dylib set. Neither a Goal nor a host PATH selects code.
struct ProductVerifierRuntimeRegistryV1: Sendable {
    static let manifestRelativePath = "verifier-runtime-manifest.json"
    static let dependencyManifestRelativePath = "verifier/qemu-dependency-manifest.json"
    // Code uses standard macOS nested-code locations; data remains in Runtime.
    static let qemuRelativePath = "Helpers/PlanLoopVerifier/qemu-system-aarch64"
    static let libraryRelativePath = "Frameworks/PlanLoopVerifier"
    static let kernelRelativePath = "verifier/guest/vmlinuz-virt"
    static let initrdRelativePath = "verifier/guest/initramfs.cpio.gz"
    static let runtimeProfile = "qemu-virt-direct-kernel-readonly-candidate-v2"

    private let verifier: RegisteredVerifierV1

    static func load(bundle: Bundle = .main) throws -> Self {
        let locator = BundleRuntimeLocator(bundle: bundle)
        guard let data = locator.readRuntimeResource(relativePath: manifestRelativePath, maximumBytes: 8_192) else {
            throw ProductVerifierRuntimeRegistryV1Error.artifactAuthorityUnavailable
        }
        guard let manifest = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              Set(manifest.keys) == Set([
                  "schemaVersion", "verifierId", "verifierVersion", "verifierPolicyVersion", "runtimeProfile",
                  "qemuExecutableSha256", "qemuDependencyManifestSha256", "guestKernelSha256", "guestInitrdSha256",
              ]), isInteger(manifest["schemaVersion"], equalTo: 2),
              manifest["verifierId"] as? String == RegisteredVerifierV1.qemuReadonlyCandidateId,
              manifest["verifierVersion"] as? String == RegisteredVerifierV1.version,
              manifest["verifierPolicyVersion"] as? String == RegisteredVerifierV1.policyVersion,
              manifest["runtimeProfile"] as? String == runtimeProfile,
              let qemuDigest = manifest["qemuExecutableSha256"] as? String,
              let dependencyDigest = manifest["qemuDependencyManifestSha256"] as? String,
              let kernelDigest = manifest["guestKernelSha256"] as? String,
              let initrdDigest = manifest["guestInitrdSha256"] as? String,
              [qemuDigest, dependencyDigest, kernelDigest, initrdDigest].allSatisfy(isDigest),
              let root = locator.runtimeDirectory?.resolvingSymlinksInPath().standardizedFileURL else {
            throw ProductVerifierRuntimeRegistryV1Error.invalidManifest
        }
        let contents = root.deletingLastPathComponent().deletingLastPathComponent()
        let qemu = contents.appendingPathComponent(qemuRelativePath)
        let kernel = root.appendingPathComponent(kernelRelativePath)
        let initrd = root.appendingPathComponent(initrdRelativePath)
        for url in [qemu, kernel, initrd] { try requireRegularCanonicalFile(url) }
        guard FileManager.default.isExecutableFile(atPath: qemu.path) else {
            throw ProductVerifierRuntimeRegistryV1Error.artifactPathRejected
        }
        guard let dependencyBytes = locator.readRuntimeResource(relativePath: dependencyManifestRelativePath, maximumBytes: 65_536) else {
            throw ProductVerifierRuntimeRegistryV1Error.artifactAuthorityUnavailable
        }
        guard sha256(dependencyBytes) == dependencyDigest else {
            throw ProductVerifierRuntimeRegistryV1Error.dependencyManifestIdentityMismatch
        }
        guard let dependencyManifest = (try? JSONSerialization.jsonObject(with: dependencyBytes)) as? [String: Any],
              Set(dependencyManifest.keys) == Set(["schemaVersion", "libraries"]),
              isInteger(dependencyManifest["schemaVersion"], equalTo: 1),
              let libraries = dependencyManifest["libraries"] as? [[String: Any]], libraries.count <= 128 else {
            throw ProductVerifierRuntimeRegistryV1Error.invalidManifest
        }
        let libraryRoot = contents.appendingPathComponent(libraryRelativePath)
        guard libraryRoot.resolvingSymlinksInPath().standardizedFileURL.path == libraryRoot.path,
              (try? FileManager.default.attributesOfItem(atPath: libraryRoot.path)[.type] as? FileAttributeType) == .typeDirectory else {
            throw ProductVerifierRuntimeRegistryV1Error.artifactPathRejected
        }
        var names = Set<String>()
        var dependencies: [ProductVerifierDependencyV1] = []
        for library in libraries {
            guard Set(library.keys) == Set(["name", "sha256"]),
                  let name = library["name"] as? String,
                  name.range(of: "^[A-Za-z0-9][A-Za-z0-9._+-]{0,180}\\.dylib$", options: .regularExpression) != nil,
                  names.insert(name).inserted,
                  let digest = library["sha256"] as? String, isDigest(digest) else {
                throw ProductVerifierRuntimeRegistryV1Error.invalidManifest
            }
            let url = libraryRoot.appendingPathComponent(name)
            try requireRegularCanonicalFile(url)
            dependencies.append(ProductVerifierDependencyV1(url: url, sha256: digest))
        }
        guard Set(try FileManager.default.contentsOfDirectory(atPath: libraryRoot.path)) == names else {
            throw ProductVerifierRuntimeRegistryV1Error.artifactPathRejected
        }
        return Self(verifier: RegisteredVerifierV1(
            verifierId: RegisteredVerifierV1.qemuReadonlyCandidateId,
            verifierVersion: RegisteredVerifierV1.version,
            verifierPolicyVersion: RegisteredVerifierV1.policyVersion,
            qemuExecutableURL: qemu, qemuExecutableSha256: qemuDigest,
            qemuDependencyManifestSha256: dependencyDigest, qemuDependencies: dependencies,
            guestKernelURL: kernel, guestKernelSha256: kernelDigest,
            guestInitrdURL: initrd, guestInitrdSha256: initrdDigest, timeout: 0,
        ))
    }

    func resolve(timeout: TimeInterval) -> RegisteredVerifierV1 {
        RegisteredVerifierV1(
            verifierId: verifier.verifierId, verifierVersion: verifier.verifierVersion, verifierPolicyVersion: verifier.verifierPolicyVersion,
            qemuExecutableURL: verifier.qemuExecutableURL, qemuExecutableSha256: verifier.qemuExecutableSha256,
            qemuDependencyManifestSha256: verifier.qemuDependencyManifestSha256, qemuDependencies: verifier.qemuDependencies,
            guestKernelURL: verifier.guestKernelURL, guestKernelSha256: verifier.guestKernelSha256,
            guestInitrdURL: verifier.guestInitrdURL, guestInitrdSha256: verifier.guestInitrdSha256, timeout: timeout,
        )
    }

    private static func requireRegularCanonicalFile(_ url: URL) throws {
        guard !url.path.contains(","), !url.path.contains("\n"), !url.path.contains("\r"),
              url.resolvingSymlinksInPath().standardizedFileURL.path == url.path,
              (try? FileManager.default.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType) == .typeRegular else {
            throw ProductVerifierRuntimeRegistryV1Error.artifactPathRejected
        }
    }
    private static func isInteger(_ value: Any?, equalTo expected: Int) -> Bool {
        guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else { return false }
        return value.doubleValue == Double(expected)
    }
    private static func isDigest(_ value: String) -> Bool { value.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil }
    private static func sha256(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
}
