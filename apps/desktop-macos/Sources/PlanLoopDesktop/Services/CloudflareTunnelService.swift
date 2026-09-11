import Foundation
import AppKit

@MainActor
final class CloudflareTunnelService: ObservableObject {
    @Published private(set) var snapshot = TunnelSnapshot()
    @Published private(set) var tokenConfigured = false

    private let process = ManagedProcess()
    private let keychain = KeychainStore()
    private let locator: BundleRuntimeLocator
    private let tunnelCommand = TunnelCommandBuilder()
    private let tokenFileStore: EphemeralTokenFileStore
    private var reachabilityTask: Task<Void, Never>?

    init(bundle: Bundle = .main, tokenFileStore: EphemeralTokenFileStore? = nil) {
        locator = BundleRuntimeLocator(bundle: bundle)
        self.tokenFileStore = tokenFileStore ?? EphemeralTokenFileStore()
        self.tokenFileStore.recoverStaleFile()
        refreshTokenState()
    }

    func refreshTokenState() {
        tokenConfigured = (try? keychain.readTunnelToken())?.map { !$0.isEmpty } ?? false
        if snapshot.state == .notConfigured && tokenConfigured {
            snapshot.message = "受管 tunnel credential 已存入 Keychain"
        }
    }

    func saveToken(_ token: String) throws {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw TunnelError.emptyToken }
        try keychain.saveTunnelToken(trimmed)
        tokenConfigured = true
        snapshot.state = .disconnected
        snapshot.message = "受管 tunnel credential 已安全保存至 macOS Keychain"
    }

    func removeToken() throws {
        try keychain.deleteTunnelToken()
        tokenConfigured = false
        if process.isRunning { stop() }
        snapshot = TunnelSnapshot(message: "尚未設定受管 Cloudflare Tunnel credential")
    }

    func start(configuration: DesktopConfiguration) {
        guard let cloudflaredURL = locator.cloudflaredURL,
              FileManager.default.isExecutableFile(atPath: cloudflaredURL.path) else {
            fail("缺少 bundled cloudflared")
            return
        }
        guard !configuration.tunnelHostname.isEmpty else {
            fail("尚未配置受管 tunnel hostname；請聯絡部署管理員")
            return
        }
        guard let token = try? keychain.readTunnelToken(), !token.isEmpty else {
            snapshot.state = .notConfigured
            snapshot.message = "尚未配置受管 tunnel credential；請聯絡部署管理員"
            return
        }

        guard !process.isRunning else {
            snapshot.message = "Cloudflare Tunnel 已在執行中"
            return
        }
        tokenFileStore.recoverStaleFile()
        snapshot = TunnelSnapshot(
            state: .starting,
            accessState: configuration.cloudflareAccessExpected ? .checking : .reachable,
            endpoint: "https://\(configuration.tunnelHostname)/mcp",
            message: "正在啟動 Cloudflare Tunnel…",
        )

        do {
            let tokenFile = try createEphemeralTokenFile(token)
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
                        self.snapshot.message = "Cloudflare Tunnel 已停止"
                    } else {
                        self.snapshot = TunnelSnapshot(
                            state: .failed,
                            endpoint: "https://\(configuration.tunnelHostname)/mcp",
                            message: "cloudflared 已結束，exit code \(status)",
                        )
                    }
                },
            )
            beginReachabilityChecks(hostname: configuration.tunnelHostname, accessExpected: configuration.cloudflareAccessExpected)
        } catch {
            deleteEphemeralTokenFile()
            fail("Cloudflare Tunnel 啟動失敗：\(error.localizedDescription)")
        }
    }

    func stop() {
        reachabilityTask?.cancel()
        reachabilityTask = nil
        deleteEphemeralTokenFile()
        guard process.isRunning else {
            snapshot.state = .disconnected
            snapshot.message = "Cloudflare Tunnel 已停止"
            return
        }
        snapshot.state = .stopping
        snapshot.message = "正在停止 Cloudflare Tunnel…"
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

    private func beginReachabilityChecks(hostname: String, accessExpected: Bool) {
        reachabilityTask?.cancel()
        reachabilityTask = Task { [weak self] in
            guard let self else { return }
            for _ in 0..<30 {
                if Task.isCancelled { return }
                let result = await Self.probe(url: "https://\(hostname)/health")
                await MainActor.run {
                    self.snapshot.state = result.reachable ? .connected : .starting
                    self.snapshot.accessState = result.isAuthenticationRequired ? .authenticationRequired : (accessExpected ? .reachable : .reachable)
                    self.snapshot.message = result.reachable
                        ? (result.isAuthenticationRequired ? "Edge 可到達，但 Cloudflare Access 需要授權" : "Edge 可到達；authorization 仍需分開驗證")
                        : "等待 Cloudflare edge reachability…"
                }
                if result.reachable { return }
                try? await Task.sleep(for: .milliseconds(1000))
            }
            await MainActor.run {
                self.snapshot.state = .degraded
                self.snapshot.accessState = .failed
                self.snapshot.message = "Tunnel process 存在，但 edge reachability 尚未通過"
            }
        }
    }

    nonisolated private static func probe(url: String) async -> (reachable: Bool, isAuthenticationRequired: Bool) {
        guard let endpoint = URL(string: url) else { return (false, false) }
        var request = URLRequest(url: endpoint)
        request.timeoutInterval = 3
        do {
            let (_, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else { return (false, false) }
            return (true, http.statusCode == 401 || http.statusCode == 403 || http.statusCode == 302)
        } catch {
            return (false, false)
        }
    }

    private func fail(_ message: String) {
        snapshot.state = .failed
        snapshot.accessState = .failed
        snapshot.message = message
    }
}

enum TunnelError: LocalizedError {
    case emptyToken

    var errorDescription: String? {
        switch self {
        case .emptyToken: return "Cloudflare Tunnel token 不可為空"
        }
    }
}
