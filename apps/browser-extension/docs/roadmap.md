# Roadmap

這份 roadmap 只記錄後續 gate 方向，不代表已授權實作。

## Gate 2：ChatGPT safe collapse

```yaml
status: done
scope:
  - Chrome MV3 static content script
  - ChatGPT 長對話安全折疊
  - Restore All control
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
- toolbar action：ChatGPT tab 開 Side Panel，其他頁面開 Options。
- ChatGPT 頁面的可拖曳浮動 logo，位置儲存於本機。
- 「我／GPT」tolerant conversation navigation index；缺少 stable ID 的節點仍可顯示，但不能釘選或跨對話持久導航。
- service worker pin authority、最多 5 筆 GPT pin、preview normalization 與 bounded mutation queue。
- full snapshot／incremental active-node and pin events，revision gap 觸發 resync。
- Side Panel settings drawer 與 Options page 共用 settings normalization、defaults、migration 與 storage adapter。

目前 local evidence：TypeScript、67 unit tests、production build、15 E2E tests pass；1 benchmark E2E 依既有條件 skip。Chrome 手動 Side Panel acceptance 與 Git closeout 仍是獨立 gate。

## Gate 3：Trust and control UX

```yaml
status: planned
requires_separate_authorization: true
```

規劃方向：

- 首次使用說明
- 更清楚的 local privacy copy
- 已折疊訊息數量文案
- Restore confirmation
- 平穩、不驚嚇使用者的 fail-open copy
- accessibility explanation
- 預設不顯示的 optional diagnostics

## Gate 4：Edge parity

```yaml
status: deferred
requires_separate_authorization: true
```

Edge 支援必須另外驗證，不能因為 Chromium 共通性就提前宣稱支援。

## Future：Context Capture

```yaml
status: deferred
requires_separate_authorization: true
```

Capture 必須由使用者選取或明確確認。Gate 2 不授權 generic page capture。

## Future：PlanLoop handoff

```yaml
status: deferred
requires_separate_authorization: true
```

Extension 未來可以支援 readonly handoff 到 PlanLoop workflow，但不得成為 shell executor 或 repo governance authority。

## Future：Additional Browser UI surfaces

```yaml
status: deferred
requires_separate_authorization: true
```

Popup、額外 storage scope、或更廣泛 host permissions，都需要獨立 permission 與 store disclosure review；0.3.0 Side Panel 已在本地 runtime gate 實作。
