import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

/**
 * Versioned MCP App resource for the bounded PlanLoop PM surface.  The URI is
 * intentionally stable for one UI contract and changes whenever the HTML
 * contract changes, so hosts can safely use it as a cache key.
 */
export const PM_INTERACTIVE_SURFACE_URI = "ui://planloop/pm-interactive-surface/v1.html" as const;
export const PM_INTERACTIVE_SURFACE_MIME_TYPE = "text/html;profile=mcp-app" as const;
export const PM_INTERACTIVE_SURFACE_DOMAIN = "https://mcp.foodiebro.tech" as const;
export const PM_INTERACTIVE_SURFACE_GENESIS_HANDOFF_URL = `${PM_INTERACTIVE_SURFACE_DOMAIN}/genesis/handoff` as const;

const PM_INTERACTIVE_SURFACE_NAME = "planloop-pm-interactive-surface" as const;

/**
 * The UI is self-contained: no network requests, external domains, iframes,
 * credentials, or filesystem paths are needed.  Tool results are rendered
 * through textContent after a small allowlist projection in the iframe.
 */
export const PM_INTERACTIVE_SURFACE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; frame-src 'none';">
  <title>PlanLoop PM surface</title>
  <style>
    :root { color-scheme: light; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #f7f7f5; color: #252422; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 18px; }
    main { display: grid; gap: 14px; max-width: 960px; margin: 0 auto; }
    header { display: grid; gap: 4px; }
    h1 { margin: 0; font-size: 1.35rem; letter-spacing: -0.02em; }
    h2 { margin: 0; font-size: 0.98rem; }
    p { margin: 0; line-height: 1.5; }
    .lede, .muted { color: #5f5d58; font-size: 0.86rem; }
    .notice { padding: 10px 12px; border: 1px solid #ded9cf; border-radius: 10px; background: #fffdf9; font-size: 0.84rem; }
    .grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); }
    section { display: grid; gap: 9px; padding: 14px; border: 1px solid #ded9cf; border-radius: 12px; background: #fff; }
    .wide { grid-column: 1 / -1; }
    .row { display: flex; gap: 8px; align-items: center; justify-content: space-between; flex-wrap: wrap; }
    button, select { border: 1px solid #bdb7ad; border-radius: 7px; padding: 6px 9px; background: #fff; color: inherit; font: inherit; font-size: 0.82rem; }
    button { cursor: pointer; }
    button:disabled { cursor: default; opacity: 0.55; }
    select { min-width: 170px; max-width: 100%; }
    .card { display: grid; gap: 5px; padding: 9px 10px; border-radius: 8px; background: #f7f5f0; }
    .card strong { font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.06em; color: #6d675e; }
    .value { overflow-wrap: anywhere; white-space: pre-wrap; font-size: 0.88rem; }
    .progress-shell { display: grid; gap: 9px; }
    .progress-meter { height: 10px; overflow: hidden; border: 1px solid #d8d2c8; border-radius: 999px; background: #efede8; }
    .progress-meter-fill { width: 0; height: 100%; background: #4778ad; transition: width 180ms ease-out; }
    .progress-meter-fill[data-state="NOT_PROVEN"], .progress-meter-fill[data-state="BLOCKED"] { background: #a85b52; }
    .progress-meter-fill[data-state="IN_PROGRESS"] { background: #b27c33; }
    .progress-meter-fill[data-state="N/A"] { background: #aaa59d; }
    .progress-stage-grid { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); }
    .progress-stage { display: grid; gap: 4px; padding: 9px 10px; border: 1px solid #e1ddd5; border-radius: 8px; background: #fbfaf7; }
    .progress-stage strong { font-size: 0.76rem; letter-spacing: 0.05em; color: #6d675e; }
    .progress-stage .value { font-size: 0.84rem; }
    .dashboard-grid { display: grid; gap: 8px; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); }
    .dashboard-grid .card { min-width: 0; }
    .list { display: grid; gap: 6px; }
    .empty { color: #77736c; font-size: 0.83rem; }
    .status { min-height: 1.2em; color: #6d675e; font-size: 0.78rem; }
    .badge { display: inline-flex; align-items: center; width: fit-content; padding: 3px 7px; border-radius: 999px; background: #ebe7df; color: #4d4942; font-size: 0.74rem; }
    .projects-prototype { border-color: #b9c9df; background: #fbfdff; }
    .projects-prototype .badge { background: #e5eef9; color: #315b8a; }
    .projects-input { display: flex; gap: 8px; align-items: center; }
    .projects-input input { min-width: 0; flex: 1 1 220px; border: 1px solid #bdb7ad; border-radius: 7px; padding: 7px 9px; background: #fff; color: inherit; font: inherit; font-size: 0.84rem; }
    .projects-input input:focus-visible, button:focus-visible, input[type="checkbox"]:focus-visible { outline: 2px solid #4778ad; outline-offset: 2px; }
    .projects-list { display: grid; gap: 6px; }
    .project-card { display: flex; gap: 9px; align-items: flex-start; padding: 9px 10px; border: 1px solid #e1e7ef; border-radius: 8px; background: #fff; }
    .project-card input[type="checkbox"] { margin: 3px 0 0; flex: 0 0 auto; }
    .project-card-title { min-width: 0; overflow-wrap: anywhere; white-space: pre-wrap; font-size: 0.88rem; }
    .projects-toolbar { align-items: center; }
    .projects-toolbar label { display: inline-flex; gap: 7px; align-items: center; font-size: 0.82rem; }
    .projects-count { color: #5f5d58; font-size: 0.82rem; }
    @media (max-width: 420px) {
      body { padding: 12px; }
      .projects-input { align-items: stretch; flex-direction: column; }
      .projects-input button { width: 100%; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>PlanLoop PM interactive surface</h1>
      <p class="lede">Readonly, evidence-backed local projections. This surface never grants authority, changes files, or makes an acceptance decision.</p>
    </header>
    <div class="notice" role="status" id="notice">Waiting for the host tool result…</div>
    <div class="grid">
      <section id="repo-selector" aria-labelledby="repo-title">
        <div class="row"><h2 id="repo-title">Repo Selector</h2><button type="button" data-action="repositories">Refresh</button></div>
        <label for="repo-choice" class="muted">Readonly repository context</label>
        <select id="repo-choice"><option value="">No repository loaded</option></select>
        <div class="status" id="repo-status"></div>
      </section>
      <section id="goal-selector" aria-labelledby="goal-title">
        <div class="row"><h2 id="goal-title">Goal Selector</h2><button type="button" data-action="goal">Refresh</button></div>
        <label for="goal-choice" class="muted">Readonly Goal identity</label>
        <select id="goal-choice" disabled><option>No materialized Goal</option></select>
        <div class="card"><strong>Current Goal truth</strong><div class="value" id="goal-state">NOT_MATERIALIZED / NOT_PROVEN</div></div>
        <div class="status" id="goal-status"></div>
      </section>
      <section id="current-state-card" class="wide" aria-labelledby="state-title">
        <div class="row"><h2 id="state-title">Current State Card</h2><button type="button" data-action="state">Refresh</button></div>
        <div class="list" id="state-list"><div class="empty">No project state has been received.</div></div>
      </section>
      <section id="progress-dashboard" class="wide" aria-labelledby="progress-title">
        <div class="row"><h2 id="progress-title">Goal Progress Dashboard</h2><div><span class="badge" id="progress-status-badge">NOT_PROVEN</span> <button type="button" data-action="context">Refresh projection</button></div></div>
        <div class="progress-shell" aria-live="polite">
          <div class="row"><strong id="progress-percent">NOT_PROVEN</strong><span class="muted" id="progress-count">Denominator NOT_PROVEN</span></div>
          <div class="progress-meter" role="progressbar" aria-label="Overall Goal progress" aria-valuemin="0" aria-valuemax="100" aria-valuetext="NOT_PROVEN"><div class="progress-meter-fill" id="progress-meter-fill" data-state="NOT_PROVEN"></div></div>
        </div>
        <div class="progress-stage-grid" id="progress-stages">
          <div class="progress-stage"><strong>Local</strong><div class="value" id="progress-local">NOT_PROVEN</div></div>
          <div class="progress-stage"><strong>Live</strong><div class="value" id="progress-live">NOT_PROVEN</div></div>
          <div class="progress-stage"><strong>Delivery</strong><div class="value" id="progress-delivery">NOT_PROVEN</div></div>
        </div>
        <div class="dashboard-grid">
          <div class="card"><strong>Current checkpoint</strong><div class="value" id="progress-checkpoint">NOT_PROVEN</div></div>
          <div class="card"><strong>Next execution path</strong><div class="value" id="progress-next-path">NOT_PROVEN</div></div>
          <div class="card"><strong>Material Gate</strong><div class="value" id="progress-material-gate">NOT_PROVEN</div></div>
          <div class="card"><strong>Git custody</strong><div class="value" id="progress-git-custody">NOT_PROVEN</div></div>
          <div class="card"><strong>Verifier</strong><div class="value" id="progress-verifier">NOT_PROVEN</div></div>
          <div class="card"><strong>Runtime readiness</strong><div class="value" id="progress-runtime">NOT_PROVEN</div></div>
          <div class="card"><strong>Formal MCP lane (8888)</strong><div class="value" id="progress-formal-classification">NOT_PROVEN</div></div>
          <div class="card"><strong>Legacy diagnostic lane (8787)</strong><div class="value" id="progress-legacy-classification">NOT_PROVEN</div></div>
          <div class="card"><strong>Runtime fallback</strong><div class="value" id="progress-runtime-fallback">FORBIDDEN</div></div>
          <div class="card"><strong>Verified gates</strong><div class="value" id="progress-verified-gates">NOT_PROVEN</div></div>
          <div class="card"><strong>Engineering reality</strong><div class="value" id="progress-reality-state">NOT_PROVEN</div></div>
          <div class="card"><strong>Reality next action</strong><div class="value" id="progress-reality-next-action">NOT_PROVEN</div></div>
          <div class="card"><strong>Reality blockers</strong><div class="value" id="progress-reality-blockers">NOT_PROVEN</div></div>
          <div class="card"><strong>Execution grant</strong><div class="value" id="progress-reality-can-grant-execution">false</div></div>
        </div>
        <div class="status" id="progress-status">No authoritative Goal progress projection has been received.</div>
      </section>
      <section id="vclt-card" class="wide" aria-labelledby="vclt-title">
        <div class="row"><h2 id="vclt-title">Verified Capability Lead Time</h2><span class="badge">Evidence only</span></div>
        <div class="list" id="vclt-list"><div class="empty">No VCLT readback has been received.</div></div>
      </section>
      <section id="evidence-drawer" aria-labelledby="evidence-title">
        <div class="row"><h2 id="evidence-title">Evidence Drawer</h2><div><button type="button" data-action="runs">Runs</button><button type="button" data-action="evidence">Gaps</button></div></div>
        <div class="row"><label for="run-choice" class="muted">Selected evidence run</label><div><select id="run-choice" disabled><option value="">Load runs to select</option></select><button type="button" data-action="run">Run detail</button><button type="button" data-action="review">Review</button></div></div>
        <div class="list" id="evidence-list"><div class="empty">No evidence projection has been received.</div></div>
      </section>
      <section id="pm-review-card" aria-labelledby="review-title">
        <div class="row"><h2 id="review-title">PM Review Card</h2><button type="button" data-action="review">Refresh</button></div>
        <div class="list" id="review-list"><div class="empty">No review packet has been received.</div></div>
      </section>
      <section id="material-decision-card" class="wide" aria-labelledby="decision-title">
        <div class="row"><h2 id="decision-title">Material Decision Card</h2><span class="badge">Readonly projection</span></div>
        <div class="card"><strong>Decision boundary</strong><div class="value" id="decision-value">A PM decision is not synthesized by this UI.</div></div>
      </section>
      <section id="genesis-admission" class="wide" aria-labelledby="genesis-title">
        <div class="row"><h2 id="genesis-title">PlanLoop Desktop Genesis</h2><span class="badge">Explicit action</span></div>
        <p class="muted">Send a typed, non-authoritative Goal intent to PlanLoop Desktop. Desktop re-checks repository and Cloud authority and always asks for final confirmation.</p>
        <button type="button" data-action="genesis">Open PlanLoop Desktop handoff</button>
        <div class="status" id="genesis-status"></div>
      </section>
      <section id="projects-prototype" class="wide projects-prototype" aria-labelledby="projects-title">
        <div class="row"><div><h2 id="projects-title">Projects</h2><p class="muted">Prototype</p></div><span class="badge">Widget state · 非權威</span></div>
        <p class="muted">這是只在 ChatGPT Widget 中暫存的 Card 試作，不會寫入 Projects Cloud，也不會改變 PlanLoop 資料。</p>
        <div class="projects-input">
          <label for="project-card-title" class="muted">Card 標題</label>
          <input id="project-card-title" type="text" maxlength="120" autocomplete="off" placeholder="新增 Card 標題…">
          <button type="button" data-action="projects-add">新增</button>
        </div>
        <div class="row projects-toolbar">
          <label for="projects-select-all"><input id="projects-select-all" type="checkbox"> 全選／取消全選</label>
          <span class="projects-count" id="projects-selected-count">已選 0 張</span>
          <button id="projects-delete" type="button" data-action="projects-delete" disabled>批次刪除</button>
        </div>
        <div class="projects-list" id="projects-list" aria-live="polite"><div class="empty">目前沒有 Card。</div></div>
        <button type="button" data-action="projects-fullscreen">展開 Projects</button>
        <div class="status" id="projects-status"></div>
      </section>
    </div>
  </main>
  <script>
    (() => {
      "use strict";
      const allowedTools = new Set([
        "list_repositories", "planloop_goal_state_get", "planloop_project_state_get",
        "planloop_implementation_gap_get", "planloop_review_packet_get", "planloop_runs_list", "planloop_run_get",
        "planloop_genesis_admission_intent_prepare", "planloop_context_get"
      ]);
      const state = { repositories: [], selectedAlias: "planloop", selectedRunId: "", latestProject: null, latestGoal: null, latestDelivery: null, latestVclt: null, requests: 0, lastToolName: "planloop_project_state_get" };
      const projectTitleLimit = 120;
      const demoProjectCards = [
        { id: "demo-cs-android-loading", title: "CS：Android 結帳 loading", createdAt: 1710000000000 },
        { id: "demo-projects-widget", title: "Projects Widget 測試", createdAt: 1710000001000 },
        { id: "demo-mcp-ui", title: "MCP UI 驗證", createdAt: 1710000002000 },
      ];
      const projectState = { cards: [], selectedIds: new Set(), idCounter: 0 };
      // Correlation is an admission boundary, not a rendering hint.  Keep
      // terminal records as bounded tombstones so a duplicate or late
      // notification cannot be rebound to a newer request.
      const pending = new Map();
      const TERMINAL_RETENTION_MS = 5 * 60 * 1000;
      const MAX_PENDING_RECORDS = 128;
      const REQUEST_TIMEOUT_MS = 30 * 1000;
      const TERMINAL_LIFECYCLES = new Set(["COMPLETE", "ERROR", "CANCELLED", "TIMEOUT", "UNBOUND", "MISMATCHED", "STALE"]);
      const byId = id => document.getElementById(id);
      const asRecord = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
      const safeText = value => {
        if (value === null || value === undefined) return "";
        const text = String(value);
        if (/(?:[A-Za-z]:[\\/]|(?:^|[\\s"'=:(\\[])[\\/]|(?:file|https?):\\/\\/)/i.test(text)) return "[redacted]";
        return text.length > 240 ? text.slice(0, 237) + "…" : text;
      };
      const safeKey = key => /^(alias|name|display_?name|repository_alias|repositories|logical_?repository_?id|target_kind|status|state|source|authority|goal|plan|slice|branch|head|revision|kind|code|message|summary|count|total|run_?count|review_?pack_?count|runs|updated_?at|created_?at|latest_?run_?id|run_?id|evidence|decision|review|result|project_?state|goal_?state|engineering_?goal_?state_?delivery|criteria_?progress|aggregate_?status|percent|completed|applicable|total_?applicable|local|live|delivery|checkpoint|current_?checkpoint|next_?execution_?path|material_?gate|git_?custody|verifier|verifier_?state|runtime|runtime_?readiness|runtime_?selection|formal|legacy_?diagnostic|formal_?eligible|fallback_?allowed|formal_?port|observed_?port|managed_?runtime|managed_?context|plugin_?auth_?mode|managed_?authority|binding_?coherent|present|health|reasons|verified_?gates|gate_?count|artifact_?availability|request_?summary|boundary_?summary|verification_?result|recommended_?next_?gate|decision_?outcome|route_?type|checks|final_?report|handoff|bounded_?summary|manifest_?available|chain|stage|stages|note|truncated|warnings|errors|cloud_?authoritative|execution_?authority|approval_?authority|pm_?acceptance_?authority|vclt|contract_?version|goal_?started_?at|verified_?capability_?at|total_?ms|total_?classification|total_?provenance|unavailable_?stages|largest_?bottleneck|share_?percent|avoidable_?latency_?ms|avoidable_?classification|avoidable_?latency_?classification|evidence_?freshness|readback_?digest|started_?at|completed_?at|duration_?ms|classification|provenance|source_?refs|intervals|reason|observed_?at|expires_?at|contradiction|contradiction_?reason)$/i.test(key);
      const projection = (value, depth = 0, seen = new WeakSet()) => {
        if (depth > 6) return "[bounded]";
        if (Array.isArray(value)) return value.slice(0, 24).map(item => projection(item, depth + 1, seen));
        if (!value || typeof value !== "object") return safeText(value);
        if (seen.has(value)) return "[bounded]";
        seen.add(value);
        const result = {};
        Object.entries(value).slice(0, 32).forEach(([key, item]) => { if (safeKey(key)) result[key] = projection(item, depth + 1, seen); });
        return result;
      };
      const envelopeData = value => {
        const envelope = asRecord(value);
        return Object.prototype.hasOwnProperty.call(envelope, "data") ? envelope.data : envelope;
      };
      const setStatus = (id, value) => { const node = byId(id); if (node) node.textContent = safeText(value); };
      const normalizeProjectCard = value => {
        const record = asRecord(value);
        const title = typeof record.title === "string" ? record.title.trim().slice(0, projectTitleLimit) : "";
        const id = typeof record.id === "string" ? record.id.slice(0, 160) : "";
        const createdAt = typeof record.createdAt === "number" && Number.isFinite(record.createdAt) ? record.createdAt : Date.now();
        return id && title ? { id, title, createdAt } : null;
      };
      const projectCardsFromWidgetState = () => {
        const openai = window.openai;
        if (!openai || typeof openai !== "object") return { supported: false, present: false, cards: null };
        if (Array.isArray(openai.widgetState)) return { supported: true, present: true, cards: openai.widgetState.map(normalizeProjectCard).filter(Boolean) };
        const widgetState = asRecord(openai.widgetState);
        const keys = ["projectsPrototypeCards", "projectCards", "projectsCards", "projects", "cards"];
        for (const key of keys) {
          if (!Object.prototype.hasOwnProperty.call(widgetState, key)) continue;
          const value = widgetState[key];
          if (!Array.isArray(value)) return { supported: true, present: true, cards: [] };
          return { supported: true, present: true, cards: value.map(normalizeProjectCard).filter(Boolean) };
        }
        return { supported: true, present: false, cards: null };
      };
      const persistProjectCards = () => {
        const openai = window.openai;
        if (!openai || typeof openai.setWidgetState !== "function") return;
        const current = asRecord(openai.widgetState);
        const next = { ...current, projectsPrototypeCards: projectState.cards.map(card => ({ ...card })) };
        try {
          const result = openai.setWidgetState(next);
          if (result && typeof result.catch === "function") result.catch(() => setStatus("projects-status", "Widget state 暫存失敗，已保留在目前畫面。"));
        } catch {
          setStatus("projects-status", "Widget state 暫存失敗，已保留在目前畫面。");
        }
      };
      const updateProjectControls = () => {
        projectState.selectedIds.forEach(id => { if (!projectState.cards.some(card => card.id === id)) projectState.selectedIds.delete(id); });
        const selectedCount = projectState.selectedIds.size;
        const count = byId("projects-selected-count");
        if (count) count.textContent = "已選 " + selectedCount + " 張";
        const deleteButton = byId("projects-delete");
        if (deleteButton) deleteButton.disabled = selectedCount === 0;
        const selectAll = byId("projects-select-all");
        if (selectAll) {
          selectAll.checked = projectState.cards.length > 0 && selectedCount === projectState.cards.length;
          selectAll.indeterminate = selectedCount > 0 && selectedCount < projectState.cards.length;
        }
      };
      const renderProjectCards = () => {
        const list = byId("projects-list");
        if (list) {
          list.replaceChildren();
          if (!projectState.cards.length) {
            const empty = document.createElement("div");
            empty.className = "empty";
            empty.textContent = "目前沒有 Card。";
            list.append(empty);
          } else {
            projectState.cards.forEach(card => {
              const row = document.createElement("div");
              row.className = "project-card";
              const checkbox = document.createElement("input");
              checkbox.type = "checkbox";
              checkbox.checked = projectState.selectedIds.has(card.id);
              if (typeof checkbox.setAttribute === "function") checkbox.setAttribute("aria-label", "選取 Card：" + card.title);
              checkbox.addEventListener("change", () => {
                if (checkbox.checked) projectState.selectedIds.add(card.id);
                else projectState.selectedIds.delete(card.id);
                updateProjectControls();
              });
              const title = document.createElement("span");
              title.className = "project-card-title";
              title.textContent = card.title;
              row.append(checkbox, title);
              list.append(row);
            });
          }
        }
        updateProjectControls();
      };
      const addProjectCard = () => {
        const input = byId("project-card-title");
        const title = input && typeof input.value === "string" ? input.value.trim().slice(0, projectTitleLimit) : "";
        if (!title) {
          setStatus("projects-status", "請輸入 Card 標題；空白標題不會建立 Card。");
          return;
        }
        projectState.idCounter += 1;
        projectState.cards.push({ id: "project-card-" + Date.now() + "-" + projectState.idCounter, title, createdAt: Date.now() });
        if (input) input.value = "";
        persistProjectCards();
        renderProjectCards();
        setStatus("projects-status", "已新增 Card。這只存在於 Widget prototype state。");
      };
      const setAllProjectCards = checked => {
        projectState.selectedIds = checked ? new Set(projectState.cards.map(card => card.id)) : new Set();
        renderProjectCards();
      };
      const deleteSelectedProjectCards = () => {
        const selectedCount = projectState.selectedIds.size;
        if (!selectedCount) {
          setStatus("projects-status", "請先選取要刪除的 Card。");
          return;
        }
        projectState.cards = projectState.cards.filter(card => !projectState.selectedIds.has(card.id));
        projectState.selectedIds = new Set();
        persistProjectCards();
        renderProjectCards();
        setStatus("projects-status", "已刪除 " + selectedCount + " 張 prototype Card。");
      };
      const restoreProjectCards = () => {
        const restored = projectCardsFromWidgetState();
        projectState.cards = restored.present && restored.cards ? restored.cards : demoProjectCards.map(card => ({ ...card }));
        projectState.selectedIds = new Set();
        renderProjectCards();
        if (!restored.present) {
          persistProjectCards();
          setStatus("projects-status", restored.supported ? "已載入示範 Cards；可在 Widget state 中繼續操作。" : "主機未提供 Widget state；目前使用記憶體 prototype state。");
        } else {
          setStatus("projects-status", "已從 Widget state 還原 " + projectState.cards.length + " 張 prototype Card。");
        }
      };
      const requestProjectsFullscreen = () => {
        const openai = window.openai;
        if (!openai || typeof openai.requestDisplayMode !== "function") {
          setStatus("projects-status", "此主機不支援全螢幕展開；仍可在目前 Widget 操作 Projects。");
          return;
        }
        try {
          const result = openai.requestDisplayMode({ mode: "fullscreen" });
          Promise.resolve(result).then(() => setStatus("projects-status", "Projects 已要求全螢幕顯示。"), () => setStatus("projects-status", "主機未接受全螢幕展開；仍可在目前 Widget 操作。"));
        } catch {
          setStatus("projects-status", "主機未接受全螢幕展開；仍可在目前 Widget 操作。");
        }
      };
      const renderList = (id, value) => {
        const node = byId(id); if (!node) return;
        node.replaceChildren();
        const projected = projection(envelopeData(value));
        const items = Array.isArray(projected) ? projected : Object.entries(asRecord(projected)).map(([key, item]) => ({ name: key, value: item }));
        if (!items.length) { const empty = document.createElement("div"); empty.className = "empty"; empty.textContent = "No bounded records received."; node.append(empty); return; }
        items.slice(0, 24).forEach(item => {
          const card = document.createElement("div"); card.className = "card";
          const label = document.createElement("strong"); label.textContent = Array.isArray(item) ? "record" : safeText(item.name || item.alias || item.kind || "record");
          const value = document.createElement("div"); value.className = "value";
          try { value.textContent = safeText(JSON.stringify(Array.isArray(item) ? item : item.value === undefined ? item : item.value, null, 2)); }
          catch { value.textContent = "[redacted]"; }
          card.append(label, value); node.append(card);
        });
      };
      const extractVclt = value => {
        const record = asRecord(envelopeData(value));
        const candidate = asRecord(record.vclt);
        if (candidate.contractVersion === "VCLT_V1") return candidate;
        return record.contractVersion === "VCLT_V1" ? record : null;
      };
      const extractDelivery = value => {
        const record = asRecord(envelopeData(value));
        const candidate = asRecord(record.engineering_goal_state_delivery);
        if (candidate.kind === "planloop.engineering-goal-state-delivery") return candidate;
        return record.kind === "planloop.engineering-goal-state-delivery" ? record : null;
      };
      const formatDuration = value => {
        if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "UNAVAILABLE";
        const totalSeconds = Math.round(value / 1000);
        const hours = Math.floor(totalSeconds / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        return (hours ? hours + "h " : "") + (minutes ? minutes + "m " : "") + seconds + "s";
      };
      const renderVclt = value => {
        const node = byId("vclt-list");
        if (!node) return;
        node.replaceChildren();
        const metric = extractVclt(value);
        if (!metric) { const empty = document.createElement("div"); empty.className = "empty"; empty.textContent = "No VCLT readback has been received."; node.append(empty); return; }
        const add = (labelText, valueText) => { const card = document.createElement("div"); card.className = "card"; const label = document.createElement("strong"); label.textContent = labelText; const content = document.createElement("div"); content.className = "value"; content.textContent = safeText(valueText); card.append(label, content); node.append(card); };
        const stages = Array.isArray(metric.stages) ? metric.stages.map(asRecord) : [];
        const stage = name => stages.find(item => item.stage === name) || null;
        const verifier = stage("INDEPENDENT_VERIFICATION");
        const pmAcceptance = stage("PM_ACCEPTANCE");
        const totalBoundaryValid = typeof metric.goalStartedAt === "string" && typeof metric.verifiedCapabilityAt === "string" && pmAcceptance?.completedAt === metric.verifiedCapabilityAt && typeof verifier?.durationMs === "number" && typeof pmAcceptance?.durationMs === "number";
        add("Total", totalBoundaryValid && typeof metric.totalMs === "number" ? formatDuration(metric.totalMs) : "UNAVAILABLE");
        add("Verified capability (PM Acceptance)", totalBoundaryValid ? safeText(metric.verifiedCapabilityAt) : "UNAVAILABLE");
        const largest = asRecord(metric.largestBottleneck);
        const unavailable = stages.filter(item => item.durationMs === null).map(item => safeText(item.stage)).filter(Boolean);
        const requiredBottleneckStages = ["ADMISSION_CONTEXT", "EXECUTION", "TEST_BUILD", "REPAIR", "INDEPENDENT_VERIFICATION", "PM_ACCEPTANCE"];
        const bottleneckCoverageIncomplete = requiredBottleneckStages.some(name => {
          const item = stage(name);
          return !item || typeof item.startedAt !== "string" || typeof item.completedAt !== "string" || typeof item.durationMs !== "number";
        });
        const largestStageAllowed = requiredBottleneckStages.includes(String(largest.stage));
        add("Largest bottleneck", totalBoundaryValid && !bottleneckCoverageIncomplete && largestStageAllowed && typeof largest.durationMs === "number" ? safeText(largest.stage) + " — " + formatDuration(largest.durationMs) + " (" + safeText(largest.sharePercent) + "%)" : "UNAVAILABLE (lifecycle coverage incomplete)");
        add("Avoidable latency (causal evidence required)", "UNAVAILABLE");
        add("Evidence", safeText(metric.totalClassification) + " / " + safeText(metric.totalProvenance) + " / freshness " + safeText(asRecord(metric.evidenceFreshness).status));
        add("Unavailable stages", unavailable.length ? unavailable.join(", ") : "None");
        stages.slice(0, 7).forEach(item => { const label = item.stage === "CLOSEOUT_TRANSITION" ? "Post-acceptance closeout" : safeText(item.stage || "stage"); add(label, item.durationMs === null ? safeText(item.classification || "UNAVAILABLE") + (item.reason ? " — " + safeText(item.reason) : "") : formatDuration(item.durationMs) + " · " + safeText(item.classification || "DERIVED")); });
      };
      const formatStageProgress = value => {
        const stage = asRecord(value);
        const status = safeText(stage.status || "NOT_PROVEN");
        const percent = typeof stage.percent === "number" && Number.isFinite(stage.percent) ? safeText(stage.percent) + "%" : "percent withheld";
        const completed = typeof stage.completed === "number" && Number.isSafeInteger(stage.completed) ? safeText(stage.completed) : "?";
        const total = typeof stage.total === "number" && Number.isSafeInteger(stage.total) ? safeText(stage.total) : "?";
        return status + " · " + percent + " · " + completed + "/" + total;
      };
      const renderGoalProgress = value => {
        const delivery = asRecord(value);
        const progress = asRecord(delivery.criteriaProgress);
        const status = safeText(progress.status || "NOT_PROVEN");
        const percent = typeof progress.percent === "number" && Number.isFinite(progress.percent) && progress.percent >= 0 && progress.percent <= 100 ? progress.percent : null;
        const percentText = percent === null ? status : safeText(percent) + "%";
        setStatus("progress-status-badge", status);
        setStatus("progress-percent", percentText);
        setStatus("progress-count", typeof progress.completed === "number" && typeof progress.total === "number" ? safeText(progress.completed) + "/" + safeText(progress.total) + " applicable criteria" : "Denominator NOT_PROVEN");
        const meter = byId("progress-meter-fill");
        if (meter) {
          if (typeof meter.setAttribute === "function") meter.setAttribute("data-state", status);
          if (meter.style) meter.style.width = percent === null ? "0%" : safeText(percent) + "%";
        }
        const progressBar = byId("progress-meter-fill")?.parentNode;
        if (progressBar && typeof progressBar.setAttribute === "function") {
          progressBar.setAttribute("aria-valuetext", percent === null ? status : safeText(percent) + "%");
          if (percent === null) progressBar.removeAttribute?.("aria-valuenow");
          else progressBar.setAttribute("aria-valuenow", safeText(percent));
        }
        const stages = asRecord(progress.stages);
        setStatus("progress-local", formatStageProgress(stages.LOCAL));
        setStatus("progress-live", formatStageProgress(stages.LIVE));
        setStatus("progress-delivery", formatStageProgress(stages.DELIVERY));
        setStatus("progress-checkpoint", delivery.currentCheckpoint || "NOT_PROVEN");
        setStatus("progress-next-path", delivery.nextExecutionPath || "NOT_PROVEN");
        setStatus("progress-material-gate", delivery.materialGate || "NOT_PROVEN");
        setStatus("progress-git-custody", delivery.gitCustody || "NOT_PROVEN");
        setStatus("progress-verifier", delivery.verifierState || "NOT_PROVEN");
        setStatus("progress-runtime", delivery.runtimeReadiness || "NOT_PROVEN");
        const runtimeSelection = asRecord(delivery.runtimeSelection);
        const formalRuntime = asRecord(runtimeSelection.formal);
        const legacyRuntime = asRecord(runtimeSelection.legacyDiagnostic);
        setStatus("progress-formal-classification", formalRuntime.classification || "NOT_PROVEN");
        setStatus("progress-legacy-classification", legacyRuntime.classification || "NOT_PROVEN");
        setStatus("progress-runtime-fallback", runtimeSelection.fallbackAllowed === false ? "FORBIDDEN" : "NOT_PROVEN");
        setStatus("progress-verified-gates", typeof delivery.verifiedGateCount === "number" ? delivery.verifiedGateCount : "NOT_PROVEN");
        const reality = asRecord(delivery.engineeringRealityGovernance);
        setStatus("progress-reality-state", reality.state || "NOT_PROVEN");
        setStatus("progress-reality-next-action", reality.nextAction || "NOT_PROVEN");
        const realityBlockers = Array.isArray(reality.blockers)
          ? (reality.blockers.length ? reality.blockers.map(safeText).filter(Boolean).join(", ") : "NONE")
          : "NOT_PROVEN";
        setStatus("progress-reality-blockers", realityBlockers || "NOT_PROVEN");
        const realityAuthority = asRecord(reality.projectionAuthority);
        setStatus("progress-reality-can-grant-execution", typeof realityAuthority.canGrantExecution === "boolean" ? String(realityAuthority.canGrantExecution) : "NOT_PROVEN");
        setStatus("progress-status", status === "NOT_PROVEN" ? "Authoritative Goal progress is incomplete; percentage is withheld." : "Readonly Goal progress projection received.");
      };
      const renderCurrentState = () => {
        const current = {};
        if (state.latestProject !== null) current.project_state = state.latestProject;
        if (state.latestGoal !== null) current.goal_state = state.latestGoal;
        renderList("state-list", current);
        renderVclt(state.latestVclt);
        renderGoalProgress(state.latestDelivery);
      };
      const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
      const normalizeCallId = value => {
        if (value === undefined || value === null) return "";
        if (typeof value !== "string" && typeof value !== "number") return "";
        const result = String(value);
        return result.length > 0 && result.length <= 256 ? result : "";
      };
      const normalizeIdentityValue = (value, depth = 0) => {
        if (depth > 6) return "[bounded]";
        if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") return value;
        if (typeof value === "string") return value.slice(0, 512);
        if (Array.isArray(value)) return value.slice(0, 32).map(item => normalizeIdentityValue(item, depth + 1));
        if (typeof value !== "object") return String(value).slice(0, 128);
        const result = {};
        Object.keys(value).sort().slice(0, 32).forEach(key => { result[key] = normalizeIdentityValue(value[key], depth + 1); });
        return result;
      };
      const stableIdentity = value => {
        try { return JSON.stringify(normalizeIdentityValue(value)); }
        catch { return "[unserializable]"; }
      };
      const identityDigest = value => {
        // FNV-1a keeps this self-contained in hosts that do not expose
        // SubtleCrypto. It is an audit/debug digest, while the exact pending
        // record remains the source of correlation authority.
        const text = stableIdentity(value);
        let hash = 2166136261;
        for (let index = 0; index < text.length; index += 1) {
          hash ^= text.charCodeAt(index);
          hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0).toString(16).padStart(8, "0");
      };
      const prunePending = () => {
        const now = Date.now();
        for (const [id, record] of pending) {
          if (TERMINAL_LIFECYCLES.has(record.lifecycle) && typeof record.terminalAt === "number" && now - record.terminalAt >= TERMINAL_RETENTION_MS) pending.delete(id);
        }
        if (pending.size <= MAX_PENDING_RECORDS) return;
        const terminal = Array.from(pending.entries()).filter(([, record]) => TERMINAL_LIFECYCLES.has(record.lifecycle)).sort((a, b) => (a[1].terminalAt || 0) - (b[1].terminalAt || 0));
        while (pending.size > MAX_PENDING_RECORDS && terminal.length) pending.delete(terminal.shift()[0]);
      };
      const clearRecordTimer = record => {
        if (record && record.timeoutHandle !== undefined && typeof clearTimeout === "function") {
          clearTimeout(record.timeoutHandle);
          record.timeoutHandle = undefined;
        }
      };
      const transitionRecord = (record, lifecycle) => {
        if (!record || !TERMINAL_LIFECYCLES.has(lifecycle)) return;
        if (lifecycle === "STALE" && TERMINAL_LIFECYCLES.has(record.lifecycle)) {
          record.lifecycle = "STALE";
          record.terminalAt = Date.now();
          clearRecordTimer(record);
          prunePending();
          return;
        }
        if (record.lifecycle !== "PENDING") return;
        record.lifecycle = lifecycle;
        record.terminalAt = Date.now();
        clearRecordTimer(record);
        prunePending();
      };
      const createPendingRecord = (callId, toolName, args) => {
        prunePending();
        if (pending.size >= MAX_PENDING_RECORDS) {
          const oldestActive = Array.from(pending.values()).filter(record => record.lifecycle === "PENDING").sort((a, b) => a.createdAt - b.createdAt)[0];
          if (oldestActive) transitionRecord(oldestActive, "TIMEOUT");
        }
        const normalizedRequestIdentity = {
          toolName,
          arguments: normalizeIdentityValue(args || {}),
        };
        const record = {
          callId,
          toolName,
          normalizedRequestIdentity,
          requestIdentityDigest: identityDigest(normalizedRequestIdentity),
          lifecycle: "PENDING",
          createdAt: Date.now(),
          terminalAt: undefined,
          timeoutHandle: undefined,
        };
        pending.set(callId, record);
        prunePending();
        if (typeof setTimeout === "function") {
          record.timeoutHandle = setTimeout(() => {
            if (record.lifecycle === "PENDING") {
              transitionRecord(record, "TIMEOUT");
              setStatus("notice", "Readonly tool request timed out: TIMEOUT.");
            }
          }, REQUEST_TIMEOUT_MS);
        }
        return record;
      };
      const diagnostic = (lifecycle, detail = "") => {
        setStatus("notice", "Readonly tool result rejected: " + lifecycle + (detail ? " — " + detail : ""));
      };
      const correlationIdFrom = (payload, directId) => {
        const record = asRecord(payload);
        const meta = asRecord(record._meta);
        const authoritative = normalizeCallId(meta.requestId);
        if (authoritative) return authoritative;
        const direct = normalizeCallId(directId);
        if (direct) return direct;
        for (const key of ["toolCallId", "call_id", "id"]) {
          const candidate = normalizeCallId(record[key]);
          if (candidate) return candidate;
        }
        return "";
      };
      const resultEnvelope = (payload, directError) => {
        const record = asRecord(payload);
        const rawResult = record.result !== undefined ? record.result : record.structuredContent !== undefined ? record.structuredContent : record;
        const rawResultRecord = asRecord(rawResult);
        const result = rawResultRecord && hasOwn(rawResultRecord, "structuredContent") ? rawResultRecord.structuredContent : rawResult;
        const resultRecord = asRecord(result);
        const transportError = directError !== undefined || record.error !== undefined || rawResultRecord.isError === true || resultRecord.isError === true;
        return { result, data: envelopeData(result), transportError };
      };
      const requestedArgument = (record, key) => asRecord(record?.normalizedRequestIdentity?.arguments)[key];
      const admitToolResult = (params, directId, directError) => {
        prunePending();
        const payload = asRecord(params);
        const correlationId = correlationIdFrom(payload, directId);
        if (!correlationId) {
          diagnostic("UNBOUND", "correlation id is missing");
          return null;
        }
        const record = pending.get(correlationId);
        if (!record) {
          diagnostic("UNBOUND", "no pending request matches the correlation id");
          return null;
        }
        if (record.lifecycle !== "PENDING") {
          transitionRecord(record, "STALE");
          diagnostic("STALE", "terminal request identity is no longer admissible");
          return null;
        }
        const normalized = resultEnvelope(payload, directError);
        const resultRecord = asRecord(normalized.result);
        const resultTool = safeText(resultRecord.tool);
        // A transport error may legitimately omit a result envelope. When a
        // result envelope is present, its self-identity is still checked
        // before error admission; successful results must always expose it.
        if (resultTool && resultTool !== record.toolName) {
          transitionRecord(record, "MISMATCHED");
          diagnostic("MISMATCHED", "result.tool does not match the pending tool");
          return null;
        }
        if (!normalized.transportError && resultTool !== record.toolName) {
          transitionRecord(record, "MISMATCHED");
          diagnostic("MISMATCHED", "result.tool is missing from the admitted result");
          return null;
        }
        if ((record.toolName === "planloop_run_get" || record.toolName === "planloop_review_packet_get") && (!normalized.transportError || resultTool)) {
          const requestedRunId = requestedArgument(record, "run_id");
          const returnedRunId = asRecord(normalized.data).run_id;
          if (!normalized.transportError && (typeof requestedRunId !== "string" || typeof returnedRunId !== "string" || requestedRunId !== returnedRunId)) {
            transitionRecord(record, "MISMATCHED");
            diagnostic("MISMATCHED", "result.data.run_id does not match the requested run");
            return null;
          }
        }
        if (normalized.transportError) {
          transitionRecord(record, "ERROR");
          diagnostic("ERROR", "host or tool reported an error");
          return null;
        }
        transitionRecord(record, "COMPLETE");
        return { record, result: normalized.result, data: normalized.data };
      };
      const handleToolResult = (params, directId, directError) => {
        const admitted = admitToolResult(params, directId, directError);
        if (!admitted) return;
        const { record, result, data } = admitted;
        const name = record.toolName;
        // Delivery/VCLT projections are evidence-bearing state and therefore
        // may only be extracted after exact correlation and self-identity
        // admission has completed.
        const vclt = extractVclt(data) ?? extractVclt(result);
        if (vclt) { state.latestVclt = vclt; renderVclt(vclt); }
        const delivery = extractDelivery(data) ?? extractDelivery(result);
        if (delivery) { state.latestDelivery = delivery; renderGoalProgress(delivery); }
        if (name === "list_repositories") {
          const records = Array.isArray(data) ? data : Array.isArray(asRecord(data).repositories) ? asRecord(data).repositories : [];
          state.repositories = records.map(item => asRecord(item)).filter(item => safeText(item.repository_alias || item.alias || item.name));
          const selectedPlanloop = state.repositories.find(item => safeText(item.repository_alias).toLowerCase() === "planloop" && safeText(item.status || "ACTIVE").toUpperCase() === "ACTIVE");
          state.selectedAlias = selectedPlanloop ? "planloop" : "";
          state.selectedRunId = "";
          const select = byId("repo-choice"); if (select) { select.replaceChildren(); state.repositories.forEach(item => { const alias = safeText(item.repository_alias || item.alias || item.name); const display = safeText(item.display_name || item.name || alias); const status = safeText(item.status || "ACTIVE"); const option = document.createElement("option"); option.value = alias; option.textContent = [display, alias, status].filter(Boolean).join(" — "); select.append(option); }); if (!state.repositories.length) { const option = document.createElement("option"); option.textContent = "No repositories returned"; select.append(option); } select.value = state.selectedAlias; }
          const runSelect = byId("run-choice"); if (runSelect) { runSelect.replaceChildren(); runSelect.disabled = true; runSelect.value = ""; }
          const errors = Array.isArray(asRecord(data).errors) ? asRecord(data).errors.map(asRecord) : [];
          setStatus("repo-status", errors[0]?.code ? "Repository discovery unavailable: " + safeText(errors[0].code) : state.repositories.length + " bounded repository record(s)");
        } else if (name === "planloop_goal_state_get") {
          const record = asRecord(data); state.latestGoal = record; setStatus("goal-state", record.state || record.status || "NOT_MATERIALIZED / NOT_PROVEN"); setStatus("goal-status", record.goal_id ? "Goal identity is locally projected." : "No materialized Goal identity; authority remains NOT_PROVEN."); renderCurrentState();
        } else if (name === "planloop_project_state_get") { state.latestProject = asRecord(data); renderCurrentState(); }
        else if (name === "planloop_context_get") {
          const context = asRecord(data);
          const contextDelivery = extractDelivery(context);
          if (contextDelivery) { state.latestDelivery = contextDelivery; renderGoalProgress(contextDelivery); }
        }
        else if (name === "planloop_implementation_gap_get" || name === "planloop_runs_list" || name === "planloop_run_get") {
          renderList("evidence-list", result);
          if (name === "planloop_runs_list") {
            const records = Array.isArray(data) ? data : Array.isArray(asRecord(data).runs) ? asRecord(data).runs : [];
            const select = byId("run-choice");
            if (select) { select.replaceChildren(); select.disabled = records.length === 0; records.map(asRecord).forEach(item => { const id = safeText(item.run_id || item.id); if (!id) return; const option = document.createElement("option"); option.value = id; option.textContent = safeText(id + (item.status ? " — " + item.status : "")); select.append(option); }); }
            const first = records.map(asRecord).find(item => typeof item.run_id === "string" || typeof item.id === "string");
            if (first) state.selectedRunId = safeText(first.run_id || first.id);
          }
        }
        else if (name === "planloop_review_packet_get") renderList("review-list", result);
        setStatus("notice", name ? "Readonly result received: " + name : "Readonly tool result received.");
      };
      const sendCall = (name, args) => {
        if (!allowedTools.has(name)) return;
        state.requests += 1;
        const id = "pm-ui-" + state.requests;
        state.lastToolName = name;
        createPendingRecord(id, name, args || {});
        const message = { jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args || {} } };
        if (window.openai && typeof window.openai.callTool === "function") {
          try {
            Promise.resolve(window.openai.callTool(name, args || {}))
              .then(result => handleToolResult({ _meta: { requestId: id }, result }))
              .catch(error => handleToolResult({ _meta: { requestId: id }, error: { code: "TOOL_CALL_FAILED", message: String(error || "tool call failed") } }));
          } catch (error) {
            handleToolResult({ _meta: { requestId: id }, error: { code: "TOOL_CALL_FAILED", message: String(error || "tool call failed") } });
          }
          return;
        }
        window.parent.postMessage(message, "*");
      };
      const semanticArgs = () => {
        if (state.selectedAlias.toLowerCase() === "planloop") return { repository_alias: "planloop" };
        setStatus("notice", state.selectedAlias ? "PlanLoop semantic projections are unavailable for the selected repository." : "Select the PlanLoop repository for semantic projections.");
        setStatus("goal-state", "NOT_PROVEN");
        setStatus("goal-status", "NOT_PROVEN: semantic projection is limited to PlanLoop.");
        return null;
      };
      const hostIntent = () => {
        const openai = window.openai;
        const candidates = [openai && openai.toolOutput, openai && openai.toolInput, state.latestGoal];
        for (const candidate of candidates) {
          const record = asRecord(candidate);
          const intent = record.genesisAdmissionIntent;
          if (intent && typeof intent === "object" && !Array.isArray(intent)) return intent;
        }
        return null;
      };
      const base64Url = value => {
        const json = JSON.stringify(value);
        const bytes = new TextEncoder().encode(json);
        if (bytes.byteLength > 16384) throw new Error("intent exceeds the measured carrier budget");
        let binary = "";
        bytes.forEach(byte => { binary += String.fromCharCode(byte); });
        return btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/g, "");
      };
      const openGenesisHandoff = () => {
        const intent = hostIntent();
        if (!intent) {
          setStatus("genesis-status", "No explicit typed Genesis intent is available from the host.");
          return;
        }
        if (!window.openai || typeof window.openai.openExternal !== "function") {
          setStatus("genesis-status", "This host does not expose the bounded external handoff capability.");
          return;
        }
        try {
          const encoded = base64Url(intent);
          // Keep the non-authoritative Goal contract in the fragment so it is
          // not sent to the HTTPS server, reverse proxy, or access logs.
          const href = "${PM_INTERACTIVE_SURFACE_GENESIS_HANDOFF_URL}#intent=" + encodeURIComponent(encoded);
          Promise.resolve(window.openai.openExternal({ href })).then(() => {
            setStatus("genesis-status", "Handoff opened; PlanLoop Desktop will require final confirmation.");
          }).catch(() => setStatus("genesis-status", "Handoff was not opened."));
        } catch {
          setStatus("genesis-status", "Genesis intent is outside the bounded carrier format.");
        }
      };
      byId("repo-choice")?.addEventListener("change", event => { state.selectedAlias = safeText(event.target.value); state.selectedRunId = ""; const runSelect = byId("run-choice"); if (runSelect) { runSelect.replaceChildren(); runSelect.disabled = true; runSelect.value = ""; } state.latestProject = null; state.latestGoal = null; state.latestDelivery = null; state.latestVclt = null; renderCurrentState(); });
      byId("run-choice")?.addEventListener("change", event => { state.selectedRunId = safeText(event.target.value); });
      byId("projects-select-all")?.addEventListener("change", event => setAllProjectCards(Boolean(event.target.checked)));
      byId("project-card-title")?.addEventListener("keydown", event => { if (event.key === "Enter") addProjectCard(); });
      document.querySelectorAll("button[data-action]").forEach(button => button.addEventListener("click", () => {
        const action = button.getAttribute("data-action");
        if (action === "repositories") sendCall("list_repositories", { source_scope: "LOCAL_ONLY" });
        if (action === "goal") { const args = semanticArgs(); if (args) sendCall("planloop_goal_state_get", args); }
        if (action === "context") { const args = semanticArgs(); if (args) sendCall("planloop_context_get", args); }
        if (action === "state") { const args = semanticArgs(); if (args) sendCall("planloop_project_state_get", args); }
        if (action === "runs") { const args = semanticArgs(); if (args) sendCall("planloop_runs_list", { ...args, limit: 10 }); }
        if (action === "evidence") { const args = semanticArgs(); if (args) sendCall("planloop_implementation_gap_get", args); }
        if (action === "run" && state.selectedRunId) { const args = semanticArgs(); if (args) sendCall("planloop_run_get", { ...args, run_id: state.selectedRunId }); }
        if (action === "review") {
          const args = semanticArgs();
          if (args && state.selectedRunId) sendCall("planloop_review_packet_get", { ...args, run_id: state.selectedRunId });
          else if (args) sendCall("planloop_runs_list", { ...args, limit: 10 });
        }
        if (action === "genesis") openGenesisHandoff();
        if (action === "projects-add") addProjectCard();
        if (action === "projects-delete") deleteSelectedProjectCards();
        if (action === "projects-fullscreen") requestProjectsFullscreen();
      }));
      window.addEventListener("message", event => {
        if (event.source !== window.parent) return;
        const message = asRecord(event.data);
        if (message.jsonrpc !== "2.0") return;
        const method = safeText(message.method);
        if (message.jsonrpc === "2.0" && message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
          const id = normalizeCallId(message.id);
          const initialization = pending.get(id);
          if (initialization && initialization.toolName === "__ui_initialize__") {
            if (message.error === undefined) {
              transitionRecord(initialization, "COMPLETE");
              window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
            } else {
              transitionRecord(initialization, "ERROR");
              setStatus("notice", "Readonly UI initialization failed.");
            }
            return;
          }
          handleToolResult(message.error !== undefined ? { _meta: { requestId: id }, error: message.error } : { _meta: { requestId: id }, result: message.result }, id, message.error);
          return;
        }
        if (method === "ui/notifications/tool-result") handleToolResult(message.params);
        if (method === "ui/notifications/tool-input") {
          const input = asRecord(message.params);
          const inputName = safeText(input.name || input.toolName || input.tool_name);
          if (allowedTools.has(inputName)) state.lastToolName = inputName;
        }
        if (method === "ui/initialize") window.parent.postMessage({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2026-01-26", capabilities: {} } }, "*");
        if (method === "ui/resource-teardown") {
          for (const record of pending.values()) if (record.lifecycle === "PENDING" && record.toolName !== "__ui_initialize__") transitionRecord(record, "CANCELLED");
          if (message.id !== undefined) window.parent.postMessage({ jsonrpc: "2.0", id: message.id, result: {} }, "*");
        }
      });
      createPendingRecord("pm-ui-init", "__ui_initialize__", {});
      window.parent.postMessage({
        jsonrpc: "2.0",
        id: "pm-ui-init",
        method: "ui/initialize",
        params: {
          protocolVersion: "2026-01-26",
          appInfo: { name: "planloop-pm-interactive-surface", title: "PlanLoop PM interactive surface", version: "1" },
          appCapabilities: {},
        },
      }, "*");
      restoreProjectCards();
      setStatus("notice", "Readonly PM surface loaded; waiting for a host result.");
    })();
  </script>
</body>
</html>`;

export function registerPmInteractiveSurface(server: McpServer): void {
  server.registerResource(
    PM_INTERACTIVE_SURFACE_NAME,
    PM_INTERACTIVE_SURFACE_URI,
    {
      title: "PlanLoop PM interactive surface",
      description: "Bounded readonly PlanLoop PM UI with six local projection cards and a prototype-only Projects widget.",
      mimeType: PM_INTERACTIVE_SURFACE_MIME_TYPE,
      _meta: {
        "openai/widgetDomain": PM_INTERACTIVE_SURFACE_DOMAIN,
        ui: {
          prefersBorder: true,
          domain: PM_INTERACTIVE_SURFACE_DOMAIN,
          csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
        },
        "openai/widgetCSP": { redirect_domains: [PM_INTERACTIVE_SURFACE_DOMAIN] },
      },
    },
    async uri => ({
      contents: [{
        uri: uri.href,
        mimeType: PM_INTERACTIVE_SURFACE_MIME_TYPE,
        text: PM_INTERACTIVE_SURFACE_HTML,
        _meta: {
          "openai/widgetDomain": PM_INTERACTIVE_SURFACE_DOMAIN,
          ui: {
            prefersBorder: true,
            domain: PM_INTERACTIVE_SURFACE_DOMAIN,
            csp: { connectDomains: [], resourceDomains: [], frameDomains: [] },
          },
          "openai/widgetCSP": { redirect_domains: [PM_INTERACTIVE_SURFACE_DOMAIN] },
        },
      }],
    }),
  );
}
