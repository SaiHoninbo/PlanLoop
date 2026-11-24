import SwiftUI

struct LocalRepositoriesView: View {
    @ObservedObject var store: DesktopStore
    @ObservedObject var catalog: LocalRepositoryCatalog
    let isIsolatedUIValidation: Bool
    @Environment(\.colorScheme) private var colorScheme
    @State private var searchText = ""
    @State private var editingAlias = false
    @State private var aliasDraft = ""
    @State private var bindingError: String?
    @State private var isConfirmingRepositoryRebind = false
    @State private var repositoryRebindConfirmationTarget: RepoRoot?

    private var filteredItems: [LocalRepositoryEntry] {
        let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return catalog.items }
        return catalog.items.filter {
            $0.name.localizedCaseInsensitiveContains(query) ||
            $0.displayAlias.localizedCaseInsensitiveContains(query) ||
            $0.path.localizedCaseInsensitiveContains(query)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            DesktopPageHeading(
                title: "儲存庫", english: "Repository",
                subtitle: "管理本機路徑、工作繫結及驗證狀態", symbol: DesktopMenuTab.repository.icon,
            )

            if store.identityLifecycleService.canAttachInitialRepository {
                HStack {
                    Text("目前工作等待繫結此 Mac 的 Repo。").font(.callout)
                    Spacer()
                    Button("繫結本機 Repo") {
                        bindingError = nil
                        do { try store.chooseInitialRepositoryLocation() }
                        catch { bindingError = error.localizedDescription }
                    }
                    .disabled(isIsolatedUIValidation)
                    .accessibilityIdentifier("planloop.repository.attach-repo")
                }
            }
            if let bindingError {
                Label(bindingError, systemImage: "exclamationmark.circle")
                    .font(.callout)
                    .foregroundStyle(DesktopPalette.warning)
            }

            HStack(spacing: 10) {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass")
                        .foregroundStyle(.secondary)
                    TextField("搜尋 Repo（名稱、別名或路徑…）", text: $searchText)
                        .textFieldStyle(.plain)
                        .accessibilityIdentifier("local-repo.search")
                }
                .padding(.horizontal, 12)
                .frame(height: 40)
                .background(repoSurface, in: RoundedRectangle(cornerRadius: 9))
                .overlay(RoundedRectangle(cornerRadius: 9).stroke(repoStroke))

                Button { catalog.addFolders() } label: {
                    Label("新增 Repo", systemImage: "plus")
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(isIsolatedUIValidation)
                .accessibilityIdentifier("local-repo.add")

                Button { catalog.rescan() } label: {
                    Label(catalog.isScanning ? "掃描中" : "重新掃描", systemImage: "arrow.clockwise")
                }
                .disabled(catalog.isScanning || catalog.items.isEmpty)
                .controlSize(.large)
                .accessibilityIdentifier("local-repo.rescan")
            }

            HStack(alignment: .top, spacing: 14) {
                repoList
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                ScrollView { repoDetails }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            }

            if !catalog.notice.isEmpty {
                Text(catalog.notice)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .alert("編輯本機顯示別名", isPresented: $editingAlias) {
            TextField("別名", text: $aliasDraft)
            Button("取消", role: .cancel) {}
            Button("儲存") {
                if let id = catalog.selectedID { catalog.rename(id, to: aliasDraft) }
            }
        } message: {
            Text("此別名只影響本機清單顯示。")
        }
        .confirmationDialog(
            "更新 Cloud 上此 Mac 的 planloop Repository 位置？",
            isPresented: $isConfirmingRepositoryRebind,
            titleVisibility: .visible,
        ) {
            Button("確認重新綁定") {
                guard let repositoryRebindConfirmationTarget else { return }
                store.explicitlyRebindConfiguredRepositories(expectedPlanloopRoot: repositoryRebindConfirmationTarget)
                self.repositoryRebindConfirmationTarget = nil
            }
            Button("取消", role: .cancel) {
                repositoryRebindConfirmationTarget = nil
            }
        } message: {
            if let target = repositoryRebindConfirmationTarget {
                Text("""
                目標 Repo 路徑：\(target.path)
                Remote：\(target.normalizedRemoteIdentity ?? "NOT_PROVEN")
                Default branch：\(target.defaultBranch ?? "NOT_PROVEN")

                確認後會再次驗證 Repo 身分。只有既有 Cloud Repository、Desktop lease 與 revisions 都通過，且 Cloud 新鮮讀回與此位置完全一致後，才保存本機位置；不建立 Repository、不授予 Writer 權限。
                """)
            } else {
                Text("尚未固定唯一的 planloop Repo 目標；不會呼叫 Cloud declaration。")
            }
        }
        .padding(20)
        .onAppear {
            if !isIsolatedUIValidation { catalog.scanInitiallyIfNeeded() }
        }
        .accessibilityIdentifier("planloop.local-repo-page")
    }

    private var repoList: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("本地 Repo（\(catalog.items.count)）")
                    .font(.headline)
                Spacer()
                Text("依名稱排序")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if filteredItems.isEmpty {
                ContentUnavailableView(
                    catalog.items.isEmpty ? "尚未加入 Repo" : "沒有符合的 Repo",
                    systemImage: "folder.badge.questionmark",
                    description: Text(catalog.items.isEmpty ? "選擇本機儲存庫加入清單。" : "請改用名稱、別名或路徑搜尋。"),
                )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(spacing: 7) {
                        ForEach(filteredItems.sorted { $0.displayAlias.localizedStandardCompare($1.displayAlias) == .orderedAscending }) { item in
                            repoRow(item)
                        }
                    }
                }
            }
        }
        .padding(12)
        .background(repoPanel, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(repoStroke))
    }

    private func repoRow(_ item: LocalRepositoryEntry) -> some View {
        let selected = catalog.selectedID == item.id
        let status = catalog.status(for: item)
        return Button {
            catalog.selectedID = item.id
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "folder.fill")
                    .font(.title3)
                    .foregroundStyle(.blue)
                    .frame(width: 36, height: 36)
                    .background(.blue.opacity(0.16), in: RoundedRectangle(cornerRadius: 8))
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 5) {
                        Text(item.displayAlias)
                            .font(.callout.weight(.semibold))
                            .lineLimit(1)
                        if item.isDefault {
                            Text("預設")
                                .font(.caption2.weight(.semibold))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(.blue.opacity(0.5), in: Capsule())
                        }
                    }
                    Text(displayPath(item.path))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 4)
                VStack(alignment: .leading, spacing: 3) {
                    Label(status.title, systemImage: status == .verified ? "circle.fill" : "exclamationmark.circle.fill")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(statusColor(status))
                    Text(worktrees(item))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Image(systemName: "chevron.right")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .padding(9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(selected ? Color.blue.opacity(0.20) : repoSurface, in: RoundedRectangle(cornerRadius: 9))
            .overlay(RoundedRectangle(cornerRadius: 9).stroke(selected ? Color.blue.opacity(0.85) : repoStroke, lineWidth: selected ? 1.5 : 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("local-repo.row.\(item.id.uuidString)")
    }

    private var repoDetails: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let item = catalog.selected {
                let selectedCanonicalPath = BundleRuntimeLocator.canonicalFilesystemPath(item.path)
                    ?? URL(fileURLWithPath: item.path).standardizedFileURL.path
                let configuredRoot = store.configuration.roots.first {
                    (BundleRuntimeLocator.canonicalFilesystemPath($0.path)
                        ?? URL(fileURLWithPath: $0.path).standardizedFileURL.path) == selectedCanonicalPath
                }
                let planloopRoots = store.configuration.roots.filter { $0.alias == "planloop" }
                let configuredPlanloopRoot = planloopRoots.count == 1 ? planloopRoots.first : nil
                let targetIsDifferent = configuredPlanloopRoot.map {
                    (BundleRuntimeLocator.canonicalFilesystemPath($0.path)
                        ?? URL(fileURLWithPath: $0.path).standardizedFileURL.path) != selectedCanonicalPath
                } ?? false
                let current = store.identityLifecycleService.currentAuthority
                let connected = configuredRoot.map { root in
                    current?.repositoryBindings.contains { $0.root.path == root.path } == true
                } ?? false
                let active = connected && current?.repositoryBindings.contains {
                    $0.root.path == configuredRoot?.path && $0.repositoryId == current?.repositoryId
                } == true
                HStack(spacing: 12) {
                    Image(systemName: "folder.fill")
                        .font(.title2)
                        .foregroundStyle(.blue)
                        .frame(width: 48, height: 48)
                        .background(.blue.opacity(0.18), in: RoundedRectangle(cornerRadius: 10))
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(item.name).font(.title3.weight(.bold)).lineLimit(1)
                            if item.isDefault { Text("預設 Repo").font(.caption2).padding(5).background(.blue.opacity(0.5), in: Capsule()) }
                        }
                        Text("本機 Git 儲存庫").font(.caption).foregroundStyle(.secondary)
                    }
                }

                HStack(spacing: 8) {
                    Button { catalog.reveal(item) } label: { Label("開啟資料夾", systemImage: "folder") }
                    Button {
                        aliasDraft = item.displayAlias
                        editingAlias = true
                    } label: { Label("編輯別名", systemImage: "pencil") }
                    .accessibilityIdentifier("local-repo.edit-alias")
                }
                .controlSize(.large)
                .disabled(isIsolatedUIValidation)

                if configuredPlanloopRoot != nil, targetIsDifferent {
                    Button("重新綁定 Cloud 位置至此 Repo…", systemImage: "arrow.triangle.2.circlepath") {
                        bindingError = nil
                        guard let target = store.prepareRepositoryRebindConfirmationTarget(at: item.path) else {
                            bindingError = store.notice
                            return
                        }
                        repositoryRebindConfirmationTarget = target
                        isConfirmingRepositoryRebind = true
                    }
                    .disabled(isIsolatedUIValidation)
                    .accessibilityIdentifier("local-repo.rebind-cloud-location")
                    if let bindingError {
                        Label(bindingError, systemImage: "exclamationmark.circle")
                            .font(.callout)
                            .foregroundStyle(DesktopPalette.warning)
                    }
                }

                VStack(spacing: 0) {
                    detailRow("本機路徑", value: displayPath(item.path), icon: "folder")
                    Divider()
                    detailRow("本機遠端來源", value: catalog.inspections[item.id]?.remoteIdentity ?? "尚未確認", icon: "link")
                    Divider()
                    detailRow("已登記來源", value: configuredRoot?.normalizedRemoteIdentity ?? "尚未登記", icon: "checkmark.shield")
                    Divider()
                    detailRow("預設分支", value: configuredRoot?.defaultBranch ?? "尚未取得", icon: "arrow.triangle.branch")
                    Divider()
                    detailRow("Cloud 繫結", value: active ? "目前工作" : connected ? "已驗證位置" : configuredRoot == nil ? "本機清單" : "尚未讀回", icon: "lock.shield")
                    Divider()
                    detailRow("Alias", value: item.displayAlias, icon: "tag")
                    Divider()
                    detailRow("Worktrees", value: worktrees(item), icon: "point.3.connected.trianglepath.dotted")
                    Divider()
                    detailRow("最近驗證", value: item.lastVerifiedAt?.formatted(date: .abbreviated, time: .shortened) ?? "尚未驗證", icon: "clock")
                    Divider()
                    detailRow("預設 Repo", value: item.isDefault ? "是" : "否", icon: "star")
                    Divider()
                    detailRow("狀態", value: catalog.status(for: item).title, icon: "checkmark.circle")
                }
                .background(repoSurface, in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(repoStroke))

                HStack {
                    if !item.isDefault {
                        Button("設為預設") { catalog.setDefault(item.id) }
                    }
                    if !catalog.isAuthorityRoot(item) {
                        Button("從清單移除", role: .destructive) { catalog.remove(item.id) }
                    }
                }
                .disabled(isIsolatedUIValidation)
                Text("只管理此 Mac 的清單；Cloud 權限與既有綁定不會因此改變。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ContentUnavailableView("選擇 Repo", systemImage: "folder", description: Text("選擇左側的 Repo 查看詳細資訊。"))
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .padding(16)
        .background(repoPanel, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(repoStroke))
        .accessibilityIdentifier("local-repo.details")
    }

    private func detailRow(_ label: String, value: String, icon: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon).frame(width: 20).foregroundStyle(.secondary)
            Text(label).font(.callout.weight(.medium))
            Spacer(minLength: 8)
            Text(value)
                .font(.callout)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
                .help(value)
                .textSelection(.enabled)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
    }

    private func worktrees(_ item: LocalRepositoryEntry) -> String {
        guard let inspection = catalog.inspections[item.id], inspection.status == .verified,
              let count = inspection.worktreeCount else { return "待確認" }
        return "\(count) 個 Worktree"
    }

    private func statusColor(_ status: LocalRepositoryStatus) -> Color {
        switch status {
        case .verified: return .green
        case .pending: return .yellow
        case .pathUnavailable: return .red
        }
    }

    private func displayPath(_ path: String) -> String {
        let userHome = NSHomeDirectory()
        guard path == userHome || path.hasPrefix(userHome + "/") else { return path }
        return "~" + String(path.dropFirst(userHome.count))
    }

    private var repoPanel: Color {
        colorScheme == .dark ? Color(red: 0.075, green: 0.115, blue: 0.19) : Color(nsColor: .controlBackgroundColor)
    }

    private var repoSurface: Color {
        colorScheme == .dark ? Color(red: 0.10, green: 0.15, blue: 0.24) : Color(nsColor: .textBackgroundColor)
    }

    private var repoStroke: Color {
        colorScheme == .dark ? .white.opacity(0.12) : .black.opacity(0.14)
    }
}
