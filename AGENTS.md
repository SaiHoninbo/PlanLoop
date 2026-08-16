# PlanLoop Repository Instructions

本檔案疊加於 Codex 全域 `AGENTS.md`。

    execution_profile: GPL_MA_ACCELERATED_DAG_V1
    repository: PlanLoop
    collaboration: SINGLE_ACTIVE_SOURCE_WRITER_PER_REPOSITORY

## 產品定位

GitHub 負責：

- source code
- commit／branch／PR
- release

PlanLoop 負責：

- Goal／Plan／Slice／Execution Run
- project development memory
- decisions
- failed attempts
- evidence
- PM acceptance
- sequential handoff
- recommendations
- model observations
- cross-device／cross-member context

不得將 PlanLoop 描述為 GitHub 替代品。

## 核心模組

主要產品：

- PlanLoop Cloud
- PlanLoop Desktop

內部能力：

- Shared Contracts
- PlanLoopMCP
- GPL-MA
- Project Memory
- Event Bridge
- Codex integration adapter
- Browser Extension
- UX Governance
- Execution Companion／local runtime

不得假造不存在的 Codex Plugin API 或尚未完成的 Cloud 能力。

## Authority 邊界

Cloud 負責：

- User／Organization／Workspace／Membership
- Device 與 enrollment
- LogicalRepository 與 assignment
- ControlSession
- authority revision
- capability 與 completion authority
- audit records

Desktop 負責：

- Device identity
- Repo detection
- branch／HEAD observation
- Goal／Plan／Slice binding
- local session bootstrap
- short-lived local credential
- local Project Memory cache
- Git observation
- handoff generation
- Codex launch

PlanLoopMCP：

    mode: READ_ONLY

只可讀取 Project Brief、Hot／Warm Context、Handoff、Recommendation、UX contract 與 model routing guidance。

Event Bridge：

    mode: AUTHENTICATED_BOUNDED_APPEND_ONLY

只可追加 allowlisted checkpoint、decision、blocker、test、runtime、handoff 及 closeout 事件。

Codex 不得：

- 持有 Cloud credential
- 直接寫 Cloud DB
- 經 MCP 修改 source 或 Git
- 使用 Event Bridge 做 generic file／DB write

## G2 不變條件

    one_repository_per_slice: true
    one_repository_per_execution_run: true
    cross_repository_capability: false
    model_may_submit_evidence: true
    model_may_declare_completion: false

不得建立第二套 Goal、Plan、Slice 或 acceptance authority。

## Project Memory

三層：

    hot_context:
      - current Goal／Plan／Slice
      - repository／branch／HEAD
      - latest Handoff
      - current decisions
      - unresolved items
      - forbidden operations
      - next recommendations

    warm_memory:
      - prior decisions
      - failed attempts
      - technical debt
      - prior runs
      - recommendations
      - model observations

    cold_evidence:
      - logs
      - screenshots
      - documents
      - test output
      - runtime evidence
      - diff artifacts

預設不保存：

- 完整聊天
- 模型私有推理
- secret／credential
- 完整 source repository 複本

## Writer 與 handoff

    same_repository:
      active_source_writer_max: 1
      collaboration: sequential_handoff
      readonly_reviewers: allowed
      parallel_verifiers: allowed

    different_repositories:
      parallel_execution: allowed
      active_source_writer_per_repo: 1

## PlanLoop Canonical Main Enforcement

`/Users/boss/MD Codex/PlanLoop` 的 `main` branch 是 canonical integration
surface，預設為 read-only，不是 source writer 的預設工作區。

Canonical Repo 有其他 Goal dirty paths 時，不得直接接管。

必須：

1. 取得 sequential handoff。
2. 建立 content-addressed snapshot。
3. source implementation 只能在 Goal-bound isolated worktree 或 exact-HEAD
   clone 中進行，並具備 exact allowed-path ownership。
4. 驗證 repository identity、path、branch、HEAD、status、mode、size、SHA-256，
   並記錄 active Goal binding 與 source-writer identity。
5. 在 writer admission 前記錄 canonical HEAD、status digest、source digest、
   index 與 ref guards，並在 PM Gate 及 closeout 前再次驗證。
6. 同一 PlanLoop repository 同時只能有一個 active source writer；reviewer 與
   verifier 必須保持 read-only。
7. 分開記錄 inherited baseline、本 Goal 新變更及 unrelated fenced lineage。
8. canonical source bytes、index、branch refs、origin refs 與 dirty baseline
   保持不變，除非明確授權 canonical integration 或其他 named canonical
   mutation。
9. canonical worktree 保持不變。

若 canonical status 或 source digest 在沒有明確授權的 canonical operation
下變更，必須分類為
`UNAUTHORIZED_CANONICAL_WORKTREE_MUTATION`，不得當作 inherited work 帶過。
新發現的 dirty files 必須先完成 provenance 與 ownership reconciliation，並
在任何 intervention 前 content-address 保存；不得自動納入目前 Goal。

Blocked 或 interrupted Goal 必須把 source 保存在自身 isolated worktree、
commit/candidate artifact 或 durable content-addressed handoff 中，不得使用
canonical dirty state 作為 storage。

PM acceptance 必須區分 canonical committed state、inherited dirty baseline、
current Goal authorized changes，以及 unrelated fenced lineage。

不得使用 `reset --hard`、`clean`、stash-based disposal、discard 或 deletion
使 canonical 看起來乾淨；除非有明確 cleanup authority 與 provenance evidence，
不得破壞、覆寫或移除 inherited canonical dirty bytes。

`.codebase-memory/**` 預設：

    classification: VOLATILE_ADVISORY_CACHE
    source_authority: false
    build_input: false

## PlanLoop Multi-Agent topology

容量允許時優先建立：

- Coordinator／single source writer
- Contract／Architecture Reviewer
- Security／Authority Reviewer
- Desktop／Cloud／MCP／Codex Integration Reviewer
- Project Memory／Git／Handoff Reviewer
- Independent Verifier

Reviewer 只讀，不得修改 source。

Independent Verifier 不得參與 source implementation。

必要流程：

    snapshot 與 preflight
    → parallel contract／security／integration／memory review
    → single-writer implementation
    → parallel post-review
    → auto-repair
    → independent verification
    → runtime readback
    → PM acceptance

## 架構保護

- G1 若仍缺 external live evidence，不得宣稱完整 closeout。
- Pixiu 保有 SkillOpt、candidate evaluation 及 learning optimization，不得複製進 PlanLoop。
- UX Governance 應接入 G1／G2／GPL-MA，不得建立獨立 execution platform。
- Model capability profile 不得決定 authority 或取代 PM acceptance。
- Cloud schema／migration／production rollout 必須獨立 operation gate。

## 驗證

依 affected scope 執行：

- strict contract validation
- unknown-field rejection
- device／membership／repo／session negative tests
- stale revision／expiry／replay rejection
- append-only integrity
- deterministic digest
- MCP readonly boundary
- Event Bridge bounded-write boundary
- Desktop bootstrap tests
- Handoff golden tests
- session-to-commit observation
- model observation 及 UX resolver
- TypeScript／Swift checks
- affected regressions
- build
- `git diff --check`
- forbidden path／secret／binary scan

到達 `READY_FOR_PM_READONLY_ACCEPTANCE` 前，不得停止於一般可修復錯誤。
