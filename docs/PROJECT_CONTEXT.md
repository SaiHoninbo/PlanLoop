# PROJECT_CONTEXT

## 專案定位

本專案是 `readonly-filesystem-mcp`，用途是提供一個唯讀的 filesystem MCP server，讓支援 MCP 的客戶端可以透過單一或多個 allowlisted roots，安全地列目錄、讀取文字檔與搜尋文字內容。

本 repo 的產品本體不是 `pixiu`，也沒有把 `superpower` 當成應用依賴：

- `pixiu` 在本專案中只代表文件範例或本機 multi-root 設定中的外部 repo alias
- `superpower` / `.superpowers/` 屬於工作流輔助資產，不屬於 runtime 業務模組

本專案的核心責任有兩塊：

1. 提供唯讀 Filesystem MCP server
2. 提供 orchestrator / plan review artifact workflow，支援審查、交接與 execution gate 前置流程

## 核心功能模組

### 1. 唯讀 Filesystem MCP Server

這是主要產品模組，負責對外提供 MCP over HTTP 能力與三個唯讀工具。

主要職責：

- 啟動 HTTP MCP server
- 提供 `/mcp`、`/health`、`/status`
- 支援 single-root 與 multi-root 模式
- 嚴格限制所有路徑都在 allowlisted root 內
- 隱藏敏感或不允許暴露的檔案與目錄

對外工具：

- `list_dir`
- `read_file`
- `search_text`

相關子模組：

- `config`：解析 `--root`、`--root-map`、`--port`、`--host`、`--allowed-host` 與各種 limits
- `policy`：驗證 root、解析 scoped path、阻擋 path traversal、symlink escape、deny patterns、binary file 與 oversized file
- `status`：輸出 health/status payload
- `tools`：註冊與實作 `list_dir`、`read_file`、`search_text`

### 2. Orchestrator / Plan Review Artifact Workflow

這是 repo 內的輔助流程模組，負責建立與串接一組 review / handoff / approval artifacts。它不是 MCP 對外工具本體，而是 repo 內部的 CLI / artifact workflow。

主要職責：

- 建立 run 目錄與初始 artifacts
- 產生給 Codex plan reviewer 使用的 review request
- 匯入 review 結果
- 將 review 結果正規化成 decision artifact
- 根據 decision route 到對應 handoff
- 驗證 artifact chain 是否一致
- 在 human approval 存在時建立 execution gate 決策

重要原則：

- orchestrator 產物屬於審查、交接、核准流程
- `execution-prep-handoff.md` 不等於執行授權
- execution gate 也只是在界定授權邊界，不代表已經執行任何修改

## 資料流與執行流程

### MCP server 主流程

1. `config` 解析啟動參數、root mappings、host 與輸出限制
2. `policy` 建立 root policy context，驗證 root 是否存在且可存取
3. `index` 建立 MCP server 並註冊三個唯讀工具
4. MCP request 進入後，由工具層呼叫 `policy` 處理 path scope 與安全檢查
5. 工具輸出統一回傳結構化 envelope，包含 `warnings`、`errors`、`truncated`

### MCP tool 行為摘要

- `list_dir`：列出目錄內容；multi-root 模式在 `.` 可列出 aliases
- `read_file`：只允許讀取一般文字檔；拒絕 binary file、目錄、過大檔案與不合法 scope
- `search_text`：優先使用 `rg`；若不可用則 fallback 到 filesystem traversal；全程受 deny patterns、result budget 與 output budget 限制

### Orchestrator 主流程

1. 建立 `.orchestrator/runs/<runId>/`
2. 寫入：
   - `request.md`
   - `repo-context-pack.md`
   - `plan-draft.md`
   - `execution-handoff.md`
3. 產生 `codex-plan-review-request.md`
4. 匯入外部 review 結果，產生：
   - `codex-plan-review-result.md`
   - `codex-plan-review-summary.json`
5. 將 review summary 正規化成 `codex-plan-review-decision.json`
6. 根據 decision outcome 產生 `codex-plan-review-handoff.json`
7. 消費 handoff，產生 downstream artifact，例如 `execution-prep-handoff.md`
8. 驗證 artifact chain 完整性
9. 在 human approval 存在時，才可能建立 execution gate decision

## 安全與邊界規則

### Filesystem 與 scope 邊界

- 所有檔案讀取都必須落在 allowlisted root 內
- 不允許 absolute path
- 不允許 path traversal
- 不允許透過 symlink escape root
- multi-root 模式必須使用 alias-scoped path
- multi-root 是 connector 的 scope 能力，不代表各 repo 之間有業務耦合

### Deny patterns 與內容限制

預設 deny patterns 包含但不限於：

- `.env` / `.env.*`
- `*.pem`
- `*.key`
- `id_rsa`
- `.git/**`
- `node_modules/**`
- `dist/**`
- `build/**`
- `.next/**`

其他限制：

- 不讀 binary file
- 不讀超過 `maxFileBytes` 的檔案
- 工具輸出與 structured content 都受 byte budget 限制
- `search_text` 查詢長度與最大結果數量受限制

### 執行邊界

本 repo 不提供以下 runtime 能力：

- write
- edit
- delete
- move
- create-directory
- repo-aware git tools
- arbitrary shell

orchestrator 雖然處理 review / approval artifacts，但它本身不代表已授權或已執行實際檔案修改。特別是：

- review artifacts 不等於 execution authorization
- `execution-prep-handoff.md` 不等於 execution authorization
- execution gate decision 不等於實際 execution

## 部署與運維相關，但非核心業務

以下內容屬於部署、啟停或本機運維輔助，不是產品本體業務模組：

- `scripts/*`：啟停本機 MCP server、切換 root、restart tunnel、run named tunnel、validate tunnel
- `mcp-roots.conf`：本機多 repo 對映設定
- `cloudflared/*`：固定 URL / named tunnel 所需設定
- `.mcp-runtime/`：runtime state

這些部分的責任是支援本機使用與 Cloudflare tunnel 連線，不改變 MCP tool contract，也不代表額外業務邏輯。

## 明確不包含的能力

本專案目前不包含：

- 檔案寫入或編輯工具
- git 狀態讀取或 repo-aware 分析工具
- 任意 shell 執行
- 資料庫
- 使用者 / 權限系統
- 付款、訂單、發票、POS、LINE、外送平台等商業模組
- 專案間的共享業務流程

如果文件或設定中提到其他 repo 名稱，例如 `pixiu`、`planloop`、`idin_*`，那是 multi-root 或本機對映的使用情境，不代表這些專案的業務邏輯屬於本 repo。

## 對外介面與既有契約

這份文件描述的是既有實作，不應被解讀成 API 變更。

現有對外介面包括：

- MCP tools：`list_dir`、`read_file`、`search_text`
- HTTP endpoints：`/mcp`、`/health`、`/status`
- orchestrator artifacts：`request.md`、`repo-context-pack.md`、`plan-draft.md`、`execution-handoff.md`，以及後續 review / summary / decision / handoff 產物

後續若要新增能力，應優先延續目前契約與模組邊界，不要把外部 repo alias、代理技能或運維腳本誤擴張成產品業務功能。

## 後續文件建議

目前先以這份 `PROJECT_CONTEXT` 作為權威總覽文件即可。

若後續需求變複雜，再考慮拆出：

- `MODULE_MAP.md`：更細的模組責任與檔案對應
- `ARCHITECTURE.md`：更完整的技術架構圖與互動關係
- `BUSINESS_RULES.md`：若未來 orchestrator 流程衍生更嚴格的審查規則，再獨立整理

在沒有明確擴張需求前，應優先維持單一權威文件，避免多份文件漂移。
