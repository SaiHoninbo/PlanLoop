import SwiftUI

struct PlanLoopDesktopStatusSection: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject private var identityLifecycleService: DesktopIdentityLifecycleService

    init(store: DesktopStore) {
        self.store = store
        _identityLifecycleService = ObservedObject(wrappedValue: store.identityLifecycleService)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Label("PlanLoop Desktop 狀態", systemImage: "waveform.path.ecg")
                .font(.caption.weight(.semibold))
                .padding(.bottom, 2)

            statusRow("Cloud", value: cloudStatus, symbol: "cloud", tint: cloudTint)
            Divider().padding(.leading, 24)
            statusRow("Companion", value: companionStatus, symbol: "point.3.connected.trianglepath.dotted", tint: companionTint)
            Divider().padding(.leading, 24)
            statusRow("Writer Lease / Writer", value: "未提供狀態", symbol: "pencil.and.outline", tint: .secondary)
            Divider().padding(.leading, 24)
            statusRow("Desktop Runtime", value: runtimeStatus, symbol: "desktopcomputer", tint: runtimeTint)
            Divider().padding(.leading, 24)
            statusRow("Device", value: deviceStatus, symbol: "laptopcomputer", tint: deviceTint)
        }
        .padding(9)
        .background(.quinary, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("PlanLoop Desktop 狀態摘要")
    }

    private var cloudStatus: String {
        switch identityLifecycleService.snapshot.state {
        case .active: "已連線"
        case .awaitingApproval: "等待核准"
        case .authenticating, .enrolling: "連線中"
        case .failed, .revoked: "需要處理"
        case .notConfigured, .stopped: "尚未連線"
        }
    }

    private var cloudTint: Color {
        switch identityLifecycleService.snapshot.state {
        case .active: .green
        case .failed, .revoked: .orange
        default: .secondary
        }
    }

    private var companionStatus: String {
        guard store.mcpCompatibilityState.currentRuntime != nil else { return "尚未觀測" }
        switch store.mcpCompatibilityState.compatibilityStatus {
        case .compatible: return "相容"
        case .upgradeRequired, .runtimeTooOld, .appTooOld, .configMigrationRequired: return "需要更新"
        case .incompatible: return "不相容"
        case .unknown: return "已觀測，尚未驗證"
        }
    }

    private var companionTint: Color {
        switch store.mcpCompatibilityState.compatibilityStatus {
        case .compatible: .green
        case .upgradeRequired, .runtimeTooOld, .appTooOld, .configMigrationRequired, .incompatible: .orange
        case .unknown: .secondary
        }
    }

    private var runtimeStatus: String {
        store.desktopBuildIdentity == nil ? "尚未識別" : "已識別"
    }

    private var runtimeTint: Color {
        store.desktopBuildIdentity == nil ? .secondary : .green
    }

    private var deviceStatus: String {
        identityLifecycleService.snapshot.deviceId.isEmpty ? "尚未註冊" : "已註冊"
    }

    private var deviceTint: Color {
        identityLifecycleService.snapshot.deviceId.isEmpty ? .secondary : .green
    }

    private func statusRow(_ title: String, value: String, symbol: String, tint: Color) -> some View {
        HStack(spacing: 7) {
            Image(systemName: symbol)
                .foregroundStyle(tint)
                .frame(width: 14)
            Text(title)
                .font(.caption2)
            Spacer(minLength: 6)
            Text(value)
                .font(.caption2.weight(.medium))
                .foregroundStyle(tint)
                .lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }
}
