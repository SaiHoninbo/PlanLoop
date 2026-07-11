# PlanLoop Extension

PlanLoop Extension 是一個 Chrome-first 的 Manifest V3 擴充功能，用來改善 ChatGPT 長對話的使用體驗。

目前版本完成的是 Gate 2 safe-collapse spike：在不刪除、不替換、不移動 ChatGPT 原始訊息節點的前提下，將較早的 ChatGPT 訊息從畫面上安全折疊。使用者可以透過單一控制恢復完整對話。

## 目前狀態

```yaml
gate_2:
  module: ChatGPT 長對話安全折疊
  status: implemented_verified_pushed
  browser: system_Google_Chrome_local_QA_passed
  repository: SaiHoninbo/PlanLoopExtension
```

## 功能範圍

- Chrome-first。
- 目前只支援 ChatGPT。
- 使用靜態 Manifest V3 content script。
- 沒有 service worker、storage、Side Panel、toolbar action、telemetry、connector 或 ChatGPT private API。
- 不刪除、不替換、不重新掛載、不重新排序 ChatGPT-owned message nodes。

## 權限

Gate 2 不要求額外 Chrome API 權限，也不要求廣泛 host permissions。

```yaml
named_api_permissions: []
host_permissions: []
content_script_site_scope:
  - https://chatgpt.com/*
site_access_source: content_scripts.matches
```

## 本機開發

安裝 dependencies：

```sh
npm ci --ignore-scripts
```

執行檢查：

```sh
npm run build
npm run check
npm test
npm run test:e2e
npm run benchmark
```

本機載入 Extension：

1. 執行 `npm run build`。
2. 開啟 Chrome `chrome://extensions`。
3. 啟用 Developer mode。
4. 選擇「Load unpacked」。
5. 選擇產生出的 `dist/` 目錄。

## 驗證摘要

Gate 2 closeout 已完成：

- Build: PASS
- TypeScript check: PASS
- Unit tests: PASS，12 files / 31 tests
- Extension E2E: PASS，6 tests
- Formal benchmark: PASS
- Manual system Chrome QA: PASS

Benchmark run：

```yaml
run_id: gate2-2026-07-11T11-39-36-723Z
total_trials: 52
measured_trials: 40
invalid_measured: 0
retained_40:
  long_task_improvement: 96.88_percent
  interaction_p95_improvement: 50_percent
  positive_blocks: 10_of_10
```

## 尚未包含的功能

以下不屬於 Gate 2：

- Edge compatibility。
- Store packaging and submission。
- Side Panel 或 popup UI。
- Context Capture。
- PlanLoop handoff。
- Multi-site adapters。

詳見 [docs/roadmap.md](docs/roadmap.md)。
