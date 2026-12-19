# CURRENT_STATE — 跨帳號工程接續快照

觀測日期：2026-12-20（Asia/Taipei）。本檔是可更新的 PM 觀測投影，不是 Cloud 權威、工作授權、驗收收據或即時健康面板。發生新證據即更新；歷史轉入 08 或引用已存在 PR／CI。不可用靜態文件代替新工作階段的合法讀回。

## 正式 M2-C（Cloud 唯讀實證）

本輪 Native PM Context 及 Goal Lifecycle 兩個合法唯讀查詢成功，Intent `m2c-internal-acceptance-20261119` revision 2 為 INTENT_READY，與原 Goal 的連結為 CLOUD_AUTHORITATIVE；Goal lifecycle = ACTIVE，providerState = null（不能推論 Codex 正在執行），executionAuthorized = false，nextAction = READ_GOAL_CONTEXT。沒有建立或修訂 Goal/Intent，沒有授權寫入、變更狀態或取得 Lease。精確 Goal、workspace、session 私有識別碼不公開；接續時以合法 PM context 查詢原 intent、用其返回的 exact Goal ID 讀 lifecycle。

原 desired outcome：驗證 Owner 登入、設備綁定、authenticated MCP、Companion recovery、Independent Verifier、Writer Lease release。原獨立驗收項目 `m2c-candidate-integrity`：批准的隔離驗證器在唯讀候選與可寫 scratch 上讀取精確 terminal candidate tree；預期 PASS。Verifier policy 依當前 Cloud 契約，不由此文件修改。

三項 closure-blocking semantic requirements（本輪 Cloud intent 讀回）：
- `cloud-authoritative-evidence`：Cloud 保存同一 Job、Device、GoalVersion、RepoBinding 的候選驗證器結果及權威生命週期觀測。
- `desktop-writer-lifecycle`：綁定 Desktop 收到 Job，使用獲准 control session、Desktop Lease、8888 Managed MCP、Companion；Cloud 記錄 Writer acquisition、renewal、recovery、legal release。
- `plus-single-plugin`：既有 ChatGPT Plus PlanLoopMCP 經正式 Cloud 建立並讀回工程工作。此次唯讀 Native context 成功不證明 create/readback 全閉環。

FULL_ACCEPTANCE = NOT_PROVEN（未取得正式 terminal evidence）；原有非目標（不修改共享 NAS Git store、不變更 production PostgreSQL schema、不授權共享 main 寫入）維持。此文件 PR 為 Owner 本次獨立授權的文件維護，不是 M2-C Writer。

## GitHub 遠端觀測（不是 Mac 工作樹）

主線 [65bd74732437222a987ad4cc9c59c055db93ada6](https://github.com/SaiHoninbo/PlanLoop/commit/65bd74732437222a987ad4cc9c59c055db93ada6)，PR #81：resume only expected control session。以下為同日 open PR 及其 head workflow 結果；不同候選不得混合成單一通過證據。

| PR | exact head | 狀態 | GitHub workflow | 範圍／證據限制 |
|---|---|---|---|---|
| [#88](https://github.com/SaiHoninbo/PlanLoop/pull/88) | `e48c18980a44aa81348ba32d4991bc555cc4b711` | Draft | [failure](https://github.com/SaiHoninbo/PlanLoop/actions/runs/50513484460) | Desktop OAuth refresh／revocation；PR 報告 Desktop 219 tests / Cloud build / harness 4/4；正式登入、帳號隔離、睡眠與續期未證明 |
| [#87](https://github.com/SaiHoninbo/PlanLoop/pull/87) | `7e971181ac2c09bcd73f8c87b4efd96f8a9439c3` | Draft | [failure](https://github.com/SaiHoninbo/PlanLoop/actions/runs/50499787031) | #83 + #86 整合；PR 報告 51 MCP tests；正式 recovery authority 未證明 |
| [#86](https://github.com/SaiHoninbo/PlanLoop/pull/86) | `5192b3999a1e4042457052e3bb05b24230e8a420` | Draft | [success](https://github.com/SaiHoninbo/PlanLoop/actions/runs/50490248704) | Cloud-native readonly recovery readback；PR 報告 49 tests；不授權或完成原 Goal |
| [#85](https://github.com/SaiHoninbo/PlanLoop/pull/85) | `2410b798163cb1dee6af613186c0a1c4969a9e0b` | Draft | [failure](https://github.com/SaiHoninbo/PlanLoop/actions/runs/50480901995) | 8787 trace 關聯／隱私硬化，疊於 #84；PR 報告 MCP 681 pass、1 skip；真實用量及效益未證明 |
| [#84](https://github.com/SaiHoninbo/PlanLoop/pull/84) | `36b4fd684a73b76d7ba5a064f3a982df25ae029a` | Draft | [failure](https://github.com/SaiHoninbo/PlanLoop/actions/runs/50463850648) | 8787 compute 優化；PR 報告 MCP 679 pass、1 skip；SMB、增量索引、實際效益未證明 |
| [#83](https://github.com/SaiHoninbo/PlanLoop/pull/83) | `0193a88b7be6217c248551c9cec01266c3de06e1` | Draft | [failure](https://github.com/SaiHoninbo/PlanLoop/actions/runs/50448029016) | M2-C recovery、Desktop dependency removal & Release candidate；PR 報告 Desktop 586 tests；未正式發布 |
| [#82](https://github.com/SaiHoninbo/PlanLoop/pull/82) | `d07a6e588fe8abc33611a89d34cf1d600a440605` | Draft | [failure](https://github.com/SaiHoninbo/PlanLoop/actions/runs/50090997461) | 能力生命週期、analytics、部署身分候選；不等於已部署 |

其他觀測 open PR：[#74](https://github.com/SaiHoninbo/PlanLoop/pull/74) native runtime dependencies、[#71](https://github.com/SaiHoninbo/PlanLoop/pull/71)、[#70](https://github.com/SaiHoninbo/PlanLoop/pull/70) PM bootstrap；是否已被後繼取代、整合、部署仍需核對，不在本文件 PR 處理。

#88 的 [CI run 50513484460](https://github.com/SaiHoninbo/PlanLoop/actions/runs/50513484460) 有七項成功：Cloud contracts and canonical migrations、Shared contracts、Desktop Swift contracts、Repository integrity、MCP semantic projection、Review skills contracts、Codex Companion。唯一失敗為 [Desktop Release candidate](https://github.com/SaiHoninbo/PlanLoop/actions/runs/50513484460/job/155868786127) 的 Build signed Release Desktop bundle；日誌明示 manifest 若宣告 Codex INCLUDED，必須提供 signed-binaries ZIP 和 signing report。整體 workflow = failure，不可寫成 PASS。#84 PR 描述的 CI 尚未執行已被本輪實際 run 結果取代。

## 分線與下一步

- **8787（獨立本機診斷／優化線）**：#84、#85 保留候選，不將其作 8888 正式 fallback。SMB 精確來源與安全增量、trace 隱私、實際加速／用量、真實執行和候選整合仍需該工程責任人依原 Goal 檢查；未取得本機未推送候選的直接觀測，不以遠端開放 PR 推論本機狀態。不得接管其工作樹、Supervisor 或 Tunnel。
- **8888／M2-C（正式主線）**：#83、#86、#87、#88 需核對候選重疊與唯一成果、合法整合後取精確 candidate 作獨立驗證。Desktop / Web Plugin 真實 OAuth refresh、Codex 帳號切換隔離、Sleep/Wake、Restart、四分頁 Menu Bar + HUD / Usage / History、8888 managed tunnel、GoalRepoBinding、Attestation、Job/Run/Writer Lease、Web PM 派工／同 Goal 接續／證據回傳未取得本輪正式完整驗收；依原契約及適用產品設計分別驗證。
- **正式發行與內部驗收分離**：現階段為個人內部實用／驗收，外部 distribution 不應阻塞不依賴該產物的合法 READY lane。正式 Release 要求不降級，精確 Runtime 完整性、簽章與正式驗證所需產物不得偽造、略過或用無信任來源代替。若內部驗收也依賴該 Runtime，該 lane 仍受阻。產品需求與正式 closure 不得偷換；CI policy 的任何變更需獨立審查及授權。不將 DEFERRED_RELEASE 冒充 PASS。
- **讀回界線**：未取得本輪 exact bound repository alias／managed session 的 work status、attestation、job/run/lease 或 Mac 工作樹，未重跑測試、啟動 App、更新 Tunnel、部署或改寫 Cloud。其他合法 READY 工作可獨立繼續；此文件只交接，不派工。先讀最新權威，採現行版本，不以舊報告為今日事實。

## 交接驗收

新帳號重讀 [README](README.md)、[00 索引](00_整體決議總索引.md)、本頁、適用主題及目前 Cloud／GitHub。能辨識同一 Goal、已驗證 vs 回報 vs 未證明、兩線邊界與真正阻塞；對應已證明的候選、重用仍有效證據、不建立重複 Goal。這是文件交接檢查，不是產品 M2-C PASS。
