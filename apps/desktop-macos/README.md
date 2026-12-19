# PlanLoop Desktop

PlanLoop Desktop 是 macOS SwiftUI 桌面應用程式，負責讓團隊成員在本機：

1. 選擇一個或多個 local repo。
2. 啟動 bundled Node.js readonly MCP runtime（正式 managed upstream 為 `127.0.0.1:8888`）。
3. 啟動 bundled `cloudflared` child process。
4. 觀察 local liveness、MCP protocol readiness、managed transport reachability 與 Cloud authority 狀態。
5. 管理本機 process lifecycle 與由 PlanLoop Cloud 核發的一次性 managed transport bootstrap。

Desktop 不會把 absolute local path 或 file content 上傳至 Cloud，也不會把 tunnel reachability 當成 authorization proof。

## Menu Bar 與浮動 HUD

正式 App 由 `MenuBarExtra` 提供常駐入口，`PlanLoopFloatingHUDController` 管理既有 Token／用量浮動 HUD；啟動時不建立大型 `WindowGroup`。Repo、帳號與設定頁由 Menu Bar 控制台明確開啟，HUD 與設定各用既有生命週期，不建立第二個 App。

## Menu Bar 與浮動 HUD

正式啟動入口使用 macOS `MenuBarExtra` 與既有 `PlanLoopFloatingHUDController`。App 不建立自動開啟的大型 `WindowGroup`；工作區、Repo、帳號與設定內容由 Menu Bar 的分頁及 HUD 明確操作。HUD 的 Token／用量投影沿用既有 observer、quota bridge 與偏好設定生命週期。

## GPT Web 授權模型

Cloudflare Tunnel 只提供 HTTPS reachability。GPT Web 的 PlanLoop MCP app 仍必須在 ChatGPT Web 的 Settings → Apps 中另外完成：

- 連接 MCP app endpoint。
- 透過 PlanLoop Cloud 完成 external OIDC／OAuth authorization。
- `Scan Tools`。
- 使用 readonly tool 完成實際連線測試。

因此「Cloudflare Tunnel 已連線」與「GPT Web PlanLoop app 已授權」是兩個不同狀態。Desktop 只提供設定入口與狀態提示，不會偽造 GPT Web authorization。

Desktop 對 PlanLoop Cloud 使用 public-native OAuth 2.0 Authorization Code +
PKCE（S256）流程，透過 `ASWebAuthenticationSession` 完成登入；不保存
client secret，也不把 ID token 當作 PlanLoop identity authority。Enrollment
以 human access token 加 device-key signature 完成，背景 heartbeat 只使用
Keychain-backed device proof，不要求 human bearer token。

## 建置與執行

```bash
./script/build_and_run.sh --verify
```

### Local Development Build

`./script/build_and_run.sh --verify` uses the existing Debug configuration,
builds the local app and verifies that it launches. The standard bundle does
not include the user's Codex executable or account; PlanLoop OAuth remains in
its dedicated Keychain service.

### Internal Acceptance Build

Use the existing package mode for an optimized, local-only package check. It
does not launch the app, install it, or upload the bundle:

```bash
acceptance_root="$(mktemp -d /private/tmp/pla-ia.XXXXXX)"
tmp_root="$(mktemp -d /private/tmp/pla-tmp.XXXXXX)"
mkdir -m 700 "$acceptance_root/module-cache"
# Set these three inputs to the locally verified, pinned files under /private/tmp.
: "${PLANLOOP_NODE_RUNTIME_ARCHIVE:?set the pinned Node archive}"
: "${PLANLOOP_CLOUDFLARED_BIN:?set the pinned cloudflared binary}"
: "${PLANLOOP_RIPGREP_ARCHIVE:?set the pinned ripgrep archive}"
PLANLOOP_SWIFT_CONFIGURATION=release \
PLANLOOP_DESKTOP_SOURCE_IDENTITY_MODE=GIT_EXACT_HEAD \
PLANLOOP_SWIFT_BUILD_PATH="$acceptance_root/swift-build" \
PLANLOOP_APP_DIST_DIR="$acceptance_root/dist" \
TMPDIR="$tmp_root" \
  ./script/build_and_run.sh package
```

Use a short `TMPDIR` under `/private/tmp`; Companion test socket paths have a
103-byte limit. The canonical Desktop runtime manifest declares Codex
`NOT_INCLUDED`, matching the product boundary. Any future build that changes it
to `INCLUDED` must still provide both pinned official signed-binaries and
signing-report ZIPs and pass the script's strict runtime signature checks.

### Production Distribution Release

**Status: `DEFERRED_RELEASE`.** Owner-only internal use does not require a
Developer ID distribution package or notarization. Those checks remain a
separate release gate for when external macOS distribution is actually needed;
an Internal Acceptance package is not a Production Release.

建置腳本會：

- 建立 SwiftUI `.app` bundle。
- 將指定的 Node runtime 與 `cloudflared` 放入 `Contents/Resources/Runtime`。
- 建置並封裝 `PlanLoopMCP` 的 `dist` 與 runtime dependencies。
- 以 child process 方式由 Desktop 管理 runtime 與 tunnel。
- 使用 ad-hoc code signing 產生本機可測試 bundle；Developer ID、notarization 與正式發佈仍屬後續 distribution gate。

可用環境變數覆寫 packaging input：

```bash
PLANLOOP_NODE_RUNTIME=/path/to/pinned/node \\
PLANLOOP_CLOUDFLARED_BIN=/path/to/cloudflared \\
PLANLOOP_RIPGREP_BIN=/path/to/pinned/rg \\
./script/build_and_run.sh --verify
```

這些路徑只用於建置時封裝；App 執行期不 fallback 至 system Node 或 system ripgrep。
bundled MCP runtime 會透過 `MCP_RG_BIN` 明確使用
`Contents/Resources/Runtime/rg`。

## 本機安全邊界

- Desktop 不要求使用者管理或輸入 Cloudflare token；Cloud authority 只在
  ACTIVE device／lease／control session／endpoint binding 完整後核發短效
  bootstrap。若 Cloud bootstrap 不可用，Desktop 會 fail closed，不會以舊的
  Keychain token 啟動 managed tunnel。
- 執行 tunnel 時只建立權限為 `0600` 的 ephemeral token file，停止後刪除。
- Local MCP runtime 維持 readonly filesystem policy。
- Desktop 不提供 remote runtime start／stop，也不提供 Git mutation。
- `health_liveness` 與 `MCP protocol readiness` 分開判定。

## 啟動行為

正式 Desktop 流程會先完成 PlanLoop Cloud 的 external OIDC 登入與
device／lease／control session／endpoint authority binding。Cloud 隨後透過
`managed-transport/bootstrap` 核發一次性短效 credential；Desktop 僅在記憶體
中接收，寫入權限為 `0600` 的 ephemeral token file 供 bundled `cloudflared`
使用，停止或 process 結束後立即刪除。Desktop 不會保存、顯示或要求使用者
輸入 Cloudflare token，也不會嘗試修改 tunnel、DNS 或 Cloud deployment。

`MCP Root Manager.command` 是暫時的 `mcp-local` 入口，固定使用
`127.0.0.1:8787` 與 legacy `mcp-roots.conf`，不建立 Desktop descriptor，也不
取代正式 authority。若要讓它建立 named tunnel，必須提供屬於 `mcp-local` 的
token/config；不要把 `planloop-tunnel` token 混用到這條 temporary lane。

手動的「啟動 runtime + tunnel」與「停止 runtime + tunnel」按鈕仍保留，供
故障復原與明確停止使用。Desktop 不會自動讀取 Repo 裡的 token 檔，也不會把
token 寫回 Repo。
