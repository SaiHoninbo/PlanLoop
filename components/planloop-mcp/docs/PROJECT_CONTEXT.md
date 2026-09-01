# PROJECT_CONTEXT

## 專案定位

本專案是 `readonly-filesystem-mcp`，用途是提供一個唯讀的 filesystem MCP server，讓支援 MCP 的客戶端可以透過單一或多個 allowlisted roots，安全地列目錄、讀取文字檔與搜尋文字內容。

本 repo 的產品本體不是 `pixiu`，也沒有把 `superpower` 當成應用依賴：

- `pixiu` 在本專案中只代表文件範例或本機 multi-root 設定中的外部 repo alias
- `superpower` / `.superpowers/` 屬於工作流輔助資產，不屬於 runtime 業務模組

產品、授權、觀測與執行邊界以
`docs/planloop-product-boundary.md` 為 canonical authority；本文件只摘要目前
已實作能力與介面現況。

本專案的核心責任有兩塊：

1. 提供唯讀 Filesystem MCP server
2. 提供 orchestrator / plan review artifact workflow，支援審查、交接與 execution gate 前置流程

## 核心功能模組

### 1. 唯讀 Filesystem MCP Server

這是主要產品模組，負責對外提供 MCP over HTTP 能力與目前十七個唯讀 public
MCP tools。`/health`、`/status` 與 `/console/**` 是 HTTP / console surfaces，
不是 MCP tools。

主要職責：

- 啟動 HTTP MCP server
- 提供 `/mcp`、`/health`、`/status`
- 支援 single-root 與 multi-root 模式
- 嚴格限制所有路徑都在 allowlisted root 內
- 隱藏敏感或不允許暴露的檔案與目錄

對外工具：

- `list_dir`
- `read_file`
- `read_files`
- `search_text`

相關子模組：

- `config`：解析 fallback `--root`、explicit `--root-map` / `MCP_ROOTS`、
  device mapping / local approval file、host 與各種 limits
- `policy`：驗證 root、解析 scoped path、阻擋 path traversal、symlink escape、deny patterns、binary file 與 oversized file
- `status`：輸出 health/status payload
- `tools`：註冊與實作 filesystem reader、repository selection、Review Skills
  與 semantic readonly tools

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

Orchestrator 目前另有兩套 module-local、export-time Git observation：

- `repoVisibilityPack` 在明確 target root 收集 repo truth
- `reviewPackExport` 在 `process.cwd()` 收集 review-pack repo truth

這些觀測只用於 planning、review 與 evidence。它們不是 public MCP Git
tools、不是 shared canonical collector，也不會從 Git state 推導 execution
authorization。

### 3. 本機 Root 設定與 Startup Activation

目前有兩條不同的本機 root 路徑，不能視為同一套 approval flow。

#### Explicit configured roots 與 fallback root

- `MCP_ROOTS` 與可重複的 `--root-map` 形成
  `explicitConfiguredRoots`，非空時具有主要 precedence
- `--root` 形成 `fallbackRoot`，只有 explicit configured roots 為空時才
  進入 active roots
- `mcp-roots.conf` 由 `manage-mcp-roots.sh`、
  `start-multi-root-from-file.sh` 與 `start-multi-root.sh` 讀取並轉成重複的
  `--root-map`
- `mcp-roots.conf` 不是 approval store、`DeviceRepoMapping` store、cloud
  sync record、runtime authority 或 tracked product data

#### Device mapping 與 local approval activation

- `deviceRepoMappingsFile` 提供 device-local proposal metadata
- `localRootApprovalsFile` 提供 strict device-local startup declarations
- `activateApprovedStartupRoots()` 只在 startup evaluation 中合併合格 proposal
- `createPolicyContext()` 最終 materialize active root policy

Configured mapping file 只要存在就會載入並驗證；approval file 只在 mapping
與 approval activation input pair 都設定時載入。單獨設定 approval file 目前
不參與 activation。需要 activation 的 configured source 若無法讀取或驗證，
startup 會 fail closed。

完成 source loading 後，missing / non-approved / expired / stale approval、path、
permission、mapping status、canonical validation 或 alias 問題只拒絕 affected
proposal；eligible duplicate logical repo 或 canonical path conflict 會拒絕所有
affected eligible proposals。Unrelated valid proposals 與既有 explicit roots 會
保留，stale 或 unapproved duplicate metadata 不會阻擋有效 approved proposal。

## 資料流與執行流程

### MCP server 主流程

1. `parseConfig()` 解析啟動參數、root mappings、host 與輸出限制
2. `activateApprovedStartupRoots()` 評估 optional device mapping / local approval
3. `createPolicyContext()` 建立 root policy context，驗證 active roots
4. `createReadonlyApp()` 建立 HTTP / console surface 並註冊目前十七個唯讀 MCP tools
5. MCP request 進入後，由工具層呼叫 `policy` 處理 path scope 與安全檢查
6. 工具輸出統一回傳結構化 envelope，包含 `warnings`、`errors`、`truncated`

### MCP tool 行為摘要

- `list_dir`：列出目錄內容；multi-root 模式在 `.` 可列出 aliases
- `read_file`：只允許讀取一般文字檔；拒絕 binary file、目錄、過大檔案與不合法 scope
- `read_files`：以同一 repository binding 按順序讀取最多八個檔案；每項與整批輸出都有 bounded limits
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
- public MCP Git tools 或 shared reusable Git service
- arbitrary shell

orchestrator 雖然會收集 bounded Git observation 並寫入 designated governance /
evidence output，但它本身不代表已執行 target implementation 或 Git-state
修改。特別是：

- review artifacts 不等於 execution authorization
- `execution-prep-handoff.md` 不等於 execution authorization
- execution gate decision 不等於實際 execution

## 部署與運維相關，但非核心業務

以下內容屬於部署、啟停或本機運維輔助，不是產品本體業務模組：

- `scripts/*`：啟停本機 MCP server、切換 root、restart tunnel、run named tunnel、validate tunnel
- `mcp-roots.conf`：本機 explicit multi-root 設定，不是 approval 或 tracked
  product data
- `cloudflared/*`：固定 URL / named tunnel 所需設定
- `.mcp-runtime/`：runtime state

這些部分的責任是支援本機使用與 Cloudflare tunnel 連線，不改變 MCP tool contract，也不代表額外業務邏輯。

## 明確不包含的能力

本專案目前不包含：

- 檔案寫入或編輯工具
- public MCP Git tool、shared canonical Git collector 或 normalized repo snapshot
- 任意 shell 執行
- 資料庫
- 使用者 / 權限系統
- 付款、訂單、發票、POS、LINE、外送平台等商業模組
- 專案間的共享業務流程

如果文件或設定中提到其他 repo 名稱，例如 `pixiu`、`planloop`、`idin_*`，那是 multi-root 或本機對映的使用情境，不代表這些專案的業務邏輯屬於本 repo。

## 對外介面與既有契約

這份文件描述的是既有實作，不應被解讀成 API 變更。

現有對外介面包括：

- public MCP tools：`list_dir`、`read_file`、`read_files`、`search_text`，以及
  repository selection、Review Skills 與 semantic readonly tools
- HTTP / console endpoints：`/mcp`、`/health`、`/status`、`/console/**`
- orchestrator artifacts：`request.md`、`repo-context-pack.md`、`plan-draft.md`、`execution-handoff.md`，以及後續 review / summary / decision / handoff 產物

後續若要新增能力，應優先延續目前契約與模組邊界，不要把外部 repo alias、代理技能或運維腳本誤擴張成產品業務功能。

## 後續文件建議

目前文件 authority 分工如下：

- `planloop-product-boundary.md`：canonical product / authorization / execution boundary
- `PROJECT_CONTEXT.md`：stable current context、implemented capability 與 interface summary
- `MODULE_MAP.md`：module structure、owners、dependencies、tests 與 integration surfaces
- `PROJECT_ROADMAP.md`：management progress、sequencing、active/deferred work 與 workstream entry rules

後續更新應維持此分工，不讓 context summary 重新定義 canonical product
boundary，也不讓 roadmap 取代 module 或 runtime contracts。

## PA-1 implemented internal Git observation context

Status: `IMPLEMENTED_VERIFIED_LOCAL_UNCOMMITTED`.

PlanLoopMCP now has an internal shared read-only Git observation subsystem for
the existing orchestrator evidence exporters. It validates an explicit Git
worktree top-level, runs a bounded and sanitized fixed command set, preserves
raw pathname bytes, records before/after commit anchors, and returns typed
complete, partial, and unknown outcomes.

Current integration reality:

- Repo visibility and Review pack use the same normalized snapshot and
  Markdown projection owners.
- The two exporters no longer run their own Git commands or parse textual Git
  stdout as repository truth.
- Review pack requires an explicit repository root; it does not infer the Git
  observation root from `process.cwd()`, the run directory, or output paths.
- Markdown pathname rendering is evidence display only. Raw bytes remain the
  canonical pathname identity in the normalized snapshot.

This is an internal orchestrator capability. The public MCP tool surface now
also includes the bounded `read_files` reader; no public MCP Git tool was
added. The subsystem does not fetch, stage, commit, push, mutate Git state,
authorize target implementation, or become final live-repository authority.

Phase A verification passed with `npm run check`, 228 of 228 tests, and
`git diff --check`.

## External PlanLoopExtension status alignment

PlanLoopExtension is a separate GitHub repository, not a PlanLoopMCP module and
not part of this repository's runtime implementation.

Current cross-repo reality:

- `repository: SaiHoninbo/PlanLoopExtension`
- `branch: main`
- `commit: 2545bc2f16dd3f55a54f012c0ade1c00632b193e`
- `status: PLANLOOP_EXTENSION_GATE_2_SAFE_COLLAPSE_CLOSED_REMOTE_ALIGNED`

The Extension Gate 2 Chrome/ChatGPT safe-collapse module is implemented,
verified, benchmark-qualified, manually QA'd in system Chrome, committed, and
pushed. Its evidence scope is a deterministic synthetic fixture plus local
manual Chrome QA. It does not prove production-wide performance improvement,
statistical significance, or causal attribution to collapse logic alone.

This cross-repo status does not change PlanLoopMCP's public MCP tool surface,
runtime authority, authorization model, or Agent Acceleration Quality And
Evaluation progress. PlanLoopMCP remains the governance, handoff, and artifact
owner; PlanLoopExtension remains the browser interaction client.

## PlanLoop Local Reader productization boundary

`PLANLOOP_LOCAL_READER` is a separate productization lane for authenticated
readonly local access. It is not a Codex executor, does not depend on B1, and
does not change the existing MCP tool or HTTP endpoint contracts.

```yaml
canonical_repo: /Users/md/Antigravity MD/PlanLoopMCP
capability: AUTHENTICATED_READONLY_LOCAL_ACCESS
existing_runtime_source_moved: false
second_filesystem_policy_created: false
B1_dependency: false
tunnel_is_authorization_boundary: false
cloud_metadata_only: true
remote_dynamic_root_expansion: false
hot_root_reload: false
```

The existing Node.js runtime remains the only filesystem authority. A future
SwiftUI app may own local lifecycle requests, approval presentation, status,
diagnostics, and local installation identity, but it must not read user files
directly or reimplement `policy` and `tools` behavior.

LR1 local revoke means stopping the managed local runtime, terminating managed
local sessions, rejecting new local MCP requests, and revalidating root
approval on the next start. Remote device revoke is an LR3-only semantic and
must not be claimed by LR1.

The staged productization order is LR0 contracts, LR1 local MVP, LR1.5
reproducible local bundle, LR2 signed/notarized DMG distribution, and LR3
authenticated remote readonly access. These stages require separate
implementation authorization and do not imply that future capabilities are
already implemented.

### Local Reader status projection

```yaml
Local_Reader:
  LR0:
    state: PASS_CLOSED
  LR1:
    state: READY_NOT_AUTHORIZED
    implementation_authorized: false
    app_scaffold_created: false
```
