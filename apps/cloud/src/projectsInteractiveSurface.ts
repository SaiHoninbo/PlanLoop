export const PROJECTS_INTERACTIVE_SURFACE_URI = "ui://planloop/projects/v1.html";
export const PROJECTS_INTERACTIVE_SURFACE_MIME_TYPE = "text/html;profile=mcp-app";
export const PROJECTS_INTERACTIVE_SURFACE_DOMAIN = "https://projects-mcp.foodiebro.tech";

/**
 * Projects is deliberately a separate user-facing app surface from the
 * engineering PM viewer. It keeps only interaction state in widgetState and
 * reloads authoritative projects/cards through the Projects MCP tools.
 */
export const PROJECTS_INTERACTIVE_SURFACE_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; img-src 'none'; frame-src 'none';">
<title>PlanLoop Projects</title>
<style>
:root { color-scheme: light dark; font-family: -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; background:#f6f7fb; color:#172033; }
body { margin:0; padding:20px; background:linear-gradient(140deg,#f6f7fb,#edf3ff); }
main { max-width:760px; margin:auto; }
header { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; margin-bottom:18px; }
h1 { margin:0; font-size:24px; } p { color:#647089; }
section { background:#fff; border:1px solid #dce2ef; border-radius:14px; padding:16px; margin:12px 0; box-shadow:0 5px 18px #20335c12; }
label { display:block; font-size:12px; font-weight:700; color:#63708a; margin-bottom:6px; }
input,select,button { font:inherit; border-radius:9px; border:1px solid #cdd5e5; padding:9px 10px; }
input,select { width:100%; box-sizing:border-box; background:#fff; color:#172033; }
button { cursor:pointer; background:#273a68; color:#fff; border-color:#273a68; font-weight:650; }
button.secondary { background:#fff; color:#273a68; } button.danger { background:#a8243a; border-color:#a8243a; }
button:disabled { opacity:.48; cursor:not-allowed; }
.row { display:flex; align-items:end; gap:10px; } .row > * { flex:1; } .row > button { flex:0 0 auto; }
.toolbar { display:flex; flex-wrap:wrap; align-items:center; gap:8px; } .toolbar span { margin-right:auto; color:#53627d; font-size:13px; }
.summary { margin-top:10px; color:#53627d; font-size:12px; }
#status { min-height:22px; margin:8px 0; font-size:13px; } #status.error { color:#a8243a; } #status.ok { color:#237a50; }
ul { list-style:none; padding:0; margin:10px 0 0; } li { display:flex; gap:10px; align-items:center; padding:11px 4px; border-top:1px solid #edf0f6; }
li span { overflow-wrap:anywhere; } .empty { color:#74809a; padding:18px 4px; } .muted { color:#74809a; font-size:12px; }
@media (prefers-color-scheme:dark) { :root { background:#111725; color:#edf2ff; } body { background:#111725; } section { background:#182033; border-color:#33405b; } input,select,button.secondary { background:#182033; color:#edf2ff; border-color:#4a5875; } }
</style>
</head>
<body>
<main>
<header><div><h1>Projects</h1><p>Cloud-backed cards for your current workspace.</p></div><button id="fullscreen" class="secondary" type="button">Expand</button></header>
<div id="status" role="status" aria-live="polite">Loading Projects…</div>
<section>
  <label for="workspace">Workspace ID</label>
  <div class="row"><input id="workspace" autocomplete="off" placeholder="Workspace UUID" aria-describedby="workspace-help"><button id="reload" class="secondary" type="button">Reload</button></div>
  <div id="workspace-help" class="muted">The host may provide this scope automatically; it is never persisted as card data.</div>
</section>
<section>
  <label for="project">Project</label>
  <div class="row"><select id="project" aria-label="Project selector"><option value="">No Projects</option></select><button id="new-project" type="button">Create Project</button></div>
  <div class="row" style="margin-top:10px"><input id="project-name" maxlength="120" placeholder="New project name"><span></span></div>
</section>
<section>
  <label for="card-title">Add a Card</label>
  <div class="row"><input id="card-title" maxlength="120" placeholder="Card title"><button id="add-card" type="button">Add Card</button></div>
</section>
<section>
  <div class="toolbar"><span id="selected-count">0 selected</span><button id="select-all" class="secondary" type="button">Select all</button><button id="clear-all" class="secondary" type="button">Clear all</button><button id="delete" class="danger" type="button" disabled>Delete selected</button></div>
  <div id="card-summary" class="summary" aria-live="polite">Cards: 0</div>
  <ul id="cards" aria-label="Project cards"><li class="empty">Choose a Project to load Cards.</li></ul>
</section>
</main>
<script>
(function () {
  "use strict";
  const api = window.openai || {};
  const state = { projects: [], cards: [], selectedProjectId: "", selectedCardIds: new Set(), draftTitle: "", draftProjectName: "", presentationState: "inline", workspaceId: "" };
  const el = id => document.getElementById(id);
  const setStatus = (message, kind) => { const node = el("status"); node.textContent = message; node.className = kind || ""; };
  const hostState = api.widgetState && typeof api.widgetState === "object" ? api.widgetState : {};
  state.selectedProjectId = typeof hostState.selectedProjectId === "string" ? hostState.selectedProjectId : "";
  state.selectedCardIds = new Set(Array.isArray(hostState.selectedCardIds) ? hostState.selectedCardIds.filter(id => typeof id === "string") : []);
  state.draftTitle = typeof hostState.draftTitle === "string" ? hostState.draftTitle : "";
  state.draftProjectName = typeof hostState.draftProjectName === "string" ? hostState.draftProjectName : "";
  state.presentationState = typeof hostState.presentationState === "string" ? hostState.presentationState : "inline";
  state.workspaceId = typeof api.toolInput?.workspaceId === "string" ? api.toolInput.workspaceId : "";
  el("workspace").value = state.workspaceId;
  el("card-title").value = state.draftTitle;
  el("project-name").value = state.draftProjectName;
  function persist() {
    const ephemeral = { selectedProjectId: state.selectedProjectId, selectedCardIds: Array.from(state.selectedCardIds), draftTitle: el("card-title").value, draftProjectName: el("project-name").value, presentationState: state.presentationState };
    if (typeof api.setWidgetState === "function") { try { api.setWidgetState(ephemeral); } catch (_) {} }
  }
  let bridgeId = 0; const bridgePending = new Map(); let bridgeReady;
  function bridgeRequest(method, params) {
    const id = "projects-" + (++bridgeId);
    return new Promise((resolve, reject) => { bridgePending.set(id, { resolve, reject }); window.parent.postMessage({ jsonrpc: "2.0", id, method, params: params || {} }, "*"); });
  }
  function onBridgeMessage(event) {
    const message = event && event.data; if (!message || typeof message !== "object") return;
    if (message.method === "ui/notifications/tool-result" && message.params && message.params._meta && message.params._meta.requestId) { const pending = bridgePending.get(message.params._meta.requestId); if (pending) { bridgePending.delete(message.params._meta.requestId); pending.resolve(message.params); } return; }
    if (message.id && bridgePending.has(String(message.id))) { const pending = bridgePending.get(String(message.id)); bridgePending.delete(String(message.id)); if (message.error) pending.reject(new Error("MCP request failed")); else pending.resolve(message.result); }
  }
  window.addEventListener("message", onBridgeMessage);
  async function callTool(name, args) {
    if (typeof api.callTool === "function") return await api.callTool(name, args);
    if (!bridgeReady) { bridgeReady = bridgeRequest("ui/initialize", { appCapabilities: {}, clientInfo: { name: "planloop-projects", version: "1.0.0" } }).then(() => { window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*"); }); }
    await bridgeReady;
    return await bridgeRequest("tools/call", { name, arguments: args });
  }
  function structured(result) {
    if (result && result.isError === true) {
      const text = Array.isArray(result.content) ? result.content.find(item => item && item.type === "text")?.text : undefined;
      let code = "PROJECTS_CLOUD_UNAVAILABLE";
      if (typeof text === "string") { try { const parsed = JSON.parse(text); if (parsed && typeof parsed.error === "string") code = parsed.error; } catch (_) {} }
      throw new Error(code);
    }
    if (result && result.structuredContent) return result.structuredContent;
    if (result && Array.isArray(result.content)) { const text = result.content.find(item => item && item.type === "text")?.text; if (typeof text === "string") { try { return JSON.parse(text); } catch (_) {} } }
    throw new Error("PROJECTS_RESPONSE_INVALID");
  }
  function reportError(error) { const code = error && error.message && /^[A-Z_]+$/.test(error.message) ? error.message : "PROJECTS_CLOUD_UNAVAILABLE"; setStatus(code === "AUTH_REQUIRED" ? "Sign-in is required to load Projects." : "Projects is temporarily unavailable.", "error"); }
  function renderProjects() {
    const select = el("project"); select.textContent = "";
    if (!state.projects.length) { const option = document.createElement("option"); option.value = ""; option.textContent = "No Projects"; select.append(option); state.selectedProjectId = ""; }
    state.projects.forEach(project => { const option = document.createElement("option"); option.value = project.id; option.textContent = project.name; select.append(option); });
    if (state.selectedProjectId && state.projects.some(project => project.id === state.selectedProjectId)) select.value = state.selectedProjectId; else if (state.projects[0]) { state.selectedProjectId = state.projects[0].id; select.value = state.selectedProjectId; }
  }
  function renderCards() {
    const list = el("cards"); list.textContent = "";
    if (!state.selectedProjectId) { const item = document.createElement("li"); item.className = "empty"; item.textContent = "No Project selected."; list.append(item); updateCount(); return; }
    if (!state.cards.length) { const item = document.createElement("li"); item.className = "empty"; item.textContent = "No Cards yet."; list.append(item); updateCount(); return; }
    state.cards.forEach(card => { const item = document.createElement("li"); const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.checked = state.selectedCardIds.has(card.id); checkbox.addEventListener("change", () => { if (checkbox.checked) state.selectedCardIds.add(card.id); else state.selectedCardIds.delete(card.id); persist(); updateCount(); }); const title = document.createElement("span"); title.textContent = card.title; item.append(checkbox, title); list.append(item); }); updateCount();
  }
  function updateCount() { const visible = new Set(state.cards.map(card => card.id)); state.selectedCardIds = new Set(Array.from(state.selectedCardIds).filter(id => visible.has(id))); el("selected-count").textContent = state.selectedCardIds.size + " selected"; el("delete").disabled = state.selectedCardIds.size === 0; const summary = el("card-summary"); if (summary) summary.textContent = "Cards: " + state.cards.length; }
  async function reload() { state.workspaceId = el("workspace").value.trim(); if (!state.workspaceId) { state.projects = []; state.cards = []; renderProjects(); renderCards(); setStatus("A workspace scope is required.", "error"); return; } setStatus("Loading Projects…"); try { const result = structured(await callTool("projects_list", { workspaceId: state.workspaceId, limit: 50 })); state.projects = Array.isArray(result.projects) ? result.projects : []; renderProjects(); await reloadCards(); setStatus("Projects loaded.", "ok"); persist(); } catch (error) { state.projects = []; state.cards = []; renderProjects(); renderCards(); reportError(error); } }
  async function reloadCards() { if (!state.selectedProjectId) { state.cards = []; renderCards(); return; } const result = structured(await callTool("project_cards_list", { projectId: state.selectedProjectId, workspaceId: state.workspaceId, limit: 100 })); state.cards = Array.isArray(result.cards) ? result.cards : []; renderCards(); persist(); }
  el("workspace").addEventListener("change", reload); el("reload").addEventListener("click", reload);
  el("project").addEventListener("change", async () => { state.selectedProjectId = el("project").value; state.selectedCardIds.clear(); persist(); try { await reloadCards(); setStatus("Cards loaded.", "ok"); } catch (error) { reportError(error); } });
  el("project-name").addEventListener("input", persist); el("card-title").addEventListener("input", persist);
  el("new-project").addEventListener("click", async () => { const name = el("project-name").value.trim(); if (!name) { setStatus("Project name is required.", "error"); return; } if (!state.workspaceId) { setStatus("A workspace scope is required.", "error"); return; } try { const result = structured(await callTool("project_create", { workspaceId: state.workspaceId, name })); state.selectedProjectId = result.project?.id || ""; el("project-name").value = ""; await reload(); setStatus("Project created.", "ok"); } catch (error) { reportError(error); } });
  el("add-card").addEventListener("click", async () => { const title = el("card-title").value.trim(); if (!title) { setStatus("Card title is required.", "error"); return; } if (!state.workspaceId || !state.selectedProjectId) { setStatus("Choose a Project first.", "error"); return; } try { structured(await callTool("project_card_create", { projectId: state.selectedProjectId, workspaceId: state.workspaceId, title })); el("card-title").value = ""; await reloadCards(); setStatus("Card added.", "ok"); persist(); } catch (error) { reportError(error); } });
  el("select-all").addEventListener("click", () => { state.cards.forEach(card => state.selectedCardIds.add(card.id)); renderCards(); persist(); });
  el("clear-all").addEventListener("click", () => { state.selectedCardIds.clear(); renderCards(); persist(); });
  el("delete").addEventListener("click", async () => { if (!state.selectedCardIds.size) return; try { structured(await callTool("project_cards_batch_delete", { projectId: state.selectedProjectId, workspaceId: state.workspaceId, cardIds: Array.from(state.selectedCardIds) })); state.selectedCardIds.clear(); await reloadCards(); setStatus("Selected Cards deleted.", "ok"); persist(); } catch (error) { reportError(error); } });
  el("fullscreen").addEventListener("click", async () => { state.presentationState = "fullscreen-requested"; persist(); if (typeof api.requestDisplayMode === "function") { try { await api.requestDisplayMode({ mode: "fullscreen" }); state.presentationState = "fullscreen"; persist(); setStatus("Fullscreen requested.", "ok"); } catch (_) { setStatus("Fullscreen is not available in this host.", "error"); } } else setStatus("Fullscreen is not available in this host.", "error"); });
  renderProjects(); renderCards(); reload();
}());
</script>
</body></html>`;
