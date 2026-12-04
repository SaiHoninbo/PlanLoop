import { randomBytes } from "node:crypto";

const SCRIPT = String.raw`
(() => {
  const byId = (id) => document.getElementById(id);
  const state = { workspaces: [], current: null, overview: null };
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
    const clipped = Object.values(overview.truncated).some(Boolean);
    if (clipped) setNotice("This view is bounded to the first 100 records in each section.", "warning");
  }
  async function start() {
    try {
      await exchangeCallback();
      const data = await request("/v1/admin/workspaces"); state.workspaces = data.workspaces;
      byId("account-email").textContent = data.account.email || "Email managed by your identity provider";
      const select = byId("workspace-select"); select.replaceChildren();
      for (const workspace of state.workspaces.filter((item) => ["workspace_owner", "workspace_admin"].includes(item.role))) select.append(option(workspace.workspaceId, workspace.displayName + " · " + workspace.role.replaceAll("_", " "), false));
      if (!select.options.length) { setNotice("Your account has no active workspace administrator membership.", "error"); byId("panels").hidden = true; return; }
      state.current = select.value; select.addEventListener("change", async () => { state.current = select.value; try { await loadOverview(); } catch (error) { setNotice(error.message, "error"); } });
      await loadOverview(); byId("panels").hidden = false; byId("login-panel").hidden = true; byId("auth-state").textContent = "Signed in to PlanLoop"; byId("signout").hidden = false;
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

export function createCloudAdministrationPage(): { html: string; nonce: string } {
  const nonce = randomBytes(18).toString("base64url");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>PlanLoop · Administration</title><style nonce="${nonce}">${STYLE}</style></head><body><header><div><div class="brand"><span>●</span>PlanLoop</div><p>Cloud identity and authority</p></div><div class="account-actions"><span id="auth-state">Checking your workspace authority…</span><button id="signout" class="button" hidden>Sign out</button></div></header><main class="wrap"><div class="topline"><div><div class="eyebrow">Workspace administration</div><h1>Identity &amp; access</h1></div><div class="select-wrap"><label for="workspace-select">Workspace</label><select id="workspace-select" aria-label="Workspace"></select></div></div><div id="notice" role="status" aria-live="polite"></div><section id="login-panel" class="login" hidden><h2>Sign in to PlanLoop</h2><p>Use your PlanLoop email and password. Email verification is available if you need to set or recover a password.</p><button id="login-button" class="button" type="button">Continue to sign in</button><p><a href="/account">Set or recover password</a></p></section><section id="panels" hidden><div class="cards"><article class="card"><span class="label">Signed in as</span><strong id="account-email">—</strong><small id="account-state">—</small></article><article class="card"><span class="label">Workspace</span><strong id="workspace-name">—</strong><small id="workspace-id">—</small></article><article class="card"><span class="label">Your role</span><strong><span id="role-badge" class="badge">—</span></strong><small>Role is checked again on every management request.</small></article></div><section class="panel"><div class="panel-head"><div><h2>Account security</h2><small>PlanLoop stores a one-way password hash and never returns password material.</small></div><a href="/account">Set or recover password</a></div><div class="panel-body"><form id="password-change" class="password-form"><label>Current password<input id="current-password" type="password" required maxlength="512" autocomplete="current-password"></label><label>New password<input id="new-password" type="password" required minlength="12" maxlength="512" autocomplete="new-password"></label><label>Confirm new password<input id="confirm-password" type="password" required minlength="12" maxlength="512" autocomplete="new-password"></label><button id="password-change-button" class="button" type="submit">Change password</button></form></div></section><section class="panel"><div class="panel-head"><div><h2>Members &amp; roles</h2><small>Manage existing workspace memberships.</small></div><button id="refresh" class="button">Refresh</button></div><div id="members" class="panel-body"></div></section><section class="panel"><div class="panel-head"><div><h2>Repository authority</h2><small>Assign active repositories to active members.</small></div></div><div id="repositories" class="panel-body"></div></section><section class="panel"><div class="panel-head"><div><h2>Devices</h2><small>Read active state and revoke a device when needed.</small></div></div><div id="devices" class="panel-body"></div></section><section class="panel"><div class="panel-head"><div><h2>Sessions</h2><small>Closing a session also revokes its scoped capabilities.</small></div></div><div id="sessions" class="panel-body"></div></section><p class="footnote"><strong>Account security.</strong> Email verification, initial password setup, password change, and recovery use PlanLoop native human authentication. Device and session details shown here exclude keys, bearer tokens, and capability secrets.</p></section></main><script nonce="${nonce}">${SCRIPT}</script></body></html>`;
  return { html, nonce };
}
