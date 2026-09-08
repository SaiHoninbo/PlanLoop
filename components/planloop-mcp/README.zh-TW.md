# PlanLoop 唯讀 filesystem MCP

語言：[English](README.md) · 繁體中文

PlanLoopMCP 是唯讀 filesystem connector。Desktop 正式 managed runtime 使用
8788 port（`planloop-tunnel` 的本機 upstream），並以 Cloud 驗證過的 repository discovery 與 request-scoped
repository authority 運作；它不會把一組本機 roots 當成 ambient authority
直接暴露給呼叫端。

## Canonical public flow

```text
Desktop repository declaration
  → Cloud discovery authority
  → list_repositories / resolve_repository
  → explicit canonical alias
  → short-lived single-repository capability
  → list_dir / read_file / read_files / search_text
```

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

雙擊 `MCP Root Manager.command` 會顯示完整入口選單。`1–9` 是暫時的
`mcp-local` 本機唯讀入口：固定綁定 `127.0.0.1:8787`、讀取 legacy
`mcp-roots.conf`，包含啟動、health、URL、列出 repo、新增 repo（手動／剪貼簿）、
移除 repo、編輯設定與清空 legacy repo 清單；它不要求 Desktop descriptor，也不
取得 Cloud authority。Desktop managed Root Manager 的完整 `D1–D13` 選項則直接保留
在同一個畫面，使用正式 `8788` 與 declaration／authority 流程。若設定了 mcp-local
的 tunnel token/config，選項 `1` 可以把同一個 8787 upstream 交給 named tunnel；
token 所屬 tunnel identity 仍由 Cloudflare 設定決定，`.command` 不會替換它。為相容
舊的離開輸入，`13` 也會直接離開。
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

Desktop 正式流程則先 materialize 私有且不含 secret 的 runtime descriptor、device
mapping 與 local approval ledger；Root Manager（若手動執行）驗證這些檔案後，
啟動本機 `8788` managed server（收到 ACTIVE authority 後由 Desktop readiness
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
它們在 managed 8788 上一律禁止，也不是 repository authority。8787 只代表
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
- absolute path、traversal、symlink escape、binary read、oversize output 與
  credential leaves 都會 fail closed；
- search 與 directory traversal 有全域 work／output budget；
- accepted `.mcp-runtime` PM evidence 仍可讀取，但 tunnel-token 等精確
  credential leaf 一律禁止。

PlanLoopMCP 不提供 write、edit、delete、move、shell 或 Git tool，也不持有
Cloud human bearer credential。Provider Goal lifecycle 與 PM acceptance 仍是
不同的 authority boundary。
