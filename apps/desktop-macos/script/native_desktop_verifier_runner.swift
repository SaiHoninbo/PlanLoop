import AppKit
import CodexUsageStatusCore
import Foundation

private struct RunnerConfiguration: Decodable {
    let protocolVersion: Int
    let runnerInstanceID: String
    let socketPath: String
}

@MainActor
private final class NativeDesktopVerifierRunnerDelegate: NSObject, NSApplicationDelegate {
    private let configuration: RunnerConfiguration
    private let transport: SecureUnixRequestResponseTransport

    init(configuration: RunnerConfiguration) {
        self.configuration = configuration
        self.transport = SecureUnixRequestResponseTransport(
            path: URL(fileURLWithPath: configuration.socketPath),
            maximumFrameSize: NativeDesktopVerifierProtocol.maximumFrameSize,
        )
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let runnerInstanceID = configuration.runnerInstanceID
        do {
            try transport.start(
                handler: { [runnerInstanceID] bytes in
                    let request: NativeDesktopVerifierProtocol.Request
                    do {
                        request = try NativeDesktopVerifierProtocol.decodeRequest(
                            bytes,
                            expectedRunnerInstanceID: runnerInstanceID,
                        )
                    } catch {
                        let response = NativeDesktopVerifierProtocol.Response.failure(
                            runnerInstanceID: runnerInstanceID,
                            requestID: "00000000-0000-4000-8000-000000000000",
                            errorCode: "INVALID_REQUEST",
                            rejected: true,
                        )
                        return (try? NativeDesktopVerifierProtocol.encode(response)) ?? Data()
                    }

                    let response: NativeDesktopVerifierProtocol.Response
                    do {
                        let evidence = try await MainActor.run {
                            try NativeDesktopVerifierEngine.verify(request)
                        }
                        response = .completed(request: request, evidence: evidence)
                    } catch let failure as NativeDesktopVerifierFailure {
                        response = .failure(
                            runnerInstanceID: runnerInstanceID,
                            requestID: request.requestID,
                            errorCode: failure.wireCode,
                        )
                    } catch {
                        response = .failure(
                            runnerInstanceID: runnerInstanceID,
                            requestID: request.requestID,
                            errorCode: "INTERNAL_ERROR",
                        )
                    }

                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                        NSApplication.shared.terminate(nil)
                    }
                    return (try? NativeDesktopVerifierProtocol.encode(response)) ?? Data()
                },
                failureResponse: { failure in
                    let errorCode: String
                    switch failure {
                    case .frameTooLarge: errorCode = "INVALID_REQUEST"
                    case .handlerUnavailable: errorCode = "INTERNAL_ERROR"
                    }
                    let response = NativeDesktopVerifierProtocol.Response.failure(
                        runnerInstanceID: runnerInstanceID,
                        requestID: "00000000-0000-4000-8000-000000000000",
                        errorCode: errorCode,
                        rejected: true,
                    )
                    return (try? NativeDesktopVerifierProtocol.encode(response)) ?? Data()
                },
            )
        } catch {
            fputs("NATIVE_DESKTOP_VERIFIER_RUNNER_START_FAILED\n", stderr)
            NSApplication.shared.terminate(nil)
            return
        }

        // The runner is a disposable development tool. It exits if the caller
        // never submits a request, so an abandoned Finder launch does not stay
        // resident as a background product process.
        DispatchQueue.main.asyncAfter(deadline: .now() + 300) {
            NSApplication.shared.terminate(nil)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        transport.stop()
    }
}

@main
private struct NativeDesktopVerifierRunnerMain {
    @MainActor
    static func main() {
        guard let configurationURL = Bundle.main.url(
            forResource: "native-verifier-runner",
            withExtension: "json",
        ),
        let data = try? Data(contentsOf: configurationURL),
        let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        Set(object.keys) == Set(["protocolVersion", "runnerInstanceID", "socketPath"]),
        let configuration = try? JSONDecoder().decode(RunnerConfiguration.self, from: data),
        configuration.protocolVersion == NativeDesktopVerifierProtocol.version,
        UUID(uuidString: configuration.runnerInstanceID) != nil,
        configuration.socketPath.hasPrefix("/") else {
            fputs("NATIVE_DESKTOP_VERIFIER_RUNNER_CONFIG_INVALID\n", stderr)
            exit(2)
        }

        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        let delegate = NativeDesktopVerifierRunnerDelegate(configuration: configuration)
        application.delegate = delegate
        application.run()
    }
}
