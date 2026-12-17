import { randomBytes } from "node:crypto";

const SCRIPT = String.raw`
(() => {
  const byId = (id) => document.getElementById(id);
  const state = {
    workspaces: [],
    current: null,
    overview: null,
    capabilityCatalog: [],
    capabilityAnalytics: null,
    capabilityRecommendations: [],
    platformCapabilities: [],
    platformCapabilitiesLoaded: false,
    capabilityLoadSequence: 0,
    deploymentIdentityWorkspaceId: null,
    deploymentIdentityReadbacks: { CLOUD: null, NATIVE_MCP: null },
    deploymentIdentityLoadSequence: { CLOUD: 0, NATIVE_MCP: 0 },
  };
  let accessToken = null;
  const setNotice = (message, kind = "") => { const node = byId("notice"); node.textContent = message; node.className = kind; };
  const el = (tag, text, className) => { const node = document.createElement(tag); if (text !== undefined && text !== null) node.textContent = String(text); if (className) node.className = className; return node; };
  const button = (label, onClick, danger = false) => { const node = el("button", label, danger ? "button danger" : "button"); node.type = "button"; node.addEventListener("click", onClick); return node; };
  const option = (value, label, selected) => { const node = el("option", label); node.value = value; node.selected = selected; return node; };
  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...options, headers: { accept: "application/json", ...(options.body ? { "content-type": "application/json" } : {}), ...(accessToken ? { authorization: "Bearer " + accessToken } : {}), ...(options.headers || {}) } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "Request failed (" + response.status + ")");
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
  function renderTable(target, headers, rows) {
    const wrap = byId(target); wrap.replaceChildren();
    if (!rows.length) { wrap.append(el("p", "No records in this workspace.", "empty")); return; }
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
  async function loadInvitations() {
    if (!state.current) return;
    const result = await request("/v1/admin/workspaces/" + encodeURIComponent(state.current) + "/invitations");
    renderTable("invitations", ["Invitee", "Role", "Status", "Expires", "Action"], result.invitations.map((invitation) => {
      const row = document.createElement("tr");
      addCell(row, invitation.emailHint);
      addCell(row, invitation.role.replaceAll("_", " "));
      addCell(row, invitation.status);
      addCell(row, invitation.expiresAt ? new Date(invitation.expiresAt).toLocaleString() : "—");
      const revoke = button(invitation.status === "PENDING" ? "Revoke" : invitation.status, async () => {
        if (!window.confirm("Revoke this pending invitation?")) return;
        revoke.disabled = true;
        try {
          await request("/v1/admin/workspaces/" + encodeURIComponent(state.current) + "/invitations/" + encodeURIComponent(invitation.invitationId), { method: "POST", body: "{}" });
          setNotice("Invitation revoked.", "success");
          await loadInvitations();
        } catch (error) { setNotice(error.message, "error"); revoke.disabled = false; }
      }, invitation.status === "PENDING");
      revoke.disabled = invitation.status !== "PENDING";
      addCell(row, revoke);
      return row;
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
  function confirmWriterRecovery(details) {
    return new Promise(resolve => {
      const dialog = el("dialog", null, "writer-recovery-dialog");
      dialog.setAttribute("aria-label", "Authorize Writer recovery");
      const controls = el("div", null, "writer-recovery-actions");
      const cancel = button("Cancel", () => dialog.close());
      cancel.autofocus = true;
      controls.append(cancel, button("Authorize recovery", () => dialog.close("approved")));
      dialog.append(el("h2", "Authorize Writer recovery"), el("pre", details.join("\n")), controls);
      dialog.addEventListener("close", () => {
        dialog.remove();
        resolve(dialog.returnValue === "approved");
      }, { once: true });
      document.body.append(dialog);
      dialog.showModal();
    });
  }
  async function reviewWriterRecovery(session, control) {
    const workspaceId = state.current;
    const query = new URLSearchParams({ workspaceId, deviceId: session.deviceId });
    control.disabled = true;
    try {
      const reviewPath = "/v1/admin/sessions/" + encodeURIComponent(session.id) + "/unstarted-writer-recovery?" + query;
      const { review } = await request(reviewPath);
      if (!review) { setNotice("No unstarted Writer run is eligible for recovery on this session."); return; }
      if (review.activeAuthorizationExpiresAt) {
        setNotice("Recovery is already authorized until " + new Date(review.activeAuthorizationExpiresAt).toLocaleString() + ".");
        return;
      }
      if (workspaceId !== state.current) return;
      const approval = review.approval;
      const details = [
        ...(review.recoveryStage === 2 ? ["Second-stage Writer recovery", "Expired lease " + approval.predecessorLeaseId] : []),
        "Work " + review.intentId,
        "Repository " + session.repositoryName,
        "Run " + approval.executionRunId,
        "Baseline " + approval.expectedHead,
        ...approval.allowedRelativePaths,
        "Expires " + new Date(approval.expiresAt).toLocaleString(),
      ];
      if (!(await confirmWriterRecovery(details))) return;
      const path = "/v1/engineering-execution-jobs/" + encodeURIComponent(review.jobId) + "/unstarted-writer-recovery-authorization";
      await request(path, { method: "POST", body: JSON.stringify(approval) });
      setNotice("Writer recovery authorized for this run until " + new Date(approval.expiresAt).toLocaleString() + ".", "success");
    } catch (error) { setNotice(error.message, "error"); }
    finally { control.disabled = false; }
  }
  function showGoalAuthorityReadback(session, readback) {
    const dialog = el("dialog", null, "goal-authority-dialog");
    const savedContractOnly = readback?.scope === "SAVED_GOALVERSION_CONTRACT";
    const savedContractIncluded = readback?.savedGoalVersionContract?.scope === "SAVED_GOALVERSION_CONTRACT";
    const authoritative = readback?.authority === "CLOUD_AUTHORITATIVE" && !savedContractOnly;
    dialog.setAttribute("aria-label", savedContractOnly
      ? "Saved GoalVersion contract; execution authority not evaluated"
      : authoritative ? "Cloud-authoritative Goal and repository readback" : "Unproven stored GoalRepoBinding projection");
    const controls = el("div", null, "writer-recovery-actions");
    const close = button("Close", () => dialog.close());
    close.autofocus = true;
    controls.append(close);
    dialog.append(
      el("h2", savedContractOnly
        ? "Saved GoalVersion contract · execution authority NOT_PROVEN"
        : authoritative ? "Cloud-authoritative Goal / Repo readback" : "Stored GoalRepoBinding projection · NOT_PROVEN"),
      el("p", savedContractOnly
        ? "This verifies the saved GoalVersion contract only. Session, Binding, Device, Writer and Recovery authority were not evaluated."
        : authoritative
          ? "Read-only current binding and immutable GoalVersion contract. This does not authorize Writer or Recovery."
          : savedContractIncluded
            ? "The stored Binding projection remains NOT_PROVEN. The nested GoalVersion record verifies saved contract content only and does not prove active execution authority."
            : "The coherent authority readback failed. This stored projection is diagnostic only and is not proof of the active Goal, GoalVersion, revision, or Writer authority."),
      el("small", "Session " + session.id),
      el("pre", JSON.stringify(readback, null, 2)),
      controls,
    );
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }
  async function readGoalAuthority(session, control) {
    const workspaceId = state.current;
    control.disabled = true;
    try {
      const query = new URLSearchParams({ workspaceId, diagnostics: "1" });
      const result = await request("/v1/admin/sessions/" + encodeURIComponent(session.id) + "/goal-authority-readback?" + query);
      if (workspaceId !== state.current) return;
      let readback = result.readback;
      if (readback?.scope === "STORED_CURRENT_BINDING_PROJECTION") {
        let savedGoalVersionContract = null;
        const binding = readback.binding;
        if (binding?.goalId && binding.goalVersionId) {
          const contractPath = "/v1/admin/workspaces/" + encodeURIComponent(workspaceId)
            + "/goals/" + encodeURIComponent(binding.goalId)
            + "/versions/" + encodeURIComponent(binding.goalVersionId) + "/contract";
          try {
            const contractResult = await request(contractPath);
            if (workspaceId !== state.current) return;
            savedGoalVersionContract = contractResult.readback;
          } catch (contractError) {
            if (workspaceId !== state.current) return;
            savedGoalVersionContract = { authority: "NOT_PROVEN", reason: contractError.message };
          }
        }
        readback = { ...readback, savedGoalVersionContract };
      }
      showGoalAuthorityReadback(session, readback);
    } catch (error) {
      if (workspaceId !== state.current) return;
      setNotice(error.message, "error");
    }
    finally { control.disabled = false; }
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
      }, true);
      close.disabled = session.status !== "ACTIVE";
      const actions = el("div");
      if (session.status === "ACTIVE") {
        const readAuthority = button("Read Goal / Repo", () => readGoalAuthority(session, readAuthority));
        actions.append(readAuthority);
      }
      if (session.status === "ACTIVE" && session.activeGoalRef && session.repositoryName) {
        const recover = button("Review Writer recovery", () => reviewWriterRecovery(session, recover));
        actions.append(recover);
      }
      actions.append(close); addCell(row, actions); return row;
    }));
  }
  function renderCapabilityAnalytics() {
    const analytics = state.capabilityAnalytics;
    if (!analytics) return;
    const totals = analytics.totals;
    byId("capability-usage-totals").replaceChildren(
      ...[
        ["Used", totals.used],
        ["Succeeded", totals.succeeded],
        ["Failed", totals.failed],
        ["Unmet demand", totals.unmetDemand],
        ["Recommended", totals.recommended],
      ].map(([label, value]) => {
        const card = el("article", null, "capability-kpi");
        card.append(el("span", String(label), "label"), el("strong", value));
        return card;
      }),
    );
    renderTable("capability-usage", ["Capability", "Used", "Succeeded", "Failed", "Unmet demand", "Recommended"], analytics.capabilities.map((item) => {
      const row = document.createElement("tr");
      addCell(row, el("code", item.capabilityId));
      addCell(row, item.used); addCell(row, item.succeeded); addCell(row, item.failed); addCell(row, item.unmetDemand); addCell(row, item.recommended);
      return row;
    }));
    const runtime = analytics.runtimeReportedUnverified;
    byId("capability-runtime-unverified").textContent =
      "Caller-reported runtime totals (unverified): used " + runtime.totals.used
      + ", succeeded " + runtime.totals.succeeded
      + ", failed " + runtime.totals.failed
      + ", unmet demand " + runtime.totals.unmetDemand + ".";
    renderTable("capability-recommendations", ["Capability", "Unmet demand (30 days)", "Last unmet"], state.capabilityRecommendations.map((item) => {
      const row = document.createElement("tr");
      addCell(row, el("code", item.capabilityId));
      addCell(row, item.unmetDemandCount);
      addCell(row, new Date(item.lastUnmetAt).toLocaleString());
      return row;
    }));
  }
  function renderWorkspaceCapabilityCatalog() {
    renderTable("workspace-capability-catalog", ["Capability", "Category", "Lifecycle", "Selectable", "Supported runtimes"], state.capabilityCatalog.map((capability) => {
      const row = document.createElement("tr");
      const identity = el("div");
      identity.append(el("strong", capability.displayName), el("code", capability.capabilityId), el("small", capability.summary));
      addCell(row, identity);
      addCell(row, capability.categoryId);
      addCell(row, capability.status);
      addCell(row, capability.selectable ? "Yes" : "No");
      addCell(row, (capability.supportedRuntimeIds || []).join(", "));
      return row;
    }));
  }
  async function loadCapabilityWorkspaceData() {
    if (!state.current) return;
    const workspaceId = state.current;
    const loadSequence = ++state.capabilityLoadSequence;
    if (state.capabilityAnalytics?.workspaceId !== workspaceId) {
      state.capabilityAnalytics = null;
      state.capabilityRecommendations = [];
      state.capabilityCatalog = [];
      byId("workspace-capability-catalog").replaceChildren(el("p", "Loading workspace capability data…", "empty"));
      byId("capability-usage-totals").replaceChildren();
      byId("capability-usage").replaceChildren(el("p", "Loading workspace capability data…", "empty"));
      byId("capability-recommendations").replaceChildren(el("p", "No recommendations loaded.", "empty"));
      byId("capability-runtime-unverified").textContent = "";
    }
    const days = byId("capability-analytics-window").value;
    try {
      const [catalog, analytics] = await Promise.all([
        request("/v1/workspaces/" + encodeURIComponent(workspaceId) + "/capabilities"),
        request("/v1/workspaces/" + encodeURIComponent(workspaceId) + "/capabilities/analytics?windowDays=" + encodeURIComponent(days)),
      ]);
      if (workspaceId !== state.current || loadSequence !== state.capabilityLoadSequence) return;
      state.capabilityCatalog = catalog.capabilities || [];
      state.capabilityAnalytics = analytics;
      byId("capability-workspace-status").textContent = "Cloud-observed events over the last " + analytics.windowDays + " days.";
      byId("capability-workspace-status").className = "inline-status";
      renderWorkspaceCapabilityCatalog();
      renderCapabilityAnalytics();
    } catch (error) {
      if (workspaceId !== state.current || loadSequence !== state.capabilityLoadSequence) return;
      byId("capability-workspace-status").textContent = "Capability data could not be loaded: " + error.message;
      byId("capability-workspace-status").className = "inline-error";
    }
  }
  async function loadCapabilityRecommendations() {
    if (!state.current) return;
    const workspaceId = state.current;
    const control = byId("capability-recommend");
    control.disabled = true;
    try {
      const result = await request("/v1/workspaces/" + encodeURIComponent(workspaceId) + "/capabilities/recommendations", {
        method: "POST",
        body: "{}",
      });
      if (workspaceId !== state.current) return;
      state.capabilityRecommendations = result.recommendations || [];
      renderCapabilityAnalytics();
      setNotice("Capability recommendations refreshed. They do not change workspace policy.", "success");
      await loadCapabilityWorkspaceData();
    } catch (error) {
      if (workspaceId === state.current) setNotice(error.message, "error");
    } finally { control.disabled = false; }
  }
  function setCapabilityDraft(capability) {
    byId("capability-id").value = capability?.capabilityId || "";
    byId("capability-parent").value = capability?.parentCapabilityId || "";
    byId("capability-category").value = capability?.categoryId || "";
    byId("capability-name").value = capability?.displayName || "";
    byId("capability-summary").value = capability?.summary || "";
    byId("capability-runtimes").value = (capability?.supportedRuntimeIds || []).join(", ");
    byId("capability-integrations").value = JSON.stringify(capability?.integrations || [], null, 2);
    byId("capability-revision").value = capability ? String(capability.revision) : "0";
    byId("capability-id").readOnly = Boolean(capability);
  }
  function renderPlatformCapabilities() {
    const rows = state.platformCapabilities.map((entry) => {
      const capability = entry;
      const row = document.createElement("tr");
      const identity = el("div");
      identity.append(el("strong", capability.displayName), el("code", capability.capabilityId), el("small", capability.categoryId + " · revision " + capability.revision));
      addCell(row, identity);
      addCell(row, capability.status);
      addCell(row, capability.selectable ? "Selectable" : "Not selectable");
      const readiness = capability.publicationReadiness;
      addCell(row, readiness?.canPublish ? "Ready to publish" : (readiness?.blockers || ["Readiness not loaded"]).join(", "));
      const actions = el("div", null, "capability-actions");
      if (capability.status !== "PUBLISHED" && capability.status !== "RETIRED") {
        actions.append(button("Edit draft", () => setCapabilityDraft(capability)));
      }
      actions.append(button("Read readiness", async () => {
        try {
          const result = await request("/v1/platform/capabilities/" + encodeURIComponent(capability.capabilityId) + "/readiness");
          setCapabilityStatus(capability.capabilityId + ": " + (result.canPublish ? "ready to publish" : "blocked by " + (result.blockers || []).join(", ")));
          await loadPlatformCapabilities(false);
        } catch (error) { setCapabilityStatus(error.message, true); }
      }));
      if (capability.status === "INTEGRATION_IN_PROGRESS" || capability.status === "PUBLISHED" || capability.status === "WITHDRAWN") actions.append(button("Refresh evidence", async () => {
        const jobId = byId("capability-evidence-job").value.trim();
        const executionRunId = byId("capability-evidence-run").value.trim();
        if (!jobId || !executionRunId) { setCapabilityStatus("Enter the existing job ID and execution run ID before refreshing evidence.", true); return; }
        const refresh = byId("capability-evidence-runtime").value.trim();
        const payload = { workspaceId: state.current, jobId, executionRunId, ...(refresh ? { runtimeId: refresh } : {}) };
        try {
          await request("/v1/platform/capabilities/" + encodeURIComponent(capability.capabilityId) + "/runtime-evidence/refresh", { method: "POST", body: JSON.stringify(payload) });
          setCapabilityStatus("Runtime evidence refreshed for " + capability.capabilityId + ".");
          await loadPlatformCapabilities(false);
        } catch (error) { setCapabilityStatus(error.message, true); }
      }));
      const lifecycleAction = (label, action, confirmText) => actions.append(button(label, async () => {
        if (!window.confirm(confirmText)) return;
        try {
          const result = await request("/v1/platform/capabilities/" + encodeURIComponent(capability.capabilityId) + "/" + action, {
            method: "POST",
            body: JSON.stringify({ expectedRevision: capability.revision }),
          });
          if (result.error === "CAPABILITY_PUBLICATION_NOT_READY") {
            setCapabilityStatus(capability.capabilityId + " cannot be published yet: " + (result.readiness?.blockers || []).join(", "), true);
          } else {
            setCapabilityStatus(capability.capabilityId + " " + action + " completed.");
          }
          await loadPlatformCapabilities(false);
        } catch (error) { setCapabilityStatus(error.message, true); }
      }));
      if (capability.status === "INTEGRATION_IN_PROGRESS" || capability.status === "WITHDRAWN") {
        lifecycleAction("Publish", "publish", "Publish this capability only after its trusted evidence is ready?");
      }
      if (capability.status === "PUBLISHED") {
        lifecycleAction("Withdraw", "withdraw", "Withdraw this capability from availability?");
      }
      if (capability.status !== "RETIRED") {
        lifecycleAction("Retire", "retire", "Retire this capability permanently? This transition cannot be undone.");
      }
      addCell(row, actions);
      return row;
    });
    renderTable("platform-capabilities", ["Capability", "Status", "Availability", "Publication readiness", "Actions"], rows);
  }
  function setCapabilityStatus(message, isError = false) {
    const node = byId("platform-capability-status");
    node.textContent = message;
    node.className = isError ? "inline-error" : "inline-status";
  }
  async function loadPlatformCapabilities(showSuccess = false) {
    try {
      const result = await request("/v1/platform/capabilities");
      state.platformCapabilities = result.capabilities || [];
      state.platformCapabilitiesLoaded = true;
      byId("platform-capability-access").textContent = "Platform catalog loaded. Server checks platform-owner access for every change.";
      byId("platform-capability-access").className = "inline-status";
      renderPlatformCapabilities();
      if (showSuccess) setCapabilityStatus("Platform capability catalog refreshed.");
    } catch (error) {
      state.platformCapabilitiesLoaded = false;
      const message = error.message === "PLATFORM_OWNER_REQUIRED" || error.message === "FORBIDDEN"
        ? "Platform-owner access is required for this catalog."
        : "Platform catalog unavailable: " + error.message;
      byId("platform-capability-access").textContent = message;
      byId("platform-capability-access").className = "inline-error";
      byId("platform-capabilities").replaceChildren(el("p", message, "empty"));
    }
  }
  async function saveCapabilityDraft(event) {
    event.preventDefault();
    const capabilityId = byId("capability-id").value.trim();
    const revision = Number(byId("capability-revision").value);
    let integrations;
    try { integrations = JSON.parse(byId("capability-integrations").value || "[]"); }
    catch { setCapabilityStatus("Integrations must be valid JSON.", true); return; }
    const payload = {
      expectedRevision: revision,
      parentCapabilityId: byId("capability-parent").value.trim() || null,
      categoryId: byId("capability-category").value.trim(),
      displayName: byId("capability-name").value.trim(),
      summary: byId("capability-summary").value.trim(),
      supportedRuntimeIds: byId("capability-runtimes").value.split(",").map(value => value.trim()).filter(Boolean),
      integrations,
    };
    try {
      const saved = await request("/v1/platform/capabilities/" + encodeURIComponent(capabilityId), { method: "PUT", body: JSON.stringify(payload) });
      if (Number.isSafeInteger(saved.revision)) {
        byId("capability-revision").value = String(saved.revision);
        byId("capability-id").readOnly = true;
      }
      setCapabilityStatus("Capability candidate saved.");
      await loadPlatformCapabilities(false);
    } catch (error) { setCapabilityStatus(error.message, true); }
  }
  function deploymentApprovalState(target, readback) {
    const custody = readback?.latestCustody;
    const approval = readback?.approval;
    const targetIdentity = custody?.targetIdentity;
    const latestIdentityDigest = readback?.latestIdentityDigest || null;
    const liveIdentityStatus = readback?.liveIdentityStatus || "UNAVAILABLE";
    if (!approval) {
      return { current: false, label: "No current approval for this workspace and target." };
    }
    if (liveIdentityStatus !== "MATCH") {
      return { current: false, label: "Pending: live identity status is " + liveIdentityStatus + "." };
    }
    if (!custody || !targetIdentity || !latestIdentityDigest) {
      return { current: false, label: "Pending reapproval: latest target identity digest is not available in the readback." };
    }
    const current = approval.status === "APPROVED"
      && approval.target === target
      && liveIdentityStatus === "MATCH"
      && approval.identityDigest === latestIdentityDigest
      && approval.sourceCustodyRecordDigest === custody.recordDigest;
    return current
      ? { current: true, label: "Current approval matches the latest target identity and custody record." }
      : { current: false, label: "Stale or pending: approval does not match the latest target identity and custody record." };
  }
  function renderDeploymentIdentityTargets() {
    const container = byId("deployment-identity-targets");
    container.replaceChildren();
    for (const target of ["CLOUD", "NATIVE_MCP"]) {
      const entry = state.deploymentIdentityReadbacks[target];
      const card = el("article", null, "deployment-target-card");
      card.append(el("h3", target === "CLOUD" ? "Cloud production" : "Native MCP production"));
      if (!entry || entry.status === "loading") {
        card.append(el("p", "Loading target-bound deployment readback…", "empty"));
        container.append(card);
        continue;
      }
      if (entry.status === "error") {
        card.append(el("p", "Readback unavailable: " + entry.error, "inline-error"));
        const retry = button("Refresh readback", () => loadDeploymentIdentityTarget(target));
        card.append(retry);
        container.append(card);
        continue;
      }
      const readback = entry.data;
      const custody = readback.latestCustody;
      const approval = readback.approval;
      const identity = custody?.targetIdentity || approval?.identity || null;
      const service = identity?.serviceName || custody?.service || "Unavailable";
      const environment = identity?.environmentName || custody?.environment || "Unavailable";
      const detail = (label, value) => {
        const line = el("p", null, "deployment-detail");
        line.append(el("strong", label + ": "), document.createTextNode(value == null || value === "" ? "Unavailable" : String(value)));
        return line;
      };
      card.append(
        detail("Service", service),
        detail("Environment", environment),
        detail("Live identity status", readback.liveIdentityStatus || "UNAVAILABLE"),
        detail("Latest deployment", custody?.deploymentId || "No verified target custody"),
        detail("Latest commit", custody?.targetIdentity?.commitSha || custody?.sourceCommit || "Unavailable"),
      );
      const approvalState = deploymentApprovalState(target, readback);
      card.append(detail("Approval", approvalState.label));
      if (approval) {
        card.append(detail("Approved deployment", approval.identity?.deploymentId || "Unavailable"));
        card.append(detail("Approved commit", approval.identity?.commitSha || "Unavailable"));
        card.append(detail("Approved at", approval.approvedAt ? new Date(approval.approvedAt).toLocaleString() : "Unavailable"));
      }
      if (entry.note) card.append(el("p", entry.note, entry.noteIsError ? "inline-error" : "inline-status"));
      const actions = el("div", null, "capability-actions");
      actions.append(button("Refresh readback", () => loadDeploymentIdentityTarget(target)));
      const targetIdentity = custody?.targetIdentity;
      const canApprove = Boolean(
        readback.liveIdentityStatus === "MATCH"
        && custody?.deploymentId
        && custody.recordDigest
        && custody.sourceTree
        && custody.trustEvidence
        && targetIdentity?.target === target
        && targetIdentity.deploymentId === custody.deploymentId,
      );
      if (custody && readback.liveIdentityStatus !== "MATCH") {
        card.append(el("p", "Approval is disabled until the live target identity matches the latest custody.", "inline-warning"));
      } else if (custody && !canApprove) {
        card.append(el("p", "Approval requires latest target-bound OIDC custody, source-tree evidence, and matching service identity.", "inline-warning"));
      }
      const approve = button(
        approvalState.current ? "Currently approved" : canApprove ? "Approve displayed latest deployment" : "Latest deployment is not approvable",
        () => approveLatestDeployment(target),
      );
      approve.disabled = entry.status !== "ready" || !canApprove || approvalState.current;
      actions.append(approve);
      card.append(actions);
      container.append(card);
    }
  }
  async function loadDeploymentIdentityTarget(target) {
    const workspaceId = state.current;
    if (!workspaceId) return null;
    const sequence = ++state.deploymentIdentityLoadSequence[target];
    state.deploymentIdentityReadbacks[target] = { workspaceId, status: "loading" };
    renderDeploymentIdentityTargets();
    try {
      const query = new URLSearchParams({ workspaceId });
      const data = await request("/v1/platform/deployment-identities/" + encodeURIComponent(target) + "?" + query.toString());
      if (workspaceId !== state.current || sequence !== state.deploymentIdentityLoadSequence[target]) return null;
      state.deploymentIdentityReadbacks[target] = { workspaceId, status: "ready", data, note: null, noteIsError: false };
      renderDeploymentIdentityTargets();
      return data;
    } catch (error) {
      if (workspaceId !== state.current || sequence !== state.deploymentIdentityLoadSequence[target]) return null;
      state.deploymentIdentityReadbacks[target] = { workspaceId, status: "error", error: error.message };
      renderDeploymentIdentityTargets();
      return null;
    }
  }
  async function loadDeploymentIdentityTargets() {
    const workspaceId = state.current;
    if (!workspaceId) return;
    if (state.deploymentIdentityWorkspaceId !== workspaceId) {
      state.deploymentIdentityWorkspaceId = workspaceId;
      state.deploymentIdentityReadbacks = { CLOUD: null, NATIVE_MCP: null };
      renderDeploymentIdentityTargets();
    }
    await Promise.all([
      loadDeploymentIdentityTarget("CLOUD"),
      loadDeploymentIdentityTarget("NATIVE_MCP"),
    ]);
  }
  async function approveLatestDeployment(target) {
    const workspaceId = state.current;
    const cached = state.deploymentIdentityReadbacks[target];
    const displayedCustody = cached?.data?.latestCustody;
    if (!workspaceId || !displayedCustody?.deploymentId) return;
    const displayedDigest = displayedCustody.recordDigest;
    const readback = await loadDeploymentIdentityTarget(target);
    if (!readback || workspaceId !== state.current) return;
    const latest = readback.latestCustody;
    if (!latest?.deploymentId || latest.recordDigest !== displayedDigest) {
      const current = state.deploymentIdentityReadbacks[target];
      if (current?.status === "ready") {
        current.note = "Latest custody changed. Review the refreshed service, commit, and deployment before approving.";
        current.noteIsError = true;
        renderDeploymentIdentityTargets();
      }
      return;
    }
    const targetIdentity = latest.targetIdentity;
    if (readback.liveIdentityStatus !== "MATCH") {
      const current = state.deploymentIdentityReadbacks[target];
      if (current?.status === "ready") {
        current.note = "Approval stopped because the latest live identity status is " + (readback.liveIdentityStatus || "UNAVAILABLE") + ".";
        current.noteIsError = true;
        renderDeploymentIdentityTargets();
      }
      return;
    }
    if (!targetIdentity || !latest.sourceTree || !latest.trustEvidence || targetIdentity.target !== target) {
      const current = state.deploymentIdentityReadbacks[target];
      if (current?.status === "ready") {
        current.note = "The displayed latest deployment lacks target-bound OIDC and source-tree evidence required for approval.";
        current.noteIsError = true;
        renderDeploymentIdentityTargets();
      }
      return;
    }
    const workspace = state.currentWorkspace?.displayName
      || (state.overview ? state.overview.workspace.organizationName + " / " + state.overview.workspace.name : workspaceId);
    const confirmation = [
      "Approve this latest " + target + " production deployment for workspace " + workspace + "?",
      "Service: " + targetIdentity.serviceName,
      "Environment: " + targetIdentity.environmentName,
      "Commit: " + targetIdentity.commitSha,
      "Deployment: " + latest.deploymentId,
    ].join("\n");
    if (!window.confirm(confirmation)) return;
    if (workspaceId !== state.current) return;
    try {
      await request("/v1/platform/deployment-identities/" + encodeURIComponent(target) + "/approve", {
        method: "POST",
        body: JSON.stringify({ workspaceId, deploymentId: latest.deploymentId }),
      });
      const current = state.deploymentIdentityReadbacks[target];
      if (current?.status === "ready") {
        current.note = "Approval request completed. Refreshing the latest target-bound readback.";
        current.noteIsError = false;
      }
      await loadDeploymentIdentityTarget(target);
    } catch (error) {
      const current = state.deploymentIdentityReadbacks[target];
      if (current?.status === "ready") {
        current.note = "Approval was rejected: " + error.message;
        current.noteIsError = true;
        renderDeploymentIdentityTargets();
      }
    }
  }
  async function loadSelectedWorkspace() {
    const selected = state.currentWorkspace;
    if (!selected) return;
    state.current = selected.workspaceId;
    state.overview = null;
    byId("account-email").textContent = state.account?.email || "Email managed by your identity provider";
    byId("account-state").textContent = state.account?.active ? "Active account" : "Inactive account";
    byId("workspace-name").textContent = selected.displayName;
    byId("workspace-id").textContent = selected.workspaceId;
    byId("role-badge").textContent = selected.role.replaceAll("_", " ");
    if (selected.role === "platform_operator") {
      byId("workspace-admin-content").hidden = true;
      await Promise.all([
        loadPlatformCapabilities(false),
        loadDeploymentIdentityTargets(),
      ]);
      return;
    }
    byId("workspace-admin-content").hidden = false;
    await loadOverview();
  }
  async function loadOverview() {
    if (!state.current) return;
    const overview = await request("/v1/admin/workspaces/" + encodeURIComponent(state.current));
    state.overview = overview;
    byId("account-email").textContent = overview.account.email || "Email managed by your identity provider";
    byId("account-state").textContent = overview.account.active ? "Active account" : "Inactive account";
    byId("workspace-name").textContent = overview.workspace.organizationName + " / " + overview.workspace.name;
    byId("role-badge").textContent = overview.actor.role.replaceAll("_", " ");
    byId("workspace-id").textContent = overview.workspace.id;
    renderMembers(); renderRepositories(); renderDevices(); renderSessions();
    const ownerRole = byId("invitation-role").querySelector('[value="workspace_owner"]');
    ownerRole.disabled = overview.actor.role !== "workspace_owner";
    await loadInvitations();
    await loadCapabilityWorkspaceData();
    if (!state.platformCapabilitiesLoaded) await loadPlatformCapabilities(false);
    await loadDeploymentIdentityTargets();
    const clipped = Object.values(overview.truncated).some(Boolean);
    if (clipped) setNotice("This view is bounded to the first 100 records in each section.", "warning");
  }
  async function start() {
    try {
      await exchangeCallback();
      const data = await request("/v1/admin/workspaces"); state.workspaces = data.workspaces;
      state.account = data.account;
      byId("account-email").textContent = data.account.email || "Email managed by your identity provider";
      const select = byId("workspace-select"); select.replaceChildren();
      state.selectableWorkspaces = state.workspaces.filter((item) => ["workspace_owner", "workspace_admin", "platform_operator"].includes(item.role));
      state.selectableWorkspaces.forEach((workspace, index) => select.append(option(String(index), workspace.displayName + " · " + workspace.role.replaceAll("_", " "), false)));
      if (!select.options.length) { setNotice("Your account has no active workspace administrator or platform-operator access.", "error"); byId("panels").hidden = true; return; }
      state.currentWorkspace = state.selectableWorkspaces[Number(select.value)];
      select.addEventListener("change", async () => {
        state.currentWorkspace = state.selectableWorkspaces[Number(select.value)];
        try { await loadSelectedWorkspace(); }
        catch (error) { setNotice(error.message, "error"); }
      });
      await loadSelectedWorkspace(); byId("panels").hidden = false; byId("login-panel").hidden = true; byId("auth-state").textContent = "Signed in to PlanLoop"; byId("signout").hidden = false;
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
  byId("invitation-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = byId("invitation-submit");
    submit.disabled = true;
    try {
      const result = await request("/v1/admin/workspaces/" + encodeURIComponent(state.current) + "/invitations", {
        method: "POST",
        body: JSON.stringify({ email: byId("invitation-email").value, role: byId("invitation-role").value }),
      });
      form.reset();
      setNotice("Invitation sent to " + result.emailHint + ". It expires " + new Date(result.expiresAt).toLocaleString() + ".", "success");
      await loadInvitations();
    } catch (error) { setNotice(error.message, "error"); }
    finally { submit.disabled = false; }
  });
  byId("refresh").addEventListener("click", async () => { try { await loadOverview(); setNotice("Readback refreshed.", "success"); } catch (error) { setNotice(error.message, "error"); } });
  byId("capability-analytics-refresh").addEventListener("click", loadCapabilityWorkspaceData);
  byId("capability-analytics-window").addEventListener("change", loadCapabilityWorkspaceData);
  byId("capability-recommend").addEventListener("click", loadCapabilityRecommendations);
  byId("platform-capabilities-refresh").addEventListener("click", () => loadPlatformCapabilities(true));
  byId("capability-draft-form").addEventListener("submit", saveCapabilityDraft);
  byId("capability-draft-reset").addEventListener("click", () => setCapabilityDraft(null));
  start();
})();
`;

const STYLE = String.raw`
.writer-recovery-dialog {
  width: min(36rem, calc(100% - 2rem));
  max-height: 85vh;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 1rem;
  padding: 1.5rem;
  color: var(--ink);
  background: var(--white);
}
.writer-recovery-dialog::backdrop { background: rgb(23 49 44 / 42%); }
.writer-recovery-dialog h2 { margin-top: 0; }
.writer-recovery-dialog pre { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.6; }
.goal-authority-dialog { width: min(58rem, calc(100% - 2rem)); max-height: 85vh; overflow: auto; border: 1px solid var(--line); border-radius: 1rem; padding: 1.5rem; color: var(--ink); background: var(--white); }
.goal-authority-dialog::backdrop { background: rgb(23 49 44 / 42%); }
.goal-authority-dialog h2 { margin-top: 0; }
.goal-authority-dialog pre { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45; }
.writer-recovery-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: .5rem; }
:root{color-scheme:light;--ink:#17312c;--muted:#64736e;--line:#dce6e1;--paper:#f5f8f6;--white:#fff;--green:#18785b;--green-soft:#e4f2eb;--red:#a53a34;--red-soft:#fff0ee;--gold:#95680e;--gold-soft:#fff5d9;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink)}header{background:#163b31;color:white;padding:22px max(24px,calc((100vw - 1240px)/2));display:flex;align-items:center;justify-content:space-between;gap:24px}.brand{font-size:18px;font-weight:700;letter-spacing:.01em}.brand span{color:#8bd0b2;margin-right:8px}header p{margin:3px 0 0;color:#c4d8d0;font-size:13px}.wrap{max-width:1240px;margin:28px auto;padding:0 24px}.topline{display:flex;align-items:end;justify-content:space-between;gap:20px;margin-bottom:18px}.eyebrow{color:var(--green);font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase}h1{font-size:30px;line-height:1.15;margin:5px 0 0}h2{font-size:18px;margin:0}.select-wrap{display:grid;gap:6px;min-width:270px}label,.label{font-size:12px;color:var(--muted);font-weight:650}input,select{font:inherit;color:var(--ink);border:1px solid var(--line);border-radius:9px;background:#fff;padding:9px 11px}button{font:inherit}.button{border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--ink);padding:8px 12px;font-weight:650;cursor:pointer}.button:hover{border-color:#8fb6a5}.button:disabled{opacity:.5;cursor:not-allowed}.button.danger{color:var(--red);border-color:#edc4bf}.button.danger:hover{background:var(--red-soft)}.cards{display:grid;grid-template-columns:1fr 1fr 1fr;gap:14px;margin:20px 0}.card,.panel{background:var(--white);border:1px solid var(--line);border-radius:13px;box-shadow:0 2px 9px #153a3010}.card{padding:17px}.card strong{display:block;font-size:17px;margin-top:5px;overflow-wrap:anywhere}.card small{display:block;color:var(--muted);margin-top:4px}.badge{display:inline-flex;border-radius:999px;padding:4px 9px;background:var(--green-soft);color:#176247;font-size:12px;font-weight:700;text-transform:capitalize}.panel{margin:14px 0;overflow:hidden}.panel-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:17px 18px;border-bottom:1px solid var(--line)}.panel-body{padding:0 18px 17px;overflow:auto}table{width:100%;border-collapse:collapse;min-width:700px}th{text-align:left;color:var(--muted);font-size:11px;letter-spacing:.08em;text-transform:uppercase;padding:12px 10px;border-bottom:1px solid var(--line)}td{padding:12px 10px;border-bottom:1px solid #edf1ef;vertical-align:middle}tbody tr:last-child td{border-bottom:0}td strong{display:block}td small{display:block;color:var(--muted);font-size:11px;margin-top:3px;max-width:270px;overflow-wrap:anywhere}td code{font-size:11px;color:#47635b;overflow-wrap:anywhere}.assignments{display:grid;gap:7px}.assignments label{display:flex;align-items:center;gap:7px;white-space:nowrap}.assignments input{accent-color:var(--green)}#notice{border-radius:9px;margin:16px 0;padding:11px 14px;background:#edf2ef;color:#354a42}#notice:empty{display:none}#notice.error{background:var(--red-soft);color:#8b2c28}#notice.success{background:var(--green-soft);color:#176247}#notice.warning{background:var(--gold-soft);color:#74510e}.empty{color:var(--muted);padding:12px 0}.footnote{color:var(--muted);font-size:12px;max-width:780px;margin:22px 2px 32px}.footnote strong{color:var(--ink)}.login{max-width:520px;margin:22px auto;padding:24px;background:#fff;border:1px solid var(--line);border-radius:13px}.login form,.password-form{display:grid;gap:12px;margin-top:16px}.account-actions{display:flex;gap:14px;align-items:center;flex-wrap:wrap}.account-actions a{color:var(--green)}@media(max-width:760px){header{padding:18px 20px}.wrap{margin:20px auto;padding:0 14px}.topline{display:grid;align-items:start}.cards{grid-template-columns:1fr}h1{font-size:26px}.select-wrap{min-width:0}}
`;

const CAPABILITY_PANELS = [
  '<section class="panel" id="capability-usage-panel">',
  '<div class="panel-head"><div><h2>Capability usage</h2><small>Cloud-observed operations, recommendations, and a separate unverified runtime-reported view.</small></div><div class="capability-toolbar"><label>Window<select id="capability-analytics-window"><option value="7">7 days</option><option value="30" selected>30 days</option><option value="90">90 days</option><option value="365">365 days</option></select></label><button id="capability-analytics-refresh" class="button" type="button">Refresh</button></div></div>',
  '<div class="panel-body"><p id="capability-workspace-status" class="inline-status" role="status"></p><div class="capability-subsection"><h3>Workspace capability catalog</h3><small>Lifecycle status and availability projected for the selected workspace.</small><div id="workspace-capability-catalog"></div></div><div id="capability-usage-totals" class="capability-kpis"></div><div id="capability-usage"></div><div class="capability-subsection"><div class="capability-toolbar"><div><h3>Recommendations</h3><small>Based on unmet demand in the previous 30 days. Recommendations do not change workspace policy.</small></div><button id="capability-recommend" class="button" type="button">Generate recommendations</button></div><div id="capability-recommendations"></div></div><p id="capability-runtime-unverified" class="inline-warning"></p></div>',
  '</section>',
  '</div>',
  '<section class="panel" id="platform-capability-panel">',
  '<div class="panel-head"><div><h2>Platform capability catalog</h2><small>Platform-owner controls for candidate, evidence, publication, withdrawal, and retirement.</small></div><button id="platform-capabilities-refresh" class="button" type="button">Refresh catalog</button></div>',
  '<div class="panel-body"><p id="platform-capability-access" class="inline-status" role="status">Platform owners only. The server checks this authority for every request.</p><p id="platform-capability-status" class="inline-status" role="status"></p><div id="platform-capabilities"></div>',
  '<form id="capability-draft-form" class="capability-form"><h3>Capability candidate</h3><p class="helper">Create a draft with revision 0 or select Edit draft from a catalog row to update its current revision. Trusted publication evidence is read from Cloud records.</p>',
  '<div class="capability-form-grid"><label>Capability ID<input id="capability-id" required maxlength="128" autocomplete="off"></label><label>Parent capability ID<input id="capability-parent" maxlength="128" autocomplete="off"></label><label>Category ID<input id="capability-category" required maxlength="128"></label><label>Display name<input id="capability-name" required maxlength="160"></label><label>Supported runtime IDs<input id="capability-runtimes" required placeholder="planloop-cloud, planloop-mcp"></label><label>Revision<input id="capability-revision" type="number" min="0" step="1" value="0" required></label></div>',
  '<label>Summary<textarea id="capability-summary" maxlength="2000" rows="3" required></textarea></label><label>Integration references (JSON)<textarea id="capability-integrations" rows="5" spellcheck="false" required>[]</textarea></label><div class="capability-actions"><button class="button" type="submit">Save candidate</button><button id="capability-draft-reset" class="button" type="button">New candidate</button></div></form>',
  '<div class="capability-subsection"><h3>Refresh runtime evidence</h3><p class="helper">Use existing accepted job/run identifiers. Evidence is checked against authoritative Cloud, deployment, approval, and verifier records.</p><div class="capability-form-grid"><label>Job ID<input id="capability-evidence-job" autocomplete="off"></label><label>Execution run ID<input id="capability-evidence-run" autocomplete="off"></label><label>Runtime ID (optional)<input id="capability-evidence-runtime" placeholder="planloop-cloud"></label></div></div>',
  '<div class="capability-subsection"><h3>Production deployment identity approval</h3><p class="helper">Cloud and Native MCP are read and approved separately. Approval is available only for the latest target-bound custody with OIDC and source-tree evidence; the server rechecks current live identity when approving.</p><div id="deployment-identity-targets" class="deployment-target-grid"></div></div>',
  '</div></section>',
].join("");

const CAPABILITY_STYLE = [
  '.capability-toolbar{display:flex;align-items:end;gap:12px;flex-wrap:wrap}.capability-toolbar>div{flex:1}',
  '.capability-kpis{display:grid;grid-template-columns:repeat(5,minmax(120px,1fr));gap:10px;margin:12px 0 18px}.capability-kpi{padding:12px;border:1px solid var(--line);border-radius:9px;background:#f9fbfa}.capability-kpi strong{display:block;font-size:20px;margin-top:4px}',
  '.capability-subsection{border-top:1px solid var(--line);margin-top:18px;padding-top:16px}.capability-subsection h3,.capability-form h3{margin:0 0 5px;font-size:16px}.helper{color:var(--muted);font-size:12px;margin:4px 0 12px}.capability-form{display:grid;gap:12px;border-top:1px solid var(--line);margin-top:20px;padding-top:18px}',
  '.capability-form-grid{display:grid;grid-template-columns:repeat(3,minmax(160px,1fr));gap:10px}.capability-form label{display:grid;gap:5px}.capability-form input,.capability-form textarea{width:100%;font:inherit;color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:9px 10px;background:#fff}.capability-form textarea{resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}',
  '.capability-actions{display:flex;gap:8px;flex-wrap:wrap}.inline-status,.inline-warning,.inline-error{font-size:12px;margin:6px 0 12px;color:var(--muted)}.inline-warning{color:var(--gold)}.inline-error{color:var(--red)}#platform-capabilities table{min-width:900px}.capability-actions .button{padding:6px 9px;font-size:12px}',
  '.deployment-target-grid{display:grid;grid-template-columns:repeat(2,minmax(280px,1fr));gap:12px;margin-top:12px}.deployment-target-card{border:1px solid var(--line);border-radius:10px;padding:14px;background:#fbfcfb}.deployment-target-card h3{font-size:15px;margin:0 0 8px}.deployment-detail{font-size:12px;color:var(--muted);margin:5px 0;overflow-wrap:anywhere}.deployment-detail strong{color:var(--ink)}.deployment-target-card .capability-actions{margin-top:12px}',
  '@media(max-width:760px){.capability-kpis{grid-template-columns:repeat(2,minmax(120px,1fr))}.capability-form-grid,.deployment-target-grid{grid-template-columns:1fr}.capability-toolbar{align-items:start}.capability-toolbar label{display:grid;gap:5px}}',
].join("");

export function createCloudAdministrationPage(): { html: string; nonce: string } {
  const nonce = randomBytes(18).toString("base64url");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>PlanLoop · Administration</title><style nonce="${nonce}">${STYLE}${CAPABILITY_STYLE}</style></head><body><header><div><div class="brand"><span>●</span>PlanLoop</div><p>Cloud identity and authority</p></div><div class="account-actions"><span id="auth-state">Checking your workspace authority…</span><button id="signout" class="button" hidden>Sign out</button></div></header><main class="wrap"><div class="topline"><div><div class="eyebrow">Workspace administration</div><h1>Identity &amp; access</h1></div><div class="select-wrap"><label for="workspace-select">Workspace</label><select id="workspace-select" aria-label="Workspace"></select></div></div><div id="notice" role="status" aria-live="polite"></div><section id="login-panel" class="login" hidden><h2>Sign in to PlanLoop</h2><p>Use your PlanLoop email and password. Email verification is available if you need to set or recover a password.</p><button id="login-button" class="button" type="button">Continue to sign in</button><p><a href="/account">Set or recover password</a></p></section><section id="panels" hidden><div class="cards"><article class="card"><span class="label">Signed in as</span><strong id="account-email">—</strong><small id="account-state">—</small></article><article class="card"><span class="label">Workspace</span><strong id="workspace-name">—</strong><small id="workspace-id">—</small></article><article class="card"><span class="label">Your role</span><strong><span id="role-badge" class="badge">—</span></strong><small>Role is checked again on every management request.</small></article></div><div id="workspace-admin-content"><section class="panel"><div class="panel-head"><div><h2>Account security</h2><small>PlanLoop stores a one-way password hash and never returns password material.</small></div><a href="/account">Set or recover password</a></div><div class="panel-body"><form id="password-change" class="password-form"><label>Current password<input id="current-password" type="password" required maxlength="512" autocomplete="current-password"></label><label>New password<input id="new-password" type="password" required minlength="12" maxlength="512" autocomplete="new-password"></label><label>Confirm new password<input id="confirm-password" type="password" required minlength="12" maxlength="512" autocomplete="new-password"></label><button id="password-change-button" class="button" type="submit">Change password</button></form></div></section><section class="panel"><div class="panel-head"><div><h2>Members &amp; roles</h2><small>Manage existing workspace memberships.</small></div><button id="refresh" class="button">Refresh</button></div><div id="members" class="panel-body"></div></section><section class="panel"><div class="panel-head"><div><h2>Invitations</h2><small>Inviting someone does not create a membership. The role takes effect only after they accept.</small></div></div><div class="panel-body"><form id="invitation-form" class="password-form"><label>Email address<input id="invitation-email" type="email" required maxlength="320" autocomplete="email"></label><label>Workspace role<select id="invitation-role"><option value="workspace_member">Member</option><option value="workspace_admin">Administrator</option><option value="workspace_owner">Owner</option></select></label><button id="invitation-submit" class="button" type="submit">Send invitation</button></form><div id="invitations"></div></div></section><section class="panel"><div class="panel-head"><div><h2>Repository authority</h2><small>Assign active repositories to active members.</small></div></div><div id="repositories" class="panel-body"></div></section><section class="panel"><div class="panel-head"><div><h2>Devices</h2><small>Read active state and revoke a device when needed.</small></div></div><div id="devices" class="panel-body"></div></section><section class="panel"><div class="panel-head"><div><h2>Sessions</h2><small>Closing a session also revokes its scoped capabilities.</small></div></div><div id="sessions" class="panel-body"></div></section>${CAPABILITY_PANELS}<p class="footnote"><strong>Account security.</strong> Email verification, initial password setup, password change, and recovery use PlanLoop native human authentication. Device and session details shown here exclude keys, bearer tokens, and capability secrets.</p></section></main><script nonce="${nonce}">${SCRIPT}</script></body></html>`;
  return { html, nonce };
}
