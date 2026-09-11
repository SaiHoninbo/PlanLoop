# PlanLoop Desktop

PlanLoop Desktop 是 macOS SwiftUI Internal Beta MVP，負責讓團隊成員在本機：

1. 選擇一個或多個 local repo。
2. 啟動 bundled Node.js readonly MCP runtime（正式 managed upstream 為 `127.0.0.1:8888`）。
3. 啟動 bundled `cloudflared` child process。
4. 觀察 local liveness、MCP protocol readiness、tunnel reachability 與 Cloudflare Access 狀態。
5. 管理本機 process lifecycle 與既有的受管 tunnel credential primitive。

Desktop 不會把 absolute local path 或 file content 上傳至 Cloud，也不會把 tunnel reachability 當成 authorization proof。

## GPT Web 授權模型

Cloudflare Tunnel 只提供 HTTPS reachability。GPT Web 的 PlanLoop MCP app 仍必須在 ChatGPT Web 的 Settings → Apps 中另外完成：

- 連接 MCP app endpoint。
- 選擇並完成 Cloudflare Access／OAuth authorization。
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

- 受管 tunnel credential 儲存在 macOS Keychain；一般使用者不需要貼上或管理 Cloudflare token。
- 執行 tunnel 時只建立權限為 `0600` 的 ephemeral token file，停止後刪除。
- Local MCP runtime 維持 readonly filesystem policy。
- Desktop 不提供 remote runtime start／stop，也不提供 Git mutation。
- `health_liveness` 與 `MCP protocol readiness` 分開判定。

## 啟動行為

正式 Desktop 流程是 managed runtime：使用者在 Desktop 中加入本地 repo，完成
Cloud repository authority／device enrollment；收到 ACTIVE authority 後，Desktop
才會啟動唯讀 managed runtime `127.0.0.1:8888`，並使用既有的受管 tunnel
credential 將外部 route 提供給 Plugin。一般使用者不應被要求複製 Cloudflare
token，也不應自行建立或修改 tunnel／DNS。現階段自動 provisioning（由產品替
一般使用者取得或輪替 tunnel credential）仍是尚未完成的產品缺口；內部測試環境
可使用預先配置在 macOS Keychain 的 credential。外部公開 origin 與 route 屬部署
設定，產品 canonical origin 為 `mcp.foodiebro.tech`。

`MCP Root Manager.command` 是 developer-only 的 break-glass `mcp-local` 入口，固定
使用 `127.0.0.1:8787` 與 legacy `mcp-roots.conf`，不建立 Desktop descriptor，也
不取代正式 authority。它不是一般使用者的 Plugin 入口；若要讓它建立 named
tunnel，必須提供屬於 `mcp-local` 的 token/config，且不得與 managed runtime 的
credential 混用。

「啟動 runtime + tunnel」與「停止 runtime + tunnel」控制仍保留給內部維運與
故障復原使用；一般使用者流程不要求操作這些控制。Desktop 不會自動讀取 Repo
裡的 token 檔，也不會把 token 寫回 Repo。
