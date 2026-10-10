import AppKit
import CoreGraphics
import CryptoKit
import Foundation

private struct VerificationEvidence: Encodable {
    let targetApp: String
    let targetBundleId: String
    let pid: Int32?
    let processArchitecture: String?
    let processLiveness: Bool
    let startupStable: Bool
    let crashLoop: Bool
    let launchStarted: Bool
    let expectedSourceCommit: String
    let expectedSourceTree: String
    let runtimeManifestSourceCommit: String
    let runtimeManifestSourceTree: String
    let infoPlistSHA256: String
    let executableSHA256: String
    let lsUIElement: Bool
    let nativeWindowPresent: Bool
    let legacyMainWorkspacePresent: Bool
    let windowOwnerPid: Int32?
    let windowLayer: Int?
    let windowBounds: [String: Double]?
    let durationSeconds: Double
    let error: String?
}

private let requiredPolls = 6
private let pollInterval: TimeInterval = 0.5

private func fail(_ message: String) -> Never {
    fputs("NATIVE_DESKTOP_VERIFIER_FAILURE: \(message)\n", stderr)
    exit(1)
}

private func normalizedPath(_ url: URL) -> String {
    url.standardizedFileURL.resolvingSymlinksInPath().path
}

private func sha256(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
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

private func largeNormalWindow(for pid: Int32) -> (layer: Int, bounds: [String: Double])? {
    guard let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }
    for window in windows {
        guard let owner = window[kCGWindowOwnerPID as String] as? NSNumber,
              owner.int32Value == pid,
              let layer = (window[kCGWindowLayer as String] as? NSNumber)?.intValue,
              layer == 0,
              let rectValue = window[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: rectValue),
              !rect.isNull, !rect.isEmpty,
              rect.width >= 400, rect.height >= 300 else { continue }
        return (layer, ["x": rect.origin.x, "y": rect.origin.y, "width": rect.width, "height": rect.height])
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

private func emit(
    appPath: String,
    bundleId: String,
    target: NSRunningApplication,
    expectedCommit: String,
    expectedTree: String,
    infoHash: String,
    executableHash: String,
    launchStarted: Bool,
    stable: Bool,
    crashLoop: Bool,
    window: (layer: Int, bounds: [String: Double])?,
    duration: TimeInterval,
    error: String?,
) {
    let evidence = VerificationEvidence(
        targetApp: appPath,
        targetBundleId: bundleId,
        pid: target.processIdentifier,
        processArchitecture: architectureName(target.executableArchitecture),
        processLiveness: !target.isTerminated,
        startupStable: stable,
        crashLoop: crashLoop,
        launchStarted: launchStarted,
        expectedSourceCommit: expectedCommit,
        expectedSourceTree: expectedTree,
        runtimeManifestSourceCommit: expectedCommit,
        runtimeManifestSourceTree: expectedTree,
        infoPlistSHA256: infoHash,
        executableSHA256: executableHash,
        lsUIElement: true,
        nativeWindowPresent: window != nil,
        legacyMainWorkspacePresent: window != nil,
        windowOwnerPid: window == nil ? nil : target.processIdentifier,
        windowLayer: window?.layer,
        windowBounds: window?.bounds,
        durationSeconds: duration,
        error: error,
    )
    do {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        print(String(decoding: try encoder.encode(evidence), as: UTF8.self))
    } catch {
        fail("unable to encode evidence: \(error)")
    }
}

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count == 3 else {
    fail("usage: native_desktop_verifier.swift <PlanLoop Desktop.app> <expected-source-commit> <expected-source-tree>")
}
let appURL = URL(fileURLWithPath: arguments[0]).standardizedFileURL.resolvingSymlinksInPath()
let appPath = normalizedPath(appURL)
let expectedCommit = arguments[1]
let expectedTree = arguments[2]
guard expectedCommit.range(of: "^[a-f0-9]{40}$", options: .regularExpression) != nil,
      expectedTree.range(of: "^[a-f0-9]{40}$", options: .regularExpression) != nil else {
    fail("expected candidate commit and tree must be full Git object IDs")
}

let infoURL = appURL.appendingPathComponent("Contents/Info.plist")
let manifestURL = appURL.appendingPathComponent("Contents/Resources/Runtime/runtime-manifest.json")
guard FileManager.default.fileExists(atPath: appURL.path),
      let infoData = try? Data(contentsOf: infoURL),
      let info = (try? PropertyListSerialization.propertyList(from: infoData, format: nil)) as? [String: Any],
      let bundleId = info["CFBundleIdentifier"] as? String,
      let executable = info["CFBundleExecutable"] as? String,
      (info["LSUIElement"] as? Bool) == true,
      bundleId == "com.planloop.desktop",
      let manifestData = try? Data(contentsOf: manifestURL),
      let manifest = (try? JSONSerialization.jsonObject(with: manifestData)) as? [String: Any],
      let desktop = manifest["desktop"] as? [String: String],
      desktop["source_commit"] == expectedCommit,
      desktop["source_tree"] == expectedTree else {
    fail("candidate package identity, LSUIElement, or runtime-manifest commit/tree does not match")
}
let executableURL = appURL.appendingPathComponent("Contents/MacOS/\(executable)")
guard let executableData = try? Data(contentsOf: executableURL) else {
    fail("candidate executable is missing or unreadable")
}
let infoHash = sha256(infoData)
let executableHash = sha256(executableData)

let startedAt = Date()
let bundleIdValue = bundleId
var target = runningTarget(bundleId: bundleId, appPath: appPath)
var launchStarted = false
if target == nil {
    let configuration = NSWorkspace.OpenConfiguration()
    configuration.activates = false
    configuration.hides = false
    var launchError: Error?
    var callbackFinished = false
    NSWorkspace.shared.openApplication(at: appURL, configuration: configuration) { launched, error in
        target = launched
        launchError = error
        launchStarted = true
        callbackFinished = true
    }
    let deadline = Date().addingTimeInterval(8)
    while !callbackFinished && Date() < deadline {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
    }
    if let launchError { fail("native launch failed: \(launchError.localizedDescription)") }
}
if target == nil {
    let deadline = Date().addingTimeInterval(8)
    while target == nil && Date() < deadline {
        target = runningTarget(bundleId: bundleIdValue, appPath: appPath)
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.1))
    }
}
guard let candidate = target, candidate.processIdentifier > 0 else {
    fail("exact candidate process did not appear")
}

let targetPID = candidate.processIdentifier
var lastWindow: (layer: Int, bounds: [String: Double])?
for sample in 0..<requiredPolls {
    guard !candidate.isTerminated,
          let current = runningTarget(bundleId: bundleId, appPath: appPath),
          current.processIdentifier == targetPID else {
        emit(appPath: appPath, bundleId: bundleId, target: candidate,
             expectedCommit: expectedCommit, expectedTree: expectedTree,
             infoHash: infoHash, executableHash: executableHash,
             launchStarted: launchStarted, stable: false, crashLoop: true,
             window: lastWindow, duration: Date().timeIntervalSince(startedAt),
             error: "candidate process terminated or was replaced during startup stability sampling")
        exit(1)
    }
    lastWindow = largeNormalWindow(for: targetPID)
    if lastWindow != nil {
        emit(appPath: appPath, bundleId: bundleId, target: candidate,
             expectedCommit: expectedCommit, expectedTree: expectedTree,
             infoHash: infoHash, executableHash: executableHash,
             launchStarted: launchStarted, stable: false, crashLoop: false,
             window: lastWindow, duration: Date().timeIntervalSince(startedAt),
             error: "legacy full-size main workspace appeared during menu-bar startup")
        exit(1)
    }
    if sample + 1 < requiredPolls {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: pollInterval))
    }
}

emit(appPath: appPath, bundleId: bundleId, target: candidate,
     expectedCommit: expectedCommit, expectedTree: expectedTree,
     infoHash: infoHash, executableHash: executableHash,
     launchStarted: launchStarted, stable: true, crashLoop: false,
     window: nil, duration: Date().timeIntervalSince(startedAt), error: nil)
