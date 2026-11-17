import Foundation

/// A process-scoped diagnostic mode for the M2-C authenticated read-only
/// runtime check. It is opt-in on the local app command line and never stored
/// in Desktop configuration or Cloud authority.
enum DesktopRuntimeLaunchMode: Equatable, Sendable {
    case standard
    case m2cIdentityValidationNoWriter

    static let m2cIdentityValidationArgument = "--m2c-identity-validation-no-writer"

    static func from(arguments: [String]) -> Self {
        arguments.contains(m2cIdentityValidationArgument)
            ? .m2cIdentityValidationNoWriter
            : .standard
    }

    var allowsUnavailableManagedTransportBootstrapForExistingTunnel: Bool {
        self == .m2cIdentityValidationNoWriter
    }

    var suppressesCompanion: Bool {
        self == .m2cIdentityValidationNoWriter
    }

    var allowsWriterPolling: Bool {
        self == .standard
    }

    var allowsRepositoryRebind: Bool {
        self == .standard
    }
}
