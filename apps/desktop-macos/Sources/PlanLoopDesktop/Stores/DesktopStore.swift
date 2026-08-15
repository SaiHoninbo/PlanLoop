import AppKit
import Foundation

@MainActor
final class DesktopStore: ObservableObject {
    @Published var configuration: DesktopConfiguration {
        didSet {
            saveConfiguration()
            authorityBrokerService.reconfigure(configuration)
        }
    }
    @Published var selectedRootID: UUID?
    @Published var gptWebAuthorizationState: GPTWebAuthorizationState = .manualSetupRequired
    @Published var notice: String = ""

    let runtimeService: PlanLoopRuntimeService
    let tunnelService: CloudflareTunnelService
    let authorityBrokerService: AuthorityBrokerService
    let identityLifecycleService: DesktopIdentityLifecycleService

    private let configurationURL: URL

    init(
        runtimeService: PlanLoopRuntimeService? = nil,
        tunnelService: CloudflareTunnelService? = nil,
        authorityBrokerService: AuthorityBrokerService? = nil,
        identityLifecycleService: DesktopIdentityLifecycleService? = nil,
    ) {
        self.runtimeService = runtimeService ?? PlanLoopRuntimeService()
        self.tunnelService = tunnelService ?? CloudflareTunnelService()
        self.authorityBrokerService = authorityBrokerService ?? AuthorityBrokerService()
        self.identityLifecycleService = identityLifecycleService ?? DesktopIdentityLifecycleService()
        let directory = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("PlanLoop Desktop", isDirectory: true)
        self.configurationURL = directory.appendingPathComponent("configuration.json")
        self.configuration = Self.loadConfiguration(from: configurationURL)
        self.selectedRootID = configuration.roots.first?.id
        self.identityLifecycleService.onAuthorityChanged = { [weak self] authority in
            self?.applyIdentityAuthority(authority)
        }
    }

    func addFolders() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        panel.prompt = "加入本地 repo"
        guard panel.runModal() == .OK else { return }

        for url in panel.urls where FileManager.default.fileExists(atPath: url.path) {
            let base = url.lastPathComponent.isEmpty ? "repo" : url.lastPathComponent
            let alias = uniqueAlias(base)
            let root = RepoRoot(alias: alias, path: url.standardizedFileURL.path)
            configuration.roots.append(root)
            selectedRootID = root.id
        }
    }

    func removeSelectedRoot() {
        guard let selectedRootID else { return }
        configuration.roots.removeAll { $0.id == selectedRootID }
        self.selectedRootID = configuration.roots.first?.id
    }

    func startEverything() {
        identityLifecycleService.start(configuration: configuration)
        startRuntimeAndTunnel()
    }

    func autoStartIfConfigured() {
        guard DesktopStartupPolicy.shouldAutoStart(
            configuration: configuration,
            tokenConfigured: tunnelService.tokenConfigured,
            runtimeAvailable: runtimeService.snapshot.state != .notInstalled,
        ) else {
            return
        }

        startRuntimeAndTunnel()
    }

    private func startRuntimeAndTunnel() {
        runtimeService.start(configuration: configuration)
        tunnelService.start(configuration: configuration)
    }

    func stopEverything() {
        identityLifecycleService.stop()
        authorityBrokerService.stop()
        tunnelService.stop()
        runtimeService.stop()
    }

    func startIdentityLifecycle() {
        identityLifecycleService.start(configuration: configuration)
    }

    func signOutIdentity() {
        identityLifecycleService.signOut()
        authorityBrokerService.stop()
    }

    func openGPTWebSettings() {
        guard let url = URL(string: "https://chatgpt.com/") else { return }
        NSWorkspace.shared.open(url)
        notice = "請在 GPT Web 的 Settings → Apps 中連接／授權 PlanLoop MCP app；Desktop 不會偽造授權成功。"
    }

    func markGPTWebConfigured() {
        gptWebAuthorizationState = .configuredUnknown
        notice = "已記錄人工設定完成；仍須以 GPT Web 實際 Scan Tools／呼叫測試驗證。"
    }

    func saveCloudflareToken(_ token: String) {
        do {
            try tunnelService.saveToken(token)
            notice = "Cloudflare token 已保存至 Keychain。"
        } catch {
            notice = error.localizedDescription
        }
    }

    func removeCloudflareToken() {
        do {
            try tunnelService.removeToken()
            notice = "Cloudflare token 已從 Keychain 移除。"
        } catch {
            notice = error.localizedDescription
        }
    }

    private func uniqueAlias(_ candidate: String) -> String {
        let sanitized = candidate.replacingOccurrences(of: "=", with: "-").replacingOccurrences(of: " ", with: "-")
        var alias = sanitized.isEmpty ? "repo" : sanitized
        var suffix = 2
        let existing = Set(configuration.roots.map(\.alias))
        while existing.contains(alias) {
            alias = "\(sanitized)-\(suffix)"
            suffix += 1
        }
        return alias
    }

    private func saveConfiguration() {
        do {
            let directory = configurationURL.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(configuration)
            try data.write(to: configurationURL, options: .atomic)
        } catch {
            notice = "無法保存本機設定：\(error.localizedDescription)"
        }
    }

    private func applyIdentityAuthority(_ authority: DesktopIdentityAuthority?) {
        authorityBrokerService.stop()
        if let authority {
            configuration.enrolledDeviceId = authority.deviceId
            configuration.activeSessionId = authority.sessionId
            authorityBrokerService.start(configuration: configuration)
        } else {
            configuration.enrolledDeviceId = ""
            configuration.activeSessionId = ""
        }
    }

    private static func loadConfiguration(from url: URL) -> DesktopConfiguration {
        guard let data = try? Data(contentsOf: url),
              let value = try? JSONDecoder().decode(DesktopConfiguration.self, from: data) else {
            return DesktopConfiguration()
        }
        return value
    }
}
