import AppKit
import CodexUsageStatusCore
import Darwin
import Foundation
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate {
    var onDidFinishLaunching: (() -> Void)?
    var onDidBecomeActive: (() -> Void)?
    var onWillTerminate: (() -> Void)?
    var onOpenURL: ((URL) -> Void)?

    func applicationDidFinishLaunching(_ notification: Notification) {
        // PlanLoop is a menu-bar application. The app delegate must not
        // foreground a legacy document window at launch.
        NSApp.setActivationPolicy(.accessory)
        onDidFinishLaunching?()
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        onDidBecomeActive?()
    }

    func applicationWillTerminate(_ notification: Notification) {
        onWillTerminate?()
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        urls.forEach { onOpenURL?($0) }
    }
}

struct PlanLoopDesktopApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var store: DesktopStore
    @StateObject private var hudController: PlanLoopFloatingHUDController
    @StateObject private var usageProjection: CodexUsageProjectionProvider
    @StateObject private var quotaSource: DesktopCodexQuotaBridgeClient
    @StateObject private var preferences: DesktopPreferences
    @StateObject private var localRepositories: LocalRepositoryCatalog
    private let isIsolatedUIValidation: Bool

    init() {
        let runtimeLaunchMode = DesktopRuntimeLaunchMode.from(arguments: ProcessInfo.processInfo.arguments)
        let profile: DesktopUIValidationProfile?
        do {
            profile = try DesktopUIValidationProfile.resolve(
                environment: ProcessInfo.processInfo.environment,
                mode: runtimeLaunchMode,
            )
        } catch {
            fatalError("The requested local UI validation profile is not safe.")
        }
        let isIsolatedUIValidation = profile != nil
        self.isIsolatedUIValidation = isIsolatedUIValidation
        let isValidationOnlyBundle = Bundle.main.url(
                forResource: DesktopUIValidationProfile.validationOnlyMarker,
                withExtension: "marker",
            ) != nil
        let allowsIsolatedComposerActions = DesktopUIValidationProfile.allowsComposerActions(
            profile: profile,
            isValidationOnlyBundle: isValidationOnlyBundle,
            mode: runtimeLaunchMode,
            arguments: ProcessInfo.processInfo.arguments,
        )
        let preferences: any DesktopPreferenceStorage = profile == nil
            ? UserDefaults.standard : VolatileDesktopPreferences()
        if profile != nil {
            PlanLoopHUDValidationThemePreview.seed(
                environment: ProcessInfo.processInfo.environment,
                storage: preferences,
            )
        }
        let loginItemManager: (any DesktopLoginItemManaging)? = profile == nil ? nil : IsolatedDesktopLoginItemManager()
        let notificationCenter: (any DesktopNotificationCenterManaging)? = profile == nil ? nil : IsolatedDesktopNotificationCenter()
        let desktopPreferences = DesktopPreferences(
            storage: preferences,
            loginItemManager: loginItemManager,
            notificationCenter: notificationCenter,
        )
        _preferences = StateObject(wrappedValue: desktopPreferences)
        let store = DesktopStore(
            tunnelService: profile.map {
                CloudflareTunnelService(tokenFileStore: EphemeralTokenFileStore(applicationSupportDirectory: $0.directory))
            },
            authorityBrokerService: profile.map { AuthorityBrokerService(socketPath: $0.file("authority.sock")) },
            identityLifecycleService: DesktopIdentityLifecycleService(
                managedRuntimeStore: profile.map { ManagedMCPRuntimeConfigurationStore(runtimeDirectory: $0.directory) }
                    ?? ManagedMCPRuntimeConfigurationStore(),
                runtimeLaunchMode: runtimeLaunchMode,
                lifecycleTraceFileChannel: profile == nil ? (try? LifecycleTraceFileChannel()) : nil,
            ),
            mcpCompatibilityService: profile.map {
                MCPCompatibilityService(store: MCPCompatibilityStore(fileURL: $0.file("compatibility.json")))
            },
            chatGPTReadbackIngress: profile.map {
                ChatGPTReadbackIngress(evidenceStore: ChatGPTReadbackEvidenceStore(fileURL: $0.file("mcp-trace.jsonl")))
            },
            configurationURL: profile?.file("configuration.json"),
            onboardingReceiptStore: profile.map { ChatGPTOnboardingReceiptStore(fileURL: $0.file("onboarding.json")) },
            ownerCapabilitySocketPath: profile?.file("owner.sock"),
            runtimeLaunchMode: runtimeLaunchMode,
        )
        _store = StateObject(wrappedValue: store)
        let localRepositories = LocalRepositoryCatalog(
            authorityRoots: store.configuration.roots,
            fileURL: profile?.file("local-repositories.json"),
            scratchDirectory: profile?.directory,
        )
        _localRepositories = StateObject(wrappedValue: localRepositories)
        let quotaSource = DesktopCodexQuotaBridgeClient(
            socketURL: profile?.file("account-quota.sock") ?? CodexUsageAccountQuotaBridgePaths.production(),
        )
        _quotaSource = StateObject(wrappedValue: quotaSource)
        let usageProjection = CodexUsageProjectionProvider(
            rootURL: profile?.directory.appendingPathComponent("codex-observation", isDirectory: true)
                ?? CodexUsageProjectionProvider.resolvedObservationRoot(),
            cursorURL: profile?.file("observer-cursor.json") ?? DesktopUsageObserverCursorLocation.production(),
            localLedgerURL: profile?.file("token-usage-ledger.json"),
            accountQuotaSource: quotaSource,
        )
        _usageProjection = StateObject(wrappedValue: usageProjection)
        var makeDetailsView: (DesktopMenuTab) -> AnyView = { _ in AnyView(EmptyView()) }
        let detailsWindow = PlanLoopHUDDesktopDetailsWindow(makeRootView: { tab in makeDetailsView(tab) })
        let hudController = PlanLoopFloatingHUDController(
            usageProjection: usageProjection,
            quotaSource: quotaSource,
            desktopPreferences: desktopPreferences,
            allowsComposerActions: profile == nil || allowsIsolatedComposerActions,
            defaults: preferences,
            localLedgerURL: profile?.file("token-usage-ledger.json") ?? PlanLoopHUDLedgerTotal.productionURL(),
            openDesktopDetails: { tab in detailsWindow.show(tab: tab) },
        )
        _hudController = StateObject(wrappedValue: hudController)
        makeDetailsView = { [weak hudController, isIsolatedUIValidation] tab in
            guard let hudController else { return AnyView(EmptyView()) }
            return AnyView(MenuBarView(
                store: store,
                hudController: hudController,
                usageProjection: usageProjection,
                quotaSource: quotaSource,
                preferences: desktopPreferences,
                localRepositories: localRepositories,
                isIsolatedUIValidation: isIsolatedUIValidation,
                initialTab: tab,
            ))
        }
        let sessionNotifications = DesktopSessionNotifications(preferences: desktopPreferences)
        let showValidationHUD = profile != nil && ProcessInfo.processInfo.arguments.contains("--show-validation-hud")

        appDelegate.onDidFinishLaunching = {
            switch desktopPreferences.appearance {
            case .system: hudController.setAppearance(NSApp.effectiveAppearance)
            case .dark: hudController.setAppearance(NSAppearance(named: .darkAqua))
            case .light: hudController.setAppearance(NSAppearance(named: .aqua))
            }
            hudController.start()
            if showValidationHUD { hudController.showHUDManually() }
            sessionNotifications.startObserving(usageProjection)
            if !isIsolatedUIValidation {
                store.autoStartIfConfigured()
            }
        }
        appDelegate.onDidBecomeActive = {
            desktopPreferences.refreshLoginItemStatus()
        }
        appDelegate.onWillTerminate = {
            sessionNotifications.stop()
            hudController.stop()
            usageProjection.stop()
            store.stopEverything(preservingRecoverableSessionBinding: true)
        }
        appDelegate.onOpenURL = { url in store.receiveGenesisDeepLink(url) }
    }

    var body: some Scene {
        MenuBarExtra {
            MenuBarView(
                store: store,
                hudController: hudController,
                usageProjection: usageProjection,
                quotaSource: quotaSource,
                preferences: preferences,
                localRepositories: localRepositories,
                isIsolatedUIValidation: isIsolatedUIValidation,
            )
        } label: {
            DesktopLogo(size: 22)
                .accessibilityHidden(false)
                .accessibilityLabel("PlanLoop")
        }
        .menuBarExtraStyle(.window)
    }
}

@main
struct PlanLoopDesktopLauncher {
    static func main() {
        do {
            _ = try DesktopUIValidationProfile.validateLaunch(
                bundleURL: Bundle.main.bundleURL,
            isValidationOnlyBundle: Bundle.main.url(
                forResource: DesktopUIValidationProfile.validationOnlyMarker,
                withExtension: "marker",
            ) != nil,
                environment: ProcessInfo.processInfo.environment,
                mode: DesktopRuntimeLaunchMode.from(arguments: ProcessInfo.processInfo.arguments),
            )
        } catch {
            let message = "PlanLoop validation bundle requires a private isolated profile and No-Poll mode.\n"
            FileHandle.standardError.write(Data(message.utf8))
            Darwin.exit(78)
        }
        PlanLoopDesktopApp.main()
    }
}
