# Roadmap

這份 roadmap 只記錄後續 gate 方向，不代表已授權實作。

## Gate 2：ChatGPT safe collapse

```yaml
status: done
scope:
  - Chrome MV3 static content script
  - ChatGPT 長對話安全折疊
  - Floating launcher collapsed-count badge and Restore All menu action
  - fail-open selector safety
  - benchmark 與 manual Chrome QA evidence
```

Gate 2 已完成實作、commit，並已 push 到 `SaiHoninbo/PlanLoopExtension`。

## 0.3.0：Side Panel conversation navigation

```yaml
status: implemented_verified_local_closeout_pending
requires_explicit_execution_authorization: satisfied
git_closeout: separately_authorized
```

目前實作範圍：

- tab-specific Chrome Side Panel，使用 `setOptions({ tabId })` 後再 `open({ tabId })`。
- toolbar action：ChatGPT tab 開目前分頁的 Side Panel；設定不再另外維護 Options 頁。
- ChatGPT 頁面的可拖曳浮動 logo，位置儲存於本機。
- 「我／GPT」tolerant conversation navigation index；缺少 stable ID 的節點仍可顯示，但不能收藏或跨對話持久導航。
- service worker pin authority、最多 10 筆 GPT 收藏、preview normalization 與 bounded mutation queue。
- full snapshot／incremental active-node and pin events，revision gap 觸發 resync；Content runtime 更換時會重置 Side Panel snapshot，避免頁面重新整理後沿用失效節點。
- Side Panel 的「對話／效能設定／快速鈕」頁籤共用 settings normalization、defaults、migration 與 storage adapter，設定只有一個 UI 入口。

目前 local evidence：TypeScript、100 unit tests、production build；Chrome 手動 Side Panel acceptance 與 Git closeout 仍是獨立 gate。

## 0.4.0：Side Panel unified control surface

```yaml
status: implemented_local
settings_surface: sidepanel_only
options_page: removed
```

目前實作範圍：

- Side Panel 以「對話／效能設定／快速鈕」三個頁籤集中所有使用者操作。
- 完整設定與快速鈕管理共用同一個 Side Panel form、storage adapter 與 validation；不再維護獨立 Options 頁。
- 稍後查看上限統一為 10 筆，保留原本的 pin storage/protocol key 以維持資料相容。

## 1.0：雙入口 Side Panel 與 ChatGPT 串流效能

```yaml
status: implementation_in_progress
minimum_chrome_version: "141"
settings_surface: sidepanel_only
```

目前實作範圍：

- 浮動 logo 透過 launcher menu 提供面板動作；toolbar action 維持直接開啟／關閉 Side Panel 的 toggle 流程。
- Chrome 原生關閉 Side Panel 後，同步更新 ChatGPT 頁面的浮動 logo 狀態。
- ChatGPT 頁面只在輸入框上方提供 composer 快捷鈕執行與區塊收合；助手回覆下方不建立快捷鈕列，快捷鈕管理集中在 Side Panel。
- Side Panel 隱藏原始對話路徑，對話節點保留目前已掛載 DOM 的保守索引策略。

## Gate 3：Trust and control UX

```yaml
status: closed_pass_local_uncommitted
requires_separate_authorization: true
```

規劃方向：

- 首次使用說明
- 更清楚的 local privacy copy
- 已折疊訊息數量文案
- 平穩、不驚嚇使用者的 fail-open copy
- accessibility explanation
- 預設不顯示的 optional diagnostics

## Gate 4：Edge parity

```yaml
status: closed_pass_local_uncommitted
requires_separate_authorization: true
```

Edge 支援已由獨立 runtime selector、Edge manifest、deterministic package 與完整 Playwright suite 驗證；Chrome runtime smoke 仍不納入本 closeout。

## Future：PlanLoop handoff

```yaml
status: implemented_verified_local_uncommitted
requires_separate_authorization: satisfied
```

I Lane 已加入 local-only 的使用者選取內容 Handoff 預覽與 Markdown／JSON 匯出。它只在明確按鈕操作後讀取 `window.getSelection()`，不會自動讀取完整對話，不會儲存或上傳擷取內容，也不會成為 shell executor 或 repo governance authority。

## Future：Local Workflow Status Board

```yaml
status: closed_pass_local_uncommitted
requires_separate_authorization: satisfied
storage: chrome.storage.local_only
authority: user_local_annotation_only
```

K Lane adds an independent Side Panel 「工作狀態」 tab for user-created workflow cards with manual `PLANNED`、`ACTIVE`、`BLOCKED`、`DONE` statuses. Cards do not represent Codex、Repo、PlanLoop Cloud or MCP state. Handoff conversion requires an explicit user action and excludes raw `selectedContext`; no background inference, sync, upload, dependency expansion, or permission expansion is included.

## Future：Additional Browser UI surfaces

```yaml
status: deferred
requires_separate_authorization: true
```

Popup、額外 storage scope、或更廣泛 host permissions，都需要獨立 permission 與 store disclosure review；0.3.0 Side Panel 已在本地 runtime gate 實作。
