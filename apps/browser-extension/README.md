# PlanLoop Extension

PlanLoop Extension 是一個 Chrome-first 的 Manifest V3 擴充功能，用來改善 ChatGPT 長對話的使用體驗。

目前版本為 1.0.1：在 Gate 2 safe-collapse、Quick Actions 與本機收藏之上，提供 Chrome Side Panel 對話導航、浮動 logo launcher menu／toolbar action、分頁隔離 snapshot，以及安全的圖片剪貼簿 MIME fallback 與診斷能力。

## 目前狀態

```yaml
gate_2:
  module: ChatGPT 長對話安全折疊
  status: implemented_verified_pushed
  browser: system_Google_Chrome_local_QA_passed
  repository: SaiHoninbo/PlanLoopExtension
release_1_0_1:
  module: Clipboard image MIME fallback and bounded diagnostics
  status: implemented_verified_pushed
  version: 1.0.1
  git_closeout: reconciled_and_committed
```

## 功能範圍

- Chrome-first。
- 目前只支援 ChatGPT。
- 使用 Manifest V3 content script、service worker、toolbar action 與 tab-specific Side Panel。
- Side Panel 顯示目前已掛載的「我」與「GPT」節點、最多 10 筆 GPT 收藏、最早／最新跳轉，並以「對話／效能設定／快速鈕」頁籤集中所有設定。
- ChatGPT 頁面提供可拖曳且持久化位置的 PlanLoop 浮動 logo；點擊 logo 會開啟包含 collapsed-count／Restore All 與 Side Panel actions 的 launcher menu，ChatGPT toolbar action 仍可直接切換目前分頁的 Side Panel。
- 不使用 telemetry、connector 或 ChatGPT private API；資料只儲存在本機 `chrome.storage.local`。
- 不刪除、不替換、不重新掛載、不重新排序 ChatGPT-owned message nodes。
- 快速鈕與釘選控制都是 extension-owned UI；快速鈕只處理最新已完成助手回覆，並在輸入框上方提供插入入口。

## 權限

1.0.1 使用最小 runtime 權限：`storage`、`sidePanel`、`activeTab`，並只宣告 ChatGPT host access；Side Panel toggle 需要 Chrome 141 以上。

```yaml
named_api_permissions:
  - storage
  - sidePanel
  - activeTab
host_permissions:
  - https://chatgpt.com/*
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

Chrome toolbar action 可直接切換目前分頁專屬的 Side Panel；ChatGPT 頁面的浮動 logo 會先開啟 launcher menu，再由「開啟 PlanLoop 面板」執行面板動作。若使用原生關閉按鈕，浮動 logo 也會同步恢復未開啟狀態。

「對話」頁籤的節點數代表 ChatGPT 目前已掛載且被辨識的 DOM 節點，不會強制捲動載入完整歷史。ChatGPT 頁面重新整理時，Side Panel 會先清除舊節點並在新的 Content runtime ready 後重新同步，避免保留已失效的節點。

開啟常用設定：

1. 在 ChatGPT 頁面點擊 PlanLoop 浮動 logo，或點擊 Chrome toolbar action。
2. 在 Side Panel 的「效能設定」或「快速鈕」頁籤調整內容。
3. 儲存後重新整理 ChatGPT 分頁。

## 可調整設定

一般使用直接從 Side Panel 調整；建置時環境變數則保留給測試與進階預設值。設定會透過 `chrome.storage.local` 保存在本機，儲存後請重新整理 ChatGPT 分頁。

進階建置預設值範例：

```sh
PLANLOOP_RETAINED_MESSAGES=20 \
PLANLOOP_COLLAPSE_THRESHOLD=21 \
PLANLOOP_MUTATION_DEBOUNCE_MS=500 \
PLANLOOP_SKIP_STREAMING=1 \
PLANLOOP_DIAGNOSTICS=1 \
PLANLOOP_BUILD_ID=local-fast-v1 \
npm run build
```

可用設定：

- `PLANLOOP_RETAINED_MESSAGES`：保留最新幾則訊息，預設 `20`。
- `PLANLOOP_COLLAPSE_THRESHOLD`：訊息數低於此值時不折疊，預設為保留數加一。
- `PLANLOOP_MUTATION_DEBOUNCE_MS`：最後一次 DOM 變化後等待多久再重新檢查，預設 `350`；切換對話時會等頁面穩定後才重算。
- `PLANLOOP_SKIP_STREAMING`：回答串流中暫停折疊檢查與完整導航重建，預設開啟。
- `PLANLOOP_ENABLE_SAFE_COLLAPSE`：停用 safe-collapse，預設開啟。
- `PLANLOOP_DIAGNOSTICS`：在頁面 marker 上輸出 observer 次數、耗時與設定，預設關閉。
- `PLANLOOP_BUILD_ID`：人工指定 build identity，避免無法分辨舊 dist，預設 `perf-hardening-v1`。

「快速鈕」頁籤可以新增、修改、刪除、啟用與排序快速提示；預設包含記事、繼續、品質、總結、反思、重答、翻中、翻英、臉書、短點、長點、重寫與心智圖。編輯、排序或套用範本後會自動保存到瀏覽器本機，也可以按「儲存設定」立即保存；更新或重新載入擴充功能時會從本機設定快照恢復，不會回到初始內容。ChatGPT 頁面只在輸入框上方顯示一組快捷鈕，並可收合且記住狀態；助手回覆下方不會建立快捷鈕列。每顆快捷鈕直接顯示為 `文字↵`：點文字會把提示插入游標位置，沒有游標時附加到草稿尾端；右側 `↵` 插入後送出，串流回答中會暫停。快捷鈕的編輯、排序與啟用管理只在 Side Panel 的「快速鈕」頁籤進行。插入會保留既有草稿，選取文字則由提示詞取代。

Side Panel 的「快速鈕」頁籤另提供 10 組部門範本，預設第一項為「工程／AI」，另涵蓋經營管理、產品／專案、業務／商務、客服／客戶成功、行銷／內容、營運／行政、財務／採購、人資／招募與餐飲 SaaS。範本可選擇「套用並取代」或「套用並附加」；取代需要確認，附加會依固定 ID 去重並遵守最多 24 顆限制。範本套用後會自動保存，也可以按「儲存設定」立即寫入本機設定。

對工具輸出很多的長對話，建議先用 `20 / 21 / 500 / 1`；如果仍然卡，再試 `12 / 13 / 750 / 1`。

## 驗證摘要

Gate 2 closeout 已完成：

- Build: PASS
- TypeScript check: PASS
- Unit tests: PASS，29 files / 128 tests
- Extension E2E: PASS，10 tests / 1 skipped
- Formal benchmark: PASS
- Manual system Chrome QA: PASS

1.0 local runtime verification：

- TypeScript check: PASS
- Unit tests: PASS，25 files / 100 tests
- Production build and artifact verifier: PASS
- Chrome E2E: PASS，31 tests / 1 skipped
- Side Panel background runtime load: PASS
- Floating logo drag and position persistence: PASS

Benchmark run：

```yaml
run_id: gate2-2026-07-11T14-20-23-729Z
total_trials: 92
measured_trials: 80
invalid_measured: 0
retained_40:
  long_task_improvement: 96.08_percent
  interaction_p95_improvement: 50_percent
  positive_blocks: 20_of_20
```

## 尚未包含的功能

以下不屬於 Gate 2：

- Edge compatibility。
- Store packaging and submission。
- Popup UI。
- PlanLoop handoff。
- Multi-site adapters。

詳見 [docs/roadmap.md](docs/roadmap.md)。
