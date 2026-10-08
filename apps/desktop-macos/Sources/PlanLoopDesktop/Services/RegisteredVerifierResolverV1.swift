import Foundation

struct RegisteredVerifierV1: Equatable, Sendable {
    let verifierId: String
    let verifierVersion: String
    let verifierPolicyVersion: String
    let qemuExecutableURL: URL
    let qemuExecutableSha256: String
    let qemuDependencyManifestSha256: String
    let qemuDependencies: [ProductVerifierDependencyV1]
    let guestKernelURL: URL
    let guestKernelSha256: String
    let guestInitrdURL: URL
    let guestInitrdSha256: String
    let timeout: TimeInterval

    static let qemuReadonlyCandidateId = "planloop.qemu.readonly.candidate.v1"
    static let version = "1.1.0"
    static let policyVersion = "readonly-candidate-v2"
}

enum RegisteredVerifierResolverV1Error: Error, Equatable {
    case unsupportedVerifier
    case freeFormCommandForbidden
    case invalidParameters
    case invalidExpectedResult
}

/// Goal selects WHAT to verify; the packaging-owned registry selects the
/// implementation. Runtime identities supplied by a Goal are rejected.
enum RegisteredVerifierResolverV1 {
    private static let parameterKeys: Set<String> = ["timeoutMs"]

    static func resolve(_ contract: GoalVerificationContract, registry: ProductVerifierRuntimeRegistryV1) throws -> RegisteredVerifierV1 {
        guard contract.verifierId == RegisteredVerifierV1.qemuReadonlyCandidateId,
              contract.verifierVersion == RegisteredVerifierV1.version,
              contract.verifierPolicyVersion == RegisteredVerifierV1.policyVersion else {
            throw RegisteredVerifierResolverV1Error.unsupportedVerifier
        }
        guard contract.freeFormCommand == false else {
            throw RegisteredVerifierResolverV1Error.freeFormCommandForbidden
        }
        guard Set(contract.typedParameters.keys) == parameterKeys else {
            throw RegisteredVerifierResolverV1Error.invalidParameters
        }
        guard case let .number(timeoutMs) = contract.typedParameters["timeoutMs"],
              timeoutMs.isFinite, timeoutMs >= 100, timeoutMs <= 300_000,
              timeoutMs.rounded() == timeoutMs else {
            throw RegisteredVerifierResolverV1Error.invalidParameters
        }
        guard contract.expectedResult.count == 1,
              case let .string(expectedStatus) = contract.expectedResult["status"],
              expectedStatus == "PASS" else {
            throw RegisteredVerifierResolverV1Error.invalidExpectedResult
        }
        return registry.resolve(timeout: timeoutMs / 1_000)
    }
}
