import AppKit
import CoreGraphics
import Foundation

enum NativeDesktopVerifierFailure: Error {
    case bundleInvalid
    case launchFailed
    case targetIdentityMismatch
    case targetNotStable
    case legacyWindowPresent
    case windowListUnavailable

    var wireCode: String {
        switch self {
        case .bundleInvalid: return "BUNDLE_INVALID"
        case .launchFailed: return "LAUNCH_FAILED"
        case .targetIdentityMismatch: return "TARGET_IDENTITY_MISMATCH"
        case .targetNotStable: return "TARGET_NOT_STABLE"
        case .legacyWindowPresent: return "LEGACY_WINDOW_PRESENT"
        case .windowListUnavailable: return "WINDOW_LIST_UNAVAILABLE"
        }
    }
}

@MainActor
enum NativeDesktopVerifierEngine {
    private static let requiredStabilitySamples = NativeDesktopVerifierProtocol.requiredStabilitySamples
    private static let pollInterval: TimeInterval = 0.5
    private static let staleTerminationTimeout: TimeInterval = 5
    private static let forcedTerminationTimeout: TimeInterval = 3
    private static let launchTimeout: TimeInterval = 12
    private static let legacyWindowMinimumWidth: Double = 400
    private static let legacyWindowMinimumHeight: Double = 300

    static func verify(_ request: NativeDesktopVerifierProtocol.Request) throws -> NativeDesktopVerifierProtocol.Evidence {
        let requestedURL = URL(fileURLWithPath: request.exactBundlePath).standardizedFileURL.resolvingSymlinksInPath()
        let appPath = normalizedPath(requestedURL)
        guard appPath == request.exactBundlePath else { throw NativeDesktopVerifierFailure.bundleInvalid }

        let infoURL = requestedURL.appendingPathComponent("Contents/Info.plist")
        guard FileManager.default.fileExists(atPath: requestedURL.path),
              FileManager.default.fileExists(atPath: infoURL.path),
              let info = NSDictionary(contentsOf: infoURL) as? [String: Any],
              let bundleID = info["CFBundleIdentifier"] as? String,
              let executable = info["CFBundleExecutable"] as? String,
              !bundleID.isEmpty,
              !executable.isEmpty,
              bundleID == request.expectedBundleID else {
            throw NativeDesktopVerifierFailure.bundleInvalid
        }

        let executableURL = requestedURL.appendingPathComponent("Contents/MacOS/\(executable)")
        guard FileManager.default.isExecutableFile(atPath: executableURL.path) else {
            throw NativeDesktopVerifierFailure.bundleInvalid
        }

        let start = Date()
        let staleCount = try terminateStaleCandidates(bundleID: bundleID)

        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = false
        configuration.hides = false
        configuration.arguments = ["-ApplePersistenceIgnoreState", "YES"] + request.launchArguments

        var launchedApplication: NSRunningApplication?
        var launchError: Error?
        var launchCallbackCompleted = false
        NSWorkspace.shared.openApplication(at: requestedURL, configuration: configuration) { application, error in
            launchedApplication = application
            launchError = error
            launchCallbackCompleted = true
        }

        let callbackDeadline = Date().addingTimeInterval(launchTimeout)
        while !launchCallbackCompleted && Date() < callbackDeadline {
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
        }
        guard launchCallbackCompleted, launchError == nil else {
            throw NativeDesktopVerifierFailure.launchFailed
        }

        guard let target = launchedApplication ?? waitForTarget(
            bundleID: bundleID,
            appPath: appPath,
            timeout: launchTimeout,
        ) else {
            throw NativeDesktopVerifierFailure.launchFailed
        }
        guard target.bundleIdentifier == bundleID,
              let launchedBundleURL = target.bundleURL,
              normalizedPath(launchedBundleURL) == appPath else {
            throw NativeDesktopVerifierFailure.targetIdentityMismatch
        }

        let pid = target.processIdentifier
        guard pid > 0 else { throw NativeDesktopVerifierFailure.targetIdentityMismatch }

        var stableSamples = 0
        var observedAccessoryPolicy = false
        let stabilityDeadline = Date().addingTimeInterval(launchTimeout)
        while stableSamples < requiredStabilitySamples && Date() < stabilityDeadline {
            let liveCandidates = runningApplications(bundleID: bundleID)
            guard !target.isTerminated,
                  liveCandidates.count == 1,
                  let current = liveCandidates.first,
                  current.processIdentifier == pid,
                  let currentBundleURL = current.bundleURL,
                  normalizedPath(currentBundleURL) == appPath else {
                throw NativeDesktopVerifierFailure.targetNotStable
            }

            if current.activationPolicy == .accessory {
                observedAccessoryPolicy = true
                guard let legacyWindowPresent = hasLegacyMainWindow(for: pid) else {
                    throw NativeDesktopVerifierFailure.windowListUnavailable
                }
                guard !legacyWindowPresent else { throw NativeDesktopVerifierFailure.legacyWindowPresent }
                stableSamples += 1
            }

            if stableSamples < requiredStabilitySamples {
                RunLoop.current.run(until: Date(timeIntervalSinceNow: pollInterval))
            }
        }

        guard observedAccessoryPolicy, stableSamples == requiredStabilitySamples else {
            throw NativeDesktopVerifierFailure.targetNotStable
        }
        guard !target.isTerminated,
              let finalTarget = runningTarget(bundleID: bundleID, appPath: appPath),
              finalTarget.processIdentifier == pid,
              finalTarget.activationPolicy == .accessory else {
            throw NativeDesktopVerifierFailure.targetNotStable
        }
        guard let finalLegacyWindowPresent = hasLegacyMainWindow(for: pid) else {
            throw NativeDesktopVerifierFailure.windowListUnavailable
        }
        guard !finalLegacyWindowPresent else { throw NativeDesktopVerifierFailure.legacyWindowPresent }

        return NativeDesktopVerifierProtocol.Evidence(
            targetProcess: "PROVEN",
            exactBundlePath: appPath,
            targetBundleId: bundleID,
            pid: pid,
            processArchitecture: architectureName(target.executableArchitecture),
            processLiveness: "PROVEN",
            activationPolicy: "ACCESSORY",
            processStable: "PROVEN",
            crashLoop: "ABSENT",
            legacyMainWindowAbsent: "PROVEN",
            staleProcessesTerminated: staleCount,
            stabilitySamples: stableSamples,
            launchStarted: true,
            menuBarItemVisible: "NOT_PROVEN",
            menuBarPopover: "NOT_PROVEN",
            durationSeconds: Date().timeIntervalSince(start),
        )
    }

    private static func normalizedPath(_ url: URL) -> String {
        url.standardizedFileURL.resolvingSymlinksInPath().path
    }

    private static func architectureName(_ architecture: Int) -> String {
        switch architecture {
        case Int(NSBundleExecutableArchitectureARM64): return "arm64"
        case Int(NSBundleExecutableArchitectureI386): return "i386"
        case Int(NSBundleExecutableArchitectureX86_64): return "x86_64"
        case Int(NSBundleExecutableArchitecturePPC): return "ppc"
        case Int(NSBundleExecutableArchitecturePPC64): return "ppc64"
        default: return "unknown:\(architecture)"
        }
    }

    private static func runningApplications(bundleID: String) -> [NSRunningApplication] {
        NSWorkspace.shared.runningApplications.filter {
            $0.bundleIdentifier == bundleID && !$0.isTerminated
        }
    }

    private static func runningTarget(bundleID: String, appPath: String) -> NSRunningApplication? {
        runningApplications(bundleID: bundleID).first { application in
            guard let bundleURL = application.bundleURL else { return false }
            return normalizedPath(bundleURL) == appPath
        }
    }

    private static func waitForNoRunningApplications(bundleID: String, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if runningApplications(bundleID: bundleID).isEmpty { return true }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: pollInterval))
        }
        return runningApplications(bundleID: bundleID).isEmpty
    }

    private static func terminateStaleCandidates(bundleID: String) throws -> Int {
        let staleApplications = runningApplications(bundleID: bundleID)
        staleApplications.forEach { _ = $0.terminate() }
        if waitForNoRunningApplications(bundleID: bundleID, timeout: staleTerminationTimeout) {
            return staleApplications.count
        }

        runningApplications(bundleID: bundleID).forEach { _ = $0.forceTerminate() }
        guard waitForNoRunningApplications(bundleID: bundleID, timeout: forcedTerminationTimeout) else {
            throw NativeDesktopVerifierFailure.targetNotStable
        }
        return staleApplications.count
    }

    private static func waitForTarget(
        bundleID: String,
        appPath: String,
        timeout: TimeInterval,
    ) -> NSRunningApplication? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            let candidates = runningApplications(bundleID: bundleID)
            if candidates.count == 1,
               let candidate = candidates.first,
               let bundleURL = candidate.bundleURL,
               normalizedPath(bundleURL) == appPath {
                return candidate
            }
            if candidates.count > 1 { return nil }
            RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
        }
        return nil
    }

    private static func hasLegacyMainWindow(for pid: Int32) -> Bool? {
        guard let windows = CGWindowListCopyWindowInfo(.optionAll, kCGNullWindowID) as? [[String: Any]] else {
            return nil
        }

        return windows.contains { info in
            guard let ownerPID = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
                  ownerPID == pid,
                  let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue,
                  layer == 0,
                  let boundsDictionary = info[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: boundsDictionary),
                  !bounds.isNull,
                  !bounds.isEmpty else {
                return false
            }
            return Double(bounds.width) >= legacyWindowMinimumWidth
                && Double(bounds.height) >= legacyWindowMinimumHeight
        }
    }
}
