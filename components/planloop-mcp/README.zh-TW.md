# PlanLoop 唯讀 filesystem MCP

語言：[English](README.md) · 繁體中文

PlanLoopMCP 包含既有的唯讀 filesystem connector 與 Cloud-authoritative
Projects MCP surface。filesystem connector 的 8787／8888 本機 process 僅保留作
移轉與相容性驗證，並非 cloud-native remote profile 的必要條件。cloud-native
profile 提供遠端 `/mcp` endpoint，以 PlanLoop human bearer 向 Cloud 驗證，且不會把
本機 roots 當成 ambient authority 直接暴露給呼叫端。

## Legacy filesystem flow（移轉相容）

```text
Desktop repository declaration
  → Cloud discovery authority
  → list_repositories / resolve_repository
  → explicit canonical alias
  → short-lived single-repository capability
  → list_dir / read_file / read_files / search_text
```

## Cloud-native remote MCP profile

既有的 Cloud-authoritative Projects MCP implementation 可以脫離 Desktop managed
runtime，直接作為遠端 HTTP upstream。建置與啟動：

```bash
npm run build
npm run start:cloud-native
```

此 profile 使用部署平台提供的 `PORT`（若提供也會讀取 `HOST`），必須設定
`PLANLOOP_PROJECTS_PUBLIC_ORIGIN` 與 `PLANLOOP_PROJECTS_CLOUD_URL`（或
`PLANLOOP_CLOUD_URL`），只接受由 PlanLoop Cloud 驗證的 human bearer。它提供
`/mcp` 與 protected-resource metadata，不選擇 8787、8888、本機 filesystem root，
也不把 Cloudflare Access 當成一般使用者 authority。既有 `start`／`start:projects`
指令仍保留給本機及移轉相容性驗證，直到遠端部署另外完成資格驗證。

Process 可以保留一個非 authority 的 `planloop` bootstrap root，讓 runtime
identity 與 `/status` 維持穩定（`root_count=1`）。每個 public filesystem
request 都會重新綁定到一個經 Cloud 選定、由 device 宣告的 repository。
Bootstrap root 絕不是 first-root fallback。

Public invariants：

- filesystem request 必須明確提供 alias；
- 未提供 alias：`REPOSITORY_SELECTION_REQUIRED`；
- alias 不存在：`REPOSITORY_ALIAS_NOT_FOUND`；
- alias 不唯一：`REPOSITORY_ALIAS_AMBIGUOUS`；
- path、local approval、filesystem identity、location revision 或 registry
  revision 過期／不符：`REPOSITORY_AUTHORITY_MISMATCH`；
- 禁止 global root switching、first-root fallback、cross-repository capability，
  `MembershipRepositoryAssignment` 也不是 discovery authority；
- discovery／status 不得暴露本機 path、credential、assertion、capability、
  mapping file 或 raw provider evidence。

## Root Manager

雙擊 `MCP Root Manager.command` 會顯示完整入口選單。`1–10` 是暫時的
`mcp-local` 本機唯讀入口：固定綁定 `127.0.0.1:8787`、讀取 legacy
`mcp-roots.conf`，包含啟動、health、URL、列出 Root、新增 Root（手動／剪貼簿）、
移除 Root、修改 alias、唯讀檢視設定、可選擇單檔 Codex 遮蔽診斷授權與清空 legacy Root 清單；它不要求 Desktop descriptor，也不
取得 Cloud authority。Desktop managed Root Manager 的完整 `D1–D13` 選項則直接保留
在同一個畫面，使用正式 `8888` 與 declaration／authority 流程。若設定了 mcp-local
的 tunnel token/config，選項 `1` 可以把同一個 8787 upstream 交給 named tunnel；
token 所屬 tunnel identity 仍由 Cloudflare 設定決定，`.command` 不會替換它。為相容
舊的離開輸入，`13` 也會直接離開。

選項 `5`、`6` 可加入精確的 `REPOSITORY`、`EVIDENCE` 或 `DIRECTORY` Root。
管理器會先標準化實際路徑、確認是否為 Git top-level，並顯示精確路徑、HEAD、
Branch、有界 Git 狀態（`CLEAN`、`DIRTY` 或 `UNKNOWN`）及 Worktree 關係，再要求
確認。非 Git 資料夾必須明確選擇 `EVIDENCE` 或 `DIRECTORY`。確認後會一併寫入
標準路徑與 Root Type Metadata 並重新讀回；Root 清單會顯示類型、可用狀態、
Read／Git Capability 與本次 identity 驗證結果。已有 Build 時會透過同一組本機
tool handler 執行有界 `list_dir`、`read_file`、`search_text` Smoke Test，不會改動
正在運作的 8787 process。`D14` 維持有界掃描 Git Repo 與命名 Evidence；未知目錄僅
預覽，需用 `5` 或 `6` 對精確路徑加入。

精確的 `/`、`/private`、`/private/tmp`、整個 Home 與整個 `~/.codex` 仍會拒絕。
經明確選擇的工程子目錄可各自加入。`auth.json`、`config.toml`、Token、認證資料與
私鑰檔案都不提供原始內容讀取。`config.toml` 預設仍不可讀；使用者可另行確認
選項 `8` 的精確檔案遮蔽診斷授權，且會綁定當前 `CODEX_HOME/config.toml` 的 file
identity。下次啟動 8787 後，`list_dir` 會列出虛擬 `codex_config_diagnostics` 項目；
`read_file` 只回傳 allowlist 設定項是否存在及數量。`read_files` 和 `search_text`
不能使用這個虛擬來源。診斷不包含 TOML 值或原始內容，可由選項 `8` 撤銷。
這是單檔虛擬權限，不是第四種 Root Type，也不會列舉或開放整個 `.codex` 目錄。
選項 `1` 啟動的 8787 public local lane 會明確開啟 MCP 2026 modern protocol，
同時保留 2025 legacy 相容；一般直接執行的 runtime 仍維持 modern gate 關閉，
正式 managed `8888` 也不會繼承這個 opt-in。兩個協定 lane 共用同一組固定 20 個
唯讀工具與 annotations，不會因為啟用 discovery 而增加寫入能力。
首次使用若 legacy mapping 是空的，選項 `1` 會在互動式 Terminal 先提示輸入 repo
path 與 alias，再啟動 runtime。

若要先替 8787 加上本地 bearer guard，可在啟動 Root Manager 前明確設定
`MCP_LOCAL_AUTH_REQUIRED=true`。啟動器會在 `.mcp-runtime/mcp-local-auth-token`
建立一個 owner-only（`0600`）的隨機 token；除 `/health` 的最小 liveness response
外，`/mcp`、`/status`、console 與其他 route 都必須帶
`Authorization: Bearer <token>`。也可以直接指定
`MCP_LOCAL_AUTH_TOKEN_FILE=/absolute/path/to/token`，但該檔案必須是一般檔案且
權限為 owner-only。Token 不會寫入 log、status payload、repo 或 Cloud authority。
預設 token file 一旦存在，之後不帶環境變數的一般 Root Manager 重啟也會自動沿用，
避免因忘記旗標而把 8787 降回未保護狀態。
這是 8787 temporary lane 的防護，不是 8888 managed authority，也不等於 OAuth。
目前沒有 bearer/OAuth 設定的 OpenLoop connector 在啟用後會收到 `401
LOCAL_AUTH_REQUIRED`，需先完成 connector 的授權接線再使用 public tunnel；不要把
Cloudflare tunnel token 當成本地 bearer token。

若要給公開的 `mcp.foodiebro.tech` connector 使用正式 OAuth，請改用明確的
Cloudflare Access Managed OAuth 模式，不要把本機 bearer token 填進 connector。
8787 啟動器會從唯一的非秘密身分綁定
`config/access-identity-binding.json` 讀取 Cloudflare 設定；不要再把 team domain、
AUD 或 public origin 複製到其他 shell script／環境檔。綁定檔會在啟動前驗證，
不存在、格式錯誤或發生漂移時會 fail closed：

```bash
export MCP_LOCAL_AUTH_MODE=cloudflare_access
# 可省略，預設為：openid profile
export MCP_OAUTH_SCOPES="openid profile"
```

綁定檔保留完整 AUD，是因為 8787 必須用精確值比對傳入 assertion；digest 與長度
只供 readback／顯示，不能取代 AUD。正式 Desktop `8888` managed runtime 不讀取這份
綁定，也不繼承它的 authority；Desktop 只能透過既有 readiness surface 唯讀顯示驗證狀態。

接著在 Cloudflare Zero Trust 為 `mcp.foodiebro.tech` 建立／選擇 Access
application，開啟 MCP server 的 Managed OAuth，並把同一個 AUD tag 填入上面設定。
OAuth discovery 與 client flow 由公開 hostname 的 Cloudflare Access 處理；Cloudflare
轉送到 8787 origin 的是簽名的 `Cf-Access-Jwt-Assertion`。8787 會用 Access team
公開的 signing keys 驗證 JWT 的 issuer、audience、時間範圍與 RS256 簽章；此模式不接受
任意 `Authorization` header。`cloudflare_access` 與本機 bearer 模式互斥。ChatGPT
connector 仍填公開 URL：`https://mcp.foodiebro.tech/mcp`；`127.0.0.1:8787` 只是
Cloudflare origin，不是要填進 connector 的網址。

Desktop 正式流程則先 materialize 私有且不含 secret 的 runtime descriptor、device
mapping 與 local approval ledger；Root Manager（若手動執行）驗證這些檔案後，
啟動本機 `8888` managed server（收到 ACTIVE authority 後由 Desktop readiness
callback 啟動）。Desktop 的 Keychain token 必須是
`planloop-tunnel` 的 token；正式 runtime 不讀取 Repo 內的 mcp-local token。

Manager 可以顯示 declarations 與 revisions、驗證本機 filesystem identity、
檢查 localhost health/status，並說明 authenticated Desktop declaration flow。
在既有 authenticated API 尚未支援前，repository deactivation 固定顯示為
`UNAVAILABLE / PENDING SEPARATE AUTHENTICATED OPERATION`；刪除 legacy local
設定列不等於 Cloud deactivation。

## Build 與測試

使用既有 dependencies，不更動 lockfile：

```bash
npm ci --no-audit --no-fund
npm run check
npm test
```

Canonical server-only startup 會先 build `packages/shared-contracts`，再 build
MCP runtime，避免 stale `dist` 成為 authority。啟動時還必須具備：

- 不含 credential 的 HTTPS control-plane origin；
- opaque endpoint identity；
- Desktop materialize、權限為 private 的 mapping 與 approval 檔；
- canonical path hash、location／registry revisions 與本機 filesystem
  device／inode identity；
- 唯一且有效的 canonical PlanLoop bootstrap mapping。

## 僅供 disposable local development 的舊模式

Legacy `--root`、重複 `--root-map`、`npm run root:switch` 與
`npm run tunnel:restart` 只保留給非 public port 的 disposable 測試。
它們在 managed 8888 上一律禁止，也不是 repository authority。8787 只代表
`.command` 的 loopback-only `mcp-local` temporary lane；不得把它當成正式
Cloud authority，也不得因為兩個
checkout 的 remote、branch、HEAD 相同，就用這些舊流程互相替代。

Disposable 範例：

```bash
npm run build
npm start -- --root /private/tmp/mcp-fixture --port 8799
```

固定 connector URL 與 tunnel lifecycle 是獨立 operation。本次 source
integration 不會 deploy，也不會修改 Cloudflare、DNS、token 或既有 public
connector。

## 唯讀工具與限制

- `list_repositories`、`resolve_repository` 只回傳安全 metadata；
- `list_dir`、`read_file`、`read_files`、`search_text` 每次只在一個 bound root
  內運作。`read_files` 以相同 repository binding 按順序讀取最多八個檔案；
- `read_file` 可額外指定 1-based line range、byte limit 與 8KB preview。
  `read_files` 每個 item 預設 8KB、硬上限 16KB，整批 structured output 上限
  64KB，所有限制取最嚴格者；
- `search_text` 固定採 literal matching（`--fixed-strings`、`--no-config`），
  並保留 ripgrep／filesystem fallback 的 bounded budget；
- `repo_git_snapshot_get` 以明確 `repository_alias` 與本機 `comparison_ref` 回傳
  受限 Git 分支、HEAD、清潔度、對齊與變更路徑中繼資料；重用既有
  `observeReadonlyGit`，不重新整理 remote、不接受絕對路徑或 shell 輸入，也不執行 Git 寫入；
- absolute path、traversal、symlink escape、binary read、oversize output 與
  credential leaves 都會 fail closed；
- search 與 directory traversal 有全域 work／output budget；
- accepted `.mcp-runtime` PM evidence 仍可讀取，但 tunnel-token 等精確
  credential leaf 一律禁止。

PlanLoopMCP 不提供 write、edit、delete、move、shell 或 Git write tool，也不持有
Cloud human bearer credential。`repo_git_snapshot_get` 僅是唯讀 Git 快照；Provider
Goal lifecycle 與 PM acceptance 仍是不同的 authority boundary。
