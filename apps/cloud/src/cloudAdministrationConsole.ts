import { randomBytes } from "node:crypto";

const SCRIPT = String.raw`
(() => {
  const byId = (id) => document.getElementById(id);
  const state = {
    workspaces: [], current: null, workspaceRole: null, canManageWorkspace: false, overview: null,
    catalog: null, catalogError: null, policy: null, policyError: null,
    analytics: null, analyticsError: null, recommendations: null, recommendationError: null,
    isPlatformOwner: false, platformCatalog: null, platformCatalogError: null,
  };
  let accessToken = null;
  const setNotice = (message, kind = "") => { const node = byId("notice"); node.textContent = message; node.className = kind; };
  const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined && text !== null) node.textContent = String(text); if (className) node.className = className; return node; };
  const button = (label, onClick, danger = false) => { const node = el("button", label, danger ? "button danger" : "button"); node.type = "button"; node.addEventListener("click", onClick); return node; };
  const option = (value, label, selected) => { const node = el("option", label); node.value = value; node.selected = selected; return node; };
  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...options, headers: { accept: "application/json", ...(options.body ? { "content-type": "application/json" } : {}), ...(accessToken ? { authorization: "Bearer " + accessToken } : {}), ...(options.headers || {}) } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(body.error || "Request failed (" + response.status + ")"), { status: response.status, code: body.error || null });
    return body;
  }
  function base64url(bytes) { let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""); }
  function randomToken(size = 32) { const bytes = new Uint8Array(size); crypto.getRandomValues(bytes); return base64url(bytes); }
  async function beginLogin() {
    const verifier = randomToken(32);
    const stateValue = randomToken(32);
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    sessionStorage.setItem("planloop-admin-pkce", JSON.stringify({ verifier, state: stateValue }));
    const query = new URLSearchParams({ response_type: "code", client_id: "planloop-cloud-admin", redirect_uri: new URL("/admin/callback", location.origin).toString(), scope: "openid", state: stateValue, code_challenge: challenge, code_challenge_method: "S256" });
    location.assign("/v1/auth/human/authorize?" + query.toString());
  }
  async function exchangeCallback() {
    const params = new URLSearchParams(location.search);
    const code = params.get("code");
    const returnedState = params.get("state");
    if (!code && !returnedState) return false;
    history.replaceState({}, "", "/admin");
    const stored = sessionStorage.getItem("planloop-admin-pkce");
    sessionStorage.removeItem("planloop-admin-pkce");
    let pending;
    try { pending = stored ? JSON.parse(stored) : null; } catch { pending = null; }
    if (!code || !returnedState || !pending || pending.state !== returnedState || typeof pending.verifier !== "string") throw new Error("The sign-in response could not be verified. Start again.");
    const response = await fetch("/v1/auth/human/token", { method: "POST", cache: "no-store", headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: "planloop-cloud-admin", code, redirect_uri: new URL("/admin/callback", location.origin).toString(), code_verifier: pending.verifier, state: returnedState }).toString() });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.access_token !== "string") throw new Error(result.error || "Sign-in could not be completed.");
    accessToken = result.access_token;
    return true;
  }
  function showLogin(error = null) {
    byId("login-panel").hidden = false;
    byId("panels").hidden = true;
    byId("auth-state").textContent = "Not signed in";
    byId("signout").hidden = true;
    setNotice(error ? error.message : "Sign in with your PlanLoop account to manage workspace authority.", error ? "error" : "");
  }
  function addCell(row, content) { const cell = document.createElement("td"); if (content instanceof Node) cell.append(content); else cell.textContent = content == null || content === "" ? "—" : String(content); row.append(cell); return cell; }
  function renderTable(target, headers, rows, emptyMessage = "No records in this workspace.") {
    const wrap = byId(target); wrap.replaceChildren();
    if (!rows.length) { wrap.append(el("p", emptyMessage, "empty")); return; }
    const table = document.createElement("table"); const head = document.createElement("thead"); const headRow = document.createElement("tr");
    for (const label of headers) headRow.append(el("th", label)); head.append(headRow); table.append(head);
    const body = document.createElement("tbody"); for (const row of rows) body.append(row); table.append(body); wrap.append(table);
  }
  function renderMembers() {
    const overview = state.overview;
    renderTable("members", ["Member", "Status", "Role", "Action"], overview.members.map((member) => {
      const row = document.createElement("tr"); const memberCell = el("div"); memberCell.append(el("strong", member.email || "Email unavailable"), el("small", member.userId)); addCell(row, memberCell);
      const status = document.createElement("select"); status.append(option("ACTIVE", "Active", member.status === "ACTIVE"), option("SUSPENDED", "Suspended", member.status === "SUSPENDED"), option("REVOKED", "Revoked", member.status === "REVOKED")); addCell(row, status);
      const role = document.createElement("select"); role.append(option("workspace_member", "Member", member.role === "workspace_member"), option("workspace_admin", "Administrator", member.role === "workspace_admin"), option("workspace_owner", "Owner", member.role === "workspace_owner"));
      if (overview.actor.role !== "workspace_owner") role.querySelector('[value="workspace_owner"]').disabled = true;
      addCell(row, role);
      const save = button("Save", async () => {
        try { await request("/v1/admin/workspaces/" + encodeURIComponent(state.current) + "/members/" + encodeURIComponent(member.membershipId), { method: "PATCH", body: JSON.stringify({ role: role.value, status: status.value }) }); setNotice("Membership updated.", "success"); await loadOverview(); }
        catch (error) { setNotice(error.message, "error"); }
      });
      save.disabled = member.membershipId === overview.actor.membershipId;
      addCell(row, save); return row;
    }));
  }
  function renderRepositories() {
    const overview = state.overview;
    renderTable("repositories", ["Repository", "Remote", "Branch", "Member authority"], overview.repositories.map((repo) => {
      const row = document.createElement("tr"); const name = el("div"); name.append(el("strong", repo.name), el("small", repo.logicalKey + " · " + repo.status)); addCell(row, name); addCell(row, repo.remoteIdentity); addCell(row, repo.defaultBranch);
      const assignments = el("div", undefined, "assignments");
      for (const member of overview.members.filter((item) => item.status === "ACTIVE" && item.userActive)) {
        const label = document.createElement("label"); const check = document.createElement("input"); check.type = "checkbox"; check.checked = repo.assignedMembershipIds.includes(member.membershipId); check.disabled = member.membershipId === overview.actor.membershipId;
        check.addEventListener("change", async () => {
          check.disabled = true;
          try { await request("/v1/admin/workspaces/" + encodeURIComponent(state.current) + "/members/" + encodeURIComponent(member.membershipId) + "/repositories/" + encodeURIComponent(repo.id), { method: "PUT", body: JSON.stringify({ assigned: check.checked }) }); setNotice("Repository authority updated.", "success"); }
          catch (error) { check.checked = !check.checked; setNotice(error.message, "error"); }
          finally { check.disabled = member.membershipId === overview.actor.membershipId; }
        });
        label.append(check, document.createTextNode(member.email || member.userId.slice(0, 8))); assignments.append(label);
      }
      addCell(row, assignments); return row;
    }));
  }
  function renderDevices() {
    const overview = state.overview;
    renderTable("devices", ["Device", "Member", "State", "Last heartbeat", "Action"], overview.devices.map((device) => {
      const row = document.createElement("tr"); addCell(row, el("code", device.id)); addCell(row, device.memberEmail); addCell(row, device.status); addCell(row, device.lastHeartbeatAt ? new Date(device.lastHeartbeatAt).toLocaleString() : "—");
      const revoke = button(device.status === "REVOKED" ? "Revoked" : "Revoke", async () => {
        if (!window.confirm("Revoke this device and its managed transport?")) return;
        revoke.disabled = true;
        try { await request("/v1/admin/devices/" + encodeURIComponent(device.id) + "/revoke", { method: "POST", body: JSON.stringify({ reason: "ADMIN_REQUEST" }) }); setNotice("Device revoked.", "success"); await loadOverview(); }
        catch (error) { revoke.disabled = false; setNotice(error.message, "error"); }
      }, true); revoke.disabled = device.status === "REVOKED"; addCell(row, revoke); return row;
    }));
  }
  function renderSessions() {
    const overview = state.overview;
    renderTable("sessions", ["Session", "Device", "Repository", "Goal", "State", "Action"], overview.sessions.map((session) => {
      const row = document.createElement("tr"); addCell(row, el("code", session.id)); addCell(row, el("code", session.deviceId)); addCell(row, session.repositoryName); addCell(row, session.activeGoalRef); addCell(row, session.status + " · authority r" + session.authorityRevision);
      const close = button(session.status === "ACTIVE" ? "Revoke session" : "Closed", async () => {
        if (!window.confirm("Close this session and revoke its capabilities?")) return;
        close.disabled = true;
        try { await request("/v1/admin/sessions/" + encodeURIComponent(session.id) + "/revoke", { method: "POST", body: "{}" }); setNotice("Session closed.", "success"); await loadOverview(); }
        catch (error) { close.disabled = false; setNotice(error.message, "error"); }
      }, true); close.disabled = session.status !== "ACTIVE"; addCell(row, close); return row;
    }));
  }
  function flattenCapabilities(records) {
    const byId = new Map(records.map((record) => [record.capabilityId, record]));
    const children = new Map(); const roots = [];
    for (const record of records) {
      const parentId = record.parentCapabilityId;
      if (parentId && byId.has(parentId)) {
        if (!children.has(parentId)) children.set(parentId, []);
        children.get(parentId).push(record);
      } else roots.push(record);
    }
    const sort = (items) => items.slice().sort((left, right) => String(left.categoryId || "").localeCompare(String(right.categoryId || "")) || String(left.displayName || left.capabilityId).localeCompare(String(right.displayName || right.capabilityId)));
    const ordered = []; const visited = new Set(); const stack = [];
    for (const root of sort(roots).reverse()) stack.push({ record: root, depth: 0 });
    const drain = () => {
      while (stack.length) {
        const item = stack.pop(); const id = item.record.capabilityId;
        if (visited.has(id)) continue;
        visited.add(id); ordered.push(item);
        for (const child of sort(children.get(id) || []).reverse()) stack.push({ record: child, depth: item.depth + 1 });
      }
    };
    drain();
    for (const record of sort(records)) if (!visited.has(record.capabilityId)) { stack.push({ record, depth: 0 }); drain(); }
    return ordered;
  }
  function readinessDescription(entry) {
    if (!state.canManageWorkspace && entry.workspaceEnabled === true) return "Enabled for this workspace; Goal/runtime access is checked when used";
    if (entry.selectable === true) return "Available for workspace selection";
    const readiness = entry.publicationReadiness && typeof entry.publicationReadiness === "object" ? entry.publicationReadiness : {};
    const reasons = Array.isArray(readiness.blockers) ? readiness.blockers.slice(0, 3).map((reason) => {
      if (typeof reason === "string") return reason;
      if (reason && typeof reason === "object") return reason.code || reason.message || reason.reason || "Evidence requirement pending";
      return "Evidence requirement pending";
    }) : [];
    const detail = readiness.canPublish === true ? "Publication evidence is complete" : readiness.status || readiness.state || "Publication evidence is incomplete";
    return "Not selectable · " + detail + (reasons.length ? " · " + reasons.join("; ") : "");
  }
  function renderCapabilities() {
    const wrap = byId("capability-catalog"); wrap.replaceChildren();
    const note = byId("capability-policy-note"); note.replaceChildren();
    if (state.catalogError) { wrap.append(el("p", "Capability catalog unavailable: " + state.catalogError, "inline-error")); return; }
    if (!state.catalog) { wrap.append(el("p", "Loading capability catalog…", "empty")); return; }
    if (!state.canManageWorkspace) note.append(el("p", "This is a read-only member view of published, currently available capabilities enabled for this workspace. Runtime access is still checked for each Goal.", "empty"));
    else if (state.policyError) note.append(el("p", "Workspace selection is read-only because policy could not be loaded: " + state.policyError, "inline-error"));
    const records = Array.isArray(state.catalog.capabilities) ? state.catalog.capabilities : [];
    if (!records.length) { wrap.append(el("p", "No capability catalog entries are available.", "empty")); return; }
    const rows = flattenCapabilities(records).map((item) => {
      const entry = item.record; const capabilityId = entry.capabilityId;
      const row = document.createElement("tr"); const identity = el("div", undefined, "capability-name");
      identity.style.paddingInlineStart = Math.min(item.depth, 6) * 18 + "px";
      identity.append(el("strong", entry.displayName || capabilityId), el("small", capabilityId + (entry.summary ? " · " + entry.summary : "")));
      addCell(row, identity); addCell(row, entry.categoryId || "—"); addCell(row, el("span", entry.status || "Unknown", "badge status"));
      addCell(row, el("span", readinessDescription(entry), entry.selectable === true ? "readiness ready" : "readiness pending"));
      const override = state.policy && Array.isArray(state.policy.overrides) ? state.policy.overrides.find((item) => item.capabilityId === capabilityId) : null;
      const enabled = state.canManageWorkspace ? override?.effect === "ALLOW" : entry.workspaceEnabled === true;
      const selection = el("div", undefined, "selection-control");
      const selectionLabel = !state.canManageWorkspace
        ? enabled ? "Enabled for workspace" : "Not available"
        : enabled ? "Enabled" : override?.effect === "RESTRICT" ? "Restricted" : "Not enabled";
      selection.append(el("span", selectionLabel, enabled ? "selection-enabled" : "selection-muted"));
      if (state.canManageWorkspace) {
        const toggle = button(enabled ? "Disable" : entry.selectable === true ? "Enable" : "Unavailable", () => saveCapabilityOverride(capabilityId, enabled ? "RESTRICT" : "ALLOW"));
        toggle.disabled = !state.policy || !state.overview || (!enabled && entry.selectable !== true);
        selection.append(toggle);
      }
      addCell(row, selection); return row;
    });
    renderTable("capability-catalog", ["Capability", "Category", "Lifecycle", "Publication evidence", "Workspace selection"], rows, "No capability catalog entries are available.");
  }
  async function loadCapabilityCatalogAndPolicy() {
    if (!state.current) return;
    const workspaceId = state.current;
    const workspacePath = "/v1/workspaces/" + encodeURIComponent(workspaceId);
    state.catalogError = null; state.policyError = null;
    byId("capability-catalog").replaceChildren(el("p", "Loading catalog and workspace policy…", "empty"));
    const selectedWorkspace = state.workspaces.find((item) => item.workspaceId === workspaceId);
    if (!selectedWorkspace) return;
    const organizationId = selectedWorkspace.organizationId;
    const [catalog, policy] = await Promise.allSettled([
      request(workspacePath + "/capabilities"),
      state.canManageWorkspace ? request(workspacePath + "/capability-policy?organizationId=" + encodeURIComponent(organizationId)) : Promise.resolve(null),
    ]);
    if (state.current !== workspaceId) return;
    if (catalog.status === "fulfilled") state.catalog = catalog.value;
    else { state.catalog = null; state.catalogError = catalog.reason?.message || "Request failed"; }
    if (policy.status === "fulfilled") state.policy = policy.value;
    else { state.policy = null; state.policyError = policy.reason?.message || "Request failed"; }
    renderCapabilities(); renderRecommendations(); renderAnalytics();
  }
  async function saveCapabilityOverride(capabilityId, effect) {
    if (!state.policy || !state.overview) { setNotice("Workspace capability policy is unavailable.", "error"); return false; }
    const workspaceId = state.current; const overview = state.overview; const policy = state.policy;
    if (effect === "ALLOW") {
      const entry = state.catalog?.capabilities?.find((item) => item.capabilityId === capabilityId);
      if (!entry || entry.selectable !== true) { setNotice("This capability is not currently selectable.", "error"); return false; }
    }
    const overrides = (Array.isArray(policy.overrides) ? policy.overrides : []).filter((item) => item.capabilityId !== capabilityId);
    overrides.push({ capabilityId, effect });
    try {
      const workspacePath = "/v1/workspaces/" + encodeURIComponent(workspaceId);
      const updatedPolicy = await request(workspacePath + "/capability-policy", {
        method: "PUT",
        body: JSON.stringify({ organizationId: overview.workspace.organizationId, expectedRevision: policy.revision, overrides }),
      });
      if (state.current !== workspaceId) return true;
      state.policy = updatedPolicy;
      setNotice(effect === "ALLOW" ? "Capability enabled for this workspace." : "Capability restricted for this workspace.", "success");
      await loadCapabilityCatalogAndPolicy();
      return true;
    } catch (error) {
      setNotice("Workspace capability policy was not updated: " + error.message, "error");
      await loadCapabilityCatalogAndPolicy();
      return false;
    }
  }
  function renderAnalytics() {
    const totals = state.analytics?.totals || {};
    const runtimeReportedTotals = state.analytics?.runtimeReportedUnverified?.totals || {};
    const summary = byId("analytics-summary"); summary.replaceChildren();
    const rows = byId("analytics-table"); rows.replaceChildren();
    byId("analytics-as-of").textContent = "";
    if (state.analyticsError) { rows.append(el("p", "Usage analytics unavailable: " + state.analyticsError, "inline-error")); return; }
    if (!state.analytics) { rows.append(el("p", "Loading recorded capability events…", "empty")); return; }
    const metrics = [["Cloud-observed uses", totals.used], ["Cloud-observed succeeded", totals.succeeded], ["Cloud-observed failed", totals.failed], ["Cloud-observed unmet requests", totals.unmetDemand], ["Recommendations shown", totals.recommended], ["Runtime-reported uses (unverified)", runtimeReportedTotals.used], ["Runtime-reported unmet requests (unverified)", runtimeReportedTotals.unmetDemand]];
    for (const metric of metrics) {
      const card = el("article", undefined, "metric-card"); card.append(el("span", metric[0], "label"), el("strong", Number.isSafeInteger(metric[1]) ? metric[1] : 0)); summary.append(card);
    }
    byId("analytics-as-of").textContent = "Recorded event window: " + state.analytics.windowDays + " days · as of " + new Date(state.analytics.asOf).toLocaleString() + ". Capability totals and recommendations use Cloud-observed events; runtime-reported counts are unverified telemetry.";
    const nameById = new Map((state.catalog?.capabilities || []).map((entry) => [entry.capabilityId, entry.displayName || entry.capabilityId]));
    const analyticsRows = (Array.isArray(state.analytics.capabilities) ? state.analytics.capabilities : []).map((item) => {
      const row = document.createElement("tr"); const identity = el("div", undefined, "capability-name"); identity.append(el("strong", nameById.get(item.capabilityId) || item.capabilityId), el("small", item.capabilityId)); addCell(row, identity);
      addCell(row, item.used); addCell(row, item.succeeded); addCell(row, item.failed); addCell(row, item.unmetDemand); addCell(row, item.recommended); return row;
    });
    renderTable("analytics-table", ["Capability", "Uses", "Succeeded", "Failed", "Unmet demand", "Recommended"], analyticsRows, "No recorded capability events in this period.");
  }
  async function loadAnalytics() {
    if (!state.current || !state.canManageWorkspace) return;
    const workspaceId = state.current;
    state.analyticsError = null; state.analytics = null; renderAnalytics();
    const windowDays = Number(byId("analytics-window").value || 30);
    try {
      const result = await request("/v1/workspaces/" + encodeURIComponent(workspaceId) + "/capabilities/analytics?windowDays=" + encodeURIComponent(windowDays));
      if (state.current !== workspaceId) return;
      state.analytics = result;
      renderAnalytics();
    } catch (error) { if (state.current === workspaceId) { state.analyticsError = error.message || "Request failed"; renderAnalytics(); } }
  }
  function renderRecommendations() {
    const wrap = byId("recommendation-results"); wrap.replaceChildren();
    if (state.recommendationError) { wrap.append(el("p", "Recommendations unavailable: " + state.recommendationError, "inline-error")); return; }
    if (state.recommendations === null) { wrap.append(el("p", "Generate recommendations from actual unmet capability requests recorded in the last 30 days.", "empty")); return; }
    if (!state.recommendations.length) { wrap.append(el("p", "No selectable capability recommendations are supported by recent unmet requests.", "empty")); return; }
    for (const recommendation of state.recommendations) {
      const entry = state.catalog?.capabilities?.find((item) => item.capabilityId === recommendation.capabilityId);
      const row = el("div", undefined, "recommendation-row");
      const info = el("div"); info.append(el("strong", entry?.displayName || recommendation.capabilityId), el("small", recommendation.capabilityId + " · " + recommendation.unmetDemandCount + " unmet requests · last " + new Date(recommendation.lastUnmetAt).toLocaleString())); row.append(info);
      const alreadyEnabled = state.policy?.overrides?.some((item) => item.capabilityId === recommendation.capabilityId && item.effect === "ALLOW");
      const action = button(alreadyEnabled ? "Already enabled" : entry?.selectable === true ? "Enable capability" : "No longer selectable", async () => {
        const workspaceId = state.current;
        if (await saveCapabilityOverride(recommendation.capabilityId, "ALLOW")) {
          if (state.current !== workspaceId || !Array.isArray(state.recommendations)) return;
          state.recommendations = state.recommendations.filter((item) => item.capabilityId !== recommendation.capabilityId);
          renderRecommendations(); await loadAnalytics();
        }
      });
      action.disabled = alreadyEnabled || !state.policy || entry?.selectable !== true; row.append(action); wrap.append(row);
    }
  }
  async function generateRecommendations() {
    if (!state.current || !state.canManageWorkspace) return;
    const action = byId("generate-recommendations"); action.disabled = true;
    const workspaceId = state.current;
    state.recommendationError = null; state.recommendations = null; renderRecommendations();
    try {
      const result = await request("/v1/workspaces/" + encodeURIComponent(workspaceId) + "/capabilities/recommendations", { method: "POST", body: "{}" });
      if (state.current !== workspaceId) return;
      state.recommendations = Array.isArray(result.recommendations) ? result.recommendations : [];
      renderRecommendations(); await loadAnalytics();
    } catch (error) { if (state.current === workspaceId) { state.recommendationError = error.message || "Request failed"; renderRecommendations(); } }
    finally { action.disabled = false; }
  }
  function resetPlatformCandidateForm(candidate = null) {
    const form = byId("platform-candidate-form"); form.reset();
    const revision = candidate ? Number(candidate.revision || 0) : 0;
    byId("platform-candidate-revision").value = String(revision);
    byId("platform-candidate-id").readOnly = Boolean(candidate);
    if (!candidate) return;
    byId("platform-candidate-id").value = candidate.capabilityId || "";
    byId("platform-candidate-parent").value = candidate.parentCapabilityId || "";
    byId("platform-candidate-category").value = candidate.categoryId || "";
    byId("platform-candidate-name").value = candidate.displayName || "";
    byId("platform-candidate-summary").value = candidate.summary || "";
    byId("platform-candidate-runtimes").value = Array.isArray(candidate.supportedRuntimeIds) ? candidate.supportedRuntimeIds.join(", ") : "";
    byId("platform-candidate-integrations").value = JSON.stringify(Array.isArray(candidate.integrations) ? candidate.integrations : [], null, 2);
  }
  function renderPlatformCapabilities() {
    const panel = byId("platform-owner-panel");
    if (!state.isPlatformOwner) { panel.hidden = true; return; }
    panel.hidden = false;
    const wrap = byId("platform-capability-catalog"); wrap.replaceChildren();
    if (state.platformCatalogError) { wrap.append(el("p", "Platform catalog unavailable: " + state.platformCatalogError, "inline-error")); return; }
    if (!state.platformCatalog) { wrap.append(el("p", "Loading platform capability catalog…", "empty")); return; }
    const records = Array.isArray(state.platformCatalog.capabilities) ? state.platformCatalog.capabilities : [];
    const rows = records.map((entry) => {
      const row = document.createElement("tr");
      const identity = el("div", undefined, "capability-name");
      identity.append(el("strong", entry.displayName || entry.capabilityId), el("small", entry.capabilityId + " · revision " + entry.revision));
      addCell(row, identity);
      addCell(row, entry.status || "Unknown");
      const integrations = Array.isArray(entry.integrations) ? entry.integrations : [];
      addCell(row, integrations.map((integration) => integration.runtimeId + " · " + String(integration.sourceCommit || "source pending").slice(0, 12) + " · " + String(integration.integrationDigest || "digest pending").slice(0, 12)).join(" | ") || "No integration evidence declared");
      addCell(row, readinessDescription(entry));
      const actions = el("div", undefined, "platform-actions");
      actions.append(button("Edit candidate", () => { resetPlatformCandidateForm(entry); byId("platform-candidate-id").focus(); }));
      const evidence = button("Record evidence", () => { byId("platform-evidence-capability").value = entry.capabilityId; byId("platform-evidence-capability").focus(); });
      evidence.disabled = integrations.length === 0;
      actions.append(evidence);
      const publish = button("Publish", async () => {
        publish.disabled = true;
        try { await request("/v1/platform/capabilities/" + encodeURIComponent(entry.capabilityId) + "/publish", { method: "POST", body: JSON.stringify({ expectedRevision: entry.revision }) }); setNotice("Capability published.", "success"); await loadPlatformCatalog(); }
        catch (error) { setNotice("Capability was not published: " + error.message, "error"); publish.disabled = false; await loadPlatformCatalog(); }
      });
      publish.disabled = entry.publicationReadiness?.canPublish !== true;
      actions.append(publish);
      if (entry.status === "PUBLISHED") actions.append(button("Withdraw", async () => {
        if (!window.confirm("Withdraw this capability from workspace selection?")) return;
        try { await request("/v1/platform/capabilities/" + encodeURIComponent(entry.capabilityId) + "/withdraw", { method: "POST", body: JSON.stringify({ expectedRevision: entry.revision }) }); setNotice("Capability withdrawn.", "success"); await loadPlatformCatalog(); }
        catch (error) { setNotice("Capability was not withdrawn: " + error.message, "error"); }
      }, true));
      addCell(row, actions); return row;
    });
    renderTable("platform-capability-catalog", ["Capability", "Lifecycle", "Runtime integrations", "Publication readiness", "Owner actions"], rows, "No capability catalog entries are available.");
  }
  async function loadPlatformCatalog() {
    if (!state.isPlatformOwner) return;
    state.platformCatalogError = null; state.platformCatalog = null; renderPlatformCapabilities();
    try { state.platformCatalog = await request("/v1/platform/capabilities"); }
    catch (error) { state.platformCatalogError = error.message || "Request failed"; }
    renderPlatformCapabilities();
  }
  async function savePlatformCandidate(event) {
    event.preventDefault();
    if (!state.isPlatformOwner) return;
    const capabilityId = byId("platform-candidate-id").value.trim();
    const supportedRuntimeIds = byId("platform-candidate-runtimes").value.split(",").map((value) => value.trim()).filter(Boolean);
    let integrations;
    try { integrations = JSON.parse(byId("platform-candidate-integrations").value || "[]"); }
    catch { setNotice("Integration evidence must be valid JSON.", "error"); return; }
    if (!Array.isArray(integrations)) { setNotice("Integration evidence must be a JSON array.", "error"); return; }
    const expectedRevision = Number(byId("platform-candidate-revision").value || 0);
    const body = {
      expectedRevision,
      parentCapabilityId: byId("platform-candidate-parent").value.trim() || null,
      categoryId: byId("platform-candidate-category").value.trim(),
      displayName: byId("platform-candidate-name").value.trim(),
      summary: byId("platform-candidate-summary").value.trim(),
      supportedRuntimeIds,
      integrations,
    };
    const save = byId("platform-candidate-save"); save.disabled = true;
    try { await request("/v1/platform/capabilities/" + encodeURIComponent(capabilityId), { method: "PUT", body: JSON.stringify(body) }); setNotice("Capability candidate saved.", "success"); resetPlatformCandidateForm(); await loadPlatformCatalog(); }
    catch (error) { setNotice("Capability candidate was not saved: " + error.message, "error"); }
    finally { save.disabled = false; }
  }
  async function refreshPlatformEvidence(event) {
    event.preventDefault();
    if (!state.isPlatformOwner) return;
    const capabilityId = byId("platform-evidence-capability").value.trim();
    const body = {
      workspaceId: byId("platform-evidence-workspace").value.trim(),
      jobId: byId("platform-evidence-job").value.trim(),
      executionRunId: byId("platform-evidence-run").value.trim(),
    };
    const action = byId("platform-evidence-submit"); action.disabled = true;
    try { const result = await request("/v1/platform/capabilities/" + encodeURIComponent(capabilityId) + "/runtime-evidence/refresh", { method: "POST", body: JSON.stringify(body) }); setNotice("Trusted runtime evidence recorded · " + result.recordDigest, "success"); await loadPlatformCatalog(); }
    catch (error) { setNotice("Trusted runtime evidence was not recorded: " + error.message, "error"); }
    finally { action.disabled = false; }
  }
  async function loadOverview() {
    if (!state.current) return;
    const workspaceId = state.current;
    const workspace = state.workspaces.find((item) => item.workspaceId === workspaceId);
    if (!workspace) return;
    state.workspaceRole = workspace.role;
    state.canManageWorkspace = ["workspace_owner", "workspace_admin"].includes(workspace.role);
    byId("workspace-administration-controls").hidden = !state.canManageWorkspace;
    byId("workspace-admin-capability-panels").hidden = !state.canManageWorkspace;
    byId("workspace-capability-panels").hidden = false;
    byId("account-email").textContent = state.accountEmail || "Email managed by your identity provider";
    byId("workspace-name").textContent = workspace.displayName;
    byId("role-badge").textContent = workspace.role.replaceAll("_", " ");
    byId("workspace-id").textContent = workspace.workspaceId;
    if (state.canManageWorkspace) {
      const overview = await request("/v1/admin/workspaces/" + encodeURIComponent(workspaceId));
      if (state.current !== workspaceId) return;
      state.overview = overview;
      byId("account-email").textContent = overview.account.email || state.accountEmail || "Email managed by your identity provider";
      byId("account-state").textContent = overview.account.active ? "Active account" : "Inactive account";
      byId("workspace-name").textContent = overview.workspace.organizationName + " / " + overview.workspace.name;
      byId("role-badge").textContent = overview.actor.role.replaceAll("_", " ");
      byId("workspace-id").textContent = overview.workspace.id;
      renderMembers(); renderRepositories(); renderDevices(); renderSessions();
      await Promise.all([loadCapabilityCatalogAndPolicy(), loadAnalytics()]);
      const clipped = Object.values(overview.truncated).some(Boolean);
      if (clipped) setNotice("This view is bounded to the first 100 records in each section.", "warning");
    } else {
      state.overview = null; state.policy = null; state.analytics = null;
      byId("account-state").textContent = "Read-only workspace membership";
      renderAnalytics(); renderRecommendations();
      await loadCapabilityCatalogAndPolicy();
    }
  }
  async function start() {
    try {
      await exchangeCallback();
      const data = await request("/v1/admin/workspaces"); state.workspaces = Array.isArray(data.workspaces) ? data.workspaces.filter((item) => item.status === "ACTIVE") : [];
      state.accountEmail = data.account.email || "Email managed by your identity provider";
      byId("account-email").textContent = state.accountEmail;
      state.isPlatformOwner = state.workspaces.some((item) => item.role === "platform_operator");
      byId("platform-owner-panel").hidden = !state.isPlatformOwner;
      if (state.isPlatformOwner) await loadPlatformCatalog(); else renderPlatformCapabilities();
      const select = byId("workspace-select"); select.replaceChildren();
      for (const workspace of state.workspaces) select.append(option(workspace.workspaceId, workspace.displayName + " · " + workspace.role.replaceAll("_", " "), false));
      const hasWorkspace = select.options.length > 0;
      byId("workspace-select-wrap").hidden = !hasWorkspace;
      byId("workspace-capability-panels").hidden = !hasWorkspace;
      byId("workspace-administration-controls").hidden = true;
      byId("workspace-admin-capability-panels").hidden = true;
      if (hasWorkspace) {
        state.current = select.value;
        select.addEventListener("change", async () => { state.current = select.value; state.catalog = null; state.policy = null; state.analytics = null; state.recommendations = null; state.recommendationError = null; try { await loadOverview(); } catch (error) { setNotice(error.message, "error"); } });
        await loadOverview();
      }
      if (!hasWorkspace && !state.isPlatformOwner) { setNotice("Your account has no active workspace membership or platform-owner authority.", "error"); byId("panels").hidden = true; byId("login-panel").hidden = true; byId("auth-state").textContent = "Signed in to PlanLoop"; byId("signout").hidden = false; return; }
      byId("panels").hidden = false; byId("login-panel").hidden = true; byId("auth-state").textContent = "Signed in to PlanLoop"; byId("signout").hidden = false;
    } catch (error) {
      showLogin(error.message === "Failed to fetch" ? new Error("Cloud is unavailable. Try again in a moment.") : error);
    }
  }
  byId("login-button").addEventListener("click", async () => { byId("login-button").disabled = true; try { await beginLogin(); } catch (error) { showLogin(error); byId("login-button").disabled = false; } });
  byId("signout").addEventListener("click", () => { accessToken = null; byId("panels").hidden = true; showLogin(); });
  byId("password-change").addEventListener("submit", async (event) => {
    event.preventDefault();
    const currentPassword = byId("current-password").value;
    const newPassword = byId("new-password").value;
    if (newPassword !== byId("confirm-password").value) { setNotice("The new passwords do not match.", "error"); return; }
    const button = byId("password-change-button"); button.disabled = true;
    try {
      await request("/v1/auth/human/password/change", { method: "POST", body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }) });
      byId("password-change").reset(); setNotice("Password changed.", "success");
    } catch (error) { setNotice(error.message, "error"); }
    finally { button.disabled = false; }
  });
  byId("refresh").addEventListener("click", async () => { try { await loadOverview(); setNotice("Readback refreshed.", "success"); } catch (error) { setNotice(error.message, "error"); } });
  byId("analytics-window").addEventListener("change", loadAnalytics);
  byId("generate-recommendations").addEventListener("click", generateRecommendations);
  byId("platform-catalog-refresh").addEventListener("click", loadPlatformCatalog);
  byId("platform-candidate-reset").addEventListener("click", () => resetPlatformCandidateForm());
  byId("platform-candidate-form").addEventListener("submit", savePlatformCandidate);
  byId("platform-evidence-form").addEventListener("submit", refreshPlatformEvidence);
  start();
})();
`;

const STYLE = String.raw`
:root{color-scheme:light;--ink:#17312c;--muted:#64736e;--line:#dce6e1;--paper:#f5f8f6;--white:#fff;--green:#18785b;--green-soft:#e4f2eb;--red:#a53a34;--red-soft:#fff0ee;--gold:#95680e;--gold-soft:#fff5d9;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink)}header{background:#163b31;color:white;padding:22px max(24px,calc((100vw - 1240px)/2));display:flex;align-items:center;justify-content:space-between;gap:24px}.brand{font-size:18px;font-weight:700;letter-spacing:.01em}.brand span{color:#8bd0b2;margin-right:8px}header p{margin:3px 0 0;color:#c4d8d0;font-size:13px}.wrap{max-width:1240px;margin:28px auto;padding:0 24px}.topline{display:flex;align-items:end;justify-content:space-between;gap:20px;margin-bottom:18px}.eyebrow{color:var(--green);font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase}h1{font-size:30px;line-height:1.15;margin:5px 0 0}h2{font-size:18px;margin:0}.select-wrap{display:grid;gap:6px;min-width:270px}label,.label{font-size:12px;color:var(--muted);font-weight:650}input,select{font:inherit;color:var(--ink);border:1px solid var(--line);border-radius:9px;background:#fff;padding:9px 11px}button{font:inherit}.button{border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--ink);padding:8px 12px;font-weight:650;cursor:pointer}.button:hover{border-color:#8fb6a5}.button:disabled{opacity:.5;cursor:not-allowed}.button.danger{color:var(--red);border-color:#edc4bf}.button.danger:hover{background:var(--red-soft)}.cards{display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px;margin:20px 0}.card,.panel{background:var(--white);border:1px solid var(--line);border-radius:13px;box-shadow:0 2px 9px #153a3010}.card{padding:17px}.card strong{display:block;font-size:17px;margin-top:5px;overflow-wrap:anywhere}.card small{display:block;color:var(--muted);margin-top:4px}.badge{display:inline-flex;border-radius:999px;padding:4px 9px;background:var(--green-soft);color:#176247;font-size:12px;font-weight:700;text-transform:capitalize}.panel{margin:14px 0;overflow:hidden}.panel-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:17px 18px;border-bottom:1px solid var(--line)}.panel-body{padding:0 18px 17px;overflow:auto}table{width:100%;border-collapse:collapse;min-width:700px}th{text-align:left;color:var(--muted);font-size:11px;letter-spacing:.08em;text-transform:uppercase;padding:12px 10px;border-bottom:1px solid var(--line)}td{padding:12px 10px;border-bottom:1px solid #edf1ef;vertical-align:middle}tbody tr:last-child td{border-bottom:0}td strong{display:block}td small{display:block;color:var(--muted);font-size:11px;margin-top:3px;max-width:270px;overflow-wrap:anywhere}td code{font-size:11px;color:#47635b;overflow-wrap:anywhere}.assignments{display:grid;gap:7px}.assignments label{display:flex;align-items:center;gap:7px;white-space:nowrap}.assignments input{accent-color:var(--green)}#notice{border-radius:9px;margin:16px 0;padding:11px 14px;background:#edf2ef;color:#354a42}#notice:empty{display:none}#notice.error{background:var(--red-soft);color:#8b2c28}#notice.success{background:var(--green-soft);color:#176247}#notice.warning{background:var(--gold-soft);color:#74510e}.empty{color:var(--muted);padding:12px 0}.footnote{color:var(--muted);font-size:12px;max-width:780px;margin:22px 2px 32px}.footnote strong{color:var(--ink)}.login{max-width:520px;margin:22px auto;padding:24px;background:#fff;border:1px solid var(--line);border-radius:13px}.login form,.password-form{display:grid;gap:12px;margin-top:16px}.account-actions{display:flex;gap:14px;align-items:center;flex-wrap:wrap}.account-actions a{color:var(--green)}@media(max-width:760px){header{padding:18px 20px}.wrap{margin:20px auto;padding:0 14px}.topline{display:grid;align-items:start}.cards{grid-template-columns:1fr}h1{font-size:26px}.select-wrap{min-width:0}}
`;

const CAPABILITY_STYLES = String.raw`
.inline-error{color:var(--red);background:var(--red-soft);border-radius:8px;padding:10px 12px;margin:8px 0}.readiness{display:inline-block;font-size:12px;max-width:340px}.readiness.ready{color:#176247}.readiness.pending{color:#74510e}.badge.status{text-transform:none}.capability-name small{max-width:430px}.selection-control{display:flex;align-items:center;gap:10px;min-width:170px}.selection-enabled{color:#176247;font-size:12px;font-weight:700}.selection-muted{color:var(--muted);font-size:12px}.metric-grid{display:grid;grid-template-columns:repeat(5,minmax(110px,1fr));gap:10px;margin:16px 0}.metric-card{padding:12px;background:#f7faf8;border:1px solid var(--line);border-radius:10px}.metric-card strong{display:block;font-size:22px;margin-top:5px}.analytics-as-of{color:var(--muted);font-size:12px;margin:4px 0 12px}.recommendation-row{display:flex;justify-content:space-between;align-items:center;gap:16px;border-bottom:1px solid #edf1ef;padding:12px 0}.recommendation-row:last-child{border-bottom:0}.recommendation-row strong{display:block}.recommendation-row small{display:block;color:var(--muted);margin-top:3px}.panel-head .window-wrap{display:flex;align-items:center;gap:8px;white-space:nowrap}.panel-head .window-wrap select{min-width:100px}@media(max-width:760px){.metric-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.recommendation-row{align-items:flex-start;flex-direction:column}.selection-control{min-width:0;flex-wrap:wrap}}
`;

const PLATFORM_CAPABILITY_STYLES = String.raw`
.platform-help{padding:0 18px;color:var(--muted);font-size:12px}.platform-form{display:grid;grid-template-columns:repeat(2,minmax(220px,1fr));gap:12px;padding:16px 18px}.platform-form label{display:grid;gap:6px}.platform-form .wide,.platform-form-actions{grid-column:1/-1}.platform-form textarea{font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--ink);border:1px solid var(--line);border-radius:9px;padding:10px;min-height:105px;resize:vertical}.platform-form-actions,.platform-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.platform-actions{min-width:250px}@media(max-width:760px){.platform-form{grid-template-columns:1fr}.platform-form .wide,.platform-form-actions{grid-column:auto}}
`;

const CAPABILITY_PANELS = String.raw`
<div id="workspace-capability-panels">
<section class="panel"><div class="panel-head"><div><h2>Capability Explorer</h2><small>Review lifecycle state, publication evidence and workspace selection. Only currently selectable capabilities can be enabled.</small></div></div><div class="panel-body"><div id="capability-policy-note"></div><div id="capability-catalog"></div></div></section>
<div id="workspace-admin-capability-panels" hidden>
<section class="panel"><div class="panel-head"><div><h2>Usage analytics</h2><small>Counts are read from recorded capability events.</small></div><label class="window-wrap">Window<select id="analytics-window" aria-label="Analytics window"><option value="7">7 days</option><option value="30" selected>30 days</option><option value="90">90 days</option></select></label></div><div class="panel-body"><div id="analytics-summary" class="metric-grid"></div><p id="analytics-as-of" class="analytics-as-of"></p><div id="analytics-table"></div></div></section>
<section class="panel"><div class="panel-head"><div><h2>Capability recommendations</h2><small>Recommendations are generated from recorded unmet demand and logged when shown.</small></div><button id="generate-recommendations" class="button" type="button">Generate recommendations</button></div><div id="recommendation-results" class="panel-body"></div></section>
</div>
</div>
<section id="platform-owner-panel" class="panel" hidden><div class="panel-head"><div><h2>Platform Owner · Capability supply</h2><small>Discover, integrate, verify, publish and withdraw capabilities from the existing Cloud Console.</small></div><button id="platform-catalog-refresh" class="button" type="button">Refresh catalog</button></div><p class="platform-help">Owner actions are protected by the platform-operator membership check on every API request. Candidates become selectable only after runtime integration and trusted publication evidence are valid.</p><div id="platform-capability-catalog" class="panel-body"></div><div class="panel-head"><div><h3>Candidate integration</h3><small>Record the runtime and source revision that implement this capability.</small></div></div><form id="platform-candidate-form" class="platform-form"><input id="platform-candidate-revision" type="hidden" value="0"><label>Capability ID<input id="platform-candidate-id" required maxlength="128" autocomplete="off"></label><label>Parent capability ID<input id="platform-candidate-parent" maxlength="128" autocomplete="off"></label><label>Category ID<input id="platform-candidate-category" required maxlength="128"></label><label>Display name<input id="platform-candidate-name" required maxlength="256"></label><label class="wide">Summary<textarea id="platform-candidate-summary" required maxlength="4096"></textarea></label><label class="wide">Supported runtime IDs<input id="platform-candidate-runtimes" required placeholder="planloop-cloud, planloop-mcp"></label><label class="wide">Integration evidence JSON<textarea id="platform-candidate-integrations" required spellcheck="false" placeholder='[{"runtimeId":"planloop-cloud","sourceCommit":"40 lowercase hex characters","integrationDigest":"64 lowercase hex characters"}]'></textarea></label><div class="platform-form-actions"><button id="platform-candidate-save" class="button" type="submit">Save candidate</button><button id="platform-candidate-reset" class="button" type="button">New candidate</button></div></form><div class="panel-head"><div><h3>Trusted runtime evidence</h3><small>These IDs select existing accepted records; deployment and verifier evidence is read from Cloud authority stores.</small></div></div><form id="platform-evidence-form" class="platform-form"><label>Capability ID<input id="platform-evidence-capability" required maxlength="128"></label><label>Workspace ID<input id="platform-evidence-workspace" required autocomplete="off"></label><label>Accepted job ID<input id="platform-evidence-job" required autocomplete="off"></label><label>Execution run ID<input id="platform-evidence-run" required autocomplete="off"></label><div class="platform-form-actions"><button id="platform-evidence-submit" class="button" type="submit">Refresh trusted evidence</button></div></form></section>
`;

export function createCloudAdministrationPage(): { html: string; nonce: string } {
  const nonce = randomBytes(18).toString("base64url");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>PlanLoop · Administration</title><style nonce="${nonce}">${STYLE}</style></head><body><header><div><div class="brand"><span>●</span>PlanLoop</div><p>Cloud identity and authority</p></div><div class="account-actions"><span id="auth-state">Checking your workspace authority…</span><button id="signout" class="button" hidden>Sign out</button></div></header><main class="wrap"><div class="topline"><div><div class="eyebrow">Workspace administration</div><h1>Identity &amp; access</h1></div><div class="select-wrap"><label for="workspace-select">Workspace</label><select id="workspace-select" aria-label="Workspace"></select></div></div><div id="notice" role="status" aria-live="polite"></div><section id="login-panel" class="login" hidden><h2>Sign in to PlanLoop</h2><p>Use your PlanLoop email and password. Email verification is available if you need to set or recover a password.</p><button id="login-button" class="button" type="button">Continue to sign in</button><p><a href="/account">Set or recover password</a></p></section><section id="panels" hidden><div class="cards"><article class="card"><span class="label">Signed in as</span><strong id="account-email">—</strong><small id="account-state">—</small></article><article class="card"><span class="label">Workspace</span><strong id="workspace-name">—</strong><small id="workspace-id">—</small></article><article class="card"><span class="label">Your role</span><strong><span id="role-badge" class="badge">—</span></strong><small>Role is checked again on every management request.</small></article></div><section class="panel"><div class="panel-head"><div><h2>Account security</h2><small>PlanLoop stores a one-way password hash and never returns password material.</small></div><a href="/account">Set or recover password</a></div><div class="panel-body"><form id="password-change" class="password-form"><label>Current password<input id="current-password" type="password" required maxlength="512" autocomplete="current-password"></label><label>New password<input id="new-password" type="password" required minlength="12" maxlength="512" autocomplete="new-password"></label><label>Confirm new password<input id="confirm-password" type="password" required minlength="12" maxlength="512" autocomplete="new-password"></label><button id="password-change-button" class="button" type="submit">Change password</button></form></div></section><section class="panel"><div class="panel-head"><div><h2>Members &amp; roles</h2><small>Manage existing workspace memberships.</small></div><button id="refresh" class="button">Refresh</button></div><div id="members" class="panel-body"></div></section><section class="panel"><div class="panel-head"><div><h2>Repository authority</h2><small>Assign active repositories to active members.</small></div></div><div id="repositories" class="panel-body"></div></section><section class="panel"><div class="panel-head"><div><h2>Devices</h2><small>Read active state and revoke a device when needed.</small></div></div><div id="devices" class="panel-body"></div></section><section class="panel"><div class="panel-head"><div><h2>Sessions</h2><small>Closing a session also revokes its scoped capabilities.</small></div></div><div id="sessions" class="panel-body"></div></section><p class="footnote"><strong>Account security.</strong> Email verification, initial password setup, password change, and recovery use PlanLoop native human authentication. Device and session details shown here exclude keys, bearer tokens, and capability secrets.</p></section></main><script nonce="${nonce}">${SCRIPT}</script></body></html>`;
  const completeHtml = html
    .replace(`<style nonce="${nonce}">${STYLE}</style>`, `<style nonce="${nonce}">${STYLE}${CAPABILITY_STYLES}${PLATFORM_CAPABILITY_STYLES}</style>`)
    .replace('<p>Cloud identity and authority</p>', '<p>Cloud identity, authority and capability supply</p>')
    .replace('<div class="eyebrow">Workspace administration</div>', '<div class="eyebrow">Cloud administration</div>')
    .replace('<h1>Identity &amp; access</h1>', '<h1>Identity, access &amp; capability supply</h1>')
    .replace('<div class="select-wrap">', '<div id="workspace-select-wrap" class="select-wrap">')
    .replace('<div class="cards">', '<div id="workspace-administration-controls"><div class="cards">')
    .replace('<p class="footnote">', `</div>${CAPABILITY_PANELS}<p class="footnote">`);
  return { html: completeHtml, nonce };
}
