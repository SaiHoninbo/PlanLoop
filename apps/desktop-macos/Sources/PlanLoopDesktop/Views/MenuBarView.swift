import AppKit
@_spi(CodexUsageStatusPlanLoopIntegration) import CodexUsageStatusCore
import SwiftUI

/// MenuBarExtra remains the single product entry. Navigation and disclosure
/// only compose existing stores, authorizations and donor-owned usage services.
struct MenuBarView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var hudController: PlanLoopFloatingHUDController
    @ObservedObject private var usageProjection: CodexUsageProjectionProvider
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService
    private let usageIntegrationHost: CodexUsageStatusPlanLoopIntegrationHost?
    @State private var navigation = MenuBarNavigationState()
    @State private var activeConfirmation: MenuBarConfirmationKind?

    init(store: DesktopStore, hudController: PlanLoopFloatingHUDController,
         usageProjection: CodexUsageProjectionProvider,
         usageIntegrationHost: CodexUsageStatusPlanLoopIntegrationHost? = nil) {
        self.store = store
        _hudController = ObservedObject(wrappedValue: hudController)
        _usageProjection = ObservedObject(wrappedValue: usageProjection)
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
        self.usageIntegrationHost = usageIntegrationHost
    }

    var body: some View {
        HStack(spacing: 0) {
            sidebar
            Divider()
            VStack(spacing: 0) {
                header
                Divider()
                if !store.notice.isEmpty {
                    DisclosureGroup {
                        Text(store.notice).font(.callout).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Button("查看進階診斷") { selectDestination(.advancedDiagnostics) }
                            .buttonStyle(.plain)
                    } label: {
                        Label(store.notice.hasPrefix("MCP bundled compatibility artifact")
                              ? "本機工作元件尚未就緒；執行仍受安全保護" : "有一項狀態需要查看",
                              systemImage: "info.circle")
                            .font(.callout)
                    }
                    .foregroundStyle(PlanLoopPanelStyle.text)
                    .padding(12)
                    .background(PlanLoopPanelStyle.paleBlue)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("menubar.notice")
                }
                destinationDeck
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }
            .background(PlanLoopPanelStyle.canvas)
        }
        .frame(width: 1_040, height: 730)
        .foregroundStyle(PlanLoopPanelStyle.text)
        .background(PlanLoopPanelStyle.surface)
        .tint(PlanLoopPanelStyle.blue)
        .preferredColorScheme(.light)
        .sheet(isPresented: confirmationSheetPresentation) { activeConfirmationView }
        .onAppear {
            store.refreshProductReadiness()
            store.refreshEngineeringWorkStatus()
            presentPendingConfirmationIfNeeded()
        }
        .onChange(of: store.currentPendingRepositorySelection?.id) { _, id in
            handlePendingChange(id, kind: .repositoryAlias)
        }
        .onChange(of: store.pendingGenesisAdmission?.intentDigest) { _, digest in
            handlePendingChange(digest, kind: .genesisAdmission)
        }
        .onChange(of: store.pendingMaterialOperation?.eventId) { _, eventID in
            handlePendingChange(eventID, kind: .materialApproval)
        }
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 11) {
                Image(systemName: "p.circle.fill")
                    .font(.system(size: 36, weight: .semibold))
                    .foregroundStyle(PlanLoopPanelStyle.blue)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("PlanLoop").font(.system(size: 20, weight: .bold))
                    Text("DESKTOP").font(.system(size: 10, weight: .semibold))
                        .tracking(2).foregroundStyle(PlanLoopPanelStyle.secondary)
                }
            }
            .padding(.bottom, 28)
            .accessibilityIdentifier("menubar.brand")

            ForEach(MenuBarDestination.primaryDestinations) { destination in
                let selected = navigation.selectedPrimaryDestination == destination
                Button { selectDestination(destination) } label: {
                    Label(destination.tabTitle, systemImage: destination.systemImage)
                        .font(.system(size: 15, weight: selected ? .semibold : .medium))
                        .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                        .padding(.horizontal, 14)
                        .foregroundStyle(selected ? PlanLoopPanelStyle.blue : PlanLoopPanelStyle.secondary)
                        .background(selected ? PlanLoopPanelStyle.paleBlue : .clear,
                                    in: RoundedRectangle(cornerRadius: 11))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityValue(selected ? "已選取" : "")
                .accessibilityAddTraits(selected ? [.isSelected] : [])
                .accessibilityIdentifier("menubar.tab.\(destination.rawValue)")
            }
            Spacer()
            if store.configuration.cloudBaseURL.contains("staging") {
                Label("Staging 隔離環境", systemImage: "testtube.2")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(PlanLoopPanelStyle.secondary)
                    .padding(11)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(PlanLoopPanelStyle.canvas, in: RoundedRectangle(cornerRadius: 10))
            }
            HStack {
                Button { store.refreshProductReadiness(); store.refreshEngineeringWorkStatus() } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .help("重新整理狀態")
                .accessibilityLabel("重新整理")
                .accessibilityIdentifier("menubar.refresh")
                Spacer()
                Button("離開") { NSApp.terminate(nil) }
            }
            .buttonStyle(.plain)
            .font(.caption)
            .foregroundStyle(PlanLoopPanelStyle.secondary)
            .padding(.top, 12)
        }
        .padding(.horizontal, 20).padding(.vertical, 28)
        .frame(width: 214)
        .background(PlanLoopPanelStyle.surface)
    }

    private var header: some View {
        HStack(spacing: 12) {
            if navigation.selectedDestination != navigation.selectedPrimaryDestination {
                Button { selectDestination(navigation.selectedPrimaryDestination) } label: {
                    Label(navigation.selectedPrimaryDestination.tabTitle, systemImage: "chevron.left")
                }
                .buttonStyle(.plain)
                .foregroundStyle(PlanLoopPanelStyle.blue)
                .accessibilityIdentifier("menubar.detail.back")
                Divider().frame(height: 16)
            }
            Text(navigation.selectedDestination.title).font(.system(size: 15, weight: .semibold))
            Spacer()
            if let pending = MenuBarConfirmationKind.allCases.first(where: { $0.isPending(in: store) }) {
                Button { activeConfirmation = pending } label: {
                    Label("有操作等待確認", systemImage: "exclamationmark.shield")
                }
                .buttonStyle(PlanLoopSecondaryButtonStyle())
                .accessibilityIdentifier("menubar.pending-confirmation")
            }
        }
        .padding(.horizontal, 30)
        .frame(height: 62)
        .background(PlanLoopPanelStyle.surface)
        .accessibilityIdentifier("menubar.page-header")
    }

    private var destinationDeck: some View {
        ZStack(alignment: .topLeading) {
            ForEach(MenuBarDestination.allCases) { destination in
                if navigation.visitedDestinations.contains(destination) {
                    destinationView(destination)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                        .opacity(navigation.selectedDestination == destination ? 1 : 0)
                        .allowsHitTesting(navigation.selectedDestination == destination)
                        .accessibilityHidden(navigation.selectedDestination != destination)
                        .zIndex(navigation.selectedDestination == destination ? 1 : 0)
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("menubar.page.\(destination.rawValue)")
                }
            }
        }
    }

    private func selectDestination(_ destination: MenuBarDestination) { navigation.select(destination) }

    @ViewBuilder
    private func destinationView(_ destination: MenuBarDestination) -> some View {
        switch destination {
        case .home:
            MenuBarHomeView(store: store, usageProjection: usageProjection,
                            navigate: selectDestination, review: { activeConfirmation = $0 })
        case .projects:
            MenuBarProjectsView(store: store, navigate: selectDestination)
        case .usage:
            CodexUsageCenterView(projection: usageProjection, integrationHost: usageIntegrationHost,
                                 hudController: hudController,
                                 openAccountSettings: { selectDestination(.codexAccounts) },
                                 openPreferences: { selectDestination(.codexPreferences) })
                .padding(30)
        case .settings:
            SettingsView(store: store,
                         openAdvancedDiagnostics: { selectDestination(.advancedDiagnostics) },
                         openCodexAccounts: { selectDestination(.codexAccounts) },
                         openUsagePreferences: { selectDestination(.codexPreferences) },
                         openExecutionPermissions: { selectDestination(.executionAdmission) })
        case .executionAdmission:
            ScrollView { ExecutionAdmissionCard(store: store).padding(30) }
        case .engineeringReadback:
            ScrollView {
                EngineeringWorkStatusCard(readback: store.engineeringWorkStatus,
                                          refresh: store.refreshEngineeringWorkStatus).padding(30)
            }
        case .advancedDiagnostics:
            AdvancedDiagnosticsView(store: store)
        case .codexAccounts, .codexPreferences:
            CodexUsageSettingsSectionView(
                projection: usageProjection, integrationHost: usageIntegrationHost, hudController: hudController,
                section: destination == .codexAccounts ? .accounts : .preferences,
                navigate: { section in
                    switch section {
                    case .accounts: selectDestination(.codexAccounts)
                    case .preferences: selectDestination(.codexPreferences)
                    case .overview, .history: selectDestination(.usage)
                    }
                })
                .padding(30)
        }
    }

    private var confirmationSheetPresentation: Binding<Bool> {
        Binding(
            get: { activeConfirmation != nil },
            set: { isPresented in
                guard !isPresented, let confirmation = activeConfirmation else { return }
                confirmation.cancelIfPending(in: store)
                activeConfirmation = nil
            },
        )
    }

    @ViewBuilder
    private var activeConfirmationView: some View {
        switch activeConfirmation {
        case .repositoryAlias:
            if let selection = store.currentPendingRepositorySelection {
                RepositoryAliasConfirmationView(store: store, selection: selection)
                    .id(selection.id)
            } else {
                EmptyView()
            }
        case .genesisAdmission:
            if let pending = store.pendingGenesisAdmission {
                GenesisAdmissionConfirmationView(store: store, pending: pending)
                    .id(pending.intentDigest)
            } else {
                EmptyView()
            }
        case .materialApproval:
            if let pending = store.pendingMaterialOperation {
                MaterialApprovalCardView(store: store, event: pending)
                    .id(pending.eventId)
            } else {
                EmptyView()
            }
        case nil:
            EmptyView()
        }
    }

    private func handlePendingChange<Identifier: Equatable>(
        _ identifier: Identifier?,
        kind: MenuBarConfirmationKind,
    ) {
        if identifier != nil {
            if activeConfirmation == nil { activeConfirmation = kind }
        } else if activeConfirmation == kind {
            activeConfirmation = nil
        }
    }

    private func presentPendingConfirmationIfNeeded() {
        guard activeConfirmation == nil else { return }
        activeConfirmation = MenuBarConfirmationKind.allCases.first { $0.isPending(in: store) }
    }

}
