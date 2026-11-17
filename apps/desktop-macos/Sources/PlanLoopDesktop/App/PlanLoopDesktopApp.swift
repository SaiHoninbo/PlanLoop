import AppKit
import CodexUsageStatusCore
import Foundation
import SwiftUI

final class AppDelegate: NSObject, NSApplicationDelegate {
    var onDidFinishLaunching: (() -> Void)?
    var onWillTerminate: (() -> Void)?
    var onOpenURL: ((URL) -> Void)?

    func applicationDidFinishLaunching(_ notification: Notification) {
        // PlanLoop is a menu-bar application. The app delegate must not
        // foreground a legacy document window at launch.
        NSApp.setActivationPolicy(.accessory)
        onDidFinishLaunching?()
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
    @StateObject private var preferences: DesktopPreferences
    @StateObject private var localRepositories: LocalRepositoryCatalog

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
        let preferences: any DesktopPreferenceStorage = profile == nil
            ? UserDefaults.standard : VolatileDesktopPreferences()
        let desktopPreferences = DesktopPreferences(storage: preferences)
        _preferences = StateObject(wrappedValue: desktopPreferences)
        let store = DesktopStore(
            tunnelService: profile.map {
                CloudflareTunnelService(tokenFileStore: EphemeralTokenFileStore(applicationSupportDirectory: $0.directory))
            },
            authorityBrokerService: profile.map { AuthorityBrokerService(socketPath: $0.file("authority.sock")) },
            identityLifecycleService: profile.map { validation in
                DesktopIdentityLifecycleService(
                    managedRuntimeStore: ManagedMCPRuntimeConfigurationStore(runtimeDirectory: validation.directory),
                    runtimeLaunchMode: runtimeLaunchMode,
                    lifecycleTraceFileChannel: nil,
                )
            },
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
        )
        _localRepositories = StateObject(wrappedValue: localRepositories)
        let quotaSource = CodexUsageAccountQuotaBridgeClient(
            socketURL: CodexUsageAccountQuotaBridgePaths.production(),
        )
        let usageProjection = CodexUsageProjectionProvider(
            rootURL: CodexUsageProjectionProvider.resolvedObservationRoot(),
            cursorURL: profile?.file("observer-cursor.json") ?? DesktopUsageObserverCursorLocation.production(),
            accountQuotaSource: quotaSource,
        )
        _usageProjection = StateObject(wrappedValue: usageProjection)
        let hudController = PlanLoopFloatingHUDController(
            store: store,
            usageProjection: usageProjection,
            defaults: preferences,
        )
        _hudController = StateObject(wrappedValue: hudController)
        switch desktopPreferences.appearance {
        case .system: hudController.setAppearance(nil)
        case .dark: hudController.setAppearance(NSAppearance(named: .darkAqua))
        case .light: hudController.setAppearance(NSAppearance(named: .aqua))
        }
        let sessionNotifications = DesktopSessionNotifications(preferences: desktopPreferences)

        appDelegate.onDidFinishLaunching = {
            hudController.start()
            sessionNotifications.startObserving(usageProjection)
            store.autoStartIfConfigured()
        }
        appDelegate.onWillTerminate = {
            sessionNotifications.stop()
            hudController.stop()
            usageProjection.stop()
            store.stopEverything()
        }
        appDelegate.onOpenURL = { url in store.receiveGenesisDeepLink(url) }
    }

    var body: some Scene {
        MenuBarExtra {
            MenuBarView(
                store: store,
                hudController: hudController,
                usageProjection: usageProjection,
                preferences: preferences,
                localRepositories: localRepositories,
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
        PlanLoopDesktopApp.main()
    }
}
