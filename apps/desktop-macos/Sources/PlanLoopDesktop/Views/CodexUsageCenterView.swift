import AppKit
@_spi(CodexUsageStatusPlanLoopIntegration) import CodexUsageStatusCore
import SwiftUI

/// Routes production to the donor's full Usage experience. Staging renders the
/// same donor-owned four-tab UI in inert preview mode, backed only by the
/// profile-bound PlanLoop projection.
struct CodexUsageCenterView: View {
    @ObservedObject var projection: CodexUsageProjectionProvider
    let integrationHost: CodexUsageStatusPlanLoopIntegrationHost?
    @ObservedObject var hudController: PlanLoopFloatingHUDController

    var body: some View {
        Group {
            if let integrationHost {
                CodexUsageStatusPlanLoopExperience(
                    host: integrationHost,
                    openCodex: { if !integrationHost.isReadOnlyPreview { openCodex() } },
                    resetHUDPosition: integrationHost.resetFloatingHUDPosition,
                    projection: projection.snapshot,
                    hudEnabled: hudController.trackingEnabled,
                    setHUDEnabled: hudController.setTrackingEnabled,
                    quit: { if !integrationHost.isReadOnlyPreview { NSApp.terminate(nil) } },
                    readOnlyPreview: integrationHost.isReadOnlyPreview,
                )
            } else {
                ContentUnavailableView(
                    "用量服務尚未就緒",
                    systemImage: "chart.bar.xaxis",
                    description: Text("目前沒有與此工作階段綁定的 Codex Usage 宿主。")
                )
            }
        }
        .navigationTitle("Codex 用量")
    }

    private func openCodex() {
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
}
