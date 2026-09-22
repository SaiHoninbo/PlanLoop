import AppKit
import CoreGraphics
import Foundation

private struct VerificationEvidence: Encodable {
    let targetApp: String
    let targetBundleId: String
    let pid: Int32?
    let processArchitecture: String?
    let processLiveness: Bool
    let windowOwnerPid: Int32?
    let windowLayer: Int?
    let windowBounds: [String: Double]?
    let nativeWindowPresent: Bool
    let startupStable: Bool
    let crashLoop: Bool
    let launchStarted: Bool
    let durationSeconds: Double
    let error: String?
}

private struct VerificationFailure: Error, CustomStringConvertible {
    let message: String

    var description: String { message }
}

private let requiredPolls = 6
private let pollIntervalNanos: UInt64 = 500_000_000
private let launchTimeoutNanos: UInt64 = 8_000_000_000

private func fail(_ message: String) -> Never {
    fputs("NATIVE_DESKTOP_VERIFIER_FAILURE: \(message)\n", stderr)
    exit(1)
}

private func normalizedPath(_ url: URL) -> String {
    url.standardizedFileURL.resolvingSymlinksInPath().path
}

private func architectureName(_ architecture: Int) -> String {
    switch architecture {
    case Int(NSBundleExecutableArchitectureARM64): return "arm64"
    case Int(NSBundleExecutableArchitectureI386): return "i386"
    case Int(NSBundleExecutableArchitectureX86_64): return "x86_64"
    case Int(NSBundleExecutableArchitecturePPC): return "ppc"
    case Int(NSBundleExecutableArchitecturePPC64): return "ppc64"
    default: return "unknown:\(architecture)"
    }
}

private func makeBounds(_ value: Any?) -> [String: Double]? {
    guard let dictionary = value as? NSDictionary,
          let rect = CGRect(dictionaryRepresentation: dictionary) else { return nil }
    guard !rect.isNull, !rect.isEmpty else { return nil }
    return [
        "x": Double(rect.origin.x),
        "y": Double(rect.origin.y),
        "width": Double(rect.size.width),
        "height": Double(rect.size.height),
    ]
}

private func nativeWindow(for pid: Int32) -> (layer: Int, bounds: [String: Double])? {
    guard let raw = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }
    for info in raw {
        guard let ownerPid = info[kCGWindowOwnerPID as String] as? NSNumber,
              ownerPid.int32Value == pid,
              let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue,
              layer == 0,
              let bounds = makeBounds(info[kCGWindowBounds as String]),
              (bounds["width"] ?? 0) > 0,
              (bounds["height"] ?? 0) > 0,
              (bounds["width"] ?? 0) >= 400,
              (bounds["height"] ?? 0) >= 300 else {
            continue
        }
        return (layer: layer, bounds: bounds)
    }
    return nil
}

private func runningTarget(bundleId: String, appPath: String) -> NSRunningApplication? {
    NSWorkspace.shared.runningApplications.first { application in
        guard application.bundleIdentifier == bundleId,
              let bundleURL = application.bundleURL else { return false }
        return normalizedPath(bundleURL) == appPath
    }
}

private func waitForTarget(bundleId: String, appPath: String, deadline: UInt64) -> NSRunningApplication? {
    while DispatchTime.now().uptimeNanoseconds < deadline {
        if let application = runningTarget(bundleId: bundleId, appPath: appPath) {
            return application
        }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
    }
    return runningTarget(bundleId: bundleId, appPath: appPath)
}

private func encode(_ evidence: VerificationEvidence) {
    do {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        print(String(decoding: try encoder.encode(evidence), as: UTF8.self))
    } catch {
        fail("unable to encode evidence: \(error)")
    }
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count == 1 else {
    fail("usage: native_desktop_verifier.swift <PlanLoop Desktop.app>")
}

let appURL = URL(fileURLWithPath: arguments[0]).standardizedFileURL.resolvingSymlinksInPath()
let appPath = normalizedPath(appURL)
let infoURL = appURL.appendingPathComponent("Contents/Info.plist")
guard FileManager.default.fileExists(atPath: appURL.path),
      FileManager.default.fileExists(atPath: infoURL.path),
      let info = NSDictionary(contentsOf: infoURL) as? [String: Any],
      let bundleId = info["CFBundleIdentifier"] as? String,
      let executable = info["CFBundleExecutable"] as? String,
      !bundleId.isEmpty,
      !executable.isEmpty else {
    fail("candidate app bundle or Info.plist is invalid")
}

let start = Date()
let launchDeadline = DispatchTime.now().uptimeNanoseconds + launchTimeoutNanos
var application = runningTarget(bundleId: bundleId, appPath: appPath)
var launchStarted = false

if application == nil {
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = true
    configuration.hides = false
    // Keep this verifier independent from stale AppKit window-restoration
    // state.  This is a native launch argument for the disposable candidate;
    // it does not mutate the user's persisted preferences or product code.
    configuration.arguments = ["-ApplePersistenceIgnoreState", "YES"]
    var launchError: Error?
    var launchCallbackCompleted = false
    NSWorkspace.shared.openApplication(at: appURL, configuration: configuration) { launched, error in
        application = launched
        launchError = error
        launchStarted = true
        launchCallbackCompleted = true
    }
    while !launchCallbackCompleted && DispatchTime.now().uptimeNanoseconds < launchDeadline {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
    }
    if let launchError {
        fail("native launch failed: \(launchError.localizedDescription)")
    }
    if application == nil {
        application = waitForTarget(bundleId: bundleId, appPath: appPath, deadline: launchDeadline)
    }
} else {
    launchStarted = false
}

guard let target = application ?? waitForTarget(bundleId: bundleId, appPath: appPath, deadline: launchDeadline) else {
    fail("native target process did not appear for bundle \(bundleId)")
}

let pid = target.processIdentifier
guard pid > 0 else { fail("target process identifier is invalid") }

// Ask the already-launched native app to present all of its application
// windows. This is AppKit activation, not a shell/browser fallback.
_ = target.activate(options: [.activateAllWindows])

var stableSamples = 0
var firstWindow: (layer: Int, bounds: [String: Double])?
var lastWindow: (layer: Int, bounds: [String: Double])?
// Allow the app's native scene/window creation to complete before beginning
// the consecutive stability window. A launch that is healthy but takes a few
// seconds to construct SwiftUI state must not fail because of early samples
// taken before any window exists.
while stableSamples == 0 && DispatchTime.now().uptimeNanoseconds < launchDeadline {
    guard !target.isTerminated,
          let current = runningTarget(bundleId: bundleId, appPath: appPath),
          current.processIdentifier == pid else {
        let evidence = VerificationEvidence(
            targetApp: appPath,
            targetBundleId: bundleId,
            pid: pid,
            processArchitecture: architectureName(target.executableArchitecture),
            processLiveness: false,
            windowOwnerPid: nil,
            windowLayer: nil,
            windowBounds: nil,
            nativeWindowPresent: false,
            startupStable: false,
            crashLoop: true,
            launchStarted: launchStarted,
            durationSeconds: Date().timeIntervalSince(start),
            error: "target process terminated or was replaced during stability window",
        )
        encode(evidence)
        exit(1)
    }
    if let window = nativeWindow(for: pid) {
        firstWindow = firstWindow ?? window
        lastWindow = window
        stableSamples += 1
    }
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.5))
}

while stableSamples > 0 && stableSamples < requiredPolls {
    guard !target.isTerminated,
          let current = runningTarget(bundleId: bundleId, appPath: appPath),
          current.processIdentifier == pid else {
        let evidence = VerificationEvidence(
            targetApp: appPath,
            targetBundleId: bundleId,
            pid: pid,
            processArchitecture: architectureName(target.executableArchitecture),
            processLiveness: false,
            windowOwnerPid: nil,
            windowLayer: nil,
            windowBounds: nil,
            nativeWindowPresent: false,
            startupStable: false,
            crashLoop: true,
            launchStarted: launchStarted,
            durationSeconds: Date().timeIntervalSince(start),
            error: "target process terminated or was replaced during stability window",
        )
        encode(evidence)
        exit(1)
    }
    guard let window = nativeWindow(for: pid) else {
        let evidence = VerificationEvidence(
            targetApp: appPath,
            targetBundleId: bundleId,
            pid: pid,
            processArchitecture: architectureName(target.executableArchitecture),
            processLiveness: !target.isTerminated,
            windowOwnerPid: lastWindow == nil ? nil : pid,
            windowLayer: lastWindow?.layer,
            windowBounds: lastWindow?.bounds,
            nativeWindowPresent: lastWindow != nil,
            startupStable: false,
            crashLoop: target.isTerminated,
            launchStarted: launchStarted,
            durationSeconds: Date().timeIntervalSince(start),
            error: "native main window disappeared during stability window",
        )
        encode(evidence)
        exit(1)
    }
    lastWindow = window
    stableSamples += 1
    RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.5))
}

guard let window = lastWindow, stableSamples == requiredPolls else {
    let evidence = VerificationEvidence(
        targetApp: appPath,
        targetBundleId: bundleId,
        pid: pid,
        processArchitecture: architectureName(target.executableArchitecture),
        processLiveness: !target.isTerminated,
        windowOwnerPid: lastWindow == nil ? nil : pid,
        windowLayer: lastWindow?.layer,
        windowBounds: lastWindow?.bounds,
        nativeWindowPresent: lastWindow != nil,
        startupStable: false,
        crashLoop: target.isTerminated,
        launchStarted: launchStarted,
        durationSeconds: Date().timeIntervalSince(start),
        error: "a normal native window was not observed for every stability sample",
    )
    encode(evidence)
    exit(1)
}

private let evidence = VerificationEvidence(
    targetApp: appPath,
    targetBundleId: bundleId,
    pid: pid,
    processArchitecture: architectureName(target.executableArchitecture),
    processLiveness: !target.isTerminated,
    windowOwnerPid: pid,
    windowLayer: window.layer,
    windowBounds: window.bounds,
    nativeWindowPresent: true,
    startupStable: true,
    crashLoop: false,
    launchStarted: launchStarted,
    durationSeconds: Date().timeIntervalSince(start),
    error: nil,
)
encode(evidence)
