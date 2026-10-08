import CryptoKit
import Foundation
@testable import PlanLoopDesktop

struct ProductVerifierRuntimeRegistryFixture {
    let bundle: Bundle
    let contentsRoot: URL
    let runtimeRoot: URL
    let manifestURL: URL

    init(parent: URL, qemu: Data = Data("qemu".utf8), guest: Data = Data("initrd".utf8), qemuDigest: String? = nil, guestDigest: String? = nil, libraries: [String: Data] = [:]) throws {
        let app = parent.appendingPathComponent("VerifierFixture-\(UUID().uuidString).app")
        contentsRoot = app.appendingPathComponent("Contents")
        runtimeRoot = contentsRoot.appendingPathComponent("Resources/Runtime")
        try FileManager.default.createDirectory(at: runtimeRoot, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: contentsRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.libraryRelativePath), withIntermediateDirectories: true)
        let plist: [String: Any] = ["CFBundleIdentifier": "com.planloop.verifier.fixture", "CFBundlePackageType": "APPL", "CFBundleVersion": "1"]
        try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0).write(to: contentsRoot.appendingPathComponent("Info.plist"))
        for (url, bytes, mode) in [
            (contentsRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.qemuRelativePath), qemu, 0o700),
            (runtimeRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.kernelRelativePath), Data("kernel".utf8), 0o600),
            (runtimeRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.initrdRelativePath), guest, 0o600),
        ] {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try bytes.write(to: url)
            try FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: url.path)
        }
        var libraryRows: [[String: String]] = []
        for name in libraries.keys.sorted() {
            let bytes = libraries[name]!
            try bytes.write(to: contentsRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.libraryRelativePath).appendingPathComponent(name))
            libraryRows.append(["name": name, "sha256": Self.sha256(bytes)])
        }
        let dependencies = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "libraries": libraryRows], options: [.sortedKeys])
        try dependencies.write(to: runtimeRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.dependencyManifestRelativePath))
        manifestURL = runtimeRoot.appendingPathComponent(ProductVerifierRuntimeRegistryV1.manifestRelativePath)
        let manifest: [String: Any] = [
            "schemaVersion": 2,
            "verifierId": RegisteredVerifierV1.qemuReadonlyCandidateId,
            "verifierVersion": RegisteredVerifierV1.version,
            "verifierPolicyVersion": RegisteredVerifierV1.policyVersion,
            "runtimeProfile": ProductVerifierRuntimeRegistryV1.runtimeProfile,
            "qemuExecutableSha256": qemuDigest ?? Self.sha256(qemu),
            "qemuDependencyManifestSha256": Self.sha256(dependencies),
            "guestKernelSha256": Self.sha256(Data("kernel".utf8)),
            "guestInitrdSha256": guestDigest ?? Self.sha256(guest),
        ]
        try JSONSerialization.data(withJSONObject: manifest).write(to: manifestURL)
        guard let bundle = Bundle(url: app) else { throw ProductVerifierRuntimeRegistryV1Error.artifactAuthorityUnavailable }
        self.bundle = bundle
    }

    func load() throws -> ProductVerifierRuntimeRegistryV1 { try .load(bundle: bundle) }
    private static func sha256(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
}
