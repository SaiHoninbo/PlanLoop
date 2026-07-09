# MODULE_MAP

## 文件用途

本文件是 `docs/PROJECT_CONTEXT.md` 的補充，專注回答三件事：

1. 目前專案有哪些實際存在的模組
2. 每個模組負責什麼
3. 每個模組對應哪些主要檔案、輸入輸出與邊界

本文件不重新定義專案定位；專案總覽、非目標與高層資料流以 `PROJECT_CONTEXT` 為準。

## 模組總覽

本 repo 目前可分成五個實際存在的模組群組：

1. 啟動與設定模組
2. 路徑安全與唯讀政策模組
3. MCP 對外工具模組
4. Orchestrator artifact workflow 模組
5. 部署 / 本機運維輔助模組

其中：

- `1` ~ `3` 組成產品本體的唯讀 Filesystem MCP server
- `4` 是 repo 內部的審查 / 交接 / execution gate 前置流程
- `5` 是支援本機操作與 tunnel 的運維腳本，不是產品業務模組

## 1. 啟動與設定模組

### 責任

- 解析啟動參數與環境變數
- 決定 single-root 或 multi-root 模式
- 建立 HTTP MCP server
- 暴露 `/mcp`、`/health`、`/status`

### 主要檔案

- `src/index.ts`
- `src/config.ts`
- `src/status.ts`
- `package.json`

### 主要輸入

- CLI flags：`--root`、`--root-map`、`--port`、`--host`、`--allowed-host`
- env vars：`MCP_ROOTS`、`MCP_ALLOWED_HOSTS`

### 主要輸出

- MCP over HTTP endpoint：`/mcp`
- health endpoint：`/health`
- status endpoint：`/status`

### 模組邊界

- 只處理 server 啟動、設定與 endpoint 裝配
- 不直接負責檔案內容安全判斷，該責任交給 `policy`
- 不直接實作工具邏輯，該責任交給 `tools/*`

## 2. 路徑安全與唯讀政策模組

### 責任

- 驗證 root 是否存在且可使用
- 建立 root policy context
- 處理 scoped path / alias path
- 防止 path traversal 與 symlink escape
- 套用 deny patterns
- 判定 binary file、oversized file、輸出截斷與錯誤 envelope

### 主要檔案

- `src/policy.ts`
- `src/types.ts`

### 主要輸入

- `config` 產生的 root / limits 設定
- MCP tool 傳入的 `relative_path` 或 `query`

### 主要輸出

- `PolicyContext`
- `ResolvedPath`
- 統一的 warnings / errors / truncated 狀態

### 模組邊界

- 這是所有 filesystem 存取的安全邊界核心
- 任何需要碰檔案系統的 MCP tool 都應先通過這層
- 不處理 HTTP transport 與 CLI orchestration

## 3. MCP 對外工具模組

### 責任

- 實作並註冊對外 MCP tools
- 將 policy 層提供的安全能力包裝成實際工具回應
- 維持既有 structured content / text envelope 契約

### 主要檔案

- `src/tools/listDir.ts`
- `src/tools/readFile.ts`
- `src/tools/searchText.ts`

### 子模組對照

#### `list_dir`

- 責任：列出單一路徑或 multi-root alias 底下的可見目錄內容
- 主要輸入：`relative_path`
- 主要輸出：entries 清單
- 特殊行為：multi-root 模式在 `.` 會列出 aliases

#### `read_file`

- 責任：讀取安全範圍內的文字檔
- 主要輸入：`relative_path`
- 主要輸出：`path`、`content`、`byte_length`
- 特殊行為：拒絕空 path、目錄、binary file、超大檔案

#### `search_text`

- 責任：搜尋安全範圍內的文字內容
- 主要輸入：`query`、`relative_path`
- 主要輸出：matches 清單與 `total_matches`
- 特殊行為：優先使用 `rg`，不可用時 fallback 到 filesystem traversal

### 模組邊界

- 只提供唯讀能力
- 不提供 write / edit / delete / git / arbitrary shell
- 不改變 root 設定，不管理 tunnel，不處理 review artifacts

## 4. Orchestrator artifact workflow 模組

### 責任

- 建立 `.orchestrator/runs/<runId>/` 產物
- 支援 plan review request / import / normalize / route / verify / execution gate 前置流程
- 以 CLI scripts 方式暴露內部工作流，不直接成為 MCP 對外工具

### 主要檔案

- `src/orchestrator/runArtifacts.ts`
- `src/orchestrator/reviewRequest.ts`
- `src/orchestrator/reviewImport.ts`
- `src/orchestrator/decisionNormalize.ts`
- `src/orchestrator/handoffRouter.ts`
- `src/orchestrator/handoffConsumer.ts`
- `src/orchestrator/artifactVerification.ts`
- `src/orchestrator/executionGate.ts`
- `src/orchestrator/*Cli.ts`
- `src/orchestrator/types.ts`

### 子流程對照

#### Run 初始化

- 檔案：`runArtifacts.ts`、`cli.ts`
- 責任：建立 run directory 與初始 artifacts
- 主要輸出：`request.md`、`repo-context-pack.md`、`plan-draft.md`、`execution-handoff.md`

#### Review request 建立

- 檔案：`reviewRequest.ts`、`reviewRequestCli.ts`
- 責任：把 request/context/plan 組成 `codex-plan-review-request.md`
- 邊界：只建立 review request，不執行實作

#### Review import

- 檔案：`reviewImport.ts`、`reviewImportCli.ts`
- 責任：匯入外部 review markdown，寫入 result 與 summary
- 主要輸出：`codex-plan-review-result.md`、`codex-plan-review-summary.json`

#### Decision normalize

- 檔案：`decisionNormalize.ts`、`decisionNormalizeCli.ts`
- 責任：將 review result 映射成統一 decision outcome
- 主要輸出：`codex-plan-review-decision.json`

#### Handoff route / consume

- 檔案：`handoffRouter.ts`、`handoffConsumer.ts` 與對應 CLI
- 責任：把 decision route 到對應 handoff，再生成 downstream markdown artifact
- 主要輸出：`codex-plan-review-handoff.json` 與各 route markdown，例如 `execution-prep-handoff.md`

#### Artifact verify

- 檔案：`artifactVerification.ts`、`artifactVerificationCli.ts`
- 責任：驗證 artifact presence、transport metadata、decision consistency、route alignment、execution boundary

#### Execution gate

- 檔案：`executionGate.ts`、`executionGateCli.ts`
- 責任：在 human approval 存在時，建立執行授權邊界決策
- 邊界：建立的是 authorization artifact，不是實際 execution

#### Execution governance docs contract

- 檔案：`docs/combined-execution-batch-policy.md`
- 責任：定義何時可使用 bounded combined execution closeout，並固定其治理證據欄位
- 邊界：這是 orchestrator / execution governance / docs contract，不是 runtime performance 工作，不是 MCP runtime 行為，不是 HTTP endpoint 行為，也不是 operator console feature work

#### Cross-repo execution router plan

- 檔案：`src/orchestrator/crossRepoExecutionRouterPlan.ts`、`src/orchestrator/crossRepoExecutionRouterPlanCli.ts`
- 責任：產出 `cross-repo-execution-plan.md`，把 GPT acceleration candidate 轉成可交給 Codex 收斂的 planning artifact
- 主要輸入：`request.md`、optional target repo、known baseline、candidate scope
- 主要輸出：`cross-repo-execution-plan.md`
- 邊界：這是 cross-repo planning、repo-local execution 的 product / implementation planning capability，不是 repo-wide enforcement framework，不直接讀外部 repo，也不授權 execution

#### Cross-repo acceleration candidate pack

- 檔案：`src/orchestrator/crossRepoAccelerationCandidatePack.ts`、`src/orchestrator/crossRepoAccelerationCandidatePackCli.ts`
- 責任：產出 `cross-repo-acceleration-candidate-pack.md`，把 GPT attack zone 的 fastest path、fallback path、negative scope、evidence ladder 預先整理成可交給 Codex 收斂的 handoff
- 主要輸入：`request.md`、preferred target repo、target repo candidates、known baseline、candidate scope、negative scope、evidence defaults
- 主要輸出：`cross-repo-acceleration-candidate-pack.md`
- 邊界：這是更積極的 planning artifact，不是 execution authorization，不直接跨 repo 修改檔案，真正 execution 仍只發生在一個 validated target repo

#### Execution feedback intake

- 檔案：`src/orchestrator/executionFeedbackIntake.ts`、`src/orchestrator/executionFeedbackIntakeCli.ts`
- 責任：讀取 Codex closure record，產出 `execution-feedback-summary.md`，把已發生的 narrowing、verification、browser evidence 狀態，以及已宣告的 token / efficiency evidence 轉成下一輪 GPT acceleration 的可學習輸入
- 主要輸入：`closure.md`
- 主要輸出：`execution-feedback-summary.md`
- 邊界：這是 feedback intake，不是 live repo truth 驗證，不覆寫 Codex closure evidence，也不授權 execution

#### Token savings evidence layer

- 檔案：`docs/token-savings-evidence-layer.md`
- 責任：定義 closeout evidence / execution feedback intake / acceleration traceability 所需的 token savings 與效率 metrics contract、公式、confidence 規則與 aggregate summary contract
- 主要輸入：lane closeout evidence 欄位、final-report traceability 需求、execution feedback intake 的 declared fields
- 主要輸出：token savings docs contract，供後續人工 closeout 與未來 calculator implementation 使用
- 邊界：這是 docs contract only，不是 runtime 功能，不是 CLI implementation，不是 dashboard，也不是 pricing / billing truth

#### Token savings calculator

- 檔案：`src/orchestrator/tokenSavings.ts`、`src/orchestrator/tokenSavingsCli.ts`
- 責任：消費已宣告的 closeout token / efficiency evidence，產出 aggregate token savings / efficiency summary，供 execution feedback aggregation 與 acceleration traceability 使用
- 主要輸入：單一 closeout markdown 或 runs directory 內的 markdown artifacts
- 主要輸出：aggregate evidence summary markdown
- 邊界：這屬於 orchestrator artifact workflow，不是 runtime，不是 dashboard，不是 pricing / billing，也不是 execution authority

#### Token savings first measurement cycle

- 檔案：`docs/token-savings-evidence-layer.md`、`docs/orchestrator-walkthroughs.md`
- 責任：定義 Phase 2 之後的 forward-only evidence adoption 與 first aggregate review protocol，要求未來 lane 盡量填寫 `Token / Efficiency Evidence` 並在 5-10 條 lane 後執行 aggregate review
- 主要輸入：未來 closeout evidence、既有 token savings calculator、calculator 的 aggregate evidence output
- 主要輸出：measurement-cycle protocol 與 aggregate review adoption guidance
- 邊界：這是 docs-only adoption protocol，不是新 implementation gate，不是 dashboard，不是 pricing / billing，不回填舊 artifacts，也不改 execution authority

#### Repo adapter profile

- 檔案：`src/orchestrator/repoAdapterProfile.ts`、`src/orchestrator/repoAdapterProfileCli.ts`
- 責任：產出 `repo-adapter-profile.md`，把單一 target repo 的 routing prior、偏好 mode、常見風險與 verification defaults 整理成可重用 planning artifact
- 主要輸入：repo 名稱與 optional routing prior / preferred mode / risk / verification default / avoid pattern / Codex reminder
- 主要輸出：`repo-adapter-profile.md`
- 邊界：這是 routing prior，不是 live repo truth，不是 target repo governance enforcement，不是 cross-repo execution；Codex 仍需在 target repo 內做 repo-local validation

#### Repo visibility bootstrap pack

- 檔案：`src/orchestrator/repoVisibilityPack.ts`、`src/orchestrator/repoVisibilityPackCli.ts`
- 責任：產出 `.orchestrator/repo-visibility/<timestamp>/` read-only bootstrap pack，讓 GPT 在真正 planning 前先取得穩定完整的 safe repo context
- 主要輸入：repo root、mode、optional output dir
- 主要輸出：`repo-truth.md`、`repo-tree.txt`、`safe-files-index.json`、`full-repo-context-part-*.md`、`excluded-files.md`、`sensitive-paths-blocked.md`、`bootstrap-summary.md`
- 邊界：這是 GPT-initiated Step 0 bootstrap artifact，不是 implementation authorization，不是 MCP public API change，不是 target repo governance enforcement，也不是 cross-repo execution

#### Execution mode selector

- 檔案：`src/orchestrator/executionModeSelector.ts`、`src/orchestrator/executionModeSelectorCli.ts`
- 責任：產出 `execution-mode-decision.md`，把 request 與既有 planning artifact 收斂成一個 deterministic execution mode suggestion
- 主要輸入：`request.md`、optional `repo-adapter-profile.md`、optional `cross-repo-acceleration-candidate-pack.md`、optional repo visibility summary、optional risk inputs / stop conditions
- 主要輸出：`execution-mode-decision.md`
- 邊界：這是 suggestion artifact，不是 authorization，不是 live repo truth，不是 target repo governance enforcement，也不是 cross-repo execution；Codex 仍需在 target repo 內重新驗證選定 mode

#### Codex handoff compiler

- 檔案：`src/orchestrator/codexHandoffCompiler.ts`、`src/orchestrator/codexHandoffCompilerCli.ts`
- 責任：產出 `codex-execution-handoff.md`，把 candidate、profile、visibility、mode decision 等 planning artifact 編譯成一份 Codex 可直接消費的 execution handoff
- 主要輸入：`request.md`、optional `repo-adapter-profile.md`、optional `cross-repo-acceleration-candidate-pack.md`、optional repo visibility summary、optional `execution-mode-decision.md`
- 主要輸出：`codex-execution-handoff.md`
- 邊界：這是 handoff artifact，不是 authorization，不是 live repo truth，不是 target repo governance enforcement，也不是 cross-repo execution；Codex 仍需在 target repo 內重新驗證 repo state 與 allowed-files boundary

#### Pattern library

- 檔案：`src/orchestrator/patternLibrary.ts`、`src/orchestrator/patternLibraryCli.ts`
- 責任：產出 `pattern-library.md`，把 prior planning / feedback / handoff artifact 沉澱成可重用的 acceleration pattern
- 主要輸入：`request.md`、optional `execution-feedback-summary.md`、optional `cross-repo-acceleration-candidate-pack.md`、optional `execution-mode-decision.md`、optional `codex-execution-handoff.md`
- 主要輸出：`pattern-library.md`
- 邊界：這是 reusable pattern artifact，不是 authorization，不是 live repo truth，不是 target repo governance enforcement，也不是 cross-repo execution；Codex 仍需在 target repo 內依當前 repo truth 做最終判斷

#### Personal security hardening guide

- 檔案：`docs/personal-security-hardening.md`
- 責任：定義個人長期使用 GPT to Codex acceleration CLI 的最低安全邊界，特別是 secret denylist、artifact no-secret boundary、以及安全 handoff 消費規則
- 主要輸入：既有 repo visibility / handoff / pattern artifact 邊界
- 主要輸出：personal-use hardening guide 與 checklist
- 邊界：這是 personal-use hardening guidance，不是 enterprise security model，不是 DMG / installer work，也不是 MCP public API change

#### Acceleration chain walkthroughs

- 檔案：`docs/orchestrator-walkthroughs.md`
- 責任：提供 orchestrator chain 與 acceleration chain 的 end-to-end 使用 walkthrough，說明 artifact 順序、命名、邊界與 dogfood friction logging
- 主要輸入：已完成的 acceleration chain capability 與其 CLI 命名
- 主要輸出：walkthrough 文件本身，供真實 request dogfood 使用
- 邊界：這是 docs-only dogfood walkthrough，不是新核心模組，不是 target repo governance enforcement，也不是 execution authorization

#### Level 1 readonly viewer implementation planning

- 檔案：`docs/level1-protected-internal-operator-surface.md`、`docs/level1-readonly-viewer-implementation-planning.md`
- 責任：把 Level 1 protected internal operator surface 的 product boundary 收斂成 route-by-route readonly viewer planning spec，固定資料來源分類、欄位 allowlist / denylist、redaction 與 stop conditions
- 主要輸入：Level 0 readonly console baseline、orchestrator run artifacts、review-pack / handoff / final-report evidence boundaries
- 主要輸出：Level 1 readonly viewer implementation planning 文件本身
- 邊界：這是 docs-only implementation planning，不是 route implementation，不是 runtime 授權，不是 auth / tunnel / remote-access work，也不是 execution / approval / write-control expansion

### 模組邊界

- orchestrator 依賴 markdown / JSON artifact 契約運作
- 它是 repo 內部 workflow，不是 customer-facing MCP tool surface
- 這個模組雖然會寫入 `.orchestrator` 產物，但不代表它提供一般檔案編輯能力

## 5. 部署 / 本機運維輔助模組

### 責任

- 啟停本機 server
- 切換讀取 root
- 啟停或驗證 Cloudflare tunnel
- 維持本機 runtime state

### 主要檔案

- `scripts/start-multi-root.sh`
- `scripts/start-multi-root-from-file.sh`
- `scripts/switch-root.sh`
- `scripts/restart-tunnel.sh`
- `scripts/stop-tunnel.sh`
- `scripts/run-named-tunnel.sh`
- `scripts/validate-named-tunnel.sh`
- `scripts/mcp-command.sh`
- `mcp-roots.conf`
- `cloudflared/*`

### 模組邊界

- 這些檔案支援本機開發與連線
- 不應被視為 MCP runtime 業務邏輯
- 不應被誤認為對外 API 契約的一部分

## 依賴與跨模組關係

### 主產品鏈

`config/status/index` → `policy` → `tools/*`

說明：

- `index` 負責把 server 與 tools 組起來
- `tools/*` 都依賴 `policy`
- `policy` 依賴 `config` 提供的 limits 與 roots

### Orchestrator 鏈

`runArtifacts` → `reviewRequest` → `reviewImport` → `decisionNormalize` → `handoffRouter` → `handoffConsumer` / `artifactVerification` / `executionGate`

說明：

- 每一步都依賴前一步輸出的 artifacts
- 這是一條 artifact-driven workflow，不是共享資料庫 workflow

## 明確不屬於模組的一些項目

以下內容不應被當成業務模組：

- README 中出現的 `pixiu` alias
- `.superpowers/`
- `node_modules/`
- `dist/`
- `.mcp-runtime/`
- 測試 fixtures 內的示意文件

## 後續維護原則

- 若新增對外 MCP tool，優先歸入「MCP 對外工具模組」
- 若新增 root/path 安全規則，優先歸入「路徑安全與唯讀政策模組」
- 若新增 review / approval / handoff artifact 步驟，優先歸入「Orchestrator artifact workflow 模組」
- 若只是本機啟停、Cloudflare、腳本包裝，應歸入「部署 / 本機運維輔助模組」

若未來模組數量再增加，應同步更新 `PROJECT_CONTEXT.md` 的高層描述與本文件的責任對照，避免兩份文件漂移。
