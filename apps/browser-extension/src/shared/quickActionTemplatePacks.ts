/**
 * PlanLoop Extension - Quick Action Template Packs
 *
 * 用途：
 * - 提供不同部門可直接套用的快速鈕範本。
 * - 與既有 QuickAction storage schema 相容。
 * - 每個範本最多 24 個按鈕。
 * - 由 Side Panel 以「取代」或「附加」方式套用。
 */

import type { QuickAction, QuickActionClickMode } from "./quickActions.js";
export type { QuickActionClickMode } from "./quickActions.js";

export type QuickActionTemplateApplyMode = "replace" | "append";
export type QuickActionTemplateSeed = Omit<QuickAction, "clickMode">;

export interface QuickActionTemplatePack {
  id: string;
  label: string;
  description: string;
  recommendedClickMode: QuickActionClickMode;
  actions: readonly QuickActionTemplateSeed[];
}

const createAction = (
  id: string,
  label: string,
  prompt: string,
  enabled = true,
): QuickActionTemplateSeed => ({
  id,
  label,
  prompt,
  enabled,
});

const QUICK_ACTION_TEMPLATE_PACKS_SOURCE = [
  {
    id: "executive-management",
    label: "經營管理",
    description: "適合 CEO、主管與跨部門決策，聚焦狀態、風險、判定與下一步。",
    recommendedClickMode: "fill",
    actions: [
      createAction(
        "exec-status",
        "狀態",
        "請根據上一則回答與目前對話，先整理目前已知狀態，再列出正式判定、主要風險與下一個必要動作。不要重複整份內容，也不要擴張尚未討論的範圍。",
      ),
      createAction(
        "exec-decision",
        "判定",
        "請對上一則內容做正式判定。清楚列出結果、成立依據、阻塞原因、目前授權邊界，以及哪些事情可以做、哪些事情仍禁止。",
      ),
      createAction(
        "exec-progress",
        "完成度",
        "請整理整體與各主要模組完成度，分開列出已完成、進行中、BLOCKED、待驗收與尚未開始項目，並說明百分比的判斷依據。不要把設計完成誤算成實作完成。",
      ),
      createAction(
        "exec-open-items",
        "未完成",
        "請完整列出目前尚未完成的項目，包括 BLOCKED、PENDING、DEFERRED、尚未驗收與尚未 closeout 的事項。每項附目前狀態、影響與下一步，避免重複。",
      ),
      createAction(
        "exec-risk",
        "風險",
        "請辨識上一則內容中的商業、執行、技術、時程與治理風險，依嚴重度排序，並列出觸發條件、可能影響與建議控制措施。",
      ),
      createAction(
        "exec-next",
        "下一步",
        "請只給我目前下一個必要動作。先收斂現況，不要重複已完成內容，不要一次提出多條平行方案，也不要擴張新功能或新 proposal。",
      ),
      createAction(
        "exec-decision-note",
        "決策稿",
        "請把上一則內容整理成可保存的決策紀錄，包含背景、決策、理由、影響範圍、風險、未決事項、owner 與下一個檢查點。",
      ),
      createAction(
        "exec-meeting-summary",
        "會議摘要",
        "請將上一則內容整理成會議摘要，包含重點討論、已確認決策、待辦、負責人、期限與待確認問題。未知資訊請標記待補，不要自行猜測。",
      ),
      createAction(
        "exec-handoff",
        "交辦",
        "請把上一則內容整理成可直接交辦的單一版本，包含目標、範圍、限制、驗收條件、停止條件、回報格式與下一步。不要提供多個方案。",
      ),
    ],
  },
  {
    id: "engineering-ai",
    label: "工程／AI",
    description: "適合 Codex、IDE Agent、MCP、Git、PR、測試與 repo governance 工作流。",
    recommendedClickMode: "fill",
    actions: [
      createAction(
        "eng-repo-status",
        "Repo狀態",
        "請先整理目前 repository、branch、HEAD、origin、dirty worktree、staged diff、untracked、allowed-files 與授權狀態，再給正式判定。缺少 evidence 時保持 UNKNOWN 或 BLOCKED，不要猜測。",
      ),
      createAction(
        "eng-scope",
        "範圍",
        "請從上一則內容提取 exact scope、allowed files、禁止事項、依賴、輸入輸出、停止條件與驗收條件，並指出仍未鎖定的契約。",
      ),
      createAction(
        "eng-review",
        "審查",
        "請以 code review／architecture review 角度檢查上一則方案，列出 P0、P1、P2 問題、影響、修正方式與是否阻塞實作。不要只給抽象建議。",
      ),
      createAction(
        "eng-test-plan",
        "測試",
        "請把上一則需求轉成可執行測試計畫，分成 unit、integration、E2E、runtime acceptance 與 regression，並為每項寫出明確 pass/fail 條件。",
      ),
      createAction(
        "eng-regression",
        "回歸",
        "請辨識這次變更可能破壞的既有功能、資料契約、權限、效能與生命週期，列出必要 regression tests 與 fail-closed 條件。",
      ),
      createAction(
        "eng-command",
        "完整指令",
        "請把上一則內容整理成一份可直接複製貼給 Codex 的單一完整指令。保留 repo 狀態、目標、exact scope、allowed files、禁止事項、驗證、停止條件與最終回報格式。不要提供多個版本，也不要再問確認。",
      ),
      createAction(
        "eng-quality",
        "品質",
        "請檢查上一則技術回答的正確性、完整性、依據、邏輯、風險與可執行性，列出問題、嚴重程度及具體修改建議；不要直接重寫完整答案。",
      ),
      createAction(
        "eng-retry",
        "重答",
        "請重新檢視上一則技術回答的推理、事實、遺漏、風險與可執行性，直接輸出一版修正後、更完整且可執行的答案。不要只評論原回答。",
      ),
      createAction(
        "eng-codex-handoff",
        "交Codex",
        "請把上一則內容整理成可直接交給 Codex review 的完整 handoff。保留 repo 狀態、正式判定、功能範圍、治理限制、allowed-files、驗證要求、禁止事項、停止條件與預期回報格式。不要自行授權 stage、commit 或 push。最後加上：Codex 你的看法？",
      ),
    ],
  },
  {
    id: "product-project",
    label: "產品／專案",
    description: "適合 PM、專案管理、需求拆解、roadmap 與跨部門協作。",
    recommendedClickMode: "fill",
    actions: [
      createAction(
        "pm-requirements",
        "需求整理",
        "請把上一則內容整理成產品需求，包含使用者、問題、目標、使用情境、功能範圍、非目標、限制、成功指標與待確認問題。",
      ),
      createAction(
        "pm-user-story",
        "User Story",
        "請將上一則需求改寫成 User Story 與 acceptance criteria。每個條件必須可驗證，避免使用模糊詞。",
      ),
      createAction(
        "pm-priority",
        "優先級",
        "請依商業價值、使用頻率、風險、依賴、實作成本與時效性，為上一則需求排序優先級，並說明不做的代價。",
      ),
      createAction(
        "pm-slices",
        "切片",
        "請把上一則需求拆成可獨立實作與驗收的最小切片。每個切片包含目標、範圍、依賴、驗收條件、風險與不可跨越的邊界。",
      ),
      createAction(
        "pm-acceptance",
        "驗收",
        "請為上一則需求建立明確驗收條件，分成功能、資料、權限、效能、相容性、錯誤處理與回歸測試。",
      ),
      createAction(
        "pm-dependencies",
        "依賴",
        "請列出上一則計畫的前置條件、外部依賴、跨團隊依賴、阻塞點與解除條件，並指出哪些可平行、哪些必須順序執行。",
      ),
      createAction(
        "pm-roadmap",
        "Roadmap",
        "請把上一則內容整理成 roadmap，分成現在、下一步、後續與暫緩，並標明每一階段的進入條件、完成定義與風險。",
      ),
      createAction(
        "pm-status",
        "專案狀態",
        "請整理目前專案狀態，分成已完成、進行中、阻塞、待決策、待驗收與未開始，並列出 owner、下一步與預期完成條件。",
      ),
      createAction(
        "pm-handoff",
        "交付工程",
        "請將上一則產品需求整理成可直接交付工程的 implementation handoff，包含背景、目標、範圍、資料契約、互動、邊界、驗收、測試與禁止事項。",
      ),
    ],
  },
  {
    id: "sales-business",
    label: "業務／商務",
    description: "適合需求訪談、提案、報價、異議處理與成交跟進。",
    recommendedClickMode: "fill",
    actions: [
      createAction(
        "sales-customer-summary",
        "客戶摘要",
        "請整理上一則客戶資訊，包含產業、規模、現況、需求、痛點、決策者、預算、時程、競品、成交可能性與下一步。",
      ),
      createAction(
        "sales-pain",
        "痛點",
        "請從上一則內容找出客戶的顯性痛點、隱性痛點、急迫性、目前替代方案與不處理的成本，並指出最有機會成交的切入點。",
      ),
      createAction(
        "sales-solution",
        "方案",
        "請依客戶需求整理一份商業可落地的解決方案，包含建議組合、適用原因、導入流程、成本、效益、限制與下一步。",
      ),
      createAction(
        "sales-quote",
        "報價",
        "請把上一則需求整理成清楚的報價建議，分成必要項目、選配項目、一次性費用、月費、優惠、付款條件與方案差異。不要自行捏造價格。",
      ),
      createAction(
        "sales-objection",
        "異議處理",
        "請列出客戶最可能提出的價格、功能、時程、風險與競品異議，並為每項提供精準、可信、可成交的回覆話術。",
      ),
      createAction(
        "sales-followup",
        "跟進話術",
        "請根據上一則內容寫一段可直接傳給客戶的跟進訊息，語氣專業、自然，不施壓，明確帶出價值、下一步與回覆選項。",
      ),
      createAction(
        "sales-comparison",
        "方案比較",
        "請將目前方案與客戶現有方案或競品做比較，聚焦總成本、導入摩擦、功能覆蓋、維運、風險與長期價值，不做無依據的貶低。",
      ),
      createAction(
        "sales-close",
        "成交下一步",
        "請只給目前最有機會推進成交的下一個動作，包含對象、訊息、要確認的資訊、期限與成功判斷。",
      ),
      createAction(
        "sales-proposal",
        "提案稿",
        "請把上一則內容整理成客戶提案稿，包含現況、問題、建議方案、預期效益、導入方式、費用、風險控制與下一步。",
      ),
    ],
  },
  {
    id: "customer-success-support",
    label: "客服／客戶成功",
    description: "適合問題受理、排查、SLA、客戶回覆、升級與結案紀錄。",
    recommendedClickMode: "fill",
    actions: [
      createAction(
        "cs-summary",
        "問題摘要",
        "請把上一則客戶問題整理成工單摘要，包含客戶、環境、現象、發生時間、影響範圍、重現條件、已嘗試事項與目前狀態。",
      ),
      createAction(
        "cs-severity",
        "嚴重度",
        "請依影響範圍、營運中斷、資料風險、可替代性與客戶重要度判斷嚴重度，並說明回應優先級與建議 SLA。",
      ),
      createAction(
        "cs-reply",
        "回覆客戶",
        "請根據上一則內容寫一段可直接回覆客戶的訊息，先確認問題與影響，再說明目前判斷、正在處理的事項、需要客戶提供的資料與下一次更新時間。",
      ),
      createAction(
        "cs-troubleshoot",
        "排查",
        "請建立最短可行的排查步驟，依優先順序列出檢查項目、判斷條件、預期結果與失敗後的下一步。",
      ),
      createAction(
        "cs-needed-info",
        "補資料",
        "請列出為了進一步判斷仍需要客戶提供的資訊，分成必要與可選，並改寫成客戶容易理解、容易回覆的問題。",
      ),
      createAction(
        "cs-workaround",
        "暫時方案",
        "請提供在根因尚未修復前可使用的暫時處理方式，說明適用條件、限制、風險、回復方式與是否會影響資料。",
      ),
      createAction(
        "cs-escalate",
        "升級工程",
        "請把上一則問題整理成可直接交給工程的 escalation handoff，包含環境、重現、log／evidence、影響、嚴重度、已排查項目、預期行為與實際行為。",
      ),
      createAction(
        "cs-closeout",
        "結案紀錄",
        "請整理成完整結案紀錄，包含問題、根因、處理方式、驗證結果、客戶確認、預防措施、相關版本與後續追蹤。",
      ),
      createAction(
        "cs-faq",
        "FAQ",
        "請將上一則問題整理成客服可重複使用的 FAQ，包含問題、適用情境、原因、處理步驟、注意事項與需升級工程的條件。",
      ),
    ],
  },
  {
    id: "marketing-content",
    label: "行銷／內容",
    description: "適合社群、廣告、SEO、活動頁與內容改寫。",
    recommendedClickMode: "fill",
    actions: [
      createAction(
        "mkt-facebook",
        "臉書",
        "請將上一則內容改寫成適合 Facebook 發布的貼文，使用清楚易讀的段落、自然口吻與明確重點。保留核心事實，不加入未提供的資訊。",
      ),
      createAction(
        "mkt-short",
        "短版",
        "請保留核心賣點、對象、行動呼籲與必要資訊，將上一則內容精簡成適合社群或即時訊息的短版。",
      ),
      createAction(
        "mkt-long",
        "長版",
        "請在不改變核心事實的前提下，補充背景、情境、價值、例子、FAQ 與 CTA，改寫成更完整的長文版本。",
      ),
      createAction(
        "mkt-headlines",
        "標題",
        "請根據上一則內容產出 10 個不同角度的標題，涵蓋直接利益、問題痛點、數字、好奇、案例與限時行動。避免誇大與無依據承諾。",
      ),
      createAction(
        "mkt-cta",
        "CTA",
        "請為上一則內容設計清楚的行動呼籲，分成低門檻、中門檻與高意圖三種版本，並說明各自適用情境。",
      ),
      createAction(
        "mkt-ad",
        "廣告",
        "請將上一則內容改寫成廣告文案，包含主標、內文、核心利益、可信證據、CTA 與必要限制。不要加入未經提供的成果數字。",
      ),
      createAction(
        "mkt-seo",
        "SEO",
        "請將上一則內容整理成 SEO 文章架構，包含搜尋意圖、主關鍵字、次關鍵字、標題、H2／H3、摘要、FAQ 與內部連結建議。",
      ),
      createAction(
        "mkt-script",
        "短影音",
        "請把上一則內容改寫成 30–60 秒短影音腳本，包含開場鉤子、問題、重點、例子、CTA 與畫面提示。",
      ),
      createAction(
        "mkt-quality",
        "品質",
        "請檢查上一則行銷內容的受眾匹配、訊息清晰度、可信度、差異化、CTA、法規或誇大風險，並提供具體修改建議。",
      ),
    ],
  },
  {
    id: "operations-admin",
    label: "營運／行政",
    description: "適合 SOP、交辦、會議、流程、檢核表與日常營運管理。",
    recommendedClickMode: "fill",
    actions: [
      createAction(
        "ops-tasks",
        "待辦",
        "請把上一則內容整理成可執行待辦清單，每項包含動作、owner、優先級、期限、依賴與完成判斷。",
      ),
      createAction(
        "ops-sop",
        "SOP",
        "請將上一則流程整理成標準作業程序，包含目的、適用範圍、角色、前置條件、步驟、例外處理、紀錄與驗收。",
      ),
      createAction(
        "ops-checklist",
        "檢核表",
        "請把上一則內容轉成可逐項勾選的檢核表，依執行順序排列，並標出必要、選配、停止條件與完成證據。",
      ),
      createAction(
        "ops-process",
        "流程",
        "請將上一則內容整理成端到端流程，列出輸入、處理步驟、決策點、角色、輸出、例外與回報機制。",
      ),
      createAction(
        "ops-notice",
        "通知",
        "請將上一則內容改寫成可直接對內發布的通知，包含背景、影響對象、生效時間、需要配合事項、聯絡窗口與常見問題。",
      ),
      createAction(
        "ops-meeting",
        "會議紀錄",
        "請整理成會議紀錄，包含議題、討論摘要、決議、待辦、負責人、期限、風險與待確認事項。",
      ),
      createAction(
        "ops-improve",
        "改善",
        "請分析上一則流程的浪費、重工、等待、責任不清與風險，提出按影響與成本排序的改善建議。",
      ),
      createAction(
        "ops-form",
        "表單欄位",
        "請根據上一則流程設計表單欄位，分成必填、選填、驗證規則、預設值、說明文字與錯誤提示。",
      ),
      createAction(
        "ops-handoff",
        "交辦",
        "請把上一則內容整理成可直接交辦的工作單，包含目標、範圍、步驟、限制、完成標準、回報格式與截止時間。",
      ),
    ],
  },
  {
    id: "finance-procurement",
    label: "財務／採購",
    description: "適合費用、預算、採購比較、付款條件與核准摘要。",
    recommendedClickMode: "fill",
    actions: [
      createAction(
        "fin-cost-summary",
        "費用摘要",
        "請整理上一則內容中的一次性費用、固定費用、變動費用、稅費、付款時點、合約期間與總成本。缺少數字時標記待確認。",
      ),
      createAction(
        "fin-cost-compare",
        "成本比較",
        "請比較各方案的初期成本、月費、年成本、隱藏成本、轉換成本、維運成本與三年總持有成本，並列出關鍵假設。",
      ),
      createAction(
        "fin-budget-impact",
        "預算影響",
        "請分析上一則方案對本期、年度與長期預算的影響，列出現金流時點、可延後項目、必要項目與風險。",
      ),
      createAction(
        "fin-purchase-spec",
        "採購規格",
        "請把上一則需求整理成採購規格，包含品項、數量、必要功能、相容性、交付、保固、服務、驗收與報價格式。",
      ),
      createAction(
        "fin-vendor-compare",
        "廠商比較",
        "請建立廠商比較表，涵蓋價格、規格、交付、維護、SLA、合約、風險、導入成本與長期成本。不要自行補造資料。",
      ),
      createAction(
        "fin-payment",
        "付款條件",
        "請整理上一則內容的付款條件、發票、稅務、里程碑、驗收、退款、違約與續約風險，並列出需要談判的項目。",
      ),
      createAction(
        "fin-risk",
        "財務風險",
        "請辨識匯率、現金流、價格調整、綁約、續約、違約、供應商依賴與隱藏成本風險，依嚴重度提出控制措施。",
      ),
      createAction(
        "fin-approval",
        "核准摘要",
        "請將上一則採購或費用內容整理成主管核准摘要，包含目的、金額、預算來源、效益、替代方案、風險與建議決策。",
      ),
      createAction(
        "fin-reconcile",
        "對帳",
        "請把上一則交易資料整理成對帳清單，列出應付、已付、差異、缺少憑證、待確認責任人與下一步。",
      ),
    ],
  },
  {
    id: "hr-recruiting",
    label: "人資／招募",
    description: "適合職缺、履歷、面試、到職、1-on-1 與績效溝通。",
    recommendedClickMode: "fill",
    actions: [
      createAction(
        "hr-jd",
        "職缺JD",
        "請將上一則需求整理成職缺說明，包含職務目的、主要責任、必要條件、加分條件、工作方式、成果指標與面試重點。",
      ),
      createAction(
        "hr-resume",
        "履歷摘要",
        "請整理上一則履歷內容，列出核心經驗、技能、成果、風險、待確認問題與是否符合職缺。不要推測未提供的個人資料。",
      ),
      createAction(
        "hr-interview",
        "面試題",
        "請依上一則職缺或履歷設計結構化面試題，分成能力、情境、實作、文化適配與風險確認，並附評分重點。",
      ),
      createAction(
        "hr-scorecard",
        "評分表",
        "請建立候選人評分表，包含評估項目、權重、行為證據、分數定義、紅旗與錄用建議。",
      ),
      createAction(
        "hr-offer",
        "Offer摘要",
        "請將上一則聘用條件整理成 offer 摘要，包含職稱、薪資、獎金、試用、福利、到職日、工作地點與待確認事項。不要補造條款。",
      ),
      createAction(
        "hr-onboarding",
        "到職清單",
        "請建立新人的到職與前 30 天 onboarding 清單，包含帳號、設備、文件、訓練、目標、owner 與檢查點。",
      ),
      createAction(
        "hr-one-on-one",
        "1對1",
        "請把上一則內容整理成 1-on-1 談話架構，包含近況、成果、阻塞、支持需求、回饋、成長與下一步。",
      ),
      createAction(
        "hr-performance",
        "績效",
        "請將上一則工作內容整理成績效回顧，包含目標、成果、證據、差距、影響、改善計畫與下階段目標。",
      ),
      createAction(
        "hr-announcement",
        "內部公告",
        "請將上一則人事資訊改寫成清楚、尊重且必要資訊充分的內部公告，避免揭露不必要的個資。",
      ),
    ],
  },
  {
    id: "restaurant-saas",
    label: "餐飲 SaaS",
    description: "適合餐飲 POS、LINE 點餐、設備、導入、補助與客戶成交。",
    recommendedClickMode: "fill",
    actions: [
      createAction(
        "food-customer-needs",
        "需求整理",
        "請整理上一則餐飲客戶需求，包含店型、門市數、訂單來源、現有系統、設備、LINE OA、發票、外送平台、痛點、預算與上線時程。",
      ),
      createAction(
        "food-solution",
        "方案建議",
        "請依上一則餐飲店需求提出可落地方案，區分必要功能、設備、選配、導入流程、月費、一次性費用、限制與下一步。不要自行捏造價格。",
      ),
      createAction(
        "food-quote",
        "報價整理",
        "請將上一則需求整理成清楚報價，分成 POS、LINE 點餐、出單設備、電子發票、外送串接、總部功能、開辦費與優惠，並標示待確認項目。",
      ),
      createAction(
        "food-subsidy",
        "補助評估",
        "請依上一則客戶現況判斷可主張的數位轉型或餐飲科技補助方向，整理資格、可申請項目、證明文件、導入內容、風險與下一步。法規或方案不確定時標記需查證。",
      ),
      createAction(
        "food-objection",
        "異議處理",
        "請針對餐飲客戶常見的價格、學習成本、設備相容、斷線、外送串接、發票、換系統與綁約疑慮，提供可信且可成交的回覆。",
      ),
      createAction(
        "food-onboarding",
        "導入流程",
        "請建立餐飲門市導入流程，包含需求確認、帳號、菜單、設備、金流、發票、LINE OA、教育訓練、試營運、上線與驗收。",
      ),
      createAction(
        "food-go-live",
        "上線檢核",
        "請建立餐飲系統上線檢核表，涵蓋網路、設備、菜單、價格、稅務、付款、出單、發票、外送、權限、教育訓練與備援。",
      ),
      createAction(
        "food-followup",
        "成交跟進",
        "請根據上一則餐飲客戶對話寫一段可直接傳送的跟進訊息，清楚說明適合方案、店家效益、需要確認的事項與下一步。",
      ),
      createAction(
        "food-support",
        "客訴處理",
        "請將上一則餐飲系統問題整理成客訴處理方案，包含影響、暫時處理、根因排查、客戶回覆、SLA、補救與防止再發。",
      ),
    ],
  },
] as const satisfies readonly QuickActionTemplatePack[];

// Keep the engineering/AI workflow as the first visible/default pack while
// retaining a stable source list for the remaining department packs.
export const QUICK_ACTION_TEMPLATE_PACKS = [
  ...QUICK_ACTION_TEMPLATE_PACKS_SOURCE.filter(pack => pack.id === "engineering-ai"),
  ...QUICK_ACTION_TEMPLATE_PACKS_SOURCE.filter(pack => pack.id !== "engineering-ai"),
] as const satisfies readonly QuickActionTemplatePack[];

export type QuickActionTemplatePackId =
  (typeof QUICK_ACTION_TEMPLATE_PACKS)[number]["id"];

export const DEFAULT_QUICK_ACTION_TEMPLATE_PACK_ID: QuickActionTemplatePackId =
  "engineering-ai";

export function getQuickActionTemplatePack(
  packId: string,
): QuickActionTemplatePack | undefined {
  return QUICK_ACTION_TEMPLATE_PACKS.find((pack) => pack.id === packId);
}

export function cloneQuickActionsFromTemplate(
  packId: string,
): QuickAction[] {
  const pack = getQuickActionTemplatePack(packId);
  if (!pack) {
    throw new Error(`Unknown quick action template pack: ${packId}`);
  }

  return pack.actions.map(action => ({ ...action, clickMode: pack.recommendedClickMode }));
}

export function applyQuickActionTemplatePack(
  currentActions: readonly QuickAction[],
  packId: string,
  mode: QuickActionTemplateApplyMode = "replace",
): QuickAction[] {
  const templateActions = cloneQuickActionsFromTemplate(packId);

  if (mode === "replace") {
    return templateActions.slice(0, 24);
  }

  const result = currentActions.map((action) => ({ ...action }));
  const existingIds = new Set(result.map((action) => action.id));

  for (const action of templateActions) {
    if (result.length >= 24) {
      break;
    }

    if (!existingIds.has(action.id)) {
      result.push({ ...action });
      existingIds.add(action.id);
    }
  }

  return result;
}

export function validateQuickActionTemplatePacks(): string[] {
  const errors: string[] = [];
  const packIds = new Set<string>();

  for (const pack of QUICK_ACTION_TEMPLATE_PACKS) {
    if (packIds.has(pack.id)) {
      errors.push(`Duplicate template pack id: ${pack.id}`);
    }
    packIds.add(pack.id);

    if (pack.actions.length > 24) {
      errors.push(
        `Template pack "${pack.id}" exceeds the 24 action limit: ${pack.actions.length}`,
      );
    }

    const actionIds = new Set<string>();

    for (const action of pack.actions) {
      if (!action.id.trim()) {
        errors.push(`Template pack "${pack.id}" contains a blank action id.`);
      }

      if (!action.label.trim()) {
        errors.push(
          `Template pack "${pack.id}" contains a blank label for "${action.id}".`,
        );
      }

      if (!action.prompt.trim()) {
        errors.push(
          `Template pack "${pack.id}" contains a blank prompt for "${action.id}".`,
        );
      }

      if (actionIds.has(action.id)) {
        errors.push(
          `Template pack "${pack.id}" contains duplicate action id "${action.id}".`,
        );
      }

      actionIds.add(action.id);
    }
  }

  return errors;
}
