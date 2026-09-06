# PlanLoop Repository Instructions

本檔案只適用於 PlanLoop Repo，並疊加於使用者全域 `AGENTS.md`。

## Product invariants

- PlanLoop 不是 GitHub 替代品，也不是第二套 AI coding harness。
- GitHub 負責 source、commit、branch、PR、release。
- PlanLoop 聚焦 Goal / intent、Project Memory、evidence / provenance、handoff / recovery、risk-aware authority、PM acceptance state 與 authoritative engineering claims。
- Fresh Repo / runtime reality 高於 memory、舊 evidence 或 cached state。
- 不得因不同名稱新增重複 subsystem；先做 Problem → Capability → Gap Test。
- 模型越強，PlanLoop 外圍 orchestration 應越薄、越可刪。

## Stable boundaries

PlanLoopMCP：

    mode: READ_ONLY

Event Bridge：

    mode: AUTHENTICATED_BOUNDED_APPEND_ONLY

Codex 不得：

- 持有 Cloud credential
- 直接寫 Cloud DB
- 經 MCP 修改 source / Git
- 使用 Event Bridge 做 generic file / DB write

Lifecycle invariants：

    one_repository_per_slice: true
    one_repository_per_execution_run: true
    active_source_writer_per_repo: 1
    model_may_submit_evidence: true
    model_may_declare_completion: false

Project Memory 不保存：

- 完整聊天
- 模型私有推理
- secret / credential
- 完整 source repository 複本

## Engineering constraints

- PlanLoop canonical main 預設是 integration / readback surface，不是 source writer 暫存區。
- inherited dirty bytes 不得自動清理、吸收或歸因到新 Goal。
- Reviewer / verifier 保持 readonly；修復回到唯一 source writer。
- G1 缺 external live evidence 時不得宣稱完整 closeout。
- Pixiu 的 SkillOpt、candidate evaluation、learning optimization 不複製進 PlanLoop。
- UX Governance 接入既有 Goal / authority / evidence，不建立獨立 execution platform。
- Model capability profile 不得決定 authority 或取代 PM acceptance。
- Cloud schema / migration / production rollout 屬 material operation。

## New-user invariant

PlanLoop 核心功能不得依賴使用者事先建立：

- `~/.codex/AGENTS.md`
- `<repo>/AGENTS.md`
- 大型治理 prompt

`AGENTS.md` 只作 contextual guidance。

PlanLoop Desktop / Cloud / runtime 應自行承擔版本化的：

- Goal / repo binding
- authority / custody
- risk policy
- evidence / provenance
- recovery / handoff
- completion / PM state

Desktop 可偵測並建議 AGENTS 模板，但不得未授權覆寫既有檔案，也不得因缺少 AGENTS 而判定產品不可用。
