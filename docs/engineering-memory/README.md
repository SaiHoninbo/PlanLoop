# PlanLoop 工程知識與跨帳號接續

這是原 Repo 既有 docs 下的**對話決議／歷史證據參考**索引，並非第二套治理、正式 Cloud 權威、執行授權或新 Goal。2026-12-20 Owner 指示同步 Library 00–08 至原 Repo，並確認可公開，排除私有憑證、個資及敏感營運資訊。以儲存庫版本控管持久化可公開知識；企業／帳號私有資產仍存原合法環境。未將 Library 19 份 Archive 原件匯入，來源索引與歷史摘要保留，私有原件按需向合法擁有者查閱。

## 最小充分接續入口

1. 讀根目錄 [AGENTS.md](../../AGENTS.md)、[00 整體決議總索引](00_整體決議總索引.md) 與 [CURRENT_STATE](CURRENT_STATE.md)。
2. 依當前工作只讀 01–08 適用主題；不反覆注入全部歷史。
3. 原有正式契約依 [Product Boundary](../PRODUCT_BOUNDARY.md)、[Component Ownership](../COMPONENT_OWNERSHIP.md)、[GPL-MA Foundation](../gpl-ma/PL_GPL_MA_FOUNDATION_CONTRACT_V1.json)、[Goal-driven execution](../PL_GOAL_DRIVEN_EXECUTION_G2_CONTRACT_V1.json)、[Context matrix](../PLANLOOP_ENGINEERING_CONTEXT_MATRIX_GAP_MAPPING_V1.md) 和現行適用 Cloud GoalVersion／authority 為準；不能以本參考文件改寫它們。
4. 核對 repo、branch、HEAD、draft PR、CI、合法裝置和 Cloud context。已提交狀態、工作樹、部署、真實驗收、Owner 接受分開。來源不足標記 NOT_PROVEN；不能由不同候選推論完整通過。
5. 接續原 M2-C；用 Cloud PM Context 的既有 intent 解析 exact Goal ID，查詢 lifecycle；無法讀回不得建立替代 Goal 或偽造 ID。8787 和 8888 依既有 lane 界線隔離，無正式 fallback；不得擅自接管其他工程線。

## 事件式維護（非新增產品工作流）

| 事件 | 更新位置／責任 |
|---|---|
| Owner 確認新決議 | 對應 01–07 主題增量修訂，00 索引保留日期、決議來源、適用性、取代關係。未獲接受的方案標為候選。 |
| 有實質工程里程碑／阻塞／解除 | CURRENT_STATE 記錄觀測時間、lane、候選 commit、PR、CI、驗收範圍、尚未證明事項與必要下一步；避免逐次工具明細。 |
| 新驗證／中斷／整合 | 08 追加可查證事件或引用已有 PR、CI、正式收據的位置，不複製原始敏感日誌。 |
| 新帳號／新工作階段 | 先依據上述最小充分入口，查明活躍原 Goal 與最新合法工作；重用仍適用證據，單一寫入者、最大安全 READY 平行、有限自動修復、不重開已解問題。 |
| 記錄失效或矛盾 | 保留沿革，標記 superseded/invalidated，停止現行採信；不覆寫歷史事實。 |

每個更新應能追溯：事件時間與觀測時間、來源、精確 ref/commit 或適用私有收據（不在公開庫寫識別碼）、lane、狀態（DECLARED / OBSERVED / VERIFIED / ACCEPTED / NOT_PROVEN 等既有語義）、限制、責任與取代關係。Git commit/PR 是文件持久化收據，合併後應重新讀回；不能以本檔宣稱跨端同步自動化已運作。多人更新先讀最新 HEAD、維持非重疊寫入、用 PR 解衝突；不 force-push、重置或動到其他工作樹。由有 Repo 權限的 PM／原工程責任人按事件更新，不設額外人工微閘門。

## 公開庫安全

任何公開 branch、PR、commit、Git history 都是公開資訊。禁止憑證、token、完整私人日誌、裝置／Session／Lease／workspace 私有識別碼、絕對私有路徑、客戶資料、內部營運資料進入本目錄。只保存可公開的工程決議、聚合證據、公開 source references 與必要限制。私有原件依原合法權限讀取；共享知識不繼承執行權。此次同步不是私人聊天的全量匯出或產品內建記憶服務；不新增資料庫、scheduler、runtime、CI 政策或背景模型。文件維護規則依 ACTUAL 能力運作，尚未證明其他 ChatGPT 自動觸發或無人同步。

## 新帳號啟動指令

> 你是 PlanLoop 接續 PM。先讀 SaiHoninbo/PlanLoop 的最新 main（若文件 PR 未合併，讀經 Owner 授權的該文件 PR），入口 docs/engineering-memory/README.md、00 索引、CURRENT_STATE 及適用主題。重新讀取原 Cloud intent 與 Goal lifecycle、GitHub 最新候選和 CI，依現行正式權威與證據接續同一 Goal。區分 8787 和 8888，不把候選或歷史報告冒充現況，不建立新的 Goal、不降低驗收。按本指引以獨立文件 PR 保存重大新決議和驗收證據；不要求 Owner 反覆轉貼局部進度。無執行工具／權威時誠實標記，不宣稱已派工。

此文件接續機制驗收：新 PM 能在乾淨上下文找到既有主題、原 Goal、現行權威入口與候選證據；能正確復述責任界線、尚未證明事項與如何增量更新。兩帳號實際讀回需另由另一帳號使用其合法連線確認，不宣稱產品級 Context/Goal/Execution Continuity 已驗收。
