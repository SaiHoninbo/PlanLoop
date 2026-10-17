import Darwin
import CodexUsageStatusCore
import Foundation

private func fail(_ message: String) -> Never {
    fputs("NATIVE_DESKTOP_VERIFIER_FAILURE: \(message)\n", stderr)
    exit(1)
}

private func normalizedPath(_ url: URL) -> String {
    url.standardizedFileURL.resolvingSymlinksInPath().path
}

private func waitForSocket(at path: String, timeout: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        var info = stat()
        if lstat(path, &info) == 0, (info.st_mode & S_IFMT) == S_IFSOCK {
            return true
        }
        usleep(250_000)
    }
    return false
}

private func runClient() {
    let arguments = Array(CommandLine.arguments.dropFirst())
    guard arguments.count >= 4 else {
        fail("usage: native_desktop_verifier <socket-path> <runner-instance-id> <candidate.app> <expected-bundle-id> [-- <app arguments...>]")
    }

    let socketPath = arguments[0]
    let runnerInstanceID = arguments[1].lowercased()
    let bundleArgument = arguments[2]
    let expectedBundleID = arguments[3]
    let trailing = Array(arguments.dropFirst(4))
    let launchArguments: [String]
    if trailing.isEmpty {
        launchArguments = []
    } else if trailing.first == "--" {
        launchArguments = Array(trailing.dropFirst())
    } else {
        fail("candidate launch arguments must follow --")
    }

    guard UUID(uuidString: runnerInstanceID) != nil,
          socketPath.hasPrefix("/"),
          !expectedBundleID.isEmpty else {
        fail("native verifier runner identity, socket path, or expected bundle ID is invalid")
    }

    let appURL = URL(fileURLWithPath: bundleArgument).standardizedFileURL.resolvingSymlinksInPath()
    let appPath = normalizedPath(appURL)
    let infoURL = appURL.appendingPathComponent("Contents/Info.plist")
    guard FileManager.default.fileExists(atPath: infoURL.path),
          let info = NSDictionary(contentsOf: infoURL) as? [String: Any],
          let bundleID = info["CFBundleIdentifier"] as? String,
          bundleID == expectedBundleID else {
        fail("candidate app bundle metadata does not match the expected identity")
    }

    let request = NativeDesktopVerifierProtocol.Request(
        runnerInstanceID: runnerInstanceID,
        exactBundlePath: appPath,
        expectedBundleID: expectedBundleID,
        launchArguments: launchArguments,
    )
    let requestData: Data
    do {
        requestData = try NativeDesktopVerifierProtocol.encode(request)
    } catch {
        fail("verification request could not be encoded")
    }

    guard waitForSocket(at: socketPath, timeout: 240) else {
        fail("native GUI verifier runner was not started from Finder within 240 seconds")
    }

    let responseData: Data
    do {
        responseData = try SecureUnixRequestResponseTransport.roundTrip(
            request: requestData,
            to: URL(fileURLWithPath: socketPath),
            maximumFrameSize: NativeDesktopVerifierProtocol.maximumFrameSize,
            timeout: 90,
        )
    } catch {
        fail("bounded local verifier request failed: \(error)")
    }

    let evidence: NativeDesktopVerifierProtocol.Evidence
    do {
        evidence = try NativeDesktopVerifierProtocol.decodeResponse(
            responseData,
            expectedRunnerInstanceID: runnerInstanceID,
            expectedRequestID: request.requestID,
            expectedBundlePath: appPath,
            expectedBundleID: expectedBundleID,
        )
    } catch let error as NativeDesktopVerifierProtocol.ValidationError {
        if case .failedResponse(let code) = error {
            fail("native verifier reported \(code)")
        }
        fail("native verifier response failed strict schema/evidence validation: \(error)")
    } catch {
        fail("native verifier response could not be validated")
    }

    print("TARGET_PROCESS = \(evidence.targetProcess)")
    print("PROCESS_LIVENESS = \(evidence.processLiveness)")
    print("EXACT_BUNDLE_PATH = PROVEN")
    print("CANDIDATE_BUNDLE_PATH = \(evidence.exactBundlePath)")
    print("BUNDLE_ID = \(evidence.targetBundleId)")
    print("PID = \(evidence.pid)")
    print("PROCESS_ARCHITECTURE = \(evidence.processArchitecture)")
    print("ACTIVATION_POLICY = \(evidence.activationPolicy)")
    print("PROCESS_STABLE = \(evidence.processStable)")
    print("CRASH_LOOP = \(evidence.crashLoop)")
    print("LEGACY_MAIN_WINDOW_ABSENT = \(evidence.legacyMainWindowAbsent)")
    print("MENU_BAR_ITEM_VISIBLE = \(evidence.menuBarItemVisible)")
    print("MENU_BAR_POPOVER = \(evidence.menuBarPopover)")

    do {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        print(String(decoding: try encoder.encode(evidence), as: UTF8.self))
    } catch {
        fail("verification evidence could not be serialized")
    }
}

@main
private struct NativeDesktopVerifierClientMain {
    static func main() {
        runClient()
    }
}
