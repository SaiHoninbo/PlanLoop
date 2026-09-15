import Foundation
import AppKit

@MainActor
final class CloudflareTunnelService: ObservableObject {
    @Published private(set) var snapshot = TunnelSnapshot()

    private let process = ManagedProcess()
    private let locator: BundleRuntimeLocator
    private let tunnelCommand = TunnelCommandBuilder()
    private let tokenFileStore: EphemeralTokenFileStore
    private var reachabilityTask: Task<Void, Never>?
    private var pendingManagedTransportBootstrap: ManagedTransportBootstrapResponse?

    init(bundle: Bundle = .main, tokenFileStore: EphemeralTokenFileStore? = nil) {
        locator = BundleRuntimeLocator(bundle: bundle)
        self.tokenFileStore = tokenFileStore ?? EphemeralTokenFileStore()
        self.tokenFileStore.recoverStaleFile()
    }

    func start(configuration: DesktopConfiguration) {
        guard let bootstrap = pendingManagedTransportBootstrap else {
            snapshot.state = .notConfigured
            snapshot.message = "Cloud authority 尚未提供 managed transport bootstrap"
            return
        }
        pendingManagedTransportBootstrap = nil
        start(configuration: configuration, bootstrap: bootstrap)
    }

    /// Receives a validated one-shot credential from the identity lifecycle.
    /// It is held in memory only until `start` consumes it.
    func prepareManagedTransportBootstrap(_ bootstrap: ManagedTransportBootstrapResponse?) {
        pendingManagedTransportBootstrap = bootstrap
    }

    private func start(configuration: DesktopConfiguration, bootstrap: ManagedTransportBootstrapResponse) {
        guard let cloudflaredURL = locator.cloudflaredURL,
              FileManager.default.isExecutableFile(atPath: cloudflaredURL.path) else {
            fail("缺少 bundled cloudflared")
            return
        }
        do {
            try bootstrap.validateShape()
        } catch {
            fail("managed transport bootstrap 無效：\(error.localizedDescription)")
            return
        }

        guard !process.isRunning else {
            snapshot.message = "managed transport 已在執行中"
            return
        }
        tokenFileStore.recoverStaleFile()
        snapshot = TunnelSnapshot(
            state: .starting,
            endpoint: "https://\(bootstrap.tunnelHostname)/mcp",
            message: "正在啟動 managed transport…",
        )

        do {
            let tokenFile = try createEphemeralTokenFile(bootstrap.token)
            try process.start(
                executableURL: cloudflaredURL,
                arguments: tunnelCommand.arguments(tokenFileURL: tokenFile),
                currentDirectoryURL: tokenFile.deletingLastPathComponent(),
                onOutput: { [weak self] output in
                    guard let self else { return }
                    if output.localizedCaseInsensitiveContains("connected") || output.localizedCaseInsensitiveContains("registered") {
                        self.snapshot.message = "cloudflared process 已回報連線，正在檢查 edge reachability…"
                    }
                },
                onExit: { [weak self] status in
                    guard let self else { return }
                    self.reachabilityTask?.cancel()
                    self.deleteEphemeralTokenFile()
                    if self.snapshot.state == .stopping {
                        self.snapshot.state = .disconnected
                        self.snapshot.message = "managed transport 已停止"
                    } else {
                        self.snapshot = TunnelSnapshot(
                            state: .failed,
                            endpoint: "https://\(bootstrap.tunnelHostname)/mcp",
                            message: "managed transport process 已結束，exit code \(status)",
                        )
                    }
                },
            )
            beginReachabilityChecks(hostname: bootstrap.tunnelHostname)
        } catch {
            deleteEphemeralTokenFile()
            fail("managed transport 啟動失敗：\(error.localizedDescription)")
        }
    }

    func stop() {
        pendingManagedTransportBootstrap = nil
        reachabilityTask?.cancel()
        reachabilityTask = nil
        deleteEphemeralTokenFile()
        guard process.isRunning else {
            snapshot.state = .disconnected
            snapshot.message = "managed transport 已停止"
            return
        }
        snapshot.state = .stopping
        snapshot.message = "正在停止 managed transport…"
        process.stop()
    }

    func openEndpoint() {
        guard let url = URL(string: snapshot.endpoint), !snapshot.endpoint.isEmpty else { return }
        NSWorkspace.shared.open(url)
    }

    private func createEphemeralTokenFile(_ token: String) throws -> URL {
        try tokenFileStore.write(token)
    }

    private func deleteEphemeralTokenFile() {
        tokenFileStore.remove()
    }

    private func beginReachabilityChecks(hostname: String) {
        reachabilityTask?.cancel()
        reachabilityTask = Task { [weak self] in
            guard let self else { return }
            for _ in 0..<30 {
                if Task.isCancelled { return }
                let result = await Self.probe(url: "https://\(hostname)/health")
                await MainActor.run {
                    self.snapshot.state = result.reachable ? .connected : .starting
                    if let statusCode = result.statusCode, result.reachable {
                        self.snapshot.message = "managed transport 已到達 HTTP \(statusCode)；Cloud authority 仍需獨立驗證"
                    } else {
                        self.snapshot.message = "等待 managed transport reachability…"
                    }
                }
                if result.reachable { return }
                try? await Task.sleep(for: .milliseconds(1000))
            }
            await MainActor.run {
                self.snapshot.state = .degraded
                self.snapshot.message = "managed transport process 存在，但 reachability 尚未通過"
            }
        }
    }

    nonisolated private static func probe(url: String) async -> (reachable: Bool, statusCode: Int?) {
        guard let endpoint = URL(string: url) else { return (false, nil) }
        var request = URLRequest(url: endpoint)
        request.timeoutInterval = 3
        do {
            let (_, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else { return (false, nil) }
            // A response proves transport reachability only.  It never grants
            // authentication or Cloud authority; 5xx edge/origin failures
            // remain unavailable for the managed transport lane.
            return (http.statusCode >= 200 && http.statusCode < 500, http.statusCode)
        } catch {
            return (false, nil)
        }
    }

    private func fail(_ message: String) {
        snapshot.state = .failed
        snapshot.message = message
    }
}
