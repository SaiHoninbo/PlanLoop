import AppKit
@_spi(CodexUsageStatusPlanLoopIntegration) import CodexUsageStatusCore
import Darwin
import Foundation
import SwiftUI

@MainActor
private final class PlanLoopUsageDetailsWindowController {
    private let projection: CodexUsageProjectionProvider
    private let integrationHost: CodexUsageStatusPlanLoopIntegrationHost
    private let hudController: PlanLoopFloatingHUDController
    private var windowController: NSWindowController?

    init(
        projection: CodexUsageProjectionProvider,
        integrationHost: CodexUsageStatusPlanLoopIntegrationHost,
        hudController: PlanLoopFloatingHUDController,
    ) {
        self.projection = projection
        self.integrationHost = integrationHost
        self.hudController = hudController
    }

    private func makeWindowController() -> NSWindowController {
        let content = NavigationStack {
            CodexUsageCenterView(
                projection: projection,
                integrationHost: integrationHost,
                hudController: hudController,
            )
        }
        .frame(minWidth: 900, minHeight: 640)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1040, height: 760),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false,
        )
        window.title = "Codex 用量"
        window.minSize = NSSize(width: 900, height: 640)
        window.contentViewController = NSHostingController(rootView: content)
        let windowController = NSWindowController(window: window)
        window.center()
        return windowController
    }

    func showUsageDetails() {
        let windowController = windowController ?? makeWindowController()
        self.windowController = windowController
        windowController.showWindow(nil)
        windowController.window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
}

/// Ensures AppKit receives one typed termination decision even if persistence stalls.
final class PlanLoopTerminationReplyGate: @unchecked Sendable {
    private let lock = NSLock()
    private var didReply = false
    private let reply: @Sendable (CodexUsageTerminationPreparationResult) -> Void

    init(reply: @escaping @Sendable (CodexUsageTerminationPreparationResult) -> Void) {
        self.reply = reply
    }

    @discardableResult
    func replyOnce(result: CodexUsageTerminationPreparationResult) -> Bool {
        lock.lock()
        guard !didReply else {
            lock.unlock()
            return false
        }
        didReply = true
        lock.unlock()
        reply(result)
        return true
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    var onDidFinishLaunching: (() -> Void)?
    var onPrepareForTermination: (() async -> CodexUsageTerminationPreparationResult)?
    var onTerminationCancelled: (() async -> Void)?
    var onWillTerminate: (() -> Void)?
    var onOpenURL: ((URL) -> Void)?
    private var terminationReplyPending = false
    private var terminationReplyWatchdog: DispatchWorkItem?

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        onDidFinishLaunching?()
    }

    func applicationWillTerminate(_ notification: Notification) {
        onWillTerminate?()
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard !terminationReplyPending else { return .terminateCancel }
        guard let onPrepareForTermination else { return .terminateNow }
        terminationReplyPending = true
        let gate = PlanLoopTerminationReplyGate { [weak self] result in
            Task { @MainActor [weak self] in
                if let self {
                    self.terminationReplyWatchdog?.cancel()
                    self.terminationReplyWatchdog = nil
                }
                sender.reply(toApplicationShouldTerminate: result.shouldTerminate)
                if !result.shouldTerminate {
                    NSLog("PlanLoop termination cancelled: persistence %@", String(describing: result))
                    await self?.onTerminationCancelled?()
                    self?.terminationReplyPending = false
                }
            }
        }
        let watchdog = DispatchWorkItem { _ = gate.replyOnce(result: .timedOut) }
        terminationReplyWatchdog = watchdog
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + .seconds(2), execute: watchdog)
        Task { @MainActor [weak self] in
            guard self != nil else {
                _ = gate.replyOnce(result: .persistenceFailure)
                return
            }
            let result = await onPrepareForTermination()
            _ = gate.replyOnce(result: result)
        }
        return .terminateLater
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        urls.forEach { onOpenURL?($0) }
    }
}

struct PlanLoopDesktopApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    private let menuBarTitle: String
    @StateObject private var store: DesktopStore
    @StateObject private var hudController: PlanLoopFloatingHUDController
    @StateObject private var usageProjection: CodexUsageProjectionProvider
    @State private var usageIntegrationHost: CodexUsageStatusPlanLoopIntegrationHost?
    @State private var usageDetailsWindowController: PlanLoopUsageDetailsWindowController?

    init() {
        let launchSelection: DesktopLaunchSelection
        do {
            launchSelection = try DisposableDesktopStagingProfile.resolveLaunchSelection(
                arguments: CommandLine.arguments,
                bundleIdentifier: Bundle.main.bundleIdentifier,
                infoDictionary: Bundle.main.infoDictionary ?? [:],
            )
        } catch {
            fatalError("PlanLoop Desktop refused the requested launch profile: \(error.localizedDescription)")
        }
        switch launchSelection {
        case .production:
            menuBarTitle = "PlanLoop"
        case .staging(_):
            menuBarTitle = "PlanLoop Staging"
        case .cleanup(_):
            menuBarTitle = "PlanLoop Staging"
        }

        let store: DesktopStore
        let usageCursorURL: URL
        let usageObservationRootURL: URL
        let usageObservationRoots: [CodexUsageObservationRootConfiguration]?
        let usageLocalLedgerURL: URL?
        switch launchSelection {
        case .production:
            store = DesktopStore()
            usageCursorURL = DesktopUsageObserverCursorLocation.production()
            usageObservationRootURL = CodexUsageProjectionProvider.resolvedObservationRoot()
            usageObservationRoots = nil
            usageLocalLedgerURL = nil
        case .staging(let profile):
            do {
                store = try profile.makeStore()
            } catch {
                fatalError("PlanLoop Desktop refused the requested staging profile: \(error.localizedDescription)")
            }
            usageCursorURL = profile.usageObserverCursorURL
            usageObservationRootURL = profile.codexHomeURL
            usageObservationRoots = [CodexUsageObservationRootConfiguration(
                profileID: nil,
                codexHomeURL: profile.codexHomeURL,
            )]
            usageLocalLedgerURL = profile.codexUsageLocalTokenLedgerURL
        case .cleanup(let profileID):
            do {
                try DisposableDesktopStagingProfile.cleanup(profileID: profileID)
            } catch {
                fatalError("PlanLoop Desktop could not clean the requested staging profile: \(error.localizedDescription)")
            }
            Darwin.exit(EXIT_SUCCESS)
        }
        _store = StateObject(wrappedValue: store)

        guard let accountQuotaRoute = PlanLoopAccountQuotaSourceRouting.route(for: launchSelection) else {
            fatalError("A cleanup launch must exit before account/quota services are created.")
        }
        let accountQuotaSource: any CodexUsageAccountQuotaProjectionSource
        let startAccountQuotaSource: () -> Void
        let usageIntegrationHost: CodexUsageStatusPlanLoopIntegrationHost?
        switch accountQuotaRoute {
        case .inProcessDonor:
            let integrationHost = CodexUsageStatusPlanLoopIntegrationHost()
            integrationHost.onOpenCodex = {
                if let app = NSWorkspace.shared.runningApplications.first(where: {
                    $0.bundleIdentifier == "com.openai.codex" && !$0.isTerminated
                }) {
                    app.activate(options: [])
                } else if let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.openai.codex") {
                    NSWorkspace.shared.openApplication(
                        at: appURL,
                        configuration: NSWorkspace.OpenConfiguration(),
                        completionHandler: nil,
                    )
                }
            }
            integrationHost.onQuit = { NSApp.terminate(nil) }
            usageIntegrationHost = integrationHost
            accountQuotaSource = integrationHost
            startAccountQuotaSource = { integrationHost.start() }
        case .stagingBridge(let socketURL):
            guard case .staging(let profile) = launchSelection,
                  let stagingHUDDefaults = UserDefaults(suiteName: profile.codexUsageHUDPreferencesSuiteName) else {
                fatalError("Staging HUD preferences could not be isolated to the selected profile.")
            }
            let previewHost = CodexUsageStatusPlanLoopIntegrationHost(
                readOnlyPreview: true,
                preferencesDefaults: stagingHUDDefaults,
                isolatedStorageRoot: profile.codexUsagePreviewStorageRoot,
            )
            usageIntegrationHost = previewHost
            let bridgeClient = CodexUsageAccountQuotaBridgeClient(
                socketURL: socketURL,
                automaticallyRefresh: false,
            )
            accountQuotaSource = bridgeClient
            startAccountQuotaSource = { bridgeClient.start() }
        }
        _usageIntegrationHost = State(initialValue: usageIntegrationHost)
        let usageProjection = CodexUsageProjectionProvider(
            observationRoots: usageObservationRoots ?? usageIntegrationHost?.observationRootConfigurations,
            rootURL: usageObservationRootURL,
            cursorURL: usageCursorURL,
            localLedgerURL: usageLocalLedgerURL,
            accountQuotaSource: accountQuotaSource,
            automaticallyStarts: false,
        )
        usageIntegrationHost?.onObservationRootsChange = { [weak usageProjection] roots in
            usageProjection?.setObservationRoots(roots)
        }
        usageIntegrationHost?.connectObservedTurnEvents(from: usageProjection)
        _usageProjection = StateObject(wrappedValue: usageProjection)
        let hudController = PlanLoopFloatingHUDController(
            store: store,
            usageProjection: usageProjection,
        )
        _hudController = StateObject(wrappedValue: hudController)
        let usageDetailsWindowController = usageIntegrationHost.map {
            PlanLoopUsageDetailsWindowController(
                projection: usageProjection,
                integrationHost: $0,
                hudController: hudController,
            )
        }
        _usageDetailsWindowController = State(initialValue: usageDetailsWindowController)
        usageIntegrationHost?.onShowDetails = { [weak usageDetailsWindowController] in
            usageDetailsWindowController?.showUsageDetails()
        }
        appDelegate.onDidFinishLaunching = {
            usageIntegrationHost?.bindPlanLoopHUDFromPlanLoop(
                enabled: hudController.trackingEnabled,
                onChange: hudController.setTrackingEnabled,
            )
            startAccountQuotaSource()
            usageProjection.start()
            if usageIntegrationHost?.isReadOnlyPreview == true {
                usageIntegrationHost?.startReadOnlyPreviewHUD(from: usageProjection)
            } else if usageIntegrationHost == nil {
                hudController.start()
            }
            store.autoStartIfConfigured()
        }
        appDelegate.onWillTerminate = {
            hudController.stop()
            usageIntegrationHost?.stop()
            usageProjection.stop()
            store.stopEverything()
        }
        appDelegate.onPrepareForTermination = {
            await usageIntegrationHost?.prepareForTerminationResult() ?? .saved
        }
        appDelegate.onTerminationCancelled = {
            await usageIntegrationHost?.resumeAfterCancelledTermination()
        }
        appDelegate.onOpenURL = { url in store.receiveGenesisDeepLink(url) }
    }

    var body: some Scene {
        MenuBarExtra(menuBarTitle, systemImage: store.productReadiness.systemImage) {
            MenuBarView(
                store: store,
                hudController: hudController,
                usageProjection: usageProjection,
                usageIntegrationHost: usageIntegrationHost,
            )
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
