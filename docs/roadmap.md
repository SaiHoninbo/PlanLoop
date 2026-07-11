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

## Future：Browser UI surfaces

```yaml
status: deferred
requires_separate_authorization: true
```

Popup、Side Panel、storage、activeTab 或更廣泛 host permissions，都需要獨立 permission 與 store disclosure review。
